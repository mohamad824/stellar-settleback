// Engine 6 — Recovery Simulator. Predicts result codes before anyone signs.
// Design rule: sender-side reality always checked — balance accumulated
// across the batch/plan, per-op fee, minimum reserve, asset authorization.
// Unknown sender state is never predicted success (23 Dec 2026 review).
const RESERVE = 0.5, FEE_XLM = 0.00001;
const minReserve = a => RESERVE * (2 + (a?.subentryCount ?? 0));
function simulatePayment(source, p, states, spend) {
  const src = states[source], dst = states[p.destination];
  if (!dst?.exists) return 'op_no_destination';
  if (!src?.exists) return 'sender_state_unknown';
  const amount = Number(p.amount);
  if (p.asset === 'XLM') {
    if (spend.xlm - amount - FEE_XLM < minReserve(src)) return 'op_underfunded';
    spend.xlm -= amount + FEE_XLM; return 'success';
  }
  const tl = dst.trustlines?.[p.asset];
  if (!tl) return 'op_no_trust';
  if (tl.authorized === false || src.trustlines?.[p.asset]?.authorized === false) return 'op_not_authorized';
  const lk = `${p.destination}|${p.asset}`;
  if (tl.balance + (spend.line[lk] || 0) + amount > tl.limit) return 'op_line_full';
  if ((spend.balances[p.asset] ?? 0) < amount) return 'op_underfunded';
  if (spend.xlm - FEE_XLM < minReserve(src)) return 'op_low_reserve';
  spend.balances[p.asset] -= amount; spend.line[lk] = (spend.line[lk] || 0) + amount; spend.xlm -= FEE_XLM;
  return 'success';
}
const newSpend = src => ({ xlm: Number(src?.xlm ?? 0), balances: { ...(src?.balances || {}) }, line: {} });
export function simulatePlan(plan, states) {
  const work = JSON.parse(JSON.stringify(states));
  const spends = {};
  const results = plan.steps.map(s => {
    if (s.action === 'recipient_adds_trustline' || s.action === 'recipient_raises_trustline_limit') {
      const m = s.why.match(/trustline for (\S+)|limit on (\S+)/);
      const asset = m?.[1] || m?.[2];
      const acct = work[s.signer] ??= { exists: true, xlm: 0, balances: {}, trustlines: {} };
      const isNew = asset && !acct.trustlines[asset];
      const ok = acct.exists && acct.xlm >= minReserve(acct) + (isNew ? RESERVE : 0);
      if (ok && asset) { acct.trustlines[asset] = { limit: Number.MAX_SAFE_INTEGER, balance: acct.trustlines[asset]?.balance ?? 0, authorized: true };
        if (isNew) acct.subentryCount = (acct.subentryCount ?? 0) + 1; }
      return { step: s.step, action: s.action, predicted: ok ? 'success' : 'op_low_reserve',
        detail: ok ? 'Recipient can cover the trustline reserve; prerequisite will land.' : 'Recipient XLM cannot cover the additional 0.5 XLM reserve; fund the recipient first or park a claimable balance.' };
    }
    if (s.action === 'sender_parks_claimable_for_missing_account') {
      // Destination need not exist, but the SENDER must fund it: balance
      // accumulated across steps, fee, +0.5 XLM claimable reserve subentry,
      // asset authorization. Unknown sender state is never success.
      const src = work[s.signer];
      if (!src?.exists) return { step: s.step, action: s.action, predicted: 'sender_state_unknown',
        detail: 'Sender state unknown; claimable parking cannot be predicted success.' };
      spends[s.signer] ??= newSpend(src);
      const spend = spends[s.signer];
      for (const p of s.payments || []) {
        const amount = Number(p.amount);
        if (p.asset !== 'XLM' && src.trustlines?.[p.asset]?.authorized === false)
          return { step: s.step, action: s.action, predicted: 'op_not_authorized', detail: `Sender not authorized for ${p.asset}.` };
        if (p.asset === 'XLM' && spend.xlm - amount - FEE_XLM < minReserve(src) + RESERVE)
          return { step: s.step, action: s.action, predicted: 'op_underfunded', detail: 'Sender XLM cannot cover claimable amount + fee + 0.5 XLM reserve.' };
        if (p.asset !== 'XLM' && (spend.balances[p.asset] ?? 0) < amount)
          return { step: s.step, action: s.action, predicted: 'op_underfunded', detail: `Sender ${p.asset} balance insufficient for claimable amount.` };
        if (p.asset !== 'XLM' && spend.xlm - FEE_XLM < minReserve(src) + RESERVE)
          return { step: s.step, action: s.action, predicted: 'op_low_reserve', detail: 'Sender XLM cannot cover fee + 0.5 XLM claimable reserve.' };
        if (p.asset === 'XLM') spend.xlm -= amount + FEE_XLM;
        else { spend.balances[p.asset] -= amount; spend.xlm -= FEE_XLM; }
        src.subentryCount = (src.subentryCount ?? 0) + 1;
      }
      return { step: s.step, action: s.action, predicted: 'success',
        detail: 'Claimable parking funded: sender balance/fee/reserve/authorization checked; destination need not exist.' };
    }
    if (s.action === 'sender_reissues_payments') {
      spends[s.signer] ??= newSpend(work[s.signer]);
      const per = (s.payments || []).map(p => ({ ...p, predicted: simulatePayment(s.signer, p, work, spends[s.signer]) }));
      const bad = per.filter(p => p.predicted !== 'success');
      return { step: s.step, action: s.action, predicted: bad.length ? 'would_fail_atomically' : 'success',
        detail: bad.length ? `${bad.length}/${per.length} payments would still fail (${[...new Set(bad.map(b => b.predicted))].join(', ')}); signing now would roll back the whole batch again.` :
          `All ${per.length} payments predicted to land against current state (sender balance/fees/reserve/authorization checked).`, payments: per };
    }
    return { step: s.step, action: s.action, predicted: 'operator_action', detail: 'Human/operator step; nothing to simulate on-chain.' };
  });
  return { safeToSign: results.every(r => ['success', 'operator_action'].includes(r.predicted)), results };
}
export function simulateBatch(rows, states, sender) {
  const spend = newSpend(states[sender]);
  const per = rows.map(r => ({ id: r.id, predicted: simulatePayment(sender, r, states, spend) }));
  const byClass = {};
  for (const p of per) byClass[p.predicted] = (byClass[p.predicted] || 0) + 1;
  return { sender, total: per.length, byClass, safeRows: byClass.success || 0, rows: per,
    detail: `${byClass.success || 0}/${per.length} rows predicted to land now (sender balance accumulated across batch, fees, reserve, and authorization checked); the rest need their prerequisite/funding step first or they roll back their whole 100-op chunk.` };
}
