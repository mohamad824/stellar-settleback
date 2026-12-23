# Clean-clone reproduction — 23 Dec 2026

> operator-run reproduction — NOT independent validation, NOT a customer
> pilot, NOT traction. The operator who built SettleBack ran this; an
> independent reviewer reproduction still has not happened.

- When: 2026-12-23T08:53:46Z (15:53 WIB)
- From: fresh `git clone https://github.com/mohamad824/stellar-settleback`
  at commit `71d5f54` (merge PR #14), `npm ci`, Node v24.22.1
- Command: `npm run reproduce` (offline tier)

```
PASS  unit + regression tests (npm test) — 57 tests pass
PASS  synthetic benchmark 1,000 scenarios — 1450/1450 checks (synthetic — not production proof)
PASS  pilot kit offline end-to-end — 100 ops diagnosed, 4 unsigned recovery steps,
      final gate: DRAFT offline (reservations bound, then released on gate failure)
PASS  evidence inventory present — 8 evidence files
SKIP  full tier (PostgreSQL / multi-server / testnet) — npm run reproduce -- --full
passed: 4/4, exit 0
```

Notes, stated plainly:
- First clean-clone attempt the same day failed 2/4: a stale pilot
  guard-state in /tmp locked the pilot step (the reservation-lifecycle bug
  fixed in PR #12) and the 5,000-row batch timing test exceeded its budget
  on this constrained VM (reconciler duplicate-evidence scan was O(rows ×
  settled); indexed in PR #14, 9.5s → 0.49s here). Both fixes are in the
  commit above; this run is after them.
- Full tier (real PostgreSQL, multi-server simulation, testnet proof) was
  not re-run in this clean clone; those results stand in their own evidence
  files and CI (`postgres-integration` job).
- Benchmark remains synthetic; daily-scan consistency over multiple days
  remains unproven; pilot users remain zero.
