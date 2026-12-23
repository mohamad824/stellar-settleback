// Engine 2 — Root Cause Engine. Decodes envelope + result XDR (fee-bump inner
// included), classifies every operation, preserves raw codes as evidence.
import * as S from '@stellar/stellar-sdk';
import { HORIZON, NETWORK } from '../horizon.mjs';
const CLASS = {
  paymentNoTrust:'op_no_trust', paymentSrcNoTrust:'op_src_no_trust', paymentUnderfunded:'op_underfunded',
  paymentLineFull:'op_line_full', paymentNoDestination:'op_no_destination', paymentNotAuthorized:'op_not_authorized',
  pathPaymentStrictSendNoTrust:'op_no_trust', pathPaymentStrictSendSrcNoTrust:'op_src_no_trust',
  pathPaymentStrictSendUnderfunded:'op_underfunded', pathPaymentStrictSendLineFull:'op_line_full',
  pathPaymentStrictSendNoDestination:'op_no_destination', pathPaymentStrictSendUnderDestmin:'op_under_destmin',
  pathPaymentStrictSendTooFewOffers:'op_too_few_offers', pathPaymentStrictReceiveNoTrust:'op_no_trust',
  pathPaymentStrictReceiveSrcNoTrust:'op_src_no_trust', pathPaymentStrictReceiveUnderfunded:'op_underfunded',
  pathPaymentStrictReceiveLineFull:'op_line_full', pathPaymentStrictReceiveNoDestination:'op_no_destination',
  pathPaymentStrictReceiveOverSendmax:'op_over_sendmax', pathPaymentStrictReceiveTooFewOffers:'op_too_few_offers',
  createAccountUnderfunded:'op_underfunded', createAccountLowReserve:'op_low_reserve',
  createAccountAlreadyExist:'op_already_exist', changeTrustInvalidLimit:'op_invalid_limit',
  changeTrustLowReserve:'op_low_reserve', changeTrustNoIssuer:'op_no_issuer', manageSellOfferUnderfunded:'op_underfunded',
  manageBuyOfferUnderfunded:'op_underfunded', manageSellOfferLowReserve:'op_low_reserve',
  manageBuyOfferLowReserve:'op_low_reserve', manageSellOfferNotFound:'op_offer_not_found',
  manageBuyOfferNotFound:'op_offer_not_found', manageSellOfferCrossSelf:'op_cross_self', manageBuyOfferCrossSelf:'op_cross_self', claimClaimableBalanceNoTrust:'op_no_trust',
  claimClaimableBalanceLineFull:'op_line_full', claimClaimableBalanceDoesNotExist:'op_claimable_missing',
  invokeHostFunctionTrapped:'op_contract_trapped', opNoAccount:'op_no_account', opBadAuth:'op_bad_auth',
};
export const EXPLAIN = {
  op_no_trust:'Destination has no trustline for this asset, so the payment cannot land. Funds never left the sender; the whole transaction failed atomically.',
  op_src_no_trust:'Sender has no trustline for the asset it tried to send.',
  op_underfunded:'Sender balance (minus reserves and liabilities) is below the payment amount. Retrying unchanged will fail again and burn a fee each time.',
  op_line_full:'Destination trustline limit would be exceeded. The recipient must raise the limit or spend down before this payment can land.',
  op_no_destination:'Destination account does not exist on-chain. A plain payment cannot create it; use createAccount (XLM) or a claimable balance.',
  op_not_authorized:'Asset issuer authorization is required (AUTH_REQUIRED) and the destination trustline is not authorized.',
  op_under_destmin:'Path payment would deliver less than destMin at current liquidity/prices.',
  op_over_sendmax:'Path payment would cost more than sendMax at current liquidity/prices.',
  op_too_few_offers:'No viable payment path in the order book right now.',
  op_low_reserve:'Account cannot cover the base reserve for the new entry (trustline/offer/account).',
  op_invalid_limit:'Trustline limit is below the current balance or otherwise invalid.',
  op_offer_not_found:'Offer no longer exists (filled or cancelled).',
  op_claimable_missing:'Claimable balance does not exist (already claimed or clawed back).',
  op_contract_trapped:'Soroban contract invocation trapped.',
  op_no_account:'Operation source account does not exist.',
  op_bad_auth:'Missing or insufficient signatures for the operation source.',
  op_already_exist:'Destination account already exists.',
  op_no_issuer:'Asset issuer account does not exist, so no trustline can be created for it.',
  op_cross_self:'Offer would cross an existing offer from the same account.',
  success:'Operation would have succeeded, but Stellar transactions are atomic: one failed operation rolls back every operation in the transaction.',
  unknown:'Unclassified result code; raw code preserved for manual review.',
};
// Failure family by RAW result code prefix (23 Dec 2026 correction):
// op_underfunded alone mixes payout failures with trading-offer failures
// (manageSellOfferUnderfunded / manageBuyOfferUnderfunded are trading, not
// payout pain). Payout-relevant counts must filter by family first.
export function failureFamily(rawCode = '') {
  if (/^pathPayment/.test(rawCode)) return 'path_payment';
  if (/^payment/.test(rawCode)) return 'payment';
  if (/^createAccount/.test(rawCode)) return 'create_account';
  if (/^(manageSellOffer|manageBuyOffer|createPassiveSellOffer)/.test(rawCode)) return 'trading_offer';
  if (/^(createClaimableBalance|claimClaimableBalance)/.test(rawCode)) return 'claimable';
  if (/^changeTrust/.test(rawCode)) return 'trustline';
  if (/^invokeHostFunction/.test(rawCode)) return 'contract';
  return 'other';
}
export const PAYOUT_FAMILIES = ['payment', 'path_payment', 'create_account'];
export const PAYOUT_CLASSES = ['op_underfunded', 'op_no_destination', 'op_no_trust', 'op_line_full', 'op_not_authorized'];
export const PAYOUT_DEFINITION = 'payout-relevant = raw result codes in the payment, path-payment, or create-account families whose class is op_underfunded, op_no_destination, op_no_trust, op_line_full, or op_not_authorized; trading-offer failures (manageSellOffer*/manageBuyOffer*/createPassiveSellOffer*), claimable/trustline/contract failures, and slippage guards (op_under_destmin/op_over_sendmax/op_too_few_offers) are excluded';
export function isPayoutRelevantRaw(rawCode) {
  return PAYOUT_FAMILIES.includes(failureFamily(rawCode)) && PAYOUT_CLASSES.includes(classify(rawCode));
}
// Filtered payout breakdown from a raw-code histogram {rawCode: count}.
export function payoutBreakdown(byRaw = {}) {
  const byClass = Object.fromEntries(PAYOUT_CLASSES.map(c => [c, 0]));
  const byFamily = {}; let total = 0;
  for (const [raw, n] of Object.entries(byRaw)) {
    const fam = failureFamily(raw);
    byFamily[fam] = (byFamily[fam] || 0) + n;
    if (isPayoutRelevantRaw(raw)) { byClass[classify(raw)] += n; total += n; }
  }
  return { definition: PAYOUT_DEFINITION, byClass, total, byFamily,
    tradingOfferFailures: byFamily.trading_offer || 0,
    tradingOfferUnderfunded: (byRaw.manageSellOfferUnderfunded || 0) + (byRaw.manageBuyOfferUnderfunded || 0) +
      (byRaw.createPassiveSellOfferUnderfunded || 0) };
}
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
export function decodeResultCodes(resultXdr) {
  const r = S.xdr.TransactionResult.fromXDR(resultXdr, 'base64');
  // SDK >=14 XDR objects are plain: {result:{type,results:[{type,tr:{type,
  // <kind>Result:{type}}}]}}; SDK 13 used accessor methods. Support both so
  // the vendored browser bundle and Node SDK can differ during upgrades.
  const plain = r.result && typeof r.result === 'object';
  let res = plain ? r.result : r.result();
  const txCode = plain ? res.type : res.switch().name;
  if (txCode === 'txFeeBumpInnerFailed')
    res = plain ? res.innerResultPair.result.result : res.innerResultPair().result().result();
  let ops = [];
  try {
    const list = plain ? (res.results || []) : res.results();
    ops = list.map(o => {
      if (plain) {
        if (o.type !== 'opInner') return { raw: o.type };
        const kind = o.tr.type;
        return { kind, raw: o.tr[kind + 'Result'].type };
      }
      if (o.switch().name !== 'opInner') return { raw: o.switch().name };
      const tr = o.tr(); const kind = tr.switch().name;
      return { kind, raw: tr[kind + 'Result']().switch().name };
    });
  } catch { /* tx-level failure, no op results */ }
  return { txCode, ops };
}
const assetLabel = a => !a ? null : a.isNative() ? 'XLM' : `${a.code}:${a.issuer}`;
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
  const memo = tx.memo.type === 'none' ? null : tx.memo.value instanceof Uint8Array ? new TextDecoder().decode(tx.memo.value) : String(tx.memo.value ?? '');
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
  return { hash: record.hash, successful: !!record.successful, ledger: record.ledger,
    createdAt: record.created_at, source: tx.source, feeChargedStroops: record.fee_charged,
    memo, txResultCode: txCode, operationCount: operations.length,
    failedCount: failed.length, healthyCount: operations.length - failed.length,
    failureClasses: byClass, operations, findings,
    verdict: record.successful ? 'settled' : failed.length ? 'failed' : `failed_at_tx_level:${txCode}` };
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
  const byClass = {}, byRaw = {}, byFamily = {}; let paymentFamilyFailures = 0;
  for (const t of failed) { try {
    const d = diagnoseTx(t);
    for (const o of d.operations) if (o.class !== 'success') {
      byClass[o.class] = (byClass[o.class] || 0) + 1;
      byRaw[o.resultCode] = (byRaw[o.resultCode] || 0) + 1;
      const fam = failureFamily(o.resultCode);
      byFamily[fam] = (byFamily[fam] || 0) + 1;
      if (fam === 'payment' || fam === 'path_payment') paymentFamilyFailures++;
    } } catch { /* undecodable record skipped, counted in scanned */ } }
  return { scanned, failedTransactions: failed.length, failureRate: scanned ? +(failed.length / scanned).toFixed(4) : 0,
    ledgerRange: [last, first], timeRange: [lastT, firstT], failureClasses: byClass, rawCodes: byRaw,
    failureFamilies: byFamily, payout: payoutBreakdown(byRaw), paymentFamilyFailures };
}
