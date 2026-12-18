# Althea CI Runner & Workflow Standard (v1)

## 1. Runner Routing by Resource Class

Workflows route strictly by resource class (`runs-on` names `self-hosted` plus **one** class label — never an OS, architecture, or host name). Public repositories must always use `ubuntu-latest`.

| Label | Workload |
| --- | --- |
| `althea-heavy` | Gradle Android builds, Expo & web builds, large SonarQube JS/TS scans |
| `althea-light` | `guard` (gitleaks + OSV), Node backends, quality gates, lightweight deploys |
| `althea-ios` | `xcodebuild` (iOS build, test, and TestFlight archive) |
| `althea-deploy` | SSH-only deploy steps for automation and monitoring services |
| `ubuntu-latest` | Public repositories only (self-hosted runners never run public-repo code) |

---

## 2. Shared Workflow Families (`@v1`)

Every repository calls a versioned shared workflow in `Althea-Room/.github/.github/workflows/` pinned to `@v1` and reports a single required status check: **`ci / gate`**.

| Family | Shared Workflow | What It Runs |
| --- | --- | --- |
| `native-android` | `native-android.yml@v1` | `guard` + single Gradle run (`testDebugUnitTest`, `lintDebug`, `assembleDebug`, optional extra tasks) + SonarQube + optional nested `website/` check |
| `native-ios` | `native-ios.yml@v1` | `guard` + single `xcodebuild` (`test` or `build`) with persistent host DerivedData |
| `expo-app` | `expo-app.yml@v1` | `guard` + single `npm ci` + `npm run ci` + conditional `expo prebuild` + Fallow + SonarQube |
| `node-backend` | `node-backend.yml@v1` | `guard` + Postgres/Redis service tests, migration Expand-Contract & idempotency checks, `npm audit`, SHA-pin check, Fallow, SonarQube, GHCR image on `main` |
| `web-app` | `web-app.yml@v1` | `guard` + `npm ci` + repo checks (`ci` or `typecheck`/`lint`/`test`/`build`) + Fallow + SonarQube |

---

## 3. Built-in Workflow Rules

- Job-level `concurrency` canceling superseded PR runs.
- Explicit `timeout-minutes` on every job (gate 2m, guard 10m, light 20m, heavy 30m, release 60m).
- Minimal `permissions: {}` at workflow top; each job requests only what it needs.
- Third-party actions pinned by full 40-character commit SHA.
- Caches live on self-hosted runner hosts (`/opt/android-sdk`, `/var/cache/althea-gradle`, `/var/cache/althea-npm`, `~/Library/Caches/althea-dd`), pruned weekly.

---

## 4. Adding a New Repository

1. Pick the repository family from Section 2 (Kotlin + `gradlew` → `native-android`; `.xcodeproj` → `native-ios`; `expo` in `package.json` → `expo-app`; Fastify/Postgres → `node-backend`; Vite/Next/Astro → `web-app`).
2. In GitHub → **Actions → New workflow**, pick the matching **Althea \<family\> CI** template from `workflow-templates/`.
3. Add `sonar-project.properties` at the repo root with `sonar.projectKey=althea-<name>`.
4. Open a PR and verify **`ci / gate`** is green. The nightly coverage audit flags any repository that drifts from `@v1`.
