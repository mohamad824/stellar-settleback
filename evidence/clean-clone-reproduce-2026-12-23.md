# Clean-clone reproduction — 23 Dec 2026

> operator-run reproduction — NOT independent validation, NOT a customer
> pilot, NOT traction. The operator who built SettleBack ran this; an
> independent reviewer reproduction still has not happened.

## Latest run (after audit fixes, v0.3.0)

- When: 2026-12-23T10:31Z (17:31 WIB)
- From: fresh `git clone https://github.com/mohamad824/stellar-settleback`
  at commit `7438d62` (merge PR #17, the 10-discrepancy audit fix),
  `npm ci`, Node v24.22.1
- Command: `npm run reproduce` (offline tier)

```
PASS  unit + regression tests (npm test) — 57 tests pass + 1 skipped (Postgres integration, no SETTLEBACK_PG_URL) (58-test suite)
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
