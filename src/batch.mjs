// SettleBack mass mode: thousands of payouts per batch CSV.
// Same six engines, batch-shaped: detect per row, root-cause grouping,
// one recovery plan for the whole batch, duplicate guard across batches,
// per-row reconciliation + summary, batch scenario simulation.
import { reconcile } from './core.mjs';
import { payoutDigest } from './engines.mjs';

// rows: expected CSV rows; onchain/claimables as in reconcile();
// failures: optional diagnosed failed ops [{destination,asset,amount,class,hash}]
export function analyzeBatch(rows, onchain, claimables = [], failures = []) {
  const t0 = performance.now();
  const rec = reconcile(rows, onchain, claimables);
  const failByKey = new Map();
  for (const f of failures) failByKey.set(`${f.destination}|${f.asset}|${Number(f.amount).toFixed(7)}`, f);
  const rootCauses = {};
  for (const r of rec.rows) {
    if (r.status === 'failed' || r.status === 'missing') {
      const f = failByKey.get(`${r.destination}|${r.asset}|${Number(r.amount).toFixed(7)}`);
      r.rootCause = f ? f.class : (r.status === 'missing' ? 'never_attempted_or_outside_window' : 'see_diagnose');
      rootCauses[r.rootCause] = (rootCauses[r.rootCause] || 0) + 1;
    }
  }
  // Duplicate guard across the batch itself + against settled history:
  const seen = new Map(); const intraDuplicates = [];
  for (const r of rows) {
    const d = payoutDigest({ batchId: r.batchId || '', destination: r.destination, asset: r.asset, amount: r.amount, memo: r.memo || '' });
    if (seen.has(d)) intraDuplicates.push({ id: r.id, duplicatesId: seen.get(d), digest: d });
    else seen.set(d, r.id);
  }
  const needsRecovery = rec.rows.filter(r => ['failed', 'missing', 'stranded_claimable'].includes(r.status));
  const blocked = rec.rows.filter(r => r.status === 'duplicate');
  // Recovery plan grouped by root cause / action, chunked to <=100 ops per tx (Stellar limit).
  const groups = {};
  for (const r of needsRecovery) {
    const action = r.status === 'stranded_claimable' ? 'nudge_recipient_to_claim'
      : r.rootCause === 'op_no_trust' ? 'recipient_trustline_then_reissue'
      : r.rootCause === 'op_no_destination' ? 'park_claimable_balance'
      : r.rootCause === 'op_underfunded' ? 'top_up_sender_then_reissue'
      : 'reissue_payment';
    (groups[action] ??= []).push(r.id);
  }
  const planGroups = Object.entries(groups).map(([action, ids]) => ({
    action, rows: ids.length, transactionsNeeded: Math.ceil(ids.length / 100), ids: ids.slice(0, 20),
    note: 'Each transaction is emitted as unsigned XDR for the named signer; Duplicate Guard reservation required per row before signing.',
  }));
  return {
    rows: rec.rows, summary: rec.summary, rootCauses, intraDuplicates,
    recovery: { rowsNeedingRecovery: needsRecovery.length, blockedDuplicates: blocked.length, planGroups },
    performance: { rowsProcessed: rows.length, elapsedMs: +(performance.now() - t0).toFixed(1) },
  };
}

// Batch scenario simulator: what happens if we re-issue the recoverable rows now,
// given current account states? Predicts per-row outcome class without signing.
export function simulateBatch(rows, states, sender) {
  const per = rows.map(r => {
    const dst = states[r.destination];
    if (!dst?.exists) return { id: r.id, predicted: 'op_no_destination' };
    if (r.asset !== 'XLM') {
      const tl = dst.trustlines?.[r.asset];
      if (!tl) return { id: r.id, predicted: 'op_no_trust' };
      if (tl.balance + Number(r.amount) > tl.limit) return { id: r.id, predicted: 'op_line_full' };
    }
    return { id: r.id, predicted: 'success' };
  });
  const byClass = {};
  for (const p of per) byClass[p.predicted] = (byClass[p.predicted] || 0) + 1;
  return { sender, total: per.length, byClass, safeRows: byClass.success || 0,
    detail: `${byClass.success || 0}/${per.length} rows predicted to land now; the rest need their prerequisite step first (trustline / claimable park) or they roll back their whole 100-op chunk.` };
}
