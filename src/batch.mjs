// Mass mode — thousands of payouts per batch CSV, same six engines.
// Reconciliation status itself reflects one-to-one matching; intra-batch
// duplicates are also listed explicitly for the operator.
import { reconcile } from './engines/reconciler.mjs';
import { payoutDigest, payoutKey } from './engines/guard.mjs';
export { simulateBatch } from './engines/simulator.mjs';
export function analyzeBatch(rows, onchain, claimables = [], failures = []) {
  const t0 = performance.now();
  const rec = reconcile(rows, onchain, claimables);
  const failByKey = new Map(failures.map(f => [`${f.destination}|${f.asset}|${Number(f.amount).toFixed(7)}`, f]));
  const rootCauses = {};
  for (const r of rec.rows) if (r.status === 'failed' || r.status === 'missing') {
    const f = failByKey.get(`${r.destination}|${r.asset}|${Number(r.amount).toFixed(7)}`);
    r.rootCause = f ? f.class : (r.status === 'missing' ? 'never_attempted_or_outside_window' : 'see_diagnose');
    rootCauses[r.rootCause] = (rootCauses[r.rootCause] || 0) + 1;
  }
  const seen = new Map(), intraDuplicates = [];
  for (const r of rows) {
    // Intra-batch identity: sender+idempotency key when the row carries one
    // (CSV column idempotency_key), else attribute similarity within this batch.
    const d = payoutKey({ sender: r.sender, idempotencyKey: r.idempotencyKey || r.idempotency_key })
      ?? payoutDigest({ destination: r.destination, asset: r.asset, amount: r.amount, memo: r.memo || '' });
    if (seen.has(d)) intraDuplicates.push({ id: r.id, duplicatesId: seen.get(d), digest: d });
    else seen.set(d, r.id);
  }
  const needsRecovery = rec.rows.filter(r => ['failed', 'missing', 'stranded_claimable'].includes(r.status));
  const groups = {};
  for (const r of needsRecovery) {
    const action = r.status === 'stranded_claimable' ? 'nudge_recipient_to_claim'
      : r.rootCause === 'op_no_trust' ? 'recipient_trustline_then_reissue'
      : r.rootCause === 'op_no_destination' ? 'park_claimable_balance'
      : r.rootCause === 'op_underfunded' ? 'top_up_sender_then_reissue' : 'reissue_payment';
    (groups[action] ??= []).push(r.id);
  }
  return { rows: rec.rows, summary: rec.summary, rootCauses, intraDuplicates,
    recovery: { rowsNeedingRecovery: needsRecovery.length,
      blockedDuplicates: rec.rows.filter(r => r.status === 'duplicate').length,
      planGroups: Object.entries(groups).map(([action, ids]) => ({ action, rows: ids.length,
        transactionsNeeded: Math.ceil(ids.length / 100), ids: ids.slice(0, 20),
        note: 'Each transaction is emitted as unsigned XDR for the named signer; Duplicate Guard reservation required per row before signing.' })) },
    performance: { rowsProcessed: rows.length, elapsedMs: +(performance.now() - t0).toFixed(1) } };
}
