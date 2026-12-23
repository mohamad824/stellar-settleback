// Engine 4 — Duplicate Guard. Design rules (23 Dec 2026 review, by construction):
//  * digest = destination|asset|amount|memo — batchId is NOT in the digest, so
//    the same payout under another batch still collides (cross-batch guard).
//  * every path uses the payout's REAL memo (per-payment, else plan memo).
//  * a settled record can never be released — it is permanent proof of payment.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
export function payoutDigest({ destination, asset, amount, memo = '' }) {
  return createHash('sha256').update([destination, asset, Number(amount).toFixed(7), memo ?? ''].join('|')).digest('hex');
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
  release(payout) {
    const d = payoutDigest(payout); const e = this.state[d];
    if (e?.status === 'settled')
      return { digest: d, released: false, detail: `Refused: payout already settled (tx ${e.hash}); settled records can never be released.` };
    delete this.state[d]; this.#save(); return { digest: d, released: true };
  }
}
export function guardPlan(plan, onchainSettled, guard) {
  const verdicts = [];
  for (const s of plan.steps) for (const p of s.payments || []) {
    const already = onchainSettled.some(o => o.destination === p.destination && o.asset === p.asset && Number(o.amount) === Number(p.amount));
    const g = guard ? guard.check({ ...p, memo: p.memo ?? plan.memo ?? '' }) : { allowed: true };
    verdicts.push({ ...p, verdict: already ? 'BLOCK_already_settled_on_chain' : !g.allowed ? 'BLOCK_guard_reservation' : 'clear',
      detail: already ? 'A successful on-chain payment already matches; re-issuing would double-pay.' : g.detail });
  }
  return { clear: verdicts.every(v => v.verdict === 'clear'), verdicts };
}
