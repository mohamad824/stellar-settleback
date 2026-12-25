# Audit Baseline — Stellar SettleBack

Baseline: commit `fd701c0`, package version `0.3.3`, 25 December 2026.
This is an operator-authored code-and-evidence audit baseline. It is **not**
an independent security audit, customer pilot, or production-readiness
certification. Independent reviewer count: **0**. Customer pilot count: **0**.
Production deployment: **not established**. Any outcome that cannot be proven
from the available record is **UNKNOWN**, never SUCCESS.

## Test baseline

The recorded baseline for this commit is **59 tests: 58 pass, 1 skipped**.
The skipped test is the real-PostgreSQL integration test when
`SETTLEBACK_PG_URL` is not set; CI supplies PostgreSQL. See
[`REPRODUCE.md`](REPRODUCE.md) for the exact commands and expected result.
Passing tests are regression evidence, not independent validation.

## Scope and method

Reviewed as text: `README.md`, `CLAIMS.md`, `docs/VALIDATION.md`,
`evidence/testnet-proof-2026-12-23.md`, `src/index.mjs`, `src/horizon.mjs`,
`src/flow.mjs`, `src/batch.mjs`, and the six files under `src/engines/`.
Findings below are code-reading observations with proposed reproductions;
they are not represented as newly executed exploits. Severity reflects
potential payout-safety impact if the surrounding operator process relies on
the component exactly as documented.

Status labels used throughout:

- **Implemented** — executable product code exists in this repository.
- **Simulated** — behaviour is modelled or exercised in a synthetic,
  one-machine, network-namespace, or testnet environment; this is weaker
  than production evidence.
- **Documented only** — described as an operator responsibility, future
  integration, or desired deployment property, without sufficient evidence
  in this baseline.

## Six-engine audit matrix

| # | Engine | Implemented | Simulated / bounded evidence | Documented only or unproven | Baseline judgement |
|---|---|---|---|---|---|
| 1 | Failure Detector (`src/engines/detector.mjs`) | `settled`, `failed_on_chain`, `uncertain_held`, and `expired_never_landed`; uncertain is never safe-to-retry; retry-storm grouping | Unit fixtures and live read-only checks recorded in `CLAIMS.md` | Continuous monitoring, alerting, multi-Horizon corroboration, and proof that caller-supplied expiry belongs to the submitted envelope | Implemented with a high-severity input-binding gap (F-01) |
| 2 | Root Cause Engine (`src/engines/root-cause.mjs`) | Envelope/result XDR decoding, fee-bump inner handling, per-operation classification, raw-code preservation, atomic-rollback and memo findings | Real mainnet fixtures, recorded 12,000-transaction scan, external-mainnet benchmark with stated composition limits | Independent naming validation; complete coverage of every current/future Stellar result code and Soroban failure mode | Implemented; unknown codes must remain UNKNOWN |
| 3 | Recovery Planner (`src/engines/planner.mjs`) | Ordered prerequisite, claimable-parking, and re-issue steps; unsigned XDR per signer; consecutive sequences; sequence re-validation; reservation-bound `verifyBeforeSigning` gate | Unit tests assert zero signatures; operator-run testnet proof submitted signed copies outside the product | Wallet/SEP-7 handoff integration, production signer workflow, fee-market policy, and recovery for every operation family | Implemented for the covered payment paths; incomplete-operation handling needs hardening (F-03) |
| 4 | Duplicate Guard (`src/engines/guard.mjs`, `src/stores/`) | Sender + idempotency-key hard identity, similarity warnings without a key, reservation IDs, TTL leases, settled-record protection, memory/file/SQLite/Postgres store designs | Multi-process races, crash/rollback tests, one-VM multi-server simulation, and two-host network-namespace simulation on one CI runner | Separate physical hosts, production database operations, synchronous-replication policy, backup/restore, and authenticated operator access | Implemented; production multi-host safety remains unproven |
| 5 | Payout Reconciler (`src/engines/reconciler.mjs`, `src/batch.mjs`) | One-to-one matching; settled, duplicate, stranded-claimable, failed, missing, and memo-mismatch states; sender-aware and two-phase memo matching; unknown rows held for verification | Unit regressions and recorded 5,000-row performance measurement | Complete ledger-window acquisition for arbitrary operators, robust general CSV dialect support, and reconciliation against a real customer batch | Implemented; `missing` correctly remains UNKNOWN |
| 6 | Recovery Simulator (`src/engines/simulator.mjs`) | Balance accumulation, fees, reserves, trustline/line-full and authorization checks, claimable funding, atomic-chunk rollback in simulation | Synthetic 1,000-scenario benchmark and unit regressions | Equivalence with stellar-core under liabilities, sponsorship, clawback, path-payment liquidity, fee surges, and all authorization states | Implemented as a predictor, not a proof of ledger success |

## Findings, reproduction proposals, and proposed fixes

### F-01 — Detector expiry is not bound to the submitted envelope

- **Severity:** High.
- **Observation:** `classifyTxStatus` returns `expired_never_landed` and
  `safeToRetry: true` when a caller-supplied `maxTime` has passed and Horizon
  returns no record. The detector does not itself verify that `maxTime`, the
  hash, and the original envelope belong together, nor does it apply a
  ledger/clock safety margin.
- **Proposed reproduction:** Call `classifyTxStatus({ record: null,
  maxTime: 1 })` for a payment whose real envelope is still valid. The pure
  function returns safe-to-retry based only on the supplied value. Repeat
  through `detectTx` with a mocked Horizon 404.
- **Proposed fix:** Require the original envelope for an expiry verdict;
  derive hash and timebounds from it; reject mismatches; require expiry plus
  a documented safety margin; corroborate absence through a second Horizon
  or RPC source where available. Without those proofs return
  `uncertain_held` / UNKNOWN.
- **Acceptance:** Mismatched hash/envelope, missing timebounds, clock skew,
  and one-source 404 cases can never produce `safeToRetry: true`.

### F-02 — Horizon absence, timeout, and non-existence are conflated

- **Severity:** High.
- **Observation:** `fetchAccount` returns `null` for HTTP errors, timeouts,
  and network failures. `fetchAccountStates` then represents the account as
  `exists: false`. A simulator can therefore report `op_no_destination` when
  the true state is merely unknown. Product Horizon access also uses one
  configured mainnet endpoint.
- **Proposed reproduction:** Inject a fetch function that times out for an
  existing destination and inspect the resulting account state and simulated
  payment prediction. Compare it with a genuine Horizon 404.
- **Proposed fix:** Introduce a three-state account result:
  `exists`, `not_found`, and `unknown`; propagate UNKNOWN through planner,
  simulator, and final gate; fail closed on unknown sender, destination,
  issuer, sequence, or authorization state. Add endpoint failover only with
  consistency rules, not silent substitution.
- **Acceptance:** No timeout, 5xx, malformed response, or partial snapshot can
  be rendered as account non-existence or predicted success.

### F-03 — Planner can omit unsupported failed operations from recovery

- **Severity:** High.
- **Observation:** Re-issue is built from healthy `payment` operations and
  failed `payment` operations other than `op_no_destination`. Failed
  non-payment operations, path payments, create-account operations, and
  several authorization/reserve classes do not all receive an explicit
  recovery or blocking step. A plan can therefore look complete while part
  of the original intent is absent.
- **Proposed reproduction:** Diagnose fixtures containing a failed
  `createAccount`, path payment, `op_not_authorized`, and `op_low_reserve`;
  compare every original operation with plan steps and payout records.
- **Proposed fix:** Add a completeness ledger: every original operation must
  map to exactly one of recovered, parked, prerequisite, operator-action, or
  explicitly blocked/unsupported. `verifyBeforeSigning` must fail if any
  operation is unmapped. Implement or explicitly refuse each operation
  family.
- **Acceptance:** Property tests over mixed-operation transactions prove no
  operation or amount silently disappears.

### F-04 — Recovery identity is weaker than the Duplicate Guard design

- **Severity:** High.
- **Observation:** `recoveryPlan` does not assign stable per-payment
  idempotency keys. Aggregated claimable parking also collapses several
  payments into one payout record. Without stable keys, Duplicate Guard can
  warn on similarity but cannot hard-prove duplication.
- **Proposed reproduction:** Build two plans from the same failed batch in
  separate guard stores, or reserve one aggregated claimable and then attempt
  recovery of one constituent payment under a fresh process.
- **Proposed fix:** Derive or require a stable recovery identity bound to the
  original transaction, operation index, sender, destination, asset, amount,
  and memo; preserve constituent payment identities inside aggregated steps;
  make the final gate require those identities for payout-bearing steps.
- **Acceptance:** Rebuilding the same recovery cannot create a second
  signable reservation for the same constituent payment.

### F-05 — Reservation TTL and unsigned-XDR lifetime can diverge

- **Severity:** High.
- **Observation:** Reservations default to a 24-hour TTL, while
  `buildUnsigned` gives XDR a seven-day timeout. If an operator signs late,
  after reservation expiry and a second reservation, two signable artefacts
  may exist for one payout. Sequence freshness reduces but does not by
  itself eliminate every operational path, especially across signers or
  rebuilt plans.
- **Proposed reproduction:** Reserve a payout, advance a test clock beyond
  TTL, reserve it again, and compare both plans' XDR validity windows and
  sequence requirements.
- **Proposed fix:** Bind reservation expiry to XDR expiry; use a short,
  explicit signing window; renew reservations only through the final gate;
  invalidate or rebuild XDR when its reservation expires; record the XDR
  hash in the reservation.
- **Acceptance:** At most one currently signable XDR exists per payout
  identity at any time.

### F-06 — Guard state transitions are unauthenticated bearer operations

- **Severity:** Medium.
- **Observation:** Possession of a `reservationId` is sufficient to settle or
  release it through the library/CLI model. `markSettled` records a supplied
  hash without independently proving that the hash settled the reserved
  payout. File-store confidentiality, integrity, fsync, and backup behaviour
  are operator responsibilities.
- **Proposed reproduction:** Reserve a payout, call `markSettled` with an
  unrelated hash, and observe that the record becomes permanently settled;
  separately release another operator's reservation using only its ID.
- **Proposed fix:** Add authenticated operator identity and authorization at
  the service boundary; verify settlement hash, sender, destination, asset,
  amount, memo, and success on Horizon/RPC before permanent settlement;
  append tamper-evident audit events; document file permissions and backup.
- **Acceptance:** A false or unrelated hash cannot settle a reservation, and
  unauthorized release/settle attempts fail closed.

### F-07 — Simulator is not stellar-core equivalence

- **Severity:** Medium.
- **Observation:** The simulator uses JavaScript `Number`, fixed reserve and
  fee assumptions, and a subset of account state. Buying/selling liabilities,
  sponsored reserves, some authorization/clawback states, path-payment
  liquidity, fee surges, and concurrent balance changes can change the real
  result. A missing recipient-trustline account state can also be defaulted
  into an existing zero-balance account in one branch.
- **Proposed reproduction:** Compare predictions with testnet submissions for
  liabilities, sponsored subentries, revocable authorization, clawback,
  large seven-decimal amounts, and fee-surge conditions.
- **Proposed fix:** Use integer stroop arithmetic; model liabilities and
  sponsorship; label every prediction with state timestamp and assumptions;
  treat missing state as UNKNOWN; consider stellar-core/RPC simulation where
  applicable. Rename UI language from proof-like “safe” to “predicted safe
  under this snapshot” unless the final gate also passes.
- **Acceptance:** Differential tests publish disagreements rather than
  hiding them; UNKNOWN never becomes SUCCESS.

### F-08 — CSV and amount parsing are intentionally narrow

- **Severity:** Medium.
- **Observation:** `parseCsv` splits on commas and lines. Quoted commas,
  embedded newlines, duplicate headers, malformed destinations, invalid
  assets, and amounts beyond safe floating-point precision are not handled as
  a general financial-file parser would require.
- **Proposed reproduction:** Reconcile a CSV containing quoted memo text with
  a comma, a duplicate header, an invalid destination, and a large
  seven-decimal amount; inspect row identity and amount keys.
- **Proposed fix:** Use a tested CSV parser, schema validation, Stellar
  address/asset validation, and integer-stroop amount representation. Reject
  ambiguous files instead of guessing.
- **Acceptance:** Malformed input fails with row-level errors and produces no
  recovery recommendation.

### F-09 — Scan completeness and undecodable records need explicit accounting

- **Severity:** Medium.
- **Observation:** `scanRecent` follows Horizon pagination but does not make
  HTTP status, cursor continuity, duplicate pages, rate limits, or
  undecodable-record counts first-class output. Skipped records remain inside
  the scanned denominator without a separate unknown count.
- **Proposed reproduction:** Mock a 429/500 page, a repeated cursor, and one
  malformed envelope/result pair; inspect whether the report distinguishes
  complete, partial, and UNKNOWN coverage.
- **Proposed fix:** Validate responses, bound pages and memory, record ledger
  continuity, count decode failures separately, and mark partial scans as
  UNKNOWN for absence claims.
- **Acceptance:** A partial scan can never support “not present” or
  “safe to re-issue” conclusions.

### F-10 — Production controls are documented, not demonstrated

- **Severity:** Medium for production use; not a defect in the non-custodial
  core claim.
- **Observation:** Authentication, authorization, tenancy, secrets handling,
  rate limiting, observability, alerting, backup/restore, database failover
  policy, incident response, and signer UX are not established by this
  repository baseline.
- **Proposed reproduction:** Attempt a production-readiness review against a
  deployed multi-operator instance; the absence of such an instance is the
  finding.
- **Proposed fix:** Run a named operator pilot, independent review, physical
  multi-host database exercise, restore drill, and signer-workflow usability
  test before production claims.
- **Acceptance:** Evidence names the operator, environment, dates, failures,
  and unresolved disagreements.

## Baseline conclusion

The six engines are implemented as a coherent non-custodial recovery and
reconciliation core. The strongest safety property is refusal to treat
uncertainty as success: uncertain transactions are held, missing
reconciliation rows remain UNKNOWN, unreserved plans fail the final gate,
and product code emits unsigned XDR for human approval. The principal
remaining risks are input binding, unknown-state propagation, completeness
across operation families, stable recovery identity, reservation/XDR
lifetime alignment, and the absence of pilot, independent review, and
production operations evidence.
