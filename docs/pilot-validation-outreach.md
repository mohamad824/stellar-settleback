# Pilot + independent-validation outreach package (DRAFT — do not send)

Status 23 Dec 2026: **no customer pilot, no independent validation yet.**
These drafts are prepared so each channel can be sent immediately after
the owner's explicit approval *per channel*. Nothing here has been sent
or posted. Honest framing is mandatory in every version: pilot zero, no independent reviewer, traction 0 stars/0 forks, multi-host evidence is simulation on one VM/CI runner (not physical production hosts), daily scan has one manual workflow_dispatch run (no scheduled run yet), clean-clone reproduction is operator-run, external-data benchmark is not external-reviewer validation, testnet proof is operator-run, 1,000-scenario benchmark is synthetic.

## Who we want (in order)

1. A payout/disbursement operator on Stellar (SDP user, remittance,
   payroll, aid disbursement) willing to run SettleBack read-only against
   a past failed batch and report whether the diagnosis + recovery plan
   match what actually happened.
2. An independent Stellar developer willing to reproduce the claims from
   the repo (validation checklist below) and publish disagreements.
3. An x402/MPP facilitator or agent-payment builder whose payments hang
   or fail uncertainly.

## Draft A — Stellar Discord / developer community post

> Stellar SettleBack — payment recovery & reconciliation layer that sits
> beside SDP/wallets/x402 facilitators (not a replacement for SDP). When a
> payout batch partially fails, it diagnoses per operation, builds an
> unsigned recovery plan per signer, guards against paying anyone twice
> (sender + idempotency key reservations in a shared transactional DB),
> and reconciles expected-vs-ledger. No custody, no keys.
>
> Honest status: no pilot users yet, testnet proof is operator-run, the
> 1,000-scenario benchmark is synthetic. Looking for one operator willing
> to point it read-only at a real past failed batch (tx hash or CSV) and
> tell us where the diagnosis is wrong. 60-second demo:
> https://mohamad824.github.io/stellar-settleback/ · Repo:
> https://github.com/mohamad824/stellar-settleback

## Draft B — direct message to a payout operator

> Hi — I built SettleBack for the 2 a.m. case: a Stellar payout batch
> partially fails and you must recover it without paying anyone twice.
> It diagnoses per-op root cause, produces an unsigned recovery XDR plan
> a human signs in their own wallet, and reconciles the batch against the
> ledger. It never holds keys or funds.
>
> Ask: 30 minutes, read-only, on one real failed batch of yours (a tx
> hash is enough). You keep all data; I only want to know where the
> diagnosis disagrees with reality. No pilot exists yet — you'd be the
> first, and I'll say so publicly only with your permission.

## Draft C — X post (owner posts personally)

> 100 payouts, 3 dead destinations, atomic rollback: nobody was paid.
> Stellar SettleBack diagnoses failed/hung Stellar payouts, builds the
> unsigned recovery plan, and refuses to let you pay anyone twice.
> Demo (no install): https://mohamad824.github.io/stellar-settleback/
> No pilot yet — operators, break it read-only on a real failed batch.

## Independent-validation checklist (send with any draft)

A reviewer with only the repo should be able to verify, in order:

1. `npm ci && npm test` — 97-test suite: 96 pass + 1 PostgreSQL integration skipped without SETTLEBACK_PG_URL (runs in CI), Node ≥22.13.0.
2. Demo60 one-click: real 100-payment mainnet batch → diagnosis →
   unsigned plan → reservePlan binds all payouts → verifyBeforeSigning
   refuses unreserved, then passes → receipt.
3. Duplicate Guard: same sender+key across batches blocked; recurring
   salary with a new key passes; no key = warning, not hard block.
4. `SETTLEBACK_PG_URL=… npm run test:postgres` against a real
   PostgreSQL; `node scripts/multiserver-simulation.mjs` for the
   partition/latency simulation (evidence + honest scope in
   `evidence/multiserver-simulation-2026-12-23.md`).
5. Testnet proof hashes in `evidence/testnet-proof-2026-12-23.md`
   resolve on Horizon testnet; XDRs carry zero signatures until the
   external signer signs.
6. CLAIMS.md: every claim maps to evidence; limits (pilot zero, no
   independent validation, synthetic benchmark, async-replication
   window) are stated, not hidden.

## Rules

- Send only after owner approval naming the channel; one approval = one
  channel = one send.
- Never claim a pilot, user, or validation that does not exist; label
  operator-run evidence as operator-run.
- Any reply/feedback is recorded verbatim before any claim changes.
