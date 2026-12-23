# Clean-clone reproduction — 23 Dec 2026

> operator-run reproduction — NOT independent validation, NOT a customer
> pilot, NOT traction. The operator who built SettleBack ran this; an
> independent reviewer reproduction still has not happened.

## Final run (v0.3.2 head, 24 Dec 2026)

- When: 2026-12-24 ~06:31-06:35 WIB, ordered by owner ("Perbaiki")
- From: fresh `git clone https://github.com/mohamad824/stellar-settleback`
  at commit `5dedfe5` (v0.3.2 tag = main head), `npm install`
  (79 packages), Node v24.22.1
- `npm run reproduce` (offline tier): **4/4 PASS**, exit 0 — 58 tests pass
  + 1 skipped (Postgres integration, no SETTLEBACK_PG_URL; 59-test suite);
  synthetic benchmark 1,000 scenarios, 1,450/1,450 checks (synthetic, not
  production proof); pilot kit offline 100 ops, 4 unsigned steps, final
  gate DRAFT offline (reservations bound, then released on gate failure);
  evidence inventory 23 files present (presence only).
- This run found one inconsistency: the reproduce script hardcoded
  "(58-test suite)"; fixed to compute pass+skipped dynamically (59).
- CLI guard README examples verified exactly as written (real-format
  G... addresses substituted for the placeholders): `guard reserve
  guard.db ...` and `guard reserve state.json ...` both reserved and
  returned a reservationId; a duplicate reserve under the same
  sender+key was blocked; `guard settled state.json --reservation <id>`
  settled; `guard release` on the settled reservation was refused;
  re-reserve after settled stayed blocked. No stray `--sender` file.
  `--help`/`--version` exit 0 (`stellar-settleback 0.3.2` at that commit).
- Demo + evidence pages live 200; demo60 page contains the
  reservePlan -> verifyBeforeSigning flow; release v0.3.2 tag pointed at
  main head `5dedfe5`; CI green on main.
- Still operator-run — NOT independent validation, NOT a customer pilot.
  Gaps unchanged: customer pilot zero, no independent reviewer, no
  physical multi-host production deployment, traction 0 stars / 0 forks.

## Audit re-run (v0.3.1 head, 24 Dec 2026)

- When: 2026-12-24 ~06:09-06:12 WIB, full-detail audit ordered by owner
- From: fresh `git clone https://github.com/mohamad824/stellar-settleback`
  at commit `e05ba40` (v0.3.1), `npm install` (79 packages), Node v24.22.1
- `npm test`: 57 pass + 1 skipped (Postgres integration, no
  SETTLEBACK_PG_URL), 0 fail. `npm run reproduce` offline: **4/4 PASS**
  (synthetic benchmark 1,450/1,450; pilot offline gate DRAFT; evidence
  inventory 23 files presence-only). Pilot offline: 100 ops, 4 unsigned
  steps, DRAFT — DO NOT SIGN, 100 reservations released on gate failure.
- This audit found and fixed a CLI guard store-path bug (see PR for
  24 Dec audit fixes); suite is 59 tests (58 pass + 1 skipped) after it.
- Still operator-run — NOT independent validation.

## Final run (v0.3.0 tag commit, demo60 click re-proven)

- When: 2026-12-23 ~18:44-19:00 WIB
- From: fresh `git clone https://github.com/mohamad824/stellar-settleback`
  at commit `6ff93a6` (v0.3.0 tag; includes PR #16 two-host/external-data,
  PR #17 audit fixes, PR #18 evidence), `npm install` (79 packages),
  Node v24.22.1
- `npm run reproduce` (offline tier): **4/4 PASS** — 57 tests pass +
  1 skipped (Postgres integration, no SETTLEBACK_PG_URL); synthetic
  benchmark 1,000 scenarios, 1,450/1,450 checks (synthetic, not
  production proof); pilot kit offline 100 ops, 4 unsigned steps,
  final gate DRAFT offline; evidence inventory 23 files present
  (presence only). Label in output: "evidence reproduction — NOT
  independent validation".
- Demo60 click re-proven in headless Chromium against the clean clone:
  clicked Run demo60; reservePlan bound 100 payouts, second operator
  `reserved=false`, verifyBeforeSigning ok=false (DO NOT SIGN: plan
  not reserved) before reserving → ok=true, reservations bound=true
  (100 payouts), blockedSteps=0 after. Horizon reads were live
  mainnet, routed through the test harness because this VM's Chromium
  cannot use the egress proxy directly; page code and data unchanged.

## Previous run (after audit fixes, v0.3.0)

- When: 2026-12-23T10:31Z (17:31 WIB)
- From: fresh `git clone https://github.com/mohamad824/stellar-settleback`
  at commit `7438d62` (merge PR #17, the 10-discrepancy audit fix),
  `npm ci`, Node v24.22.1
- Command: `npm run reproduce` (offline tier)

```
PASS  unit + regression tests (npm test) — 57 tests pass + 1 skipped (Postgres integration, no SETTLEBACK_PG_URL) (58-test suite at that commit)
PASS  synthetic benchmark 1,000 scenarios / 1,450 checks (bench/scenarios.mjs) — 1000 scenarios, 1450/1450 checks (synthetic — not production proof)
PASS  pilot kit offline end-to-end (recorded mainnet batch) — 100 ops diagnosed, 4 unsigned recovery steps, final gate: DRAFT offline (reservations bound, then released on gate failure), receipt written
PASS  evidence inventory present (presence only — not correctness) — 23 evidence files present (incl. clean-clone, external benchmark, two-host; presence only)
SKIP  full tier (PostgreSQL / multi-server / testnet) — re-run with: npm run reproduce -- --full
NOTE  scope: offline tier = tests + synthetic benchmark + pilot fixture + evidence inventory (presence). External-data benchmark (live Horizon) and two-host netns simulation (root/CI) are inventoried, not re-run here.
passed: 4/4, exit 0
```

Scope, stated plainly: the offline tier re-runs tests, the synthetic
benchmark and the pilot fixture, and checks evidence-file presence
(including clean-clone, external-data benchmark and two-host files).
It does not re-run the external benchmark or the two-host simulation,
and the full tier (real PostgreSQL, multi-server simulation, testnet
proof) was not re-run in this clean clone; those results stand in
their own evidence files and CI (`postgres-integration` job).

## Earlier run (same day, pre-audit-fix)

- When: 2026-12-23T08:53:46Z (15:53 WIB), commit `71d5f54` (merge PR #14)
- Result: 4/4 offline (57 tests pass; 1,450/1,450 checks; pilot offline;
  8 evidence files inventoried at that time).
- First attempt that day failed 2/4: a stale pilot guard-state in /tmp
  locked the pilot step (the reservation-lifecycle bug fixed in PR #12)
  and the 5,000-row batch timing test exceeded its budget on this
  constrained VM (reconciler duplicate-evidence scan was O(rows ×
  settled); indexed in PR #14, 9.5s → 0.49s here).

Benchmark remains synthetic; daily-scan consistency over multiple days
remains unproven; pilot users remain zero.
