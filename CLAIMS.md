# Claims → evidence (23 Dec 2026)

Every claim below maps to code, a test, or a reproducible artifact in this repo.
Anything not listed here is not claimed.

| Claim | Evidence |
|---|---|
| Diagnoses real failed mainnet payments per-operation from result XDR (incl. fee-bump inner) | `src/engines/root-cause.mjs diagnoseTx`; fixtures `test/fixtures/mainnet-cases.json` (3 real txs); `node bin/settleback.mjs diagnose 890a4c02…` |
| 100-op batch case: 97 healthy + 3 op_no_destination, atomic rollback, nobody paid | tx `890a4c02557fc5dc57f16b18f132ae49d297154792a793d76ced785f1814efae`, ledger 66142288; `evidence/case-batch100-report.md`; test "root cause: 100-op batch" |
| Recovery plans are unsigned XDR per signer, human approval, consecutive sequences | `recoveryPlan`; tests assert `signatures.length === 0` on every step XDR |
| Failure Detector distinguishes settled / failed / uncertain_held / expired; uncertain is never safe-to-retry | `src/engines/detector.mjs classifyTxStatus`; tests; live `detect` on unknown hash |
| Duplicate Guard: hard block only on sender + stable idempotency key (cross-batch/retry/restart; recurring salary new key passes; other sender same key passes); no key = similarity warning + operator confirmation, not hard block; atomic cross-process reservation (single-host file, stale-lock recovery from crashed owners, live lock never stolen; multi-host needs transactional unique constraint); unique reservationId per reservation, settle/release by ID only — fingerprint lookup refused; intra-plan duplicates flagged; settled never releasable | `src/engines/guard.mjs`; P0/P1 regressions incl. 4-process race, recurring salary, intra-plan, reservation-ID identity among identical payouts, stale-lock crash recovery |
| Reconciler classifies settled/duplicate/stranded/failed/missing/memo-mismatch per row, **one-to-one matching** (one ledger payment settles at most one row) | `src/engines/reconciler.mjs`; six-status test + P0 identical-rows regression |
| Planner sequences consecutive beyond 100 payments (single increment source) | `src/engines/planner.mjs`; P0 regression: 250 payments → seq 5000/5001/5002 in steps and XDR |
| Simulator checks sender balance (accumulated), fees, reserve (incl. claimable + trustline subentries accumulating across steps), authorization; unknown sender never success, incl. claimable steps | `src/engines/simulator.mjs`; P1 regressions (insufficient, unauthorized, claimable-unknown, two-trustline reserve) |
| Fee-bump replace-by-fee: bid/op ≥10× queued, +1 op, calculation shown to operator | `src/flow.mjs feeBumpQuote`; P1 regression (1 op@100→2,000; 3 ops@300→4,000 stroops) |
| Demo runs the same core engines in-browser; real sample CSV + operator upload; live diagnosis + unsigned XDR; synthetic labeled | `index.html` imports `src/index.mjs`; headless-Chromium verification 23 Dec (guard block, XDR steps, digest matches Node); live Horizon via CLI |
| Simulator predicts plan outcome vs current state before signing | `simulatePlan`; tests (trustline reserve, batch); live `simulate 890a4c02…` → safeToSign true |
| Mass mode: 5,000-row batch analyzed in 78.2 ms | CLI run 23 Dec 2026 (`batch` command); test asserts 5,000 rows < 5 s |
| Fresh scan: 12,000 mainnet tx / ~3 min, 4,686 failed (39.05%), payout classes itemized | `evidence/scan-2026-12-23.json` + `evidence/README.md` (bot-slippage scope stated honestly) |
| Retry storm case: same 40 XLM op_underfunded payment 31× in ~3 min | source `GC735RCO…`, e.g. tx `a198a353…`; `evidence/README.md` |
| Flowchart implemented as state machine, all branches tested | `src/flow.mjs runFlow`; 4 flow tests (failed, uncertain+fee-bump, uncertain→escalate, success) |
| 41 automated tests pass; CI on every push | `npm test`; `.github/workflows/ci.yml` |
| No custody, no keys, no submission anywhere in code | grep: no `sign(`, no secret keys, Horizon GET only |
| No external pilot / no traction | stated once in README + demo; evidence is mainnet pain data, not users |
| Not an SDP replacement; independent layer beside SDP/wallets/x402 | README positioning + differentiation table |
| Claimable parking aggregates amounts per destination+asset (5+7=12, nothing dropped) | `src/engines/planner.mjs`; P0 regression |
| Sequence re-validation before signing: moved sequence = stale, DO NOT SIGN, rebuilt plan | `validatePlanSequences`; P1 regression |
| Ambiguous reconciliation: identical+memo, identical memo-different (memo-matched), one claimable for many rows, outside scan window = missing/unknown | `src/engines/reconciler.mjs`; regression test |
| Benchmark 1,000 scenarios / 1,450 checks, published as-is — synthetic, limited to self-defined scenarios, not proof against all production conditions | `bench/scenarios.mjs`; `evidence/benchmark-2026-12-23.md` |
| Testnet recovery XDR signed by ephemeral independent signer, submitted, hashes verified — operator-run proof, NOT an external independent signer audit | `evidence/testnet-proof-2026-12-23.md`; `bench/testnet-proof.mjs` |
| verifyBeforeSigning gate: sequence + account conditions + guard in one verdict | `src/engines/planner.mjs`; regression test |
