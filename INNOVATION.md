# Innovation — Stellar SettleBack

Baseline commit: `fd701c0`. The innovation claim is deliberately narrow:
SettleBack composes failure detection, per-operation root-cause diagnosis,
unsigned recovery planning, duplicate reservation, reconciliation, and
pre-signing simulation into an **independent, non-custodial recovery layer**
that can examine transactions it did not send. It does not claim a new
Stellar protocol, a new consensus mechanism, custody, or proven market
adoption. Pilot count: **0**. Independent reviewer count: **0**. Production
use: **not established**.

## Problem

A payout batch can fail atomically: many healthy payments roll back because
a few operations fail. A submission can also time out while still being
capable of landing, making a blind retry a double-payment risk. Operators
then need to answer, per payment: Did it settle? Why did it fail? Is retry
safe? Who must sign what next? Has this exact payout already been reserved
or settled? Does the expected batch match the ledger?

## Honest comparison

| Capability | SDP | Horizon / explorers | Wallet signing flow | SettleBack |
|---|---|---|---|---|
| Primary job | Create and track disbursements from an organization's distribution account | Expose ledger data and transaction submission endpoints | Let a user review, sign, and submit transactions | Recover and reconcile failed or uncertain payouts beside the sender |
| Scope of records | Disbursements managed by that SDP deployment | Raw network records | Transactions presented to that wallet/user | Any diagnosable Stellar transaction or expected batch supplied to it |
| Failure explanation | SDP payment/disbursement status for its own flow | Envelope/result XDR and raw fields for developers to interpret | Wallet-specific error display | Per-operation class, raw code, explanation, atomic-rollback and memo findings |
| Uncertain outcome | Sender pipeline state | Presence/absence and raw transaction object | Submission result presented to user | Explicit `uncertain_held`; fresh re-issue refused, fee-bump branch separated |
| Recovery artefact | New disbursement/payment through SDP process | None; data API only | Signed transaction after user approval | Ordered unsigned XDR per named signer, with prerequisites and claimable parking |
| Duplicate protection | Internal to SDP's own disbursement management | None as an operator workflow | User/wallet dependent | Sender + idempotency-key reservations bound to the final signing gate |
| Batch reconciliation | SDP's own disbursement records | Raw payments/operations for custom code | Account history | Expected CSV versus ledger one-to-one, including duplicate, stranded, failed, missing/UNKNOWN, memo mismatch |
| Pre-signing prediction | Not the documented core job | No recovery-plan simulator | Wallet may show fees/operations | Snapshot simulator for balance, reserve, trustline, authorization, and atomic chunk failure |
| Custody | Operator distribution account managed through SDP deployment | None | User keys in wallet | None; no keys, signing, or submission in product code |

This table compares documented primary purpose, not every feature a mature
SDP deployment, explorer, or wallet may add. SDP could absorb recovery
features for its own submissions. SettleBack's wedge is independence across
SDP, wallets, facilitators, and in-house payout code, including transactions
SettleBack never sent. That wedge is a product hypothesis until an operator
pilot proves it.

## Source basis for the comparison

- SDP disbursements are groups of payments to multiple receivers, created
  and tracked through SDP endpoints/dashboard:
  https://developers.stellar.org/docs/platforms/stellar-disbursement-platform/api-reference/disbursements
- SDP's admin overview describes funding a distribution account, uploading
  a CSV, inviting receivers to a wallet, verifying identity, and then making
  payments:
  https://developers.stellar.org/docs/platforms/stellar-disbursement-platform/admin-guide/overview
- Horizon transaction endpoints retrieve, list, and submit transactions and
  fetch operations/effects:
  https://developers.stellar.org/docs/data/apis/horizon/api-reference/resources/transactions
- The Horizon transaction object exposes fields including successful status,
  ledger, fee, envelope XDR, and result XDR:
  https://developers.stellar.org/docs/data/apis/horizon/api-reference/resources/transactions/object
- SEP-7 defines a URI scheme for requesting that a wallet sign a transaction
  without exposing the user's secret key to the requesting application:
  https://developers.stellar.org/docs/learn/fundamentals/stellar-ecosystem-proposals
- Stellar's SEP-7 wallet guide describes `pay` and `tx` delegated-signing
  URI operations:
  https://legacydocs.stellar.org/docs/build/apps/wallet/sep7

SettleBack currently emits unsigned XDR and receipts. A production SEP-7 or
wallet-specific handoff is **documented as a possible integration**, not
claimed as implemented in this baseline.

## What is actually new in composition

### 1. UNKNOWN as a payout-safety state

Timeout, absence, missing reconciliation evidence, and incomplete scans are
not collapsed into failure or success. `uncertain_held` blocks fresh
re-issue; reconciliation `missing` is grouped for widen-scan/verify-first.
This directly targets double payment after ambiguous submission.

### 2. Recovery as a multi-signer plan, not a retry button

Different failures need different signers: recipient trustline action,
sender claimable parking, operator top-up, then sender re-issue. The planner
orders those steps, chunks re-issue to 100 operations, preserves memo,
aggregates claimable amounts, and emits unsigned XDR per signer.

### 3. Reservation-bound final gate

Diagnosis alone does not authorize signing. Every payout must be bound to a
reservation ID, sequences must be fresh, simulation must predict safety, and
blocked steps must not hide missing XDR. This addresses the two-operator
race where both see “clear” and both sign.

### 4. Sender-scoped idempotency with honest degradation

Sender + stable idempotency key is hard identity. Without a key, identical
amount/memo may be legitimate recurring salary, so the guard warns and
requires recorded confirmation instead of pretending similarity proves
duplication.

### 5. Reconciliation that cannot double-count evidence

One ledger payment settles at most one expected row. Sender-aware,
two-phase memo matching prevents row order from stealing an exact payment.
Excess payments and identical rows are surfaced as duplicate/operator-decide
states rather than silently settled.

### 6. Simulation before human approval

The signer is shown predicted failure classes before signing, including
accumulated balance and reserve effects across a batch. This is a snapshot
prediction, not a guarantee; disagreements must be published as validation
evidence.

## Proof available at this baseline

| Claim | Proof in repo | Limit |
|---|---|---|
| Real failed batch diagnosed per operation | `evidence/case-batch100-report.md`; transaction `890a4c02…686f2`, 97 healthy + 3 `op_no_destination`, atomic rollback | One recorded mainnet case plus fixtures; not customer validation |
| Six engines implemented | `src/engines/detector.mjs`, `root-cause.mjs`, `planner.mjs`, `guard.mjs`, `reconciler.mjs`, `simulator.mjs` | Code existence is not production readiness |
| Test baseline | 97 tests: 96 pass, 1 PostgreSQL integration skipped without `SETTLEBACK_PG_URL` | Operator/CI evidence, not independent review |
| Unsigned-XDR flow can settle on testnet | `evidence/testnet-proof-2026-12-23.md`: claimable park and re-issue submitted after signing outside SettleBack | Ephemeral accounts, operator-run, testnet only |
| Duplicate guard race behaviour | Recorded multi-process, PostgreSQL, one-VM, and network-namespace evidence in `evidence/` | Simulations; no physical multi-host production deployment |
| Mainnet failure pain exists | Recorded 12,000-transaction scan with payout classes separated from trading-offer failures | Operator-run scan; most failures are not payout failures |
| Batch performance bound | Recorded 5,000-row measurement; travelling claim is test-asserted `<5s` | Operator machine measurement, not a service SLA |

## What would prove or falsify the innovation

1. A payout operator runs SettleBack on a real failed batch and publishes
   time saved, disagreements, and whether recovery XDR was signed.
2. An independent reviewer reproduces the case, guard races, and final gate
   from a clean clone and reports mismatches.
3. A wallet or SDP-adjacent integration demonstrates safe unsigned-XDR or
   SEP-7 handoff with decoded-operation comparison.
4. A physical multi-host deployment proves reservation behaviour under
   partition, failover, backup, and restore.
5. Repeated daily scans and real batch reconciliations show stable
   classification without UNKNOWN being upgraded to SUCCESS.

Until then, the correct label is **implemented prototype with recorded
technical evidence**, not validated infrastructure and not production-ready.
