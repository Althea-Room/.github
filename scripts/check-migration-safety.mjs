// Blocks SQL migrations that would lock or break the live Mind database.
//
// Mind's migrator (src/db/migrate.ts) applies each file inside BEGIN/COMMIT and
// records it by file name, so:
//   - an applied migration must never be edited, renamed or deleted;
//   - CREATE INDEX CONCURRENTLY cannot be used (Postgres refuses it in a transaction),
//     so a plain CREATE INDEX on an existing table needs an explicit, reasoned opt-in.
//
// Opt-in for one rule in one file (reason of at least 10 characters required):
//   -- migration-safety: allow blocking-index because mind_card_progress has < 50k rows
//
// Usage:
//   node .github/scripts/check-migration-safety.mjs --base <git-ref>   # files changed since base
//   node .github/scripts/check-migration-safety.mjs --all              # every file in migrations/
//   node .github/scripts/check-migration-safety.mjs file.sql ...       # given files (treated as new)
/* global console, process */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const RULES = {
  'drop-table': 'DROP TABLE / DROP SCHEMA removes data that running code may still read.',
  'drop-column': 'DROP COLUMN breaks the code still running during rollout. Contract in a later PR.',
  rename: 'RENAME breaks the code still running during rollout. Add the new name, dual-write, then drop.',
  'alter-type': 'ALTER COLUMN ... TYPE rewrites the table under an ACCESS EXCLUSIVE lock.',
  'set-not-null': 'SET NOT NULL scans the whole table under an ACCESS EXCLUSIVE lock. Add a NOT VALID CHECK first.',
  'add-not-null-without-default': 'ADD COLUMN ... NOT NULL without DEFAULT fails on a table that already has rows.',
  'validating-constraint': 'ADD CONSTRAINT (FOREIGN KEY / CHECK) validates every row under lock. Use NOT VALID, then VALIDATE in a later migration.',
  truncate: 'TRUNCATE deletes production data.',
  'blocking-index': 'CREATE INDEX on an existing table blocks writes until it finishes (Mind migrations run in a transaction, so CONCURRENTLY is not available).',
  'concurrently-in-transaction': 'CREATE/DROP INDEX CONCURRENTLY fails inside the transaction the Mind migrator opens for every file.',
  'edited-migration': 'An applied migration was edited, renamed or deleted. Mind tracks migrations by file name, so the change would never reach production. Add a new numbered file instead.',
};

const OPT_IN = /--\s*migration-safety:\s*allow\s+([a-z-]+)\s+because\s+(.{10,})$/gim;

function stripComments(sql) {
  return sql.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/--[^\n]*/g, ' ');
}

function splitStatements(sql) {
  // Naive split; good enough for DDL. Dollar-quoted function bodies are skipped wholesale.
  const withoutBodies = sql.replace(/\$([A-Za-z_]*)\$[\s\S]*?\$\1\$/g, "''");
  return withoutBodies.split(';').map((statement) => statement.replace(/\s+/g, ' ').trim()).filter(Boolean);
}

function identifier(raw) {
  return raw.replace(/"/g, '').toLowerCase().split('.').pop();
}

function createdTables(statements) {
  const names = new Set();
  for (const statement of statements) {
    const match = /^CREATE\s+(?:UNLOGGED\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([\w."]+)/i.exec(statement);
    if (match) names.add(identifier(match[1]));
  }
  return names;
}

function alteredTable(statement) {
  const match = /^ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?([\w."]+)/i.exec(statement);
  return match ? identifier(match[1]) : null;
}

function indexedTable(statement) {
  const match = /^CREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:CONCURRENTLY\s+)?(?:IF\s+NOT\s+EXISTS\s+)?(?:[\w."]+\s+)?ON\s+(?:ONLY\s+)?([\w."]+)/i.exec(statement);
  return match ? identifier(match[1]) : null;
}

// fallow-ignore-next-line complexity
function statementFindings(statement, newTables) {
  const found = [];
  const table = alteredTable(statement);
  const onExistingTable = table !== null && !newTables.has(table);

  if (/^DROP\s+(TABLE|SCHEMA)\b/i.test(statement)) found.push('drop-table');
  if (/^TRUNCATE\b/i.test(statement)) found.push('truncate');
  if (/\bINDEX\s+CONCURRENTLY\b/i.test(statement)) found.push('concurrently-in-transaction');

  const indexTable = indexedTable(statement);
  if (indexTable && !newTables.has(indexTable) && !/\bCONCURRENTLY\b/i.test(statement)) found.push('blocking-index');

  if (onExistingTable) {
    if (/\bDROP\s+(COLUMN\b|(?!CONSTRAINT\b|DEFAULT\b|NOT\s+NULL\b|IDENTITY\b|EXPRESSION\b)[\w"]+\s*(,|$))/i.test(statement)) found.push('drop-column');
    if (/\bRENAME\b/i.test(statement)) found.push('rename');
    if (/\bALTER\s+(COLUMN\s+)?[\w"]+\s+(SET\s+DATA\s+)?TYPE\b/i.test(statement)) found.push('alter-type');
    if (/\bSET\s+NOT\s+NULL\b/i.test(statement)) found.push('set-not-null');
    for (const clause of statement.split(/,(?![^(]*\))/)) {
      if (/\bADD\s+(COLUMN\s+)?(IF\s+NOT\s+EXISTS\s+)?[\w"]+\s+/i.test(clause)
        && !/\bADD\s+CONSTRAINT\b/i.test(clause)
        && /\bNOT\s+NULL\b/i.test(clause)
        && !/\bDEFAULT\b/i.test(clause)
        && !/\bGENERATED\b/i.test(clause)) {
        found.push('add-not-null-without-default');
      }
    }
    if (/\bADD\s+(CONSTRAINT\s+[\w"]+\s+)?(FOREIGN\s+KEY|CHECK)\b/i.test(statement) && !/\bNOT\s+VALID\b/i.test(statement)) {
      found.push('validating-constraint');
    }
  }
  return found;
}

function collectOptIns(sql) {
  return new Set(Array.from(sql.matchAll(OPT_IN), (match) => match[1].toLowerCase()));
}

function collectStatementFindings(file, statement, newTables, optIns) {
  return statementFindings(statement, newTables)
    .filter((rule) => rule === 'concurrently-in-transaction' || !optIns.has(rule))
    .map((rule) => ({ file, rule, message: RULES[rule], statement: statement.slice(0, 160) }));
}

export function checkMigrationSql(file, sql) {
  const optIns = collectOptIns(sql);
  const statements = splitStatements(stripComments(sql));
  const newTables = createdTables(statements);
  return statements.flatMap((statement) => collectStatementFindings(file, statement, newTables, optIns));
}

function git(args) {
  return execFileSync('git', args, { encoding: 'utf8' }).trim();
}

export function parseNameStatus(output, dir) {
  const added = [];
  const findings = [];
  for (const line of output.split('\n').filter(Boolean)) {
    const [status, ...paths] = line.split('\t');
    const file = paths.at(-1);
    if (!paths.some((p) => p.startsWith(`${dir}/`) && p.endsWith('.sql'))) continue;
    if (status === 'A') {
      added.push(file);
    } else {
      findings.push({ file: paths.join(' -> '), rule: 'edited-migration', message: RULES['edited-migration'], statement: `git status ${status}` });
    }
  }
  return { added, findings };
}

function collectChangedMigrations(base, dir) {
  if (!base) throw new Error('--base needs a git ref');
  const mergeBase = git(['merge-base', base, 'HEAD']);
  return parseNameStatus(git(['diff', '--name-status', '-M', mergeBase, 'HEAD', '--', dir]), dir);
}

function listAllMigrations(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((name) => name.endsWith('.sql')).map((name) => path.join(dir, name));
}

function collectTargetFiles(argv, dir) {
  const baseIndex = argv.indexOf('--base');
  if (baseIndex !== -1) return collectChangedMigrations(argv[baseIndex + 1], dir);
  if (argv.includes('--all')) return { added: listAllMigrations(dir), findings: [] };
  return { added: argv.filter((arg) => !arg.startsWith('--')), findings: [] };
}

function reportFindings(files, findings) {
  if (findings.length === 0) {
    console.log(`Migration safety: ${files.length} file(s) checked, no blocking DDL.`);
    return 0;
  }
  for (const finding of findings) {
    console.log(`::error file=${finding.file}::[${finding.rule}] ${finding.message} -> ${finding.statement}`);
  }
  console.log('\nSee the Expand-Contract rules in the staging runbook (Part 6). Opt in per file only with a written reason:');
  console.log('  -- migration-safety: allow <rule> because <reason>');
  return 1;
}

function main(argv) {
  const { added: files, findings } = collectTargetFiles(argv, 'migrations');
  for (const file of files) findings.push(...checkMigrationSql(file, readFileSync(file, 'utf8')));
  return reportFindings(files, findings);
}

const isEntrypoint = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isEntrypoint) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    console.error(`::error::Migration safety check could not run: ${error.message}`);
    process.exitCode = 1;
  }
}
