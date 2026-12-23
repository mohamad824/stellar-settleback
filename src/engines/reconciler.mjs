// Engine 5 — Payout Reconciler. Design rule: matching is ONE-TO-ONE — each
// ledger payment / claimable / failed attempt is consumed by at most one
// expected row. Identical rows beyond the evidence are duplicate, never
// settled (23 Dec 2026 review).
export function parseCsv(text) {
  const [head, ...lines] = text.trim().split(/\r?\n/);
  const cols = head.split(',').map(s => s.trim());
  return lines.filter(l => l.trim()).map(l => {
    const vals = l.split(',').map(s => s.trim());
    return Object.fromEntries(cols.map((c, i) => [c, vals[i] ?? '']));
  });
}
export function reconcile(expected, onchain, claimables = [], { scanWindow = null } = {}) {
  const key = (d, a, amt) => `${d}|${a === 'native' ? 'XLM' : a}|${Number(amt).toFixed(7)}`;
  const settledPool = new Map(), failedPool = new Map(), claimPool = new Map();
  const push = (pool, k, v) => { if (!pool.has(k)) pool.set(k, []); pool.get(k).push(v); };
  for (const p of onchain) push(p.successful ? settledPool : failedPool, key(p.destination, p.asset, p.amount), p);
  for (const c of claimables) push(claimPool, key(c.destination, c.asset, c.amount), c);
  const expectedCount = new Map(), settledCount = new Map(), settledHashes = new Map(), seen = new Map();
  for (const e of expected) { const k = key(e.destination, e.asset, e.amount); expectedCount.set(k, (expectedCount.get(k) || 0) + 1); }
  for (const [k, v] of settledPool) { settledCount.set(k, v.length); settledHashes.set(k, v.map(s => s.hash)); }
  const rows = expected.map(e => {
    const k = key(e.destination, e.asset, e.amount);
    const nth = (seen.get(k) || 0) + 1; seen.set(k, nth);
    const settled = settledPool.get(k) || [];
    if (settled.length) {
      let idx = e.memo ? settled.findIndex(s => s.memo === e.memo) : 0;
      if (idx < 0) idx = 0;
      const [match] = settled.splice(idx, 1);
      const excess = (settledCount.get(k) || 0) - (expectedCount.get(k) || 0);
      if (excess > 0 && nth === expectedCount.get(k))
        return { ...e, status: 'duplicate', hash: match.hash, detail: `${settledCount.get(k)} successful on-chain payments match ${expectedCount.get(k)} expected row(s) — ${excess} excess payment(s), possible double-pay; hashes: ${settledHashes.get(k).join(', ')}` };
      const memoBad = e.memo && match.memo !== e.memo;
      return { ...e, status: memoBad ? 'settled_memo_mismatch' : 'settled', hash: match.hash,
        detail: memoBad ? `Paid, but memo "${match.memo ?? ''}" != expected "${e.memo}" — destination may not credit.` : 'Matched exactly one successful payment (consumed one-to-one).' };
    }
    const parked = claimPool.get(k) || [];
    if (parked.length) { const [c] = parked.splice(0, 1);
      return { ...e, status: 'stranded_claimable', detail: `Not paid directly; unclaimed claimable balance parked for recipient: ${c.id}` }; }
    const failed = failedPool.get(k) || [];
    if (failed.length) { const [f] = failed.splice(0, 1);
      return { ...e, status: 'failed', hash: f.hash, detail: `Failed attempt ${f.hash}; run diagnose + plan on it.` }; }
    if ((settledCount.get(k) || 0) > 0)
      return { ...e, status: 'duplicate', detail: `Identical expected row #${nth}: the ${settledCount.get(k)} successful payment(s) for this destination/asset/amount were already consumed one-to-one by earlier identical row(s). No separate ledger payment exists for this row — duplicate entry or unpaid; operator must verify before any re-issue (Duplicate Guard will block an identical re-send).` };
    return { ...e, status: 'missing', unknown: true,
      detail: scanWindow ? `No record matches inside the scanned ledger window (${scanWindow}). Unknown outside it — not proven settled or failed; widen the scan before re-issuing.`
        : 'No successful, failed, or claimable record matches. Never attempted, or outside the scanned window — unknown, not proven settled or failed.' };
  });
  const summary = {};
  for (const r of rows) summary[r.status] = (summary[r.status] || 0) + 1;
  return { rows, summary, expectedCount: expected.length };
}
export function classifyClaimable(cb, now = new Date()) {
  const expired = cb.claimants.every(c => c.predicate?.abs_before && new Date(c.predicate.abs_before) < now);
  const ageDays = Math.floor((now - new Date(cb.last_modified_time)) / 86400000);
  return { id: cb.id, asset: cb.asset === 'native' ? 'XLM' : cb.asset, amount: cb.amount,
    sponsor: cb.sponsor, claimants: cb.claimants.map(c => c.destination),
    lastModified: cb.last_modified_time, ageDays,
    status: expired ? 'dead_expired_predicate' : ageDays >= 30 ? 'stranded_unclaimed_30d+' : 'awaiting_claim',
    detail: expired ? 'Every claimant predicate has expired; only a clawback-enabled issuer/sponsor path can recover.' :
      ageDays >= 30 ? `Unclaimed for ${ageDays} days; recipient likely never onboarded. Operator should nudge recipient or, if sponsor is also a claimant, reclaim.` :
      'Recently parked; awaiting recipient claim.',
    predicates: cb.claimants.map(c => JSON.stringify(c.predicate)) };
}
