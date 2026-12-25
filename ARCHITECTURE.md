# Architecture — Stellar SettleBack

Baseline commit: `fd701c0`. SettleBack is an independent, non-custodial
recovery and reconciliation layer beside Stellar payout senders. It does not
replace the Stellar Disbursement Platform (SDP), a wallet, Horizon, or an
operator's signer. Pilot count: **0**. Independent reviewer count: **0**.
Production deployment: **not established**. UNKNOWN is a first-class state
and is never converted into SUCCESS.

## System context

```text
SDP / wallet / x402 facilitator / in-house payout code
                    |
                    | submits signed payments
                    v
              Stellar ledger
                    ^
                    | read-only transaction/account state
                 Horizon
                    |
                    v
+---------------------------------------------------------------+
| SettleBack                                                    |
| Detector -> Root Cause -> Planner -> Guard -> Simulator       |
|                    \-> Reconciler / Batch analysis             |
| Output: diagnosis, receipt, unsigned XDR, final-gate verdict  |
+---------------------------------------------------------------+
                    |
                    | unsigned XDR + receipt
                    v
        Named human signer in their own wallet
                    |
                    | signs/submits outside SettleBack
                    v
              Stellar ledger
                    |
                    +-> final verification + markSettled
```

The trust boundary is the unsigned XDR handoff. SettleBack can recommend and
prepare; only the named signer can authorize value movement.

## Entry points

| Entry point | Role |
|---|---|
| `src/index.mjs` | Browser-safe core exports for the six engines, flow, batch analysis, and Horizon reads |
| `bin/settleback.mjs` | CLI for diagnose, detect, plan, simulate, report, reconcile, batch, claimable, guard, scan, and pilot workflows |
| `index.html` / demo | Browser demo using the same core against live Horizon; synthetic data must remain labelled |
| `scripts/pilot-kit.mjs` | Self-serve operator mechanism producing a receipt; operator-run use is not traction |
| `scripts/reproduce.mjs` | Evidence reproduction tiers |
| `scripts/daily-scan.mjs` | Operator-run mainnet failure scan mechanism |
| `bench/testnet-proof.mjs` | Non-product testnet proof; ephemeral signer outside SettleBack |

## Six engines

### 1. Failure Detector

`src/engines/detector.mjs` classifies a submitted transaction as `settled`,
`failed_on_chain`, `uncertain_held`, or `expired_never_landed`. Uncertain is
never safe-to-retry. It also groups identical failed attempts into retry
storms. Architectural gap: expiry proof must be bound to the original
envelope and corroborated before production reliance.

### 2. Root Cause Engine

`src/engines/root-cause.mjs` decodes envelope and result XDR, including
fee-bump inner results, preserves raw codes, classifies each operation, and
adds findings such as atomic batch rollback and memo mismatch. Unknown
result codes remain `unknown` with raw evidence preserved.

### 3. Recovery Planner

`src/engines/planner.mjs` emits ordered steps per signer: recipient
trustline prerequisite, claimable parking for missing destinations,
operator top-up where funding is the blocker, and chunked re-issue up to
Stellar's 100-operation transaction limit. XDR is unsigned, sequences are
allocated from one increment source per signer, and
`verifyBeforeSigning` binds sequence freshness, simulation, guard verdict,
blocked steps, and reservation IDs into the final gate.

### 4. Duplicate Guard

`src/engines/guard.mjs` defines hard identity as sender + stable
idempotency key. Attribute similarity without a key produces a warning for
recorded operator confirmation, not a hard block. Reservations have unique
IDs, TTL leases, and permanent settled records. Store implementations:

- memory store for process-local use;
- JSON file store with lockfile for single-host use;
- SQLite WAL reference store in `src/stores/sqlite-store.mjs`;
- PostgreSQL store in `src/stores/postgres-store.mjs` for shared-database
  designs.

Multi-process and network-namespace simulations are recorded evidence, but
separate physical hosts and production database operations remain unproven.

### 5. Payout Reconciler

`src/engines/reconciler.mjs` matches expected rows to ledger payments,
claimable balances, and failed attempts one-to-one. States include settled,
duplicate, stranded claimable, failed, missing, and settled memo mismatch.
Sender participates in identity when both sides carry it; exact-memo matches
run before memo-mismatch matches so row order cannot steal a payment.
`src/batch.mjs` groups recovery actions and holds missing/unknown and
intra-batch duplicate rows out of re-issue.

### 6. Recovery Simulator

`src/engines/simulator.mjs` predicts step and row outcomes against an
account-state snapshot: accumulated sender balance, fees, minimum reserve,
trustline existence/limit, and authorization. Atomic chunks roll back spend
inside the simulation when any payment would fail. It is a predictor under
snapshot assumptions, not stellar-core equivalence.

## Flow state machine

`src/flow.mjs` implements the operator flow:

```text
payment submitted
  -> monitor
  -> settled? verify ledger result
  -> failed? root-cause analysis
  -> timeout/unknown? investigate hash
       -> included? verify
       -> uncertain? hold or fee-bump identical inner tx
       -> expired? plan fresh re-issue through Duplicate Guard
  -> recovery plan
  -> guard + simulator + sequence/reservation final gate
  -> prepare unsigned XDR or escalate
  -> verify final ledger state
  -> reconciliation receipt
```

Fee-bump pricing implements the recorded replace-by-fee rule: bid per
operation at least 10× the queued bid, with the fee-bump wrapper counting as
an additional operation.

## Data model

Key records are intentionally explicit:

- **Diagnosis:** hash, ledger, source, memo, transaction result code,
  per-operation raw/class/explanation, healthy/failed counts, findings.
- **Plan:** hash, memo, network passphrase, custody statement, ordered steps
  with signer, role, reason, payments, sequence used, unsigned XDR or
  blocked reason, and human-approval flag.
- **Reservation:** reservation ID, sender, idempotency key, fingerprint,
  payout, reserved-by/at, expiry, confirmation metadata, status, settlement
  hash.
- **Reconciliation row:** expected payout plus status, matched hash or
  claimable ID, detail, and UNKNOWN marker for missing rows.
- **Simulation result:** per-step/per-payment predicted code, detail, and
  aggregate `safeToSign` under the supplied snapshot.

## Deployment shapes

### Implemented / demonstrable

- Local CLI against Horizon mainnet, read-only.
- Browser demo using the same core.
- Library embedding through `src/index.mjs`.
- Single-host file guard, SQLite reference guard, PostgreSQL guard code.
- Self-serve pilot and reproduction scripts.

### Simulated

- Eight-process guard races and crash rollback.
- One-VM multi-server partition/failover simulation.
- Two-host network-namespace simulation on one CI runner.
- Synthetic 1,000-scenario benchmark.
- Ephemeral-account testnet recovery proof.

### Documented only / not established

- Hosted multi-tenant service.
- Authenticated operator console and role-based approvals.
- Wallet/SEP-7 production handoff.
- Physical multi-host deployment with production PostgreSQL operations.
- Monitoring, alerting, backup/restore, disaster recovery, and SLA.
- Customer pilot and independent validation.

## Architectural invariants

1. Product code never holds keys, signs, or submits.
2. Uncertain and missing states remain UNKNOWN.
3. A plan without bound reservations does not pass the final gate.
4. Settled guard records are never released.
5. Similarity without an idempotency key warns; it does not prove identity.
6. One ledger payment settles at most one expected row.
7. Blocked steps without XDR fail the gate, except pure operator top-up.
8. Evidence labels distinguish real mainnet data, synthetic scenarios,
   simulations, testnet proof, and operator-run reproduction.

Known violations or gaps against the desired production form of these
invariants are tracked in [`AUDIT-BASELINE.md`](AUDIT-BASELINE.md).
