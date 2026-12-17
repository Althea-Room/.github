# Althea CI Runner & Queue Policy (Richard Rule)

> **Policy origin:** Richard directive following the **December 16, 2026** CI runner/queue incident — so that Android/Linux jobs never silently stall behind an offline or mismatched Mac runner again.

## 1. Runner Routing Rules

| Workload | Required `runs-on` / Runner | Rule |
| --- | --- | --- |
| **Android, Linux, Backend, SonarQube** | `["self-hosted", "Linux", "X64", "sonarqube-runner"]` | **Default** for all Android, Linux, Node/backend, and SonarQube jobs. **Never** use a Mac runner label for Android or Linux workflows. |
| **iOS (Xcode / Apple builds)** | Mac self-hosted runner | **Mac is strictly for iOS only.** |

### Why
- On **Dec 16, 2026**, Android workflows configured with Mac runner labels queued indefinitely when the Mac runner was offline, even though the Linux `sonarqube-runner` VPS (`althea-ci-sonar` / `ovh-01593825`) was online and healthy.
- Routing Android and Linux jobs to `["self-hosted", "Linux", "X64", "sonarqube-runner"]` keeps builds on the always-on Linux VPS fleet and reserves the Mac runner exclusively for iOS builds.

### Fixed Reference Commits (Dec 16, 2026)
- **Mind** (`Althea-Room/Althea-Mind-Android`): [`9102336`](https://github.com/Althea-Room/Althea-Mind-Android/commit/9102336) — `ci: route Android workflows to Linux sonarqube-runner`
- **Vitality** (`Althea-Room/Althea-Vitality-Android`): [`009208e`](https://github.com/Althea-Room/Althea-Vitality-Android/commit/009208e) — `ci: route Android workflows to Linux sonarqube-runner`
- **Lineage** (`Althea-Room/Althea-Lineage-Android`): [`2337525`](https://github.com/Althea-Room/Althea-Lineage-Android/commit/2337525) — `ci: route Android workflows to Linux sonarqube-runner`

---

## 2. Alerting & Queue SLA (No Silent Stalls)

1. **Mac offline + iOS queue must alert, never stay silent:**
   - If the Mac runner is offline and any iOS workflow job is queued, monitoring must emit an active alert rather than letting jobs sit silently in `queued` state.
2. **Queue age > 15 minutes must alert and be remediated:**
   - Any GitHub Actions job remaining in `queued` status for **more than 15 minutes** triggers an alert and requires immediate investigation/fix (e.g., mismatched `runs-on` label, offline runner, or stuck gate/lock).

---

## 3. Mandatory Pre-Merge & Incident Checks

### A. Audit `runs-on` vs. Online Runners
Before adding or modifying any workflow under `.github/workflows/`, verify that every `runs-on` label matches an **online** runner in `Althea-Room`:
- Android / Linux / SonarQube jobs must use:
  ```yaml
  runs-on: [self-hosted, Linux, X64, sonarqube-runner]
  ```
- Only iOS jobs may target Mac labels.
- Check org runner status and active/queued runs across `Althea-Room` before assuming CI is clear.

### B. SonarQube Queue Check
- Verify SonarQube Compute Engine (CE) queue and `sonarqube-runner` health when diagnosing slow or backed-up analysis jobs:
  - Ensure `althea-sonar-ce-proxy.service` and `althea-vps2-ci-gate.service` on the SonarQube/CI VPS (`ovh-01593825` / `althea-ci-sonar`) are active and not holding stale/orphaned scanner processes or CI-gate waiters.
  - Reusable Node SonarQube workflow ([`.github/workflows/sonar-node.yml`](../.github/workflows/sonar-node.yml)) defaults `sonar_runner` to `["self-hosted", "Linux", "X64", "sonarqube-runner"]` with `concurrency` grouping and a `30` minute job timeout.

### C. 4-Runner Linux Capacity & Fleet Label Parity (Dec 16, 2026)
- **All 4 Linux org runners must carry the shared Android/Linux labels (`sonarqube-runner` and `althea-ci`):**
  - `althea-org-runner-1`, `althea-org-runner-2`, `althea-org-runner-3`, and `althea-org-runner-4` must all be `online` and carry `self-hosted`, `Linux`, `X64`, `althea-ci`, `althea-quality`, and `sonarqube-runner`.
- **Never target a label held by only a subset of runners:**
  - Any `runs-on` label used by Android/Linux workflows must match **all 4** Linux org runners. On Dec 16, 2026, `althea-org-runner-3` and `althea-org-runner-4` lacked `sonarqube-runner`, restricting Android CI capacity to 2 runners instead of 4.
- **Fleet audit capacity check:**
  - Every fleet audit must verify both runner health (`status=online`) and label parity across all 4 Linux org runners (`sonarqube-runner` + `althea-ci`) so CI capacity never silently drops below 4 runners.
