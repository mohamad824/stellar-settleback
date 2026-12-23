# Claims → evidence (23 Dec 2026)

Every claim below maps to code, a test, or a reproducible artifact in this repo.
Anything not listed here is not claimed.

| Claim | Evidence |
|---|---|
| Diagnoses real failed mainnet payments per-operation from result XDR (incl. fee-bump inner) | `src/core.mjs diagnoseTx`; fixtures `test/fixtures/mainnet-cases.json` (3 real txs); `node bin/settleback.mjs diagnose 890a4c02…` |
| 100-op batch case: 97 healthy + 3 op_no_destination, atomic rollback, nobody paid | tx `890a4c02557fc5dc57f16b18f132ae49d297154792a793d76ced785f1814efae`, ledger 66142288; `evidence/case-batch100-report.md`; test "root cause: 100-op batch" |
| Recovery plans are unsigned XDR per signer, human approval, consecutive sequences | `recoveryPlan`; tests assert `signatures.length === 0` on every step XDR |
| Failure Detector distinguishes settled / failed / uncertain_held / expired; uncertain is never safe-to-retry | `src/engines.mjs classifyTxStatus`; tests; live `detect` on unknown hash |
| Duplicate Guard blocks double-pay across retries, operators, restarts | `DuplicateGuard` persisted JSON; tests incl. reload-from-disk |
| Reconciler classifies settled/duplicate/stranded/failed/missing/memo-mismatch per row | `reconcile`; test with all six statuses |
| Simulator predicts plan outcome vs current state before signing | `simulatePlan`; tests (trustline reserve, batch); live `simulate 890a4c02…` → safeToSign true |
| Mass mode: 5,000-row batch analyzed in 78.2 ms | CLI run 23 Dec 2026 (`batch` command); test asserts 5,000 rows < 5 s |
| Fresh scan: 12,000 mainnet tx / ~3 min, 4,686 failed (39.05%), payout classes itemized | `evidence/scan-2026-12-23.json` + `evidence/README.md` (bot-slippage scope stated honestly) |
| Retry storm case: same 40 XLM op_underfunded payment 31× in ~3 min | source `GC735RCO…`, e.g. tx `a198a353…`; `evidence/README.md` |
| Flowchart implemented as state machine, all branches tested | `src/flow.mjs runFlow`; 4 flow tests (failed, uncertain+fee-bump, uncertain→escalate, success) |
| 22 automated tests pass; CI on every push | `npm test`; `.github/workflows/ci.yml` |
| No custody, no keys, no submission anywhere in code | grep: no `sign(`, no secret keys, Horizon GET only |
| No external pilot / no traction | stated once in README + demo; evidence is mainnet pain data, not users |
| Not an SDP replacement; independent layer beside SDP/wallets/x402 | README positioning + differentiation table |
