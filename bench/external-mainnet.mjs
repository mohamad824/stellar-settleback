#!/usr/bin/env node
// External-data benchmark: real Stellar mainnet transactions the project
// owner did not create, fetched live from Horizon and diagnosed by the
// SettleBack engines.
//
// What the ground truth is — and is not (corrected 23 Dec 2026):
// Horizon list records carry no result_codes, so the comparison decode
// is done here in the bench with the Stellar SDK reading result_xdr raw
// codes, mapped to class names through the product's own classify()
// table. That checks diagnoseTx's plumbing (envelope/result decoding,
// fee-bump inner handling, per-op alignment) against the raw codes; it
// does NOT independently verify the class naming, because both sides
// share classify(). It is not "checked against Horizon's result_codes".
//
// Check composition, stated plainly: most per-transaction checks are
// low-information echoes (successful flag, op count, verdict derived
// from that flag) and are reported separately as `echo`. The
// substantive numbers are the per-operation agreement over the
// operations of FAILED transactions only (successful transactions'
// operations are not compared), broken down by family — most compared
// ops are trading/other, only a minority are payout-relevant — plus a
// handful of safety properties. Do not quote the raw check total as
// if every check were substantive.
//
// Label: external *data*, not an external *reviewer*. No independent
// validation and no customer pilot exist yet; the owner ran this.
// Adversarial cases are mutations of real envelopes; a mutation that
// throws is counted as threw (the caller must handle it), NOT as
// handled — the safety property is only that no mutation ever returns
// a dangerous verdict (settled / safe-to-retry).
//
// Usage: node bench/external-mainnet.mjs [pages=25] [outPrefix]
import { writeFileSync } from 'node:fs';
import * as S from '@stellar/stellar-sdk';
import { diagnoseTx, classify, failureFamily, isPayoutRelevantRaw,
  classifyTxStatus, detectRetryStorms, reconcile, HORIZON } from '../src/index.mjs';

const pages = Number(process.argv[2] || 25);
const outPrefix = process.argv[3] || 'evidence/external-mainnet-benchmark-2026-12-23';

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

// Checks are categorized so the headline total cannot inflate the
// substantive part: echo (low-information, per transaction),
// opAgreement (per failed-transaction operation), safety (properties).
const cats = { echo: { total: 0, pass: 0 }, opAgreement: { total: 0, pass: 0 }, safety: { total: 0, pass: 0 } };
const failures = [];
const check = (cat, name, cond, detail = '') => {
  cats[cat].total++;
  if (cond) cats[cat].pass++;
  else if (failures.length < 25) failures.push({ cat, name, detail });
};

let diagOk = 0, diagCrash = 0, opCompared = 0, opClassAgree = 0, opUnknown = 0;
let payoutRelevantOps = 0, tradingOps = 0, otherOps = 0;
const unknownCodes = {};
for (const t of records) {
  let d;
  try { d = diagnoseTx(t); diagOk++; }
  catch (e) { diagCrash++; check('safety', 'diagnose-no-crash', false, `${t.hash} ${e.message}`); continue; }
  check('echo', 'successful-flag', d.successful === !!t.successful, t.hash);
  check('echo', 'op-count', d.operationCount === (t.operation_count ?? d.operationCount), t.hash);
  if (!t.successful) check('echo', 'verdict-failed', d.verdict === 'failed' || d.verdict.startsWith('failed_at_tx_level'), `${t.hash} ${d.verdict}`);
  else check('echo', 'verdict-settled', d.verdict === 'settled', t.hash);
  if (t.successful) continue; // successful ops are NOT compared — stated limit
  // Bench-side SDK decode of result_xdr raw codes, class names via the
  // product's own classify() (shared naming — see header).
  let truthOps = [];
  try {
    const r = S.xdr.TransactionResult.fromXDR(t.result_xdr, 'base64');
    let res = r.result;
    if (res.type === 'txFeeBumpInnerFailed') res = res.innerResultPair.result.result;
    truthOps = (res.results || []).map(o => o.type !== 'opInner' ? o.type : o.tr[o.tr.type + 'Result'].type);
  } catch { truthOps = []; }
  d.operations.forEach((o, i) => {
    opCompared++;
    const raw = truthOps[i];
    const hc = raw === undefined ? 'success' : classify(raw);
    const agree = o.class === hc && o.resultCode === (raw ?? o.resultCode);
    if (agree) opClassAgree++;
    check('opAgreement', 'op-class-agree', agree, `${t.hash} op${i} ours=${o.class}/${o.resultCode} truth=${hc}/${raw}`);
    if (o.class === 'unknown') { opUnknown++; unknownCodes[o.resultCode] = (unknownCodes[o.resultCode] || 0) + 1; }
    if (isPayoutRelevantRaw(o.resultCode)) payoutRelevantOps++;
    else if (failureFamily(o.resultCode) === 'trading_offer') tradingOps++;
    else otherOps++;
  });
}

// Adversarial mutations of real failed envelopes. Outcomes are counted
// honestly: returned a structured diagnosis vs threw (caller must
// handle). The safety check is only: never a dangerous verdict.
const sample = failed.slice(0, 200);
let mutTotal = 0, mutReturned = 0, mutThrew = 0, mutDangerous = 0;
for (const t of sample) {
  for (const mutated of [
    { ...t, envelope_xdr: t.envelope_xdr.slice(0, 40) },
    { ...t, result_xdr: Buffer.from('garbage').toString('base64') },
    { ...t, envelope_xdr: Buffer.from(t.envelope_xdr, 'base64').map((b, i) => i % 17 === 0 ? b ^ 0xff : b).toString('base64') },
  ]) {
    mutTotal++;
    try {
      const d = diagnoseTx(mutated);
      mutReturned++;
      if (d.verdict === 'settled' || d.safeToRetry === true) mutDangerous++;
    } catch { mutThrew++; }
  }
}
check('safety', 'mutations-never-dangerous-verdict', mutDangerous === 0, `dangerous=${mutDangerous}/${mutTotal}`);

// Uncertain timeout must never be safe-to-retry.
{
  const s = classifyTxStatus({ record: null, submittedAt: new Date(Date.now() - 60000), maxTime: Math.floor(Date.now() / 1000) + 3600, now: new Date() });
  check('safety', 'uncertain-never-safe', s.safeToRetry !== true, JSON.stringify(s));
}
// Retry storm detection runs on real failed payments grouped by source.
const storms = detectRetryStorms(failed.map(t => ({ source: t.source_account, hash: t.hash })));
check('safety', 'retry-storm-runs', Array.isArray(storms), '');

// Duplicate rows: one real on-chain payment must settle at most one row.
let realPay = null, realOp = null, realDiag = null;
for (const t of succeeded) {
  const d = diagnoseTx(t);
  const op = d.operations.find(o => o.type === 'payment');
  if (op) { realPay = t; realOp = op; realDiag = d; break; }
}
if (realPay) {
  const d = realDiag;
  const op = realOp;
  if (op) {
    const row = { destination: op.destination, asset: op.asset, amount: op.amount, memo: d.memo || '', sender: op.source };
    const r = reconcile([row, { ...row }], [{ ...row, hash: realPay.hash, successful: true }]);
    const settled = (r.rows || r).filter(x => x.status === 'settled').length;
    check('safety', 'one-payment-one-row', settled <= 1, `settled=${settled}`);
  }
}

const totalChecks = Object.values(cats).reduce((a, c) => a + c.total, 0);
const totalPass = Object.values(cats).reduce((a, c) => a + c.pass, 0);
const summary = {
  label: 'external-data benchmark — real mainnet transactions not created by the owner; NOT external-reviewer validation, NOT a customer pilot',
  groundTruth: 'bench-side SDK decode of result_xdr raw codes, class names via the product classify() table (shared naming; Horizon list records carry no result_codes)',
  generatedAt: new Date().toISOString(),
  scanned: records.length, failed: failed.length, succeeded: succeeded.length,
  ledgerRange: [records.at(-1)?.ledger, records[0]?.ledger],
  diagnose: { ok: diagOk, crash: diagCrash },
  opComparison: { scope: 'operations of failed transactions only; successful transactions not compared',
    compared: opCompared, classAgree: opClassAgree,
    agreeRate: opCompared ? +(opClassAgree / opCompared).toFixed(4) : null,
    unknown: opUnknown, unknownCodes,
    composition: { payoutRelevant: payoutRelevantOps, tradingOffer: tradingOps, other: otherOps } },
  adversarialMutations: { total: mutTotal, returnedDiagnosis: mutReturned, threw: mutThrew,
    dangerousVerdicts: mutDangerous,
    note: 'threw is counted as threw, not handled; safety property is zero dangerous verdicts' },
  checks: { total: totalChecks, pass: totalPass, byCategory: cats,
    note: 'echo checks are low-information per-transaction echoes; substantive = opAgreement + safety',
    failures },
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
- Per-operation agreement, **failed transactions only** (successful
  transactions' operations are not compared): ${opClassAgree}/${opCompared}
  agree (${summary.opComparison.agreeRate}), ${opUnknown} classified
  \`unknown\` ${JSON.stringify(unknownCodes)}. Ground truth is a bench-side
  SDK decode of \`result_xdr\` raw codes mapped through the product's own
  \`classify()\` naming table — this verifies decoding/alignment plumbing,
  not the class naming independently (Horizon list records carry no
  result_codes).
- Composition of the ${opCompared} compared operations: payout-relevant
  ${payoutRelevantOps}, trading-offer ${tradingOps}, other ${otherOps}.
  Only the payout-relevant minority is the product's target population;
  the agreement rate over the rest is plumbing evidence, not payout
  evidence.
- Adversarial mutations of real envelopes (truncated, garbage result,
  byte-flipped): ${mutTotal} total — ${mutReturned} returned a structured
  diagnosis, ${mutThrew} threw (counted as threw, not "handled"; a caller
  must handle the throw), ${mutDangerous} dangerous verdicts
  (settled / safe-to-retry). The safety claim is the zero, nothing more.
- Checks by category: echo ${cats.echo.pass}/${cats.echo.total}
  (low-information per-transaction echoes: successful flag, op count,
  verdict — do not quote these as substantive), op-agreement
  ${cats.opAgreement.pass}/${cats.opAgreement.total}, safety
  ${cats.safety.pass}/${cats.safety.total}. Raw total
  ${totalPass}/${totalChecks} mixes all three and should not be quoted
  without this composition.
${failures.length ? '\nFailures (published, not hidden):\n' +
  failures.map(f => `- [${f.cat}] ${f.name}: ${f.detail}`).join('\n') : '\nNo check failures in this run.'}

Reproduce: \`node bench/external-mainnet.mjs 25\` (live Horizon; numbers
move with the window). The 1,000-scenario synthetic benchmark remains
synthetic; this benchmark's data is external, its runner is not.
`);
console.log(JSON.stringify(summary, null, 2));
