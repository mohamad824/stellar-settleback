# Independent validation package

**Status, stated plainly: no independent validation and no customer pilot
exist yet.** This page is the mechanism that makes both possible without
asking anyone to trust the author: every published claim can be reproduced
by a stranger in one command, and the pilot kit runs read-only against an
operator's own data. Running these is reproduction / self-serve usage —
operator-run, **not traction, not a pilot user, not validation**. Validation
happens when an independent reviewer publishes where results disagree with
the claims in [`CLAIMS.md`](../CLAIMS.md). The test suite and CI pass, but
independent reviewer reproduction has not happened yet. The daily scan has
exactly one successful manual workflow_dispatch run (no scheduled run yet) so far; multi-day consistency is
not yet proven. Known gaps (23 Dec 2026): no independent reviewer;
customer pilot zero (highest-impact gap); no live multi-host production
use — one-VM multi-server simulation plus two-host network-namespace
simulation on a single CI runner, neither separate physical hosts nor a
production deployment; 1,000-scenario benchmark synthetic; traction
0 stars, 0 forks;
clean-clone reproduction 4/4 at e05ba40/v0.3.1 (24 Dec 2026) was operator-run by the owner, not
independent validation.

## One-command reproduction

```bash
npm ci
npm run reproduce            # offline tier, no network, no database
npm run reproduce -- --full  # + real PostgreSQL, multi-server sim, testnet proof
```

Offline tier: full test suite (59 tests: 58 pass + 1 PostgreSQL
integration skipped without `SETTLEBACK_PG_URL`), 1,000-scenario /
1,450-check synthetic benchmark, pilot kit end-to-end on the recorded
real mainnet batch, evidence inventory check. Scope of the inventory
step: presence of the published evidence files (including clean-clone,
external-data benchmark and two-host simulation) — it does not re-run
the external benchmark (live Horizon: `node bench/external-mainnet.mjs
25`) or the two-host netns simulation (root/netns; CI workflow
`.github/workflows/two-host-simulation.yml`). Full tier additionally
needs `SETTLEBACK_PG_URL` pointing at a real PostgreSQL server, and
network access for the testnet proof (friendbot + Horizon testnet;
ephemeral keypair, signer outside SettleBack — the one signing/
submitting script in the repo, outside the product code in `src/`,
`bin/`, `scripts/`).

## Self-serve pilot kit (for payout operators)

```bash
npm run pilot                                   # public mainnet batch case + sample CSV
node scripts/pilot-kit.mjs --csv my.csv --account G...   # your batch vs your live payment window
node scripts/pilot-kit.mjs --hash <your-failed-tx>       # your own failed transaction
```

Output: `pilot-out/receipt.md` + `receipt.json` — per-op diagnosis, unsigned
recovery plan per signer, the final-gate verdict (`reservePlan` binds every
payout to an anti-duplicate reservation in `pilot-out/guard-state.json`, then
`verifyBeforeSigning` re-checks sequence freshness against sequences
re-fetched after reserving; XDR is labelled DRAFT — DO NOT SIGN unless the
gate passes, and offline XDR is always DRAFT), reconciliation summary, and
the Horizon link to check every number yourself. Read-only against Horizon;
no keys, no custody, no submission (product code `src/`/`bin/`/`scripts/`;
`bench/testnet-proof.mjs` is the labelled bench exception, testnet only).
If the diagnosis disagrees with what actually happened in your batch, that
disagreement is the most valuable output — please open an issue with it.

## Daily operator-run scan

A GitHub Action scheduled daily 09:47 WIB scans 5,000 recent mainnet transactions (so far only one manual workflow_dispatch run has succeeded; no scheduled run has happened yet),
separates payout-relevant failures (`op_underfunded`, `op_no_destination`,
`op_no_trust`, `op_line_full`, `op_not_authorized`) from trading-bot
slippage noise, and publishes to the `daily-scan` branch
(`docs/daily-scan.md` there; the copy on `main` is a dated snapshot).
Source is part of every record: the one manual workflow_dispatch result so far
(23 Dec 2026, payout-relevant 154 after correction from 244) and an
operator local re-run the same day (94) are labelled as what they are
in `data/daily-scan-history.json` — the local re-run is not a workflow
result. Operator-run mechanism; multi-day scheduled consistency is not yet proven — not user traction.

## Reviewer checklist

- [ ] `npm run reproduce` passes on a clean clone (Node ≥ 22.13.0)
- [ ] Demo60 runs the same `src/index.mjs` core in-browser; synthetic data labeled
- [ ] Batch-100 case: diagnosis matches Horizon (`890a4c02…686f2`, ledger 66142288)
- [ ] Every recovery XDR has 0 signatures; no `.sign(` / secret-key handling / submission in product code (`src/`, `bin/`, `scripts/`); `bench/testnet-proof.mjs` is the labelled testnet-only bench exception
- [ ] Duplicate Guard: same sender+key blocks across batches; recurring payout
      with a new key passes; no-key similarity warns, never hard-blocks
- [ ] `verifyBeforeSigning` refuses unreserved plans and blocked steps without XDR
- [ ] Reconciler one-to-one: identical rows + one ledger payment = settled + duplicate
- [ ] Benchmark labeled synthetic; testnet proof labeled operator-run, not an audit
- [ ] Pilot/validation status stated honestly everywhere (zero, until proven otherwise)

## Evidence index

| Evidence | File |
|---|---|
| Mainnet pain scan (12,000 tx) + diagnosed cases | `evidence/README.md`, `evidence/scan-2026-12-23.json` |
| 100-op atomic rollback case report | `evidence/case-batch100-report.md` |
| Synthetic benchmark: 1,000 scenarios, 1,450/1,450 checks | `evidence/benchmark-2026-12-23.md` + `.json` |
| External-data benchmark (failed-tx ops only; echo/op-agreement/safety check composition) | `evidence/external-mainnet-benchmark-2026-12-23.md` + `.json` |
| Clean-clone reproduction (operator-run) | `evidence/clean-clone-reproduce-2026-12-23.md` |
| Two-host network-namespace simulation (single CI runner) | `evidence/two-host-simulation-2026-12-23.md` |
| 5,000-row perf measurement (median + asserted bound) | `evidence/perf-batch5000-2026-12-23.md` |
| Demo headless-Chromium autorun log | `evidence/demo-headless-2026-12-23.md` |
| Pilot-kit live run receipt | `evidence/pilot-live-2026-12-23/receipt.md` |
| Testnet non-custodial proof | `evidence/testnet-proof-2026-12-23.md` |
| Real PostgreSQL integration | `evidence/postgres-integration-2026-12-23.md` |
| Multi-server partition/failover simulation (one VM) | `evidence/multiserver-simulation-2026-12-23.md` |
| Daily operator-run scan | `daily-scan` branch, `docs/daily-scan.md` |
| Claims → evidence map | `CLAIMS.md` |
