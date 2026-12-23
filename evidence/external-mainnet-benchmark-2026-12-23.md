# External-data benchmark — 2026-12-23

> external-data benchmark — real mainnet transactions not created by the owner; NOT external-reviewer validation, NOT a customer pilot. Independent reproduction and a customer pilot still
> do not exist. Results published as-is, including failures.

- Real mainnet transactions fetched live from Horizon: **5000**
  (1290 failed, 3710 succeeded),
  ledgers 66145790–66145806. These
  transactions were not created by the project owner.
- `diagnoseTx` on every record: 5000 ok, 0 crashes.
- Per-operation class vs bench-side independent SDK decode of `result_xdr` raw codes (Horizon list records carry no result_codes):
  2737/2737 agree (1),
  0 classified `unknown` {}.
- Payout-relevant ops (filtered definition): 140;
  trading-offer ops excluded: 1032.
- Adversarial mutations of real envelopes (truncated, garbage result,
  byte-flipped): 600/600 handled without process crash.
- Safety checks: **15003/15003 pass**.

No check failures in this run.

Reproduce: `node bench/external-mainnet.mjs 25` (live Horizon; numbers
move with the window). The 1,000-scenario synthetic benchmark remains
synthetic; this benchmark's data is external, its runner is not.
