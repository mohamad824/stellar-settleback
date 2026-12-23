# External-data benchmark — 2026-12-23

> external-data benchmark — real mainnet transactions not created by the owner; NOT external-reviewer validation, NOT a customer pilot. Independent reproduction and a customer pilot still
> do not exist. Results published as-is, including failures.

- Real mainnet transactions fetched live from Horizon: **5000**
  (1919 failed, 3081 succeeded),
  ledgers 66146007–66146021. These
  transactions were not created by the project owner.
- `diagnoseTx` on every record: 5000 ok, 0 crashes.
- Per-operation agreement, **failed transactions only** (successful
  transactions' operations are not compared): 2598/2598
  agree (1), 0 classified
  `unknown` {}. Ground truth is a bench-side
  SDK decode of `result_xdr` raw codes mapped through the product's own
  `classify()` naming table — this verifies decoding/alignment plumbing,
  not the class naming independently (Horizon list records carry no
  result_codes).
- Composition of the 2598 compared operations: payout-relevant
  93, trading-offer 806, other 1699.
  Only the payout-relevant minority is the product's target population;
  the agreement rate over the rest is plumbing evidence, not payout
  evidence.
- Adversarial mutations of real envelopes (truncated, garbage result,
  byte-flipped): 600 total — 0 returned a structured
  diagnosis, 600 threw (counted as threw, not "handled"; a caller
  must handle the throw), 0 dangerous verdicts
  (settled / safe-to-retry). The safety claim is the zero, nothing more.
- Checks by category: echo 15000/15000
  (low-information per-transaction echoes: successful flag, op count,
  verdict — do not quote these as substantive), op-agreement
  2598/2598, safety
  4/4. Raw total
  17602/17602 mixes all three and should not be quoted
  without this composition.

No check failures in this run.

Reproduce: `node bench/external-mainnet.mjs 25` (live Horizon; numbers
move with the window). The 1,000-scenario synthetic benchmark remains
synthetic; this benchmark's data is external, its runner is not.
