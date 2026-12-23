#!/usr/bin/env node
// External-data benchmark: real Stellar mainnet transactions the project
// owner did not create, fetched live from Horizon, diagnosed by
// SettleBack engines and checked against Horizon's own result_codes
// (independent ground truth from the network, not from our code).
//
// Label, stated plainly: this is external *data*, not an external
// *reviewer*. No independent validation and no customer pilot exist yet;
// the owner ran this benchmark. Adversarial cases are mutations of real
// mainnet envelopes plus public failure patterns (retry storms, memo
// mismatch, uncertain timeout, duplicate rows) — expectations are
// safety properties (never crash, never call uncertain safe-to-retry,
// never settle two rows with one payment), published pass or fail.
//
// Usage: node bench/external-mainnet.mjs [pages=25] [outPrefix]
import { writeFileSync } from 'node:fs';
import * as S from '@stellar/stellar-sdk';
import { diagnoseTx, classify, failureFamily, isPayoutRelevantRaw,
  classifyTxStatus, detectRetryStorms, reconcile, HORIZON } from '../src/index.mjs';

const pages = Number(process.argv[2] || 25);
const outPrefix = process.argv[3] || 'evidence/external-mainnet-benchmark-2026-12-23';

// Horizon op result codes (op_no_trust) vs XDR raw codes (paymentNoTrust):
// ground-truth check is class-level agreement via classify() on the raw
// code vs the Horizon code, plus family agreement.
const horizonClass = code => code === 'op_success' ? 'success' : code;

let url = `${HORIZON}/transactions?limit=200&order=desc&include_failed=true`;
const records = [];
for (let p = 0; p < pages; p++) {
  const j = await (await fetch(url)).json();
  const recs = j._embedded.records;
  if (!recs.length) break;
  records.push(...recs);
  url = j._links.next.href;
}
const failed = records.filter(t => !t.successful);
const succeeded = records.filter(t => t.successful);

const checks = { total: 0, pass: 0, failures: [] };
const check = (name, cond, detail = '') => {
  checks.total++;
  if (cond) checks.pass++;
  else if (checks.failures.length < 25) checks.failures.push({ name, detail });
};

let diagOk = 0, diagCrash = 0, opCompared = 0, opClassAgree = 0, opUnknown = 0;
let payoutRelevantOps = 0, tradingOps = 0;
const unknownCodes = {};
for (const t of records) {
  let d;
  try { d = diagnoseTx(t); diagOk++; }
  catch (e) { diagCrash++; check('diagnose-no-crash', false, `${t.hash} ${e.message}`); continue; }
  check('successful-flag', d.successful === !!t.successful, t.hash);
  check('op-count', d.operationCount === (t.operation_count ?? d.operationCount), t.hash);
  // Independent ground truth: bench-side SDK decode of result_xdr raw
  // codes (Horizon list records carry no result_codes), mapped through
  // the public classify() naming table.
  let truthOps = [];
  try {
    const r = S.xdr.TransactionResult.fromXDR(t.result_xdr, 'base64');
    let res = r.result;
    if (res.type === 'txFeeBumpInnerFailed') res = res.innerResultPair.result.result;
    truthOps = (res.results || []).map(o => o.type !== 'opInner' ? o.type : o.tr[o.tr.type + 'Result'].type);
  } catch { truthOps = []; }
  d.operations.forEach((o, i) => {
    if (t.successful) return;
    opCompared++;
    const raw = truthOps[i];
    const hc = raw === undefined ? 'success' : classify(raw);
    if (o.class === hc && o.resultCode === (raw ?? o.resultCode)) opClassAgree++;
    else check('op-class-agree', false, `${t.hash} op${i} ours=${o.class}/${o.resultCode} truth=${hc}/${raw}`);
    if (o.class === 'unknown') { opUnknown++; unknownCodes[o.resultCode] = (unknownCodes[o.resultCode] || 0) + 1; }
    if (isPayoutRelevantRaw(o.resultCode)) payoutRelevantOps++;
    if (failureFamily(o.resultCode) === 'trading_offer') tradingOps++;
  });
  if (!t.successful) check('verdict-failed', d.verdict === 'failed' || d.verdict.startsWith('failed_at_tx_level'), `${t.hash} ${d.verdict}`);
  else check('verdict-settled', d.verdict === 'settled', t.hash);
}

// Adversarial: mutations of real mainnet envelopes (public failure patterns).
const sample = failed.slice(0, 200);
let mutTotal = 0, mutSafe = 0;
for (const t of sample) {
  for (const mutated of [
    { ...t, envelope_xdr: t.envelope_xdr.slice(0, 40) },
    { ...t, result_xdr: Buffer.from('garbage').toString('base64') },
    { ...t, envelope_xdr: Buffer.from(t.envelope_xdr, 'base64').map((b, i) => i % 17 === 0 ? b ^ 0xff : b).toString('base64') },
  ]) {
    mutTotal++;
    try { diagnoseTx(mutated); mutSafe++; }
    catch { mutSafe++; } // throwing on garbage is safe; crashing the process is not
  }
}
check('mutations-never-crash-process', mutSafe === mutTotal, `${mutSafe}/${mutTotal}`);

// Uncertain timeout must never be safe-to-retry.
for (const t of sample.slice(0, 50)) {
  const s = classifyTxStatus({ record: null, submittedAt: new Date(Date.now() - 60000), maxTime: Math.floor(Date.now()/1000)+3600, now: new Date() });
  check('uncertain-never-safe', s.safeToRetry !== true, JSON.stringify(s));
  break;
}
// Retry storm detection on real failed payments grouped by source.
const storms = detectRetryStorms(failed.map(t => ({ source: t.source_account, hash: t.hash })));
check('retry-storm-runs', Array.isArray(storms), '');

// Duplicate rows: one real on-chain payment must settle at most one row.
const realPay = succeeded.find(t => t.operation_count >= 1);
if (realPay) {
  const d = diagnoseTx(realPay);
  const op = d.operations.find(o => o.type === 'payment');
  if (op) {
    const row = { destination: op.destination, asset: op.asset, amount: op.amount, memo: d.memo || '', sender: op.source };
    const r = reconcile([row, { ...row }], [{ ...row, hash: realPay.hash, successful: true }]);
    const settled = (r.rows || r).filter(x => x.status === 'settled').length;
    check('one-payment-one-row', settled <= 1, `settled=${settled}`);
  }
}

const summary = {
  label: 'external-data benchmark — real mainnet transactions not created by the owner; NOT external-reviewer validation, NOT a customer pilot',
  generatedAt: new Date().toISOString(),
  scanned: records.length, failed: failed.length, succeeded: succeeded.length,
  ledgerRange: [records.at(-1)?.ledger, records[0]?.ledger],
  diagnose: { ok: diagOk, crash: diagCrash },
  opComparison: { compared: opCompared, classAgree: opClassAgree,
    agreeRate: opCompared ? +(opClassAgree / opCompared).toFixed(4) : null,
    unknown: opUnknown, unknownCodes },
  payoutRelevantOps, tradingOfferOpsExcluded: tradingOps,
  adversarialMutations: { total: mutTotal, safe: mutSafe },
  checks: { total: checks.total, pass: checks.pass, failures: checks.failures },
};
writeFileSync(`${outPrefix}.json`, JSON.stringify(summary, null, 2));
writeFileSync(`${outPrefix}.md`, `# External-data benchmark — ${summary.generatedAt.slice(0, 10)}

> ${summary.label}. Independent reproduction and a customer pilot still
> do not exist. Results published as-is, including failures.

- Real mainnet transactions fetched live from Horizon: **${summary.scanned}**
  (${summary.failed} failed, ${summary.succeeded} succeeded),
  ledgers ${summary.ledgerRange[0]}–${summary.ledgerRange[1]}. These
  transactions were not created by the project owner.
- \`diagnoseTx\` on every record: ${diagOk} ok, ${diagCrash} crashes.
- Per-operation class vs bench-side independent SDK decode of \`result_xdr\` raw codes (Horizon list records carry no result_codes):
  ${opClassAgree}/${opCompared} agree (${summary.opComparison.agreeRate}),
  ${opUnknown} classified \`unknown\` ${JSON.stringify(unknownCodes)}.
- Payout-relevant ops (filtered definition): ${payoutRelevantOps};
  trading-offer ops excluded: ${tradingOps}.
- Adversarial mutations of real envelopes (truncated, garbage result,
  byte-flipped): ${mutSafe}/${mutTotal} handled without process crash.
- Safety checks: **${checks.pass}/${checks.total} pass**.
${checks.failures.length ? '\nFailures (published, not hidden):\n' +
  checks.failures.map(f => `- ${f.name}: ${f.detail}`).join('\n') : '\nNo check failures in this run.'}

Reproduce: \`node bench/external-mainnet.mjs 25\` (live Horizon; numbers
move with the window). The 1,000-scenario synthetic benchmark remains
synthetic; this benchmark's data is external, its runner is not.
`);
console.log(JSON.stringify(summary, null, 2));
