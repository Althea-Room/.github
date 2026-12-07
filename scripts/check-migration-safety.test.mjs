import assert from 'node:assert/strict';
import test from 'node:test';
import { checkMigrationSql, parseNameStatus } from './check-migration-safety.mjs';

const rules = (sql) => checkMigrationSql('migrations/0003_x.sql', sql).map((finding) => finding.rule);

test('allows creating new tables, inline constraints and indexes on new tables', () => {
  assert.deepEqual(rules(`
    CREATE TABLE mind_new (id bigserial PRIMARY KEY, user_id text NOT NULL, UNIQUE (user_id));
    CREATE INDEX mind_new_user_idx ON mind_new (user_id);
    ALTER TABLE mind_new ADD COLUMN note text NOT NULL;
  `), []);
});

test('allows adding a NOT NULL column with a default (0002 pattern)', () => {
  assert.deepEqual(rules('ALTER TABLE mind_profiles ADD COLUMN sound_on boolean NOT NULL DEFAULT true;'), []);
});

test('blocks destructive DDL on existing tables', () => {
  assert.deepEqual(rules('DROP TABLE mind_game_levels;'), ['drop-table']);
  assert.deepEqual(rules('ALTER TABLE mind_profiles DROP COLUMN mood;'), ['drop-column']);
  assert.deepEqual(rules('ALTER TABLE mind_profiles RENAME COLUMN mood TO feeling;'), ['rename']);
  assert.deepEqual(rules('ALTER TABLE mind_profiles ALTER COLUMN shields TYPE bigint;'), ['alter-type']);
  assert.deepEqual(rules('ALTER TABLE mind_profiles ALTER COLUMN goal SET NOT NULL;'), ['set-not-null']);
  assert.deepEqual(rules('ALTER TABLE mind_profiles ADD COLUMN tz text NOT NULL;'), ['add-not-null-without-default']);
  assert.deepEqual(rules('TRUNCATE mind_session_events;'), ['truncate']);
});

test('allows dropping a default or a NOT NULL', () => {
  assert.deepEqual(rules('ALTER TABLE mind_profiles ALTER COLUMN shields DROP DEFAULT;'), []);
  assert.deepEqual(rules('ALTER TABLE mind_profiles ALTER COLUMN goal DROP NOT NULL;'), []);
});

test('requires NOT VALID for new foreign keys and checks on existing tables', () => {
  assert.deepEqual(rules('ALTER TABLE mind_profiles ADD CONSTRAINT goal_len CHECK (length(goal) < 200);'), ['validating-constraint']);
  assert.deepEqual(rules('ALTER TABLE mind_profiles ADD CONSTRAINT goal_len CHECK (length(goal) < 200) NOT VALID;'), []);
});

test('flags blocking indexes and CONCURRENTLY inside the transactional migrator', () => {
  assert.deepEqual(rules('CREATE INDEX mind_events_day_idx ON mind_session_events (day);'), ['blocking-index']);
  assert.deepEqual(rules('CREATE INDEX CONCURRENTLY mind_events_day_idx ON mind_session_events (day);'), ['concurrently-in-transaction']);
});

test('honours a reasoned opt-in for one rule only', () => {
  const sql = `-- migration-safety: allow blocking-index because table holds under 50k rows today
    CREATE INDEX mind_events_day_idx ON mind_session_events (day);
    ALTER TABLE mind_profiles DROP COLUMN mood;`;
  assert.deepEqual(rules(sql), ['drop-column']);
});

test('ignores an opt-in without a real reason', () => {
  const sql = `-- migration-safety: allow blocking-index because ok
    CREATE INDEX i ON mind_session_events (day);`;
  assert.deepEqual(rules(sql), ['blocking-index']);
});

test('ignores keywords inside comments and function bodies', () => {
  assert.deepEqual(rules(`
    -- DROP TABLE mind_profiles;
    /* TRUNCATE mind_profiles; */
    CREATE FUNCTION f() RETURNS void AS $$ BEGIN TRUNCATE x; END $$ LANGUAGE plpgsql;
  `), []);
});

test('treats edits, renames and deletes of existing migrations as errors', () => {
  const result = parseNameStatus([
    'A\tmigrations/0003_new.sql',
    'M\tmigrations/0001_mind_progress.sql',
    'R100\tmigrations/0002_mind_settings.sql\tmigrations/0002_settings.sql',
    'D\tmigrations/0000_old.sql',
    'M\tsrc/app.ts',
  ].join('\n'), 'migrations');
  assert.deepEqual(result.added, ['migrations/0003_new.sql']);
  assert.deepEqual(result.findings.map((f) => f.rule), ['edited-migration', 'edited-migration', 'edited-migration']);
});
