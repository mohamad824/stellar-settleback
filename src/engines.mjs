// SettleBack engines 1, 4, 6: Failure Detector, Duplicate Guard, Recovery Simulator.
// (2 Root Cause Engine, 3 Recovery Planner, 5 Payout Reconciler live in core.mjs.)
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { HORIZON } from './core.mjs';

// ---------- 1. Failure Detector ----------
// A submitted payment can be: settled, failed (on-chain, fee charged), or UNCERTAIN
// (not found — still in flight, dropped, or never submitted). Uncertain is the
// dangerous state: retrying blind can double-pay if the original later lands.
// Detector rule: never call a payment "failed" (safe to retry) until the ledger
// has closed past its timebounds, or Horizon proves it failed on-chain.
export function classifyTxStatus({ record, submittedAt, maxTime, now = new Date() }) {
  if (record) return record.successful
    ? { status: 'settled', safeToRetry: false, detail: `Settled in ledger ${record.ledger}. Retrying would double-pay.` }
    : { status: 'failed_on_chain', safeToRetry: true, detail: `Failed on-chain in ledger ${record.ledger}; fee ${record.fee_charged} stroops charged, no funds moved. Safe to plan recovery.` };
  const ageSec = submittedAt ? (now - new Date(submittedAt)) / 1000 : null;
  if (maxTime && now.getTime() / 1000 > Number(maxTime))
    return { status: 'expired_never_landed', safeToRetry: true, detail: 'Not found on Horizon and timebounds have expired; the transaction can never land now. Safe to re-issue (through Duplicate Guard).' };
  return { status: 'uncertain_held', safeToRetry: false,
    detail: `Not found on Horizon${ageSec !== null ? ` ${Math.round(ageSec)}s after submission` : ''} and timebounds not yet expired. It may still land. DO NOT retry yet — wait for expiry or on-chain proof, then re-check.` };
}
export async function detectTx(hash, { submittedAt, maxTime, fetchFn = fetch } = {}) {
  const r = await fetchFn(`${HORIZON}/transactions/${hash}`);
  if (r.status === 404) return { hash, ...classifyTxStatus({ record: null, submittedAt, maxTime }) };
  if (!r.ok) throw new Error(`Horizon ${r.status}`);
  const record = await r.json();
  return { hash, ...classifyTxStatus({ record, submittedAt, maxTime }) };
}
// Batch detector: flag retry storms (same source→destination asset amount failing repeatedly).
export function detectRetryStorms(failedPayments, { threshold = 3 } = {}) {
  const groups = new Map();
  for (const p of failedPayments) {
    const k = `${p.source}->${p.destination}|${p.asset}|${p.amount}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(p);
  }
  return [...groups.entries()].filter(([, v]) => v.length >= threshold)
    .map(([k, v]) => ({ pattern: k, attempts: v.length, hashes: v.map(x => x.hash),
      detail: `${v.length} identical failed attempts. Each burned a fee; the root cause was never fixed between retries. Stop, diagnose, then plan.` }))
    .sort((a, b) => b.attempts - a.attempts);
}

// ---------- 4. Duplicate Guard ----------
// Idempotency reservation: before any re-issue is signed, reserve a digest of
// (batchId, destination, asset, amount, memo). A second reservation of the same
// digest — or a digest already marked settled — is blocked, so the same payout
// cannot be sent twice by two operators, two retries, or a crash-restart.
export function payoutDigest({ batchId = '', destination, asset, amount, memo = '' }) {
  return createHash('sha256').update([batchId, destination, asset, Number(amount).toFixed(7), memo].join('|')).digest('hex');
}
export class DuplicateGuard {
  constructor(file) { this.file = file; this.state = file && existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {}; }
  #save() { if (this.file) writeFileSync(this.file, JSON.stringify(this.state, null, 2)); }
  check(payout) {
    const d = payoutDigest(payout); const e = this.state[d];
    if (!e) return { digest: d, allowed: true, detail: 'No prior reservation or settlement for this payout.' };
    return { digest: d, allowed: false, existing: e,
      detail: e.status === 'settled' ? `Already settled (tx ${e.hash}); sending again would double-pay.` :
        `Already reserved by ${e.reservedBy} at ${e.reservedAt}; a second send would risk double-pay.` };
  }
  reserve(payout, reservedBy = 'operator') {
    const c = this.check(payout);
    if (!c.allowed) return { ...c, reserved: false };
    this.state[c.digest] = { status: 'reserved', reservedBy, reservedAt: new Date().toISOString(), payout };
    this.#save();
    return { ...c, reserved: true, detail: 'Reserved. Only this reservation may proceed to signing.' };
  }
  markSettled(payout, hash) {
    const d = payoutDigest(payout);
    this.state[d] = { ...(this.state[d] || {}), status: 'settled', hash, settledAt: new Date().toISOString(), payout };
    this.#save(); return { digest: d, status: 'settled', hash };
  }
  release(payout) { const d = payoutDigest(payout); delete this.state[d]; this.#save(); return { digest: d, released: true }; }
}
// Cross-check a recovery plan's re-issue payments against on-chain settlements + guard.
export function guardPlan(plan, onchainSettled, guard, batchId = '') {
  const verdicts = [];
  for (const s of plan.steps) for (const p of s.payments || []) {
    const already = onchainSettled.some(o => o.destination === p.destination && o.asset === p.asset && Number(o.amount) === Number(p.amount));
    const g = guard ? guard.check({ batchId, ...p, memo: '' }) : { allowed: true };
    verdicts.push({ ...p, verdict: already ? 'BLOCK_already_settled_on_chain' : !g.allowed ? 'BLOCK_guard_reservation' : 'clear',
      detail: already ? 'A successful on-chain payment already matches; re-issuing would double-pay.' : g.detail });
  }
  return { clear: verdicts.every(v => v.verdict === 'clear'), verdicts };
}

// ---------- 6. Recovery Simulator ----------
// Predicts, per planned step, the result code each operation would get against a
// snapshot of current account state — before anyone signs. State shape:
// { [account]: { exists, xlm, balances:{asset:amount}, trustlines:{asset:{limit,balance}} } }
// Fetched live from Horizon by fetchAccountStates(), or injected in tests/demo.
export async function fetchAccountStates(accounts, fetchFn = fetch) {
  const out = {};
  for (const a of [...new Set(accounts)]) {
    const r = await fetchFn(`${HORIZON}/accounts/${a}`);
    if (!r.ok) { out[a] = { exists: false, xlm: 0, balances: {}, trustlines: {} }; continue; }
    const j = await r.json(); const balances = {}, trustlines = {}; let xlm = 0;
    for (const b of j.balances) {
      if (b.asset_type === 'native') xlm = Number(b.balance);
      else { const k = `${b.asset_code}:${b.asset_issuer}`; balances[k] = Number(b.balance); trustlines[k] = { limit: Number(b.limit), balance: Number(b.balance) }; }
    }
    out[a] = { exists: true, xlm, balances, trustlines, subentryCount: j.subentry_count };
  }
  return out;
}
const RESERVE = 0.5;
function simulatePayment(source, p, states) {
  const src = states[source], dst = states[p.destination];
  if (!dst?.exists) return 'op_no_destination';
  if (p.asset === 'XLM') {
    const spendable = (src?.xlm ?? 0) - RESERVE * (2 + (src?.subentryCount ?? 0));
    return spendable >= Number(p.amount) ? 'success' : 'op_underfunded';
  }
  const tl = dst.trustlines?.[p.asset];
  if (!tl) return 'op_no_trust';
  if (tl.balance + Number(p.amount) > tl.limit) return 'op_line_full';
  if ((src?.balances?.[p.asset] ?? 0) < Number(p.amount)) return 'op_underfunded';
  return 'success';
}
export function simulatePlan(plan, states) {
  // Apply planned trustline steps to a working copy so later steps see their effect.
  const work = JSON.parse(JSON.stringify(states));
  const results = plan.steps.map(s => {
    if (s.action === 'recipient_adds_trustline' || s.action === 'recipient_raises_trustline_limit') {
      const m = s.why.match(/trustline for (\S+)|limit on (\S+)/);
      const asset = m?.[1] || m?.[2];
      const acct = work[s.signer] ??= { exists: true, xlm: 0, balances: {}, trustlines: {} };
      const canAffordReserve = acct.exists && acct.xlm >= RESERVE * (2 + (acct.subentryCount ?? 0)) + (acct.trustlines[asset] ? 0 : RESERVE);
      if (canAffordReserve && asset) acct.trustlines[asset] = { limit: Number.MAX_SAFE_INTEGER, balance: acct.trustlines[asset]?.balance ?? 0 };
      return { step: s.step, action: s.action, predicted: canAffordReserve ? 'success' : 'op_low_reserve',
        detail: canAffordReserve ? 'Recipient can cover the trustline reserve; prerequisite will land.' : 'Recipient XLM cannot cover the additional 0.5 XLM reserve; fund the recipient first or park a claimable balance.' };
    }
    if (s.action === 'sender_parks_claimable_for_missing_account')
      return { step: s.step, action: s.action, predicted: 'success', detail: 'Claimable balances do not require the destination account to exist.' };
    if (s.action === 'sender_reissues_payments') {
      const per = (s.payments || []).map(p => ({ ...p, predicted: simulatePayment(s.signer, p, work) }));
      const bad = per.filter(p => p.predicted !== 'success');
      return { step: s.step, action: s.action, predicted: bad.length ? 'would_fail_atomically' : 'success',
        detail: bad.length ? `${bad.length}/${per.length} payments would still fail (${[...new Set(bad.map(b => b.predicted))].join(', ')}); signing now would roll back the whole batch again.` :
          `All ${per.length} payments predicted to land against current state.`, payments: per };
    }
    return { step: s.step, action: s.action, predicted: 'operator_action', detail: 'Human/operator step; nothing to simulate on-chain.' };
  });
  return { safeToSign: results.every(r => ['success', 'operator_action'].includes(r.predicted)), results };
}
