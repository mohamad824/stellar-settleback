# Stellar SettleBack

**Autonomous Payment Recovery & Reconciliation Infrastructure**

SettleBack is the independent recovery + reconciliation layer for Stellar payout
applications. It sits **beside** the Stellar Disbursement Platform (SDP), wallets,
x402 facilitators, and any payout app — they send payments; SettleBack recovers
the ones that failed or hung, and reconciles the batch against the ledger.
It is **not a replacement for SDP** and never holds keys or funds: every recovery
action is an **unsigned XDR** that a named human signer reviews and signs in
their own wallet.

**Primary user:** the payout operator at a company running disbursements or
agent payments on Stellar, whose batch partially failed at 2 a.m. Individual
mode (one tx hash) is the entry door; mass mode (batch CSV, thousands of
payouts) is the same six engines at company scale.

**Status (28 Dec 2026):** v0.4.0 on `main`, CI green; daily payout-failure
scan 4/7 scheduled runs done (24–27 Dec, latest 27 Dec: 166 payout-relevant
failures in 5,000 scanned mainnet transactions); **customer pilot: zero**,
independent reviewer: none yet. Operator-run evidence only — not traction,
not independent validation, not production-ready.

## 60-second judge path

1. **Demo (no install):** https://mohamad824.github.io/stellar-settleback/ — one
   click runs a real failed mainnet batch through five engines + the final gate **in your
   browser (same `src/index.mjs` core, live Horizon)**; batch CSV (published
   sample, your own upload, or labeled synthetic 5,000-row) through the core
   reconciler; diagnose any mainnet tx hash live with unsigned recovery XDR.
2. **Real case:** tx `890a4c02…686f2` — 100 payments, 97 healthy, 3
   `op_no_destination`, atomic rollback, **nobody paid**. Generated report:
   [`evidence/case-batch100-report.md`](evidence/case-batch100-report.md).
3. **CLI (2 commands):**
   ```bash
   npm ci && npm test   # 97-test suite: 96 pass + 1 Postgres integration (skipped without SETTLEBACK_PG_URL; runs in CI)
   # Requires Node >= 22.13.0 (node:sqlite unflagged from 22.13.0; @stellar/stellar-sdk 17.5.0 needs >=22.12.0)
   node bin/settleback.mjs plan 890a4c02557fc5dc57f16b18f132ae49d297154792a793d76ced785f1814efae
   ```

## The flow

![SettleBack flow](docs/flow.svg)

Payment submitted → Monitor Stellar network → Transaction outcome?
(Success → Verify ledger result · Timeout/Unknown → Investigate transaction
hash → Already included? Yes → Verify ledger result, No → Root cause analysis ·
Failed → Root cause analysis) → Generate recovery plan → Safe to retry or fee
bump? (Yes → Prepare recovery action, Duplicate Guard gating this branch ·
No → Escalate for operator approval) → Verify final ledger state →
Reconciliation receipt. Implemented as a state machine in `src/flow.mjs`,
every branch unit-tested.

## Six engines — each one real code, tested, demoed

| # | Engine | What it does | Code | Proof |
|---|--------|--------------|------|-------|
| 1 | Failure Detector | settled / failed_on_chain / **uncertain_held** / expired_never_landed; never calls an uncertain payment safe to retry; retry-storm detection | `src/engines/detector.mjs` | tests + live `detect` |
| 2 | Root Cause Engine | Decodes envelope + result XDR (incl. fee-bump inner), classifies every op (`op_no_trust`, `op_underfunded`, `op_line_full`, `op_no_destination`, memo missing, atomic rollback…) with technical evidence | `src/engines/root-cause.mjs` `diagnoseTx` | real mainnet fixtures |
| 3 | Recovery Planner | Safest recovery sequence: recipient trustline → claimable park → re-issue; **unsigned XDR per signer**, consecutive sequences, human approval per step, **sequence re-validation before signing** (stale XDR flagged + rebuilt); **final gate binds Duplicate Guard reservations** (`reservePlan` → `verifyBeforeSigning` with reservationIds → sign → `markSettled(reservationId)`; unreserved plans and blocked steps without XDR never pass, pure operator top-up excepted); claimable amounts aggregated per destination; fee-bump XDR for uncertain txs | `src/engines/planner.mjs` `recoveryPlan`, `src/flow.mjs` `feeBumpQuote`/`buildFeeBumpXdr` (replace-by-fee 10× rule) | tests assert 0 signatures |
| 4 | Duplicate Guard | Hard identity = **sender + stable idempotency key** (blocks cross-batch/retry/restart; recurring salary with a new key passes; same key from another sender passes). No key → attribute similarity only **warns** for operator confirmation, never hard-blocks — honest limit: without a key, duplication cannot be proven. Reservation persistence is a store interface: in-memory, single-host JSON file (lockfile + stale-lock recovery), or a **shared transactional database** — `SqliteGuardStore` (WAL, reference backend) / `PostgresGuardStore` (multi-host) where `UNIQUE(sender, idempotency_key)` arbitrates concurrent hosts, exactly one reservation wins; every reservation returns a unique **reservationId** — settle/release address only that ID, never fingerprint lookup; settled never releasable; reservations are leases (default 24h TTL, expired reserved records stop blocking and are lazily released, settled never expires) and a failed final gate releases the reservations that run made so a DRAFT plan never locks the payout; intra-plan duplicates flagged; on-chain matching includes memo+sender with `native`→XLM normalization — attribute similarity without the same key **warns** for recorded operator confirmation, same key hard-blocks | `src/engines/guard.mjs` | 97-test suite (96 pass + 1 Postgres integration) incl. 8-process DB race, crash rollback, stale-lock recovery + audit regressions |
| 5 | Payout Reconciler | Batch CSV expected vs ledger per row: settled / duplicate / stranded_claimable / failed / missing / settled_memo_mismatch + summary; sender is part of identity when both sides carry it; two-phase matching (exact memo first, mismatch from leftovers) so row order cannot steal a payment; `missing` (unknown) rows are grouped widen-scan/verify-first, never re-issue, and intra-batch duplicates are held for operator decision; stranded & dead claimable detection | `src/engines/reconciler.mjs` (one-to-one matching); `src/batch.mjs` | tests + logged 5,000-row perf evidence |
| 6 | Recovery Simulator | Predicts per-step/per-row result codes **before signing**: sender balance accumulated across batch, fees, minimum reserve, asset authorization (new trustline for an AUTH_REQUIRED asset predicts `op_not_authorized` until issuer authorizes), trustline/line-full, atomic-chunk spend rollback on predicted failure | `src/engines/simulator.mjs` `simulatePlan`/`simulateBatch` | tests + live `simulate` |

## Innovation layer (v0.4.0)

- **Recovery Confidence Engine** (`src/engines/confidence.mjs`): deterministic
  SAFE_TO_REVIEW / NEEDS_REVALIDATION / HUMAN_INVESTIGATION_REQUIRED / BLOCKED
  from observable evidence; missing/stale/unknown/conflicting named per item;
  no probabilistic score presented as safety.
- **Transaction Recovery Lineage** (`src/engines/lineage.mjs`): stable
  content-hash IDs, hash-chained immutable events original→failure→root
  cause→proposal→approval→ledger tx→reconciliation; settled impossible
  without ledger evidence; tamper detected.
- **Independent Recovery Verification** (`src/engines/verifier.mjs`): trusts
  only operator intent + decoded unsigned XDR, never planner claims; 13
  checks sender/destination/asset/amount-stroops/sequence/fee/balance/
  duplicate/reservation/ledger state; UNKNOWN fails closed.
- `npm run e2e` offline end-to-end demo + existing testnet evidence;
  `npm run self-verify` self-verification (not independent validation).
  Audit: [AUDIT-BASELINE.md](AUDIT-BASELINE.md) · [INNOVATION.md](INNOVATION.md)
  · [REPRODUCE.md](REPRODUCE.md) · [VALIDATION-REPORT.md](VALIDATION-REPORT.md)

## Two modes, one core

- **Individual:** `diagnose|detect|plan|simulate|report <tx-hash>` — one payment,
  full root cause, unsigned recovery XDR, receipt.
- **Mass (company):** `batch <batch.csv> --fixture onchain.json` /
  `reconcile <batch.csv> --account <G…>` — thousands of payouts: per-row
  detection and reconciliation, root-cause grouping, recovery plan grouped by
  action and chunked to Stellar's 100-op limit, duplicate guard across batches,
  batch simulation. **Measured: 5,000 rows analyzed in 62.5 ms median**
  (7 runs, 50.2–105.7 ms, operator machine 23 Dec 2026, logged in
  `evidence/perf-batch5000-2026-12-23.md`; the claim that travels is the
  test-asserted bound: 5,000 rows < 5 s).

## Evidence (23 Dec 2026 scan; daily scan updated 28 Dec 2026)

Daily scan (operator-run, `daily-scan` branch): **4/7 scheduled runs**
completed 24–27 Dec 2026, each scanning 5,000 mainnet transactions;
payout-relevant failures per run: 174 (24 Dec), 205 (25 Dec), 58 (26 Dec),
166 (27 Dec). Remaining scheduled runs 28–30 Dec have not happened yet, so
7-day consistency is not yet proven.

`evidence/` — own-CLI scan of **12,000 mainnet transactions in ~3 minutes:
4,686 failed (39.05%)**, 4,102 payment-family op failures. Honest scope: most
are trading-bot slippage guards; the payout-relevant classes in the same window
filtered by raw result-code family (payment/path-payment/create-account
only, trading-offer underfunded excluded — correction 23 Dec 2026, earlier
unfiltered totals overstated this) were `op_underfunded` 187,
`op_no_destination` 46, `op_line_full` 14, `op_no_trust` 4,
`op_not_authorized` 12 — 263 total. Plus three diagnosed real cases: the 100-op atomic rollback
above, an `op_no_trust` payment, and a 31× identical 40 XLM `op_underfunded`
retry storm burning fees. Pilot status, stated once: **no external pilot yet** —
the evidence is real mainnet pain data, not traction.

## Differentiation vs real alternatives

| | SDP | Horizon / explorers | Wallet retry buttons | **SettleBack** |
|---|---|---|---|---|
| Sends disbursements | ✅ core job | ❌ | single payments | ❌ by design — sits beside the sender |
| Diagnoses a failed batch per-op from result XDR | partial (own submissions) | raw codes only | ❌ | ✅ any app's tx, incl. fee-bump inner |
| Uncertain/timeout handling (safe-to-retry verdict) | own pipeline | ❌ | blind retry | ✅ detector + fee-bump branch |
| Unsigned recovery XDR per signer (recipient trustline, claimable park, re-issue) | ❌ | ❌ | ❌ | ✅ |
| Duplicate/idempotency guard across retries & batches | internal | ❌ | ❌ | ✅ sender+key reservations, atomic across processes |
| Reconciles expected CSV vs ledger (duplicate/stranded/missing) | own records | ❌ | ❌ | ✅ any sender's batch |
| Simulates recovery before signing | ❌ | ❌ | ❌ | ✅ |
| Custody / keys | operator's | none | user's | **none, ever** |

Absorption risk, stated plainly: SDP could grow recovery features for its own
submissions. SettleBack's wedge is independence — one recovery/reconciliation
layer across SDP + wallets + x402 facilitators + in-house payout code, including
transactions SettleBack never sent.

## CLI

```bash
node bin/settleback.mjs diagnose <hash> [--expected-memo M]
node bin/settleback.mjs detect <hash> [--submitted-at ISO] [--max-time unix]
node bin/settleback.mjs plan <hash>        # diagnosis + unsigned XDR + guard + simulation
node bin/settleback.mjs simulate <hash>
node bin/settleback.mjs report <hash> --out report.md
node bin/settleback.mjs reconcile batch.csv --account <G…> [--csv-out out.csv]
node bin/settleback.mjs batch batch.csv --fixture onchain.json
node bin/settleback.mjs claimable <G…>     # stranded/dead claimable balances
node bin/settleback.mjs guard reserve guard.db --sender G… --key K --destination G… --asset XLM --amount N   # .db = shared transactional store
node bin/settleback.mjs guard reserve state.json --sender G… --key K --destination G… --asset XLM --amount N  # returns reservationId
node bin/settleback.mjs guard settled|release state.json --reservation <reservationId> [--hash h]
node bin/settleback.mjs scan --pages 60    # classify recent mainnet failures
npm run pilot                               # self-serve pilot kit + receipt (operator-run, not traction)
npm run reproduce                           # one-command evidence reproduction for reviewers
```

Product code (`src/`, `bin/`, `scripts/`) is read-only against Horizon
mainnet: no custody, no keys, no signing, no submission — ever. The one
exception in this repo is `bench/testnet-proof.mjs`, a bench script
outside the product: it creates ephemeral testnet keypairs, signs the
unsigned XDR SettleBack produced, and submits to **testnet only** to
prove the non-custodial flow; the private key never enters SettleBack.
MIT licensed.

**Multi-host guard (honest scope):** several SettleBack hosts can share one transactional reservation database — `UNIQUE(sender, idempotency_key)` + unique `reservation_id`, conditional settle/release. Reference backend `src/stores/sqlite-store.mjs` (WAL) is tested here: 8 processes reserving the same key → exactly one wins; a process killed mid-transaction rolls back (key stays free), a committed reservation survives (key stays blocked). `src/stores/postgres-store.mjs` implements the identical semantics for true multi-host (async `AsyncDuplicateGuard`, inject a pg Pool/Client); its SQL is tested against pg-mem **and a real PostgreSQL server** (`test/postgres.integration.test.mjs`, CI `postgres:17` service + local PostgreSQL 19.0 run: 8 concurrent pools (simulated hosts, one machine), exactly one winner, rollback frees the key — [`evidence/postgres-integration-2026-12-23.md`](evidence/postgres-integration-2026-12-23.md)); a one-VM multi-server simulation (8 separate instance processes behind two TCP proxies: partition cut → partitioned instances fail closed, heal → retries blocked, 150ms latency race; plus streaming-replication standby, primary SIGKILL, promotion — duplicate key stayed blocked, nothing lost) is in [`evidence/multiserver-simulation-2026-12-23.md`](evidence/multiserver-simulation-2026-12-23.md); two-host network-namespace simulation (host A/B separate netns/IPs/routes, veth+bridge, real PostgreSQL 18.7 primary/standby on a CI runner: cross-namespace race exactly one winner, link-down partition fail-closed, heal blocked, SIGKILL primary + standby promotion, pre-failover key stayed blocked — evidence/two-host-simulation-2026-12-23.md, scripts/two-host-simulation.mjs; simulation on one runner, NOT separate physical servers or production deployment) with its exact limits: not separate physical hosts, async replication has a last-transaction loss window (synchronous commit is operator configuration), and a live multi-host production deployment is still operator validation to do, and SQLite on a shared file is not itself a multi-host database. The JSON file store remains single-host. Without stable idempotency keys from the sending app, duplicate protection degrades to similarity warnings.

**Known gaps (honest, 28 Dec 2026):** no independent reviewer yet; **customer
pilot: zero** (the highest-impact gap); no live multi-host production use —
the evidence is a one-VM multi-server simulation plus a two-host
network-namespace simulation on a single CI runner; neither is separate
physical hosts or a production deployment; the 1,000-scenario benchmark is
synthetic; the daily scan has completed **4/7 scheduled runs** (24–27 Dec
2026; 28–30 Dec runs still pending, so 7-day consistency is not yet proven);
traction is **0 stars, 0 forks** (checked 28 Dec 2026); and the clean-clone reproduction 4/4 (at 5dedfe5/v0.3.2, re-run 24 Dec 2026; evidence/clean-clone-reproduce-2026-12-23.md) was
operator-run by the project owner, **not** independent validation.

**Validation limits (honest):** no independent validation and no customer pilot yet; the testnet proof demonstrates the non-custodial technical flow only — ephemeral keypair, signer in the same operator process, private key never enters SettleBack and the signer sits outside the product — it is not a third-party audit; the 1,000-scenario benchmark is synthetic and limited to scenarios we defined, not proof against all production conditions; answered partially by an external-data benchmark (`bench/external-mainnet.mjs`, evidence/external-mainnet-benchmark-2026-12-23.md): 5,000 real mainnet transactions not created by the owner (1,919 failed), diagnose 5,000 ok / 0 crashes; per-op agreement 2,598/2,598 over **failed-transaction operations only** (composition: 93 payout-relevant, 806 trading-offer, 1,699 other — only the 93 are the target population), ground truth = bench-side SDK decode of `result_xdr` mapped through the product's own `classify()` table (shared naming; Horizon list records carry no result_codes, so this verifies decoding plumbing, not naming independently); 600 adversarial mutations **all threw** (0 returned a diagnosis, 0 dangerous verdicts — throwing is counted as threw, not "handled"); checks by category: 15,000 low-information per-transaction echo + 2,598 op-agreement + 4 safety, and the raw total should not be quoted without that composition — external data, NOT external-reviewer validation. Outreach was skipped by the owner; instead the gap is answered with mechanisms anyone can run without us: a self-serve pilot kit (`npm run pilot` — public mainnet case or your own CSV/hash, read-only, receipt out), a one-command evidence reproduction package (`npm run reproduce`, reviewer checklist in `docs/VALIDATION.md`, evidence page `evidence.html`), and a daily operator-run payout-failure scan publishing to the `daily-scan` branch. All three are labelled operator-run: they are **not** a customer pilot, **not** traction, and **not** independent validation — pilot users remain zero and validation remains undone until an operator or reviewer actually runs them and publishes disagreements. The daily scan has completed 4/7 scheduled runs (24–27 Dec 2026, latest
166 payout-relevant failures in 5,000 scanned) — 7-day consistency is not
yet proven until the 28–30 Dec runs land — and independent reviewer
reproduction has not happened yet, even though the tests and CI pass.