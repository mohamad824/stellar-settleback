# Security — Stellar SettleBack

Baseline commit: `fd701c0`. SettleBack is a non-custodial recovery and
reconciliation layer. It is designed to diagnose Stellar payout failures,
plan recovery, guard against duplicates, simulate before signing, and emit
**unsigned XDR for named human approval**. It is not a wallet, signer,
custodian, disbursement sender, or production payment service.

Independent security review: **0**. Customer pilot: **0**. Production
deployment: **not established**. Unknown state is **UNKNOWN**, never
SUCCESS.

## Security boundary

Product code in `src/`, `bin/`, and `scripts/` is read-only against Horizon
mainnet. The recorded claim in `CLAIMS.md` is that product code contains no
signing, secret-key construction, or transaction submission path. Recovery
artefacts are unsigned XDR; a human signer must review the signer, sequence,
operations, destination, asset, amount, memo, fee, network passphrase, and
validity window in their own wallet before signing.

The one signing exception in the repository is
`bench/testnet-proof.mjs`, outside the product. It creates ephemeral testnet
keypairs, signs unsigned XDR outside SettleBack, and submits to testnet
only. It must never be pointed at mainnet or given a real secret.

## Assets and safety properties

| Asset / property | Required protection |
|---|---|
| Operator funds | No custody, no secret keys, no automatic submission; unsigned XDR plus human approval |
| Payout identity | Sender + stable idempotency key for hard duplicate protection; similarity alone only warns |
| Reservation integrity | Unique reservation ID, conditional settle/release, settled records never released |
| Sequence freshness | Re-validate signer sequences immediately before signing; stale XDR is DO NOT SIGN |
| Uncertainty handling | Uncertain transaction, missing reconciliation row, unknown account state, and partial scan remain UNKNOWN |
| Evidence integrity | Raw result codes, hashes, ledgers, timestamps, and disagreements preserved rather than overwritten |

## Threat model

### Double payment after timeout or uncertain submission

A transaction that is absent from Horizon may still land. The Failure
Detector therefore returns `uncertain_held` with `safeToRetry: false` until
expiry or on-chain proof. A fee-bump of the identical inner transaction is
treated separately from a fresh re-issue because the inner transaction can
land at most once.

Residual risk: expiry currently depends on caller-supplied timebounds being
bound to the real envelope. Operators must verify hash, envelope, and
`maxTime` together and allow a safety margin. See F-01 in
[`AUDIT-BASELINE.md`](AUDIT-BASELINE.md).

### Duplicate recovery by two operators

Two operators can both diagnose the same failed batch. The intended control
is `reservePlan` → `verifyBeforeSigning` with the exact reservation IDs →
human signing → `markSettled(reservationId, hash)`. An unreserved plan must
fail the final gate. A shared transactional store uses uniqueness on sender
+ idempotency key to arbitrate concurrent reservations.

Residual risks: without stable idempotency keys, similarity is only a
warning; reservation TTL and XDR validity must be aligned; separate physical
host and production database behaviour remain unproven.

### Stale or substituted XDR

Unsigned XDR is still a payment instruction once signed. Risks include stale
sequence, changed destination/amount, wrong network passphrase, excessive
fee, long validity window, and substitution between plan generation and
wallet approval.

Controls: named signer per step, sequence re-validation, simulation against
current state, reservation binding, blocked-step failure, and human review
in the wallet. Operators should compare the wallet's decoded operations
with the plan receipt and record the signed XDR hash. A SEP-7 or wallet
deep-link integration is not established by this baseline and would need
origin authentication and display-integrity review.

### False settlement or reservation tampering

A reservation ID is a bearer capability in the current library/CLI model.
`markSettled` records a supplied hash; the baseline does not establish
authenticated operator identity or independent on-chain verification before
permanent settlement. Guard files and databases therefore need filesystem /
database access control, backups, and audit logging. A false settled record
can block legitimate recovery; an unauthorized release can reopen duplicate
risk.

### Horizon or network manipulation

SettleBack depends on Horizon for transaction, account, sequence, balance,
trustline, and issuer-flag state. A stale, partial, malicious, or unavailable
endpoint can produce wrong diagnosis or simulation. Timeout and HTTP failure
must not be treated as account non-existence. High-value recovery should
corroborate critical state through a second Horizon/RPC source and record
ledger numbers and fetch timestamps.

### Malformed batch and memo data

CSV input is financial instruction data. Quoted fields, duplicate headers,
invalid addresses/assets, memo-type confusion, and floating-point amount
representation can misidentify a payout. The current parser is narrow; see
F-08 in `AUDIT-BASELINE.md`. Operators should validate batch schema before
reconciliation and never re-issue `missing` rows until the scan window is
proven complete.

### Privacy and operational metadata

Batch CSVs, memos, reservation records, and receipts can reveal recipients,
amounts, payroll timing, and operator identities. Treat guard state and
pilot receipts as sensitive financial records: restrict access, encrypt at
rest where appropriate, retain only as needed, and redact before sharing.
Public Stellar ledger data is public, but the mapping from ledger payments
to people or business purpose may not be.

## Safe operating procedure

1. Diagnose from the transaction hash and preserve the raw record.
2. Classify outcome. If uncertain, hold; do not fresh-re-issue.
3. Reconcile expected versus ledger state. Treat `missing` as UNKNOWN.
4. Generate the recovery plan and check operation completeness.
5. Reserve every payout under a stable sender + idempotency key.
6. Re-fetch sequences and account states immediately before approval.
7. Run `verifyBeforeSigning` with the exact reservation IDs.
8. Human signer reviews decoded unsigned XDR in their own wallet.
9. Sign and submit outside SettleBack only if the gate passes.
10. Verify final ledger state, then `markSettled(reservationId, hash)`.
11. If the gate fails, release only the reservations made by that attempt
    and rebuild; never sign DRAFT XDR.

## Explicit non-goals and unproven controls

This baseline does not establish:

- authentication, authorization, tenancy, or role-based approval;
- hosted-service hardening, rate limiting, WAF, or abuse controls;
- key management, multisig policy, hardware-wallet integration, or SEP-7
  wallet handoff;
- production database failover, synchronous replication, backup/restore, or
  disaster recovery;
- monitoring, alerting, incident response, SLA, or support process;
- regulatory, sanctions, tax, payroll, or consumer-protection compliance;
- independent penetration testing or formal verification.

## Reporting a security issue

Do not include secret keys, seed phrases, private batch files, or unredacted
recipient data in a report. Include the commit, component, reproduction
steps with testnet or synthetic data where possible, expected versus
observed behaviour, and whether the issue can cause double payment, false
settlement, stale-XDR signing, or UNKNOWN being presented as SUCCESS.
Until a dedicated private reporting channel is published by the maintainer,
treat public issues as public disclosure and redact accordingly.
