# Claims → evidence (23 Dec 2026)

Every claim below maps to code, a test, or a reproducible artifact in this repo.
Anything not listed here is not claimed.

| Claim | Evidence |
|---|---|
| Diagnoses real failed mainnet payments per-operation from result XDR (incl. fee-bump inner) | `src/engines/root-cause.mjs diagnoseTx`; fixtures `test/fixtures/mainnet-cases.json` (3 real txs); `node bin/settleback.mjs diagnose 890a4c02…` |
| 100-op batch case: 97 healthy + 3 op_no_destination, atomic rollback, nobody paid | tx `890a4c02557fc5dc57f16b18f132ae49d297154792a793d76ced785f1814efae`, ledger 66142288; `evidence/case-batch100-report.md`; test "root cause: 100-op batch" |
| Recovery plans are unsigned XDR per signer, human approval, consecutive sequences | `recoveryPlan`; tests assert `signatures.length === 0` on every step XDR |
| Failure Detector distinguishes settled / failed / uncertain_held / expired; uncertain is never safe-to-retry | `src/engines/detector.mjs classifyTxStatus`; tests; live `detect` on unknown hash |
| Duplicate Guard blocks double-pay across retries, operators, restarts **and batches** (digest has no batchId; real memo everywhere; settled never releasable) | `src/engines/guard.mjs`; P0 regression tests (cross-batch, memo, release-settled) |
| Reconciler classifies settled/duplicate/stranded/failed/missing/memo-mismatch per row, **one-to-one matching** (one ledger payment settles at most one row) | `src/engines/reconciler.mjs`; six-status test + P0 identical-rows regression |
| Planner sequences consecutive beyond 100 payments (single increment source) | `src/engines/planner.mjs`; P0 regression: 250 payments → seq 5000/5001/5002 in steps and XDR |
| Simulator checks sender balance (accumulated), fees, reserve, authorization; unknown sender never success | `src/engines/simulator.mjs`; P1 regressions (insufficient funds, unauthorized) |
| Fee-bump replace-by-fee: bid/op ≥10× queued, +1 op, calculation shown to operator | `src/flow.mjs feeBumpQuote`; P1 regression (1 op@100→2,000; 3 ops@300→4,000 stroops) |
| Demo runs the same core engines in-browser; real sample CSV + operator upload; live diagnosis + unsigned XDR; synthetic labeled | `index.html` imports `src/index.mjs`; headless-Chromium verification 23 Dec (guard block, XDR steps, digest matches Node); live Horizon via CLI |
| Simulator predicts plan outcome vs current state before signing | `simulatePlan`; tests (trustline reserve, batch); live `simulate 890a4c02…` → safeToSign true |
| Mass mode: 5,000-row batch analyzed in 78.2 ms | CLI run 23 Dec 2026 (`batch` command); test asserts 5,000 rows < 5 s |
| Fresh scan: 12,000 mainnet tx / ~3 min, 4,686 failed (39.05%), payout classes itemized | `evidence/scan-2026-12-23.json` + `evidence/README.md` (bot-slippage scope stated honestly) |
| Retry storm case: same 40 XLM op_underfunded payment 31× in ~3 min | source `GC735RCO…`, e.g. tx `a198a353…`; `evidence/README.md` |
| Flowchart implemented as state machine, all branches tested | `src/flow.mjs runFlow`; 4 flow tests (failed, uncertain+fee-bump, uncertain→escalate, success) |
| 30 automated tests pass; CI on every push | `npm test`; `.github/workflows/ci.yml` |
| No custody, no keys, no submission anywhere in code | grep: no `sign(`, no secret keys, Horizon GET only |
| No external pilot / no traction | stated once in README + demo; evidence is mainnet pain data, not users |
| Not an SDP replacement; independent layer beside SDP/wallets/x402 | README positioning + differentiation table |
