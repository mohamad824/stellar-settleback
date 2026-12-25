# Reproduce — Stellar SettleBack

Baseline commit: `fd701c0`. This guide reproduces the recorded evidence; it
does not convert operator-run reproduction into independent validation.
Independent reviewers: **0**. Customer pilots: **0**. Production use:
**not established**. A result that cannot be observed is **UNKNOWN**, not
SUCCESS.

## Prerequisites

- Node.js `>=22.13.0` (required by `package.json`; `node:sqlite` is used by
  the SQLite guard store).
- npm with access to the package registry for `npm ci`.
- Network access to Horizon mainnet only for live read-only diagnosis/scan
  steps.
- A real PostgreSQL server only for the optional integration tier.
- No Stellar secret key is required for the product, tests, pilot kit, or
  mainnet read-only diagnosis. Do not supply one.

## 1. Clean checkout and test baseline

```bash
git clone https://github.com/mohamad824/stellar-settleback.git
cd stellar-settleback
git checkout fd701c0
npm ci
npm test
```

Expected recorded baseline:

```text
97 tests
96 pass
1 skipped
```

The skipped test is the real-PostgreSQL integration test when
`SETTLEBACK_PG_URL` is unset. A different count is a finding to report with
the commit, Node version, operating system, and full test output; do not
round it into a pass.

## 2. One-command offline evidence tier

```bash
npm run reproduce
```

This is the repository's offline reproduction entry point. Per
`docs/VALIDATION.md`, it covers the test suite, the synthetic
1,000-scenario / 1,450-check benchmark, the pilot kit against the recorded
real mainnet batch, and an evidence-inventory check. Inventory presence is
not the same as re-running every live or privileged simulation.

Record:

- exit status;
- test count and skipped count;
- benchmark scenario/check counts and any disagreements;
- pilot receipt path and final-gate verdict;
- evidence files reported missing, if any.

If the final gate says DRAFT / DO NOT SIGN, that is the result. Do not edit
the receipt to make it look signable.

## 3. Real mainnet case, read-only

The recorded case is transaction
`890a4c02557fc5dc57f16b18f132ae49d297154792a793d76ced785f1814efae`:
100 payments, 97 healthy operations, 3 `op_no_destination`, atomic rollback,
nobody paid. Generated report:
[`evidence/case-batch100-report.md`](evidence/case-batch100-report.md).

```bash
node bin/settleback.mjs diagnose 890a4c02557fc5dc57f16b18f132ae49d297154792a793d76ced785f1814efae
node bin/settleback.mjs plan 890a4c02557fc5dc57f16b18f132ae49d297154792a793d76ced785f1814efae
node bin/settleback.mjs simulate 890a4c02557fc5dc57f16b18f132ae49d297154792a793d76ced785f1814efae
```

Checks:

1. Diagnosis identifies the atomic rollback and the three failed operations.
2. Every emitted recovery XDR is unsigned. Decode it and confirm
   `signatures.length === 0` before any human-approval discussion.
3. Healthy-but-rolled-back payments are not described as paid.
4. A stale sequence, missing reservation, blocked step, or unsafe simulation
   produces DO NOT SIGN / UNKNOWN, never SUCCESS.
5. No command asks for, reads, or submits a secret key.

Live Horizon state can change account sequences and balances after the
recorded evidence date. A changed sequence or simulation result is not
automatically a contradiction; record the timestamp and current state.

## 4. Pilot kit without becoming a claimed pilot

```bash
npm run pilot
```

Optional operator-owned inputs:

```bash
node scripts/pilot-kit.mjs --hash <failed-transaction-hash>
node scripts/pilot-kit.mjs --csv <batch.csv> --account <G...>
```

The output receipt is evidence that the mechanism ran. It is not traction,
not a customer pilot, and not independent validation unless a real operator
uses it on their own batch and publishes the outcome, including
disagreements. XDR labelled DRAFT must not be signed.

## 5. PostgreSQL integration tier

Use a disposable database. Do not point this at production data.

```bash
export SETTLEBACK_PG_URL='postgres://user:password@host:5432/disposable_db'
npm run test:postgres
npm test
```

Expected effect: the previously skipped PostgreSQL integration test runs
instead of being skipped. Record the PostgreSQL version, whether concurrent
pools were on one machine or separate hosts, and the exact race outcome.
One-machine pools are simulated hosts, not physical multi-host proof.

Unset the variable afterwards:

```bash
unset SETTLEBACK_PG_URL
```

## 6. Full reproduction tier

```bash
npm run reproduce -- --full
```

Per `docs/VALIDATION.md`, the full tier additionally exercises real
PostgreSQL, the multi-server simulation, and the testnet proof. It needs
`SETTLEBACK_PG_URL` and network access to friendbot/Horizon testnet.

Important boundary: `bench/testnet-proof.mjs` is outside the product. It
creates ephemeral testnet keypairs, signs SettleBack's unsigned XDR outside
SettleBack, and submits to testnet only. Never adapt it to mainnet or reuse
a real account secret for reproduction.

Existing recorded proof:
[`evidence/testnet-proof-2026-12-23.md`](evidence/testnet-proof-2026-12-23.md).
A fresh run creates new ephemeral accounts and therefore new hashes; compare
the flow and invariants, not the old hash values.

## 7. Evidence checks that are inventory-only offline

The offline tier inventories, but does not fully re-run, every evidence
artefact. In particular:

- external-mainnet benchmark: live Horizon work, recorded in
  `evidence/external-mainnet-benchmark-2026-12-23.md`;
- two-host network-namespace simulation: privileged/root networking on one
  CI runner, recorded in `evidence/two-host-simulation-2026-12-23.md`;
- clean-clone reproduction: operator-run, recorded in
  `evidence/clean-clone-reproduce-2026-12-23.md`;
- daily scan: operator-run mechanism; one successful manual workflow run is
  recorded in the baseline documents, which does not prove multi-day
  scheduled consistency.

Report these as **recorded**, **simulated**, or **UNKNOWN** as appropriate.
Do not describe inventory presence as fresh execution.

## 8. Minimum reviewer report

A useful independent report contains:

```text
Commit:
Node / npm / OS:
Command:
Expected:
Observed:
Exit status:
Network/database environment:
Disagreements with CLAIMS.md:
UNKNOWNs that could not be resolved:
```

Publish disagreements exactly. A clean reproduction by the project operator
remains operator-run; independent validation begins only when an independent
reviewer runs and reports it.
