// Stellar SettleBack core — read-only diagnosis, unsigned recovery plans, reconciliation.
// No custody. No keys. No execution. Every recovery step is an unsigned XDR that a
// named human signer must review and sign in their own wallet.
import * as S from '@stellar/stellar-sdk';

export const HORIZON = 'https://horizon.stellar.org';
export const NETWORK = S.Networks.PUBLIC;

// ---------- classification ----------
const CLASS = {
  paymentNoTrust: 'op_no_trust', paymentSrcNoTrust: 'op_src_no_trust',
  paymentUnderfunded: 'op_underfunded', paymentLineFull: 'op_line_full',
  paymentNoDestination: 'op_no_destination', paymentNotAuthorized: 'op_not_authorized',
  pathPaymentStrictSendNoTrust: 'op_no_trust', pathPaymentStrictSendSrcNoTrust: 'op_src_no_trust',
  pathPaymentStrictSendUnderfunded: 'op_underfunded', pathPaymentStrictSendLineFull: 'op_line_full',
  pathPaymentStrictSendNoDestination: 'op_no_destination',
  pathPaymentStrictSendUnderDestmin: 'op_under_destmin', pathPaymentStrictSendTooFewOffers: 'op_too_few_offers',
  pathPaymentStrictReceiveNoTrust: 'op_no_trust', pathPaymentStrictReceiveSrcNoTrust: 'op_src_no_trust',
  pathPaymentStrictReceiveUnderfunded: 'op_underfunded', pathPaymentStrictReceiveLineFull: 'op_line_full',
  pathPaymentStrictReceiveNoDestination: 'op_no_destination',
  pathPaymentStrictReceiveOverSendmax: 'op_over_sendmax', pathPaymentStrictReceiveTooFewOffers: 'op_too_few_offers',
  createAccountUnderfunded: 'op_underfunded', createAccountLowReserve: 'op_low_reserve',
  createAccountAlreadyExist: 'op_already_exist',
  changeTrustInvalidLimit: 'op_invalid_limit', changeTrustLowReserve: 'op_low_reserve',
  manageSellOfferUnderfunded: 'op_underfunded', manageBuyOfferUnderfunded: 'op_underfunded',
  manageSellOfferLowReserve: 'op_low_reserve', manageBuyOfferLowReserve: 'op_low_reserve',
  manageSellOfferNotFound: 'op_offer_not_found', manageBuyOfferNotFound: 'op_offer_not_found',
  claimClaimableBalanceNoTrust: 'op_no_trust', claimClaimableBalanceLineFull: 'op_line_full',
  claimClaimableBalanceDoesNotExist: 'op_claimable_missing',
  invokeHostFunctionTrapped: 'op_contract_trapped',
  opNoAccount: 'op_no_account', opBadAuth: 'op_bad_auth',
};
export const EXPLAIN = {
  op_no_trust: 'Destination has no trustline for this asset, so the payment cannot land. Funds never left the sender; the whole transaction failed atomically.',
  op_src_no_trust: 'Sender has no trustline for the asset it tried to send.',
  op_underfunded: 'Sender balance (minus reserves and liabilities) is below the payment amount. Retrying unchanged will fail again and burn a fee each time.',
  op_line_full: 'Destination trustline limit would be exceeded. The recipient must raise the limit or spend down before this payment can land.',
  op_no_destination: 'Destination account does not exist on-chain. A plain payment cannot create it; use createAccount (XLM) or a claimable balance.',
  op_not_authorized: 'Asset issuer authorization is required (AUTH_REQUIRED) and the destination trustline is not authorized.',
  op_under_destmin: 'Path payment would deliver less than destMin at current liquidity/prices.',
  op_over_sendmax: 'Path payment would cost more than sendMax at current liquidity/prices.',
  op_too_few_offers: 'No viable payment path in the order book right now.',
  op_low_reserve: 'Account cannot cover the base reserve for the new entry (trustline/offer/account).',
  op_invalid_limit: 'Trustline limit is below the current balance or otherwise invalid.',
  op_offer_not_found: 'Offer no longer exists (filled or cancelled).',
  op_claimable_missing: 'Claimable balance does not exist (already claimed or clawed back).',
  op_contract_trapped: 'Soroban contract invocation trapped.',
  op_no_account: 'Operation source account does not exist.',
  op_bad_auth: 'Missing or insufficient signatures for the operation source.',
  op_already_exist: 'Destination account already exists.',
  success: 'Operation would have succeeded, but Stellar transactions are atomic: one failed operation rolls back every operation in the transaction.',
  unknown: 'Unclassified result code; raw code preserved for manual review.',
};
export function classify(rawCode) {
  if (/Success$/.test(rawCode)) return 'success';
  if (CLASS[rawCode]) return CLASS[rawCode];
  if (/SrcNoTrust$|SellNoTrust$|BuyNoTrust$/.test(rawCode)) return 'op_src_no_trust';
  if (/NoTrust$/.test(rawCode)) return 'op_no_trust';
  if (/Underfunded$/.test(rawCode)) return 'op_underfunded';
  if (/LineFull$/.test(rawCode)) return 'op_line_full';
  if (/NoDestination$/.test(rawCode)) return 'op_no_destination';
  if (/LowReserve$/.test(rawCode)) return 'op_low_reserve';
  if (/NotFound$/.test(rawCode)) return 'op_offer_not_found';
  if (/NotAuthorized$/.test(rawCode)) return 'op_not_authorized';
  return 'unknown';
}

// ---------- XDR decoding ----------
export function decodeResultCodes(resultXdr) {
  const r = S.xdr.TransactionResult.fromXDR(resultXdr, 'base64');
  let res = r.result();
  const txCode = res.switch().name;
  if (txCode === 'txFeeBumpInnerFailed') res = res.innerResultPair().result().result();
  let ops = [];
  try {
    ops = res.results().map((o) => {
      if (o.switch().name !== 'opInner') return { raw: o.switch().name };
      const tr = o.tr(); const kind = tr.switch().name;
      return { kind, raw: tr[kind + 'Result']().switch().name };
    });
  } catch { /* tx-level failure with no op results (bad seq, too late, bad auth…) */ }
  return { txCode, ops };
}

function assetLabel(a) { return !a ? null : a.isNative() ? 'XLM' : `${a.code}:${a.issuer}`; }
function opSummary(o, source) {
  const base = { type: o.type, source: o.source || source };
  if (o.type === 'payment') return { ...base, destination: o.destination, asset: assetLabel(o.asset), amount: o.amount };
  if (o.type === 'createAccount') return { ...base, destination: o.destination, asset: 'XLM', amount: o.startingBalance };
  if (o.type.startsWith('pathPayment')) return { ...base, destination: o.destination, asset: assetLabel(o.destAsset), amount: o.destAmount || o.destMin, sendAsset: assetLabel(o.sendAsset), sendAmount: o.sendAmount || o.sendMax };
  if (o.type === 'createClaimableBalance') return { ...base, asset: assetLabel(o.asset), amount: o.amount, claimants: o.claimants?.map(c => c.destination) };
  if (o.type === 'claimClaimableBalance') return { ...base, balanceId: o.balanceId };
  if (o.type === 'changeTrust') return { ...base, asset: assetLabel(o.line), limit: o.limit };
  return base;
}

export function diagnoseTx(record, { expectedMemo } = {}) {
  let tx;
  try { tx = new S.Transaction(record.envelope_xdr, NETWORK); }
  catch { tx = new S.FeeBumpTransaction(record.envelope_xdr, NETWORK).innerTransaction; }
  const { txCode, ops: codes } = decodeResultCodes(record.result_xdr);
  const memo = tx.memo.type === 'none' ? null : String(tx.memo.value ?? '');
  const operations = tx.operations.map((o, i) => {
    const raw = codes[i]?.raw || (record.successful ? 'success' : 'unknown');
    const cls = record.successful ? 'success' : classify(raw);
    return { index: i, ...opSummary(o, tx.source), resultCode: raw, class: cls, explanation: EXPLAIN[cls] || EXPLAIN.unknown };
  });
  const failed = operations.filter(o => o.class !== 'success');
  const findings = [];
  if (!record.successful && operations.length > 1 && failed.length < operations.length)
    findings.push({ kind: 'atomic_batch_rollback', detail: `${operations.length - failed.length} of ${operations.length} operations were healthy but rolled back because ${failed.length} failed. Recipients of the healthy operations were NOT paid.` });
  if (expectedMemo && memo !== expectedMemo)
    findings.push({ kind: 'memo_missing_or_wrong', detail: `Expected memo "${expectedMemo}" but transaction memo is ${memo === null ? 'absent' : `"${memo}"`}. Exchange/anchor destinations typically cannot credit without the correct memo.` });
  if (memo === null && operations.some(o => o.type === 'payment'))
    findings.push({ kind: 'memo_absent', detail: 'Payment carries no memo. Fine for self-custody wallets; a common cause of uncredited deposits at exchanges/anchors.' });
  const byClass = {};
  for (const f of failed) byClass[f.class] = (byClass[f.class] || 0) + 1;
  return {
    hash: record.hash, successful: !!record.successful, ledger: record.ledger,
    createdAt: record.created_at, source: tx.source, feeChargedStroops: record.fee_charged,
    memo, txResultCode: txCode, operationCount: operations.length,
    failedCount: failed.length, healthyCount: operations.length - failed.length,
    failureClasses: byClass, operations, findings,
    verdict: record.successful ? 'settled' : failed.length ? 'failed' : `failed_at_tx_level:${txCode}`,
  };
}

// ---------- recovery plan (unsigned XDR per signer) ----------
function assetFromLabel(label) {
  if (!label || label === 'XLM') return S.Asset.native();
  const [code, issuer] = label.split(':'); return new S.Asset(code, issuer);
}
async function fetchAccountSeq(account, fetchFn) {
  const r = await fetchFn(`${HORIZON}/accounts/${account}`);
  if (!r.ok) return null;
  const j = await r.json(); return j.sequence;
}
function buildUnsigned({ source, sequence, operations, memo }) {
  const acct = new S.Account(source, sequence);
  let b = new S.TransactionBuilder(acct, { fee: String(100 * operations.length), networkPassphrase: NETWORK });
  for (const op of operations) b = b.addOperation(op);
  if (memo) b = b.addMemo(S.Memo.text(String(memo).slice(0, 28)));
  const tx = b.setTimeout(7 * 24 * 3600).build();
  return tx.toEnvelope().toXDR('base64');
}

// Plan rules, in dependency order. `sequences` maps account -> current sequence string
// (fetched live by caller, or injected in tests). Missing sequence => step is emitted
// with xdr:null and the exact reason, never a guessed XDR.
export function recoveryPlan(diag, { sequences = {} } = {}) {
  const steps = []; let n = 0;
  const step = (s) => steps.push({ step: ++n, requiresHumanApproval: true, signed: false, ...s });
  const seqOffset = {}; // steps for the same signer consume consecutive sequences, in order
  const emit = (s, build) => {
    const base = sequences[s.signer] ?? null;
    if (base === null) return step({ ...s, xdr: null, blocked: `Sequence for signer ${s.signer} unavailable (account missing or not fetched); fetch it before building XDR.` });
    const seq = String(BigInt(base) + BigInt(seqOffset[s.signer] || 0));
    try { const r = step({ ...s, sequenceUsed: seq, xdr: build(seq) }); seqOffset[s.signer] = (seqOffset[s.signer] || 0) + 1; return r; }
    catch (e) { return step({ ...s, xdr: null, blocked: `XDR build failed: ${e.message}` }); }
  };
  const failed = diag.operations.filter(o => o.class !== 'success');
  const healthyPays = diag.operations.filter(o => o.class === 'success' && o.type === 'payment');

  // 1) Recipient-side prerequisites first (trustlines / limits), grouped per destination+asset.
  const seen = new Set();
  for (const o of failed) {
    if (!o.destination || !o.asset) continue;
    const key = `${o.class}:${o.destination}:${o.asset}`;
    if (seen.has(key)) continue; seen.add(key);
    if (o.class === 'op_no_trust' || o.class === 'op_line_full') {
      emit({
        action: o.class === 'op_no_trust' ? 'recipient_adds_trustline' : 'recipient_raises_trustline_limit',
        signer: o.destination, signerRole: 'recipient',
        why: `${o.destination} must ${o.class === 'op_no_trust' ? 'add a trustline for' : 'raise its limit on'} ${o.asset} before the payment can land. Only the recipient can sign this.`,
        fallback: 'If the recipient cannot act, the sender can instead park the funds as a claimable balance (step type sender_parks_claimable) so value is reserved and claimable later.',
      }, (seq) => buildUnsigned({ source: o.destination, sequence: seq, operations: [S.Operation.changeTrust({ asset: assetFromLabel(o.asset) })] }));
    }
    if (o.class === 'op_no_destination') {
      emit({
        action: 'sender_parks_claimable_for_missing_account',
        signer: diag.source, signerRole: 'sender/operator',
        why: `${o.destination} does not exist on-chain. A claimable balance reserves ${o.amount} ${o.asset} for that address without needing the account to exist yet; the recipient claims after creating the account. (For XLM, createAccount with >=1 XLM is the alternative.)`,
      }, (seq) => buildUnsigned({ source: diag.source, sequence: seq, operations: [S.Operation.createClaimableBalance({ asset: assetFromLabel(o.asset), amount: o.amount, claimants: [new S.Claimant(o.destination, S.Claimant.predicateUnconditional())] })], memo: diag.memo }));
    }
    if (o.class === 'op_underfunded') {
      step({
        action: 'operator_tops_up_sender_before_retry', signer: diag.source, signerRole: 'sender/operator', xdr: null,
        why: `Sender ${diag.source} cannot cover ${o.amount} ${o.asset} plus reserves. Top up first; blind retries only burn fees (see evidence: repeated identical underfunded retries on mainnet). No XDR is issued for the top-up itself because the funding source is the operator's choice.`,
      });
    }
  }
  // 2) Re-issue: healthy rolled-back payments + previously failed payments whose
  //    prerequisite is now planned, in batches of <=100 ops, original memo preserved.
  const reissue = [...healthyPays, ...failed.filter(o => o.type === 'payment' && o.class !== 'op_no_destination')];
  for (let i = 0; i < reissue.length; i += 100) {
    const chunk = reissue.slice(i, i + 100);
    emit({
      action: 'sender_reissues_payments', signer: diag.source, signerRole: 'sender/operator',
      why: `Re-issues ${chunk.length} payment(s) from the failed transaction (${healthyPays.length} healthy-but-rolled-back, ${failed.filter(o => o.type === 'payment' && o.class !== 'op_no_destination').length} previously failed) after recipient prerequisites above are signed. Original memo preserved. Verify no duplicate settlement in reconciliation before signing.`,
      payments: chunk.map(o => ({ destination: o.destination, asset: o.asset, amount: o.amount })),
    }, (seq) => buildUnsigned({
      source: diag.source, sequence: String(BigInt(seq) + BigInt(i / 100)), memo: diag.memo,
      operations: chunk.map(o => S.Operation.payment({ destination: o.destination, asset: assetFromLabel(o.asset), amount: o.amount })),
    }));
  }
  return {
    hash: diag.hash, generatedFrom: 'mainnet Horizon read-only diagnosis',
    custody: 'none — SettleBack never holds keys and never submits; each XDR is unsigned and must be reviewed + signed by the named signer',
    steps,
  };
}

// ---------- reconciliation: expected CSV vs on-chain payments ----------
export function parseCsv(text) {
  const [head, ...lines] = text.trim().split(/\r?\n/);
  const cols = head.split(',').map(s => s.trim());
  return lines.filter(l => l.trim()).map(l => {
    const vals = l.split(',').map(s => s.trim());
    return Object.fromEntries(cols.map((c, i) => [c, vals[i] ?? '']));
  });
}
// expected: [{id,destination,asset,amount,memo?}]
// onchain:  [{destination,asset,amount,memo?,hash,successful}] payment records for the operator account
// claimables:[{destination,asset,amount,id}] unclaimed balances sponsored/parked for recipients
export function reconcile(expected, onchain, claimables = []) {
  const key = (d, a, amt) => `${d}|${a}|${Number(amt).toFixed(7)}`;
  const settledPool = new Map(), failedPool = new Map();
  for (const p of onchain) {
    const pool = p.successful ? settledPool : failedPool;
    const k = key(p.destination, p.asset, p.amount);
    if (!pool.has(k)) pool.set(k, []); pool.get(k).push(p);
  }
  const claimPool = new Map();
  for (const c of claimables) { const k = key(c.destination, c.asset, c.amount); if (!claimPool.has(k)) claimPool.set(k, []); claimPool.get(k).push(c); }
  const rows = expected.map(e => {
    const k = key(e.destination, e.asset, e.amount);
    const settled = settledPool.get(k) || [];
    if (settled.length > 1) return { ...e, status: 'duplicate', detail: `${settled.length} successful on-chain payments match this expected row — possible double-pay; hashes: ${settled.map(s => s.hash).join(', ')}` };
    if (settled.length === 1) {
      const memoBad = e.memo && settled[0].memo !== e.memo;
      return { ...e, status: memoBad ? 'settled_memo_mismatch' : 'settled', hash: settled[0].hash, detail: memoBad ? `Paid, but memo "${settled[0].memo ?? ''}" != expected "${e.memo}" — destination may not credit.` : 'Matched exactly one successful payment.' };
    }
    const parked = claimPool.get(k) || [];
    if (parked.length) return { ...e, status: 'stranded_claimable', detail: `Not paid directly; ${parked.length} unclaimed claimable balance(s) parked for recipient: ${parked.map(c => c.id).join(', ')}` };
    const failed = failedPool.get(k) || [];
    if (failed.length) return { ...e, status: 'failed', detail: `${failed.length} failed attempt(s), latest ${failed[0].hash}; run diagnose + plan on it.` };
    return { ...e, status: 'missing', detail: 'No successful, failed, or claimable record matches. Never attempted, or outside the scanned window.' };
  });
  const summary = {};
  for (const r of rows) summary[r.status] = (summary[r.status] || 0) + 1;
  return { rows, summary, expectedCount: expected.length };
}

// ---------- claimable stranded check ----------
export function classifyClaimable(cb, now = new Date()) {
  const preds = cb.claimants.map(c => JSON.stringify(c.predicate));
  const expired = cb.claimants.every(c => c.predicate?.abs_before && new Date(c.predicate.abs_before) < now);
  const ageDays = Math.floor((now - new Date(cb.last_modified_time)) / 86400000);
  return {
    id: cb.id, asset: cb.asset === 'native' ? 'XLM' : cb.asset, amount: cb.amount,
    sponsor: cb.sponsor, claimants: cb.claimants.map(c => c.destination),
    lastModified: cb.last_modified_time, ageDays,
    status: expired ? 'dead_expired_predicate' : ageDays >= 30 ? 'stranded_unclaimed_30d+' : 'awaiting_claim',
    detail: expired ? 'Every claimant predicate has expired; only a clawback-enabled issuer/sponsor path can recover.' :
      ageDays >= 30 ? `Unclaimed for ${ageDays} days; recipient likely never onboarded. Operator should nudge recipient or, if sponsor is also a claimant, reclaim.` :
      'Recently parked; awaiting recipient claim.',
    predicates: preds,
  };
}

// ---------- live Horizon helpers (read-only) ----------
export async function fetchTx(hash, fetchFn = fetch) {
  const r = await fetchFn(`${HORIZON}/transactions/${hash}`);
  if (!r.ok) throw new Error(`Horizon ${r.status} for tx ${hash}`);
  return r.json();
}
export async function sequencesFor(accounts, fetchFn = fetch) {
  const out = {};
  for (const a of [...new Set(accounts)]) { const s = await fetchAccountSeq(a, fetchFn); if (s !== null) out[a] = s; }
  return out;
}
export async function scanRecent({ pages = 10, fetchFn = fetch } = {}) {
  let url = `${HORIZON}/transactions?limit=200&order=desc&include_failed=true`;
  let scanned = 0; const failed = []; let first, last, firstT, lastT;
  for (let p = 0; p < pages; p++) {
    const j = await (await fetchFn(url)).json(); const recs = j._embedded.records;
    if (!recs.length) break;
    scanned += recs.length; first ??= recs[0].ledger; firstT ??= recs[0].created_at;
    last = recs.at(-1).ledger; lastT = recs.at(-1).created_at;
    for (const t of recs) if (!t.successful) failed.push(t);
    url = j._links.next.href;
  }
  const byClass = {}, byRaw = {}; let paymentFamilyFailures = 0;
  for (const t of failed) {
    try {
      const d = diagnoseTx(t);
      for (const o of d.operations) if (o.class !== 'success') {
        byClass[o.class] = (byClass[o.class] || 0) + 1;
        byRaw[o.resultCode] = (byRaw[o.resultCode] || 0) + 1;
        if (/payment/i.test(o.type)) paymentFamilyFailures++;
      }
    } catch { byClass.decode_error = (byClass.decode_error || 0) + 1; }
  }
  return { window: { ledgers: [last, first], from: lastT, to: firstT }, scanned, failed: failed.length,
    failRatePct: +(100 * failed.length / scanned).toFixed(2), paymentFamilyOpFailures: paymentFamilyFailures, byClass, byRaw };
}
export function reportMarkdown(diag, plan) {
  const lines = [`# Recovery report — ${diag.hash}`, '',
    `- Verdict: **${diag.verdict}** · ledger ${diag.ledger} · ${diag.createdAt}`,
    `- Source: \`${diag.source}\` · fee charged: ${diag.feeChargedStroops} stroops · memo: ${diag.memo ?? '(none)'}`,
    `- Operations: ${diag.operationCount} (${diag.healthyCount} healthy, ${diag.failedCount} failed)`,
    `- Failure classes: ${JSON.stringify(diag.failureClasses)}`, ''];
  for (const f of diag.findings) lines.push(`> **${f.kind}** — ${f.detail}`, '');
  lines.push('## Failed operations', '');
  for (const o of diag.operations.filter(o => o.class !== 'success'))
    lines.push(`- op#${o.index} ${o.type} ${o.amount ?? ''} ${o.asset ?? ''} → \`${o.destination ?? ''}\` — **${o.class}** (${o.resultCode}). ${o.explanation}`);
  if (plan) {
    lines.push('', '## Recovery plan (unsigned XDR, human approval per step)', '', `_${plan.custody}_`, '');
    for (const s of plan.steps) lines.push(`### Step ${s.step}: ${s.action}`, `- Signer: \`${s.signer}\` (${s.signerRole})`, `- Why: ${s.why}`,
      s.xdr ? `- Unsigned XDR:\n\n\`\`\`\n${s.xdr}\n\`\`\`` : `- XDR: none — ${s.blocked || 'operator action, see why'}`, '');
  }
  return lines.join('\n');
}
