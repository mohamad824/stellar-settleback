# Demo Script — Stellar SettleBack

Baseline commit: `fd701c0`. Target length: 5–7 minutes, with a 60-second
cut marked below. The demo shows an end-to-end non-custodial flow:
diagnose a real failed mainnet batch, plan recovery as **unsigned XDR**,
reserve payouts, run the final gate, require **human approval**, and cite
existing testnet evidence where signing/submission happened outside
SettleBack. Do not sign or submit anything on mainnet during the demo.

Pilot count: **0**. Independent reviewer count: **0**. Production use:
**not established**. UNKNOWN must be spoken as UNKNOWN, never SUCCESS.

## Before recording

- Open the live demo: https://mohamad824.github.io/stellar-settleback/
- Open the evidence page:
  https://mohamad824.github.io/stellar-settleback/evidence.html
- Have a terminal ready in a clean checkout with dependencies installed.
- Prepare the real case hash:
  `890a4c02557fc5dc57f16b18f132ae49d297154792a793d76ced785f1814efae`
- Prepare `evidence/testnet-proof-2026-12-23.md` for the closing proof.
- Do not display secret keys, private CSVs, guard state with real recipient
  data, or a wallet seed phrase. No secret is needed.

## 0:00–0:35 — Problem and boundary

Say:

> “SettleBack is the recovery and reconciliation layer beside a Stellar
> payout sender. It is not SDP and it is not a wallet. It never holds keys
> and never submits. It diagnoses what happened, plans recovery, guards
> against duplicates, simulates before signing, and emits unsigned XDR for a
> named human signer.”

Show the six engines briefly: Detector, Root Cause, Planner, Duplicate
Guard, Reconciler, Simulator.

## 0:35–1:35 — Real failed mainnet batch

Run or show in the browser demo:

```bash
node bin/settleback.mjs diagnose 890a4c02557fc5dc57f16b18f132ae49d297154792a793d76ced785f1814efae
```

Point to:

- 100 payment operations;
- 97 healthy operations;
- 3 `op_no_destination` failures;
- atomic rollback;
- the key sentence: **nobody was paid**, including recipients of healthy
  operations.

Say:

> “A raw explorer can show the failed transaction. The operator question is
> which recipients still need recovery and which operations caused the
> rollback. SettleBack answers per operation from envelope and result XDR.”

## 1:35–2:35 — Recovery plan as unsigned XDR

Run:

```bash
node bin/settleback.mjs plan 890a4c02557fc5dc57f16b18f132ae49d297154792a793d76ced785f1814efae
```

Point to each step's:

- action;
- named signer and signer role;
- reason;
- sequence used;
- unsigned XDR or explicit blocked/operator-action state;
- human-approval requirement.

Say:

> “This is not a retry button. Missing destinations are parked as claimable
> balances, prerequisites are assigned to the only account that can sign
> them, and rolled-back payments are re-issued in chunks. Every XDR here is
> unsigned. SettleBack cannot move funds.”

If a step is blocked or the plan is labelled DRAFT, say so plainly and show
the reason. Do not hide a stale sequence or missing state.

## 2:35–3:35 — Duplicate Guard and final gate

Show the pilot/reproduce receipt or the demo final-gate panel. Explain the
required order:

```text
reservePlan
  -> verifyBeforeSigning with exact reservationIds
  -> human reviews decoded XDR in their own wallet
  -> human signs/submits outside SettleBack
  -> verify ledger state
  -> markSettled(reservationId, hash)
```

Say:

> “Two operators can both diagnose the same batch. Only the operator holding
> every reservation can pass the final gate. An unreserved plan, stale
> sequence, blocked step, or unsafe simulation is DO NOT SIGN. Without a
> stable idempotency key, similarity only warns; it does not pretend to
> prove duplication.”

Show one refusal state if available: second operator not reserved, stale
sequence, or DRAFT receipt. A refusal is a successful safety demonstration,
not a failed demo.

## 3:35–4:35 — Reconciliation and UNKNOWN

Show batch reconciliation with the published sample or a labelled synthetic
batch. Point to settled, duplicate, stranded claimable, failed, missing,
and memo-mismatch states.

Say:

> “Matching is one-to-one: one ledger payment cannot settle two expected
> rows. A missing row is UNKNOWN. It may be unpaid or outside the scan
> window, so SettleBack groups it for widen-scan and verification first. It
> never converts missing evidence into SUCCESS or automatic re-issue.”

If synthetic data is on screen, say “synthetic” out loud.

## 4:35–5:35 — Existing testnet end-to-end evidence

Open `evidence/testnet-proof-2026-12-23.md`. Read the scenario and hashes
from the file rather than inventing fresh ones:

- two `op_no_destination` payments, 5 + 7 XLM, aggregated into one 12 XLM
  claimable park;
- one 3 XLM re-issue;
- `verifyBeforeSigning: ok` in the recorded run;
- claimable park tx
  `c5696a76c6b6a108909c85991a2c9cb2e5c64a0c8e5580d810d907893cc4ddc1`,
  ledger `6396203`;
- re-issue tx
  `6ae3b39ff45afc25783c7e4f1ee25db837395c8c272841971e13dd13badebb1c`,
  ledger `6396204`.

Say:

> “This is existing operator-run testnet evidence. Ephemeral accounts were
> used. SettleBack built unsigned XDR; signing and submission happened
> outside the product. That proves the non-custodial technical flow on
> testnet. It is not a customer pilot, not a third-party audit, and not
> mainnet production use.”

Optional fresh reproduction, only if time and network allow:

```bash
node bench/testnet-proof.mjs
```

Warn before running it: new ephemeral accounts and new hashes will be
created; testnet only; never use a real secret.

## 5:35–6:15 — Honest close

Say:

> “Baseline is 97 tests: 96 pass and 1 PostgreSQL integration skipped without
> a database URL. Pilot users are zero. Independent reviewers are zero.
> Production deployment is not established. The next proof that matters is
> an operator running this on their own failed batch and publishing where it
> disagrees.”

End on the evidence page or `CLAIMS.md`, not on a marketing claim.

## 60-second cut

1. “SettleBack sits beside SDP and wallets; no custody, unsigned XDR only.”
2. Show batch-100: 97 healthy, 3 `op_no_destination`, atomic rollback,
   nobody paid.
3. Show plan steps with named signers and unsigned XDR.
4. Show final gate: reserve → verify → human approval; unreserved or stale
   means DO NOT SIGN.
5. Show reconciliation `missing = UNKNOWN`, never automatic re-issue.
6. Cite testnet proof file and close with pilot 0, reviewer 0, production
   not established.

## Failure fallbacks

- **Horizon unavailable:** show recorded `evidence/case-batch100-report.md`
  and label live state UNKNOWN.
- **Sequence moved:** keep the DRAFT/DO NOT SIGN result on screen; explain
  rebuild-before-signing.
- **Demo page unavailable:** use CLI diagnose/plan/simulate and the evidence
  files.
- **Testnet unavailable:** cite the existing proof file; do not claim a fresh
  submission.
- **Any unexpected SUCCESS label for unknown state:** stop, record it as a
  bug, and do not present the run as validation.
