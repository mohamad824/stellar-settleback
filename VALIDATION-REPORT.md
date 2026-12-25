# Validation Report — Stellar SettleBack

Baseline commit: `fd701c0`, 25 December 2026.

## Verdict

**PARTIALLY VALIDATED as an operator-run technical prototype. Not
independently validated. Not production-ready.**

- Customer pilot: **0**
- Independent reviewer: **0**
- Production deployment: **not established**
- Traction: **0 stars, 0 forks** in the recorded baseline documents
- Test suite after upgrade: **97 tests — 96 pass, 1 skipped**
- UNKNOWN outcomes remain **UNKNOWN**, never SUCCESS

The evidence supports that the six engines exist, diagnose recorded real
mainnet failures, emit unsigned recovery XDR, enforce a reservation-bound
final gate in tests, reconcile batches one-to-one, simulate common failure
classes, and complete an ephemeral-account testnet recovery flow. It does
not support claims of customer value, independent correctness, physical
multi-host safety, or production operations.

## Evidence inventory

| Area | Recorded evidence | What it proves | What it does not prove |
|---|---|---|---|
| Test suite | 97 tests, 96 pass, 1 PostgreSQL integration skipped without `SETTLEBACK_PG_URL`; CI supplies PostgreSQL | Regression coverage for engines, guard races, planner sequences, reconciler ambiguity, simulator authorization, flow branches | Independent review or production behaviour |
| Real mainnet batch | Tx `890a4c02557fc5dc57f16b18f132ae49d297154792a793d76ced785f1814efae`; 100 payments, 97 healthy, 3 `op_no_destination`, atomic rollback | Root-cause diagnosis on a real failed batch; healthy operations were not paid | That an operator used SettleBack to recover it |
| Mainnet scan | 12,000 transactions, 4,686 failed; filtered payout-relevant classes total 263 after excluding trading-offer failures | Failure classes occur on mainnet and filtering matters | Market size, customer demand, or payout-operator adoption |
| External-mainnet benchmark | 5,000 real transactions not created by the owner; 1,919 failed; diagnosis completed without crashes; per-operation agreement reported over failed-transaction operations | Decoder robustness on external data within the stated composition | Independent naming validation; only 93 of 2,598 compared failed operations were payout-relevant in the recorded composition |
| Adversarial mutations | 600 mutations all threw; 0 dangerous verdicts recorded | Malformed inputs did not silently produce a diagnosis in that benchmark | Graceful handling; throwing is not the same as handled |
| Synthetic benchmark | 1,000 scenarios, 1,450 checks | Self-defined scenario coverage | Production-condition completeness |
| Batch performance | 5,000 rows, recorded median 62.5 ms on operator machine; travelling claim is test-asserted `<5s` | Local analysis is fast enough for the tested shape | Hosted-service latency, Horizon fetch time, or SLA |
| Duplicate Guard | File/SQLite/PostgreSQL semantics, multi-process races, crash rollback, stale-lock recovery | Exactly-one reservation behaviour in tested environments | Separate physical hosts or production database operations |
| Multi-server simulation | One-VM instance processes, partition/heal, latency race, standby promotion | Failure behaviour in simulation | Physical network, cloud, or operator deployment proof |
| Two-host simulation | Separate network namespaces/IPs/routes on one CI runner with real PostgreSQL | Stronger-than-one-process simulation | Separate physical servers or production deployment |
| Testnet proof | Two missing-destination payments aggregated into 12 XLM claimable park plus 3 XLM re-issue; final gate passed; signed outside SettleBack; submitted to testnet | Non-custodial unsigned-XDR technical flow can settle | Mainnet safety, third-party audit, customer pilot, or wallet UX |
| Pilot kit | Self-serve mechanism and recorded operator-run receipt | A stranger can run the mechanism without author assistance in principle | A pilot user, traction, or validation |
| Reproduction package | `npm run reproduce`, reviewer checklist, evidence page, clean-clone operator-run record | Claims are inspectable and repeatable | Independent reproduction, which has not happened |
| Daily scan | Operator-run mechanism; recorded baseline states one successful manual workflow run and no scheduled run yet at that point | Scan pipeline can publish filtered results | Multi-day scheduled consistency or user demand |

Primary sources inside the repo: `CLAIMS.md`, `docs/VALIDATION.md`,
`evidence/README.md`, and the dated files under `evidence/`.

## Engine-by-engine validation state

| Engine | State | Basis | Remaining validation |
|---|---|---|---|
| Failure Detector | Implemented; partially validated | Settled/failed/uncertain/expired classes and retry-storm tests | Envelope-bound expiry, multi-source absence proof, live timeout exercise |
| Root Cause | Implemented; partially validated | Real fixtures, batch-100 case, external-mainnet decoder benchmark | Independent result-code naming review and broader operation coverage |
| Recovery Planner | Implemented; partially validated | Unsigned-XDR assertions, sequence tests, final-gate regressions, testnet proof | Mixed-operation completeness, wallet handoff, real operator signing workflow |
| Duplicate Guard | Implemented; simulated multi-host | Race, rollback, TTL, reservation-ID, PostgreSQL tests and simulations | Physical hosts, authenticated operators, backup/restore, production failover |
| Reconciler | Implemented; partially validated | One-to-one, sender, memo, duplicate, missing/UNKNOWN regressions; 5,000-row perf record | Real customer batch, complete-window acquisition, robust CSV dialects |
| Simulator | Implemented; synthetic validation | Balance/reserve/trustline/authorization tests and scenario benchmark | Differential testing against stellar-core/testnet across liabilities, sponsorship, clawback, path payments, fee surges |

## Safety properties with evidence

1. **Uncertain is held.** Detector returns `uncertain_held` and
   `safeToRetry: false` when absence is not proven expired.
2. **Missing is UNKNOWN.** Reconciler marks missing rows unknown and batch
   analysis groups them for widen-scan/verify-first, not re-issue.
3. **Unsigned by design.** Planner steps carry unsigned XDR or an explicit
   blocked/operator-action reason; tests assert zero signatures.
4. **Reservation-bound gate.** Unreserved plans, unknown/settled
   reservations, blocked steps, stale sequences, and unsafe simulations fail
   `verifyBeforeSigning`.
5. **Settled guard records persist.** Release of a settled reservation is
   refused.
6. **One-to-one reconciliation.** One ledger payment cannot settle two
   expected rows.
7. **Similarity is not identity.** Without an idempotency key, the guard
   warns for operator confirmation rather than hard-blocking recurring
   payouts.

## Material gaps and risks

- No operator has piloted SettleBack on their own payout failure.
- No independent reviewer has reproduced or challenged the claims.
- No production deployment, authentication, tenancy, monitoring, alerting,
  backup/restore, or incident process is established.
- Physical multi-host guard behaviour and PostgreSQL failover policy remain
  simulated, including async-replication loss-window decisions.
- Detector expiry, Horizon unknown-state propagation, planner completeness
  for unsupported operations, stable recovery identity, and reservation/XDR
  lifetime alignment need the fixes in `AUDIT-BASELINE.md`.
- Simulator predictions are snapshot-based and not stellar-core equivalence.
- CSV parsing is narrow for general financial files.
- Wallet/SEP-7 handoff and signer display integrity are not demonstrated.
- Daily-scan consistency and external demand remain unproven.

## Acceptance criteria for stronger claims

### Independent validation

An independent reviewer, from a clean clone, publishes commit, environment,
commands, observed outputs, and disagreements for the test suite, batch-100
diagnosis, unsigned-XDR checks, guard races, reconciler ambiguity, and
final-gate refusals.

### Customer pilot

A named payout operator uses SettleBack on their own failed or uncertain
batch, records whether XDR was signed, time to resolution, false
positives/negatives, and unresolved UNKNOWNs. Operator-run demos do not
count.

### Production readiness

Authenticated multi-operator deployment, physical multi-host database
exercise, backup/restore drill, monitoring/alerting, incident runbook,
wallet handoff review, dependency/security maintenance, and a pilot with
measured outcomes.

## Final statement

SettleBack has credible recorded technical evidence for a non-custodial
recovery/reconciliation prototype. The honest validation label remains
**partially validated, pilot 0, reviewer 0, production not established**.
Any stronger label would require evidence that does not yet exist.
