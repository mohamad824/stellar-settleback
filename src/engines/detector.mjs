// Engine 1 — Failure Detector. A submitted payment is settled, failed
// on-chain, expired-never-landed, or UNCERTAIN (not found, timebounds alive).
// Uncertain is never called safe-to-retry: the original may still land.
import { HORIZON } from '../horizon.mjs';
export function classifyTxStatus({ record, submittedAt, maxTime, now = new Date() }) {
  if (record) return record.successful
    ? { status: 'settled', safeToRetry: false, detail: `Settled in ledger ${record.ledger}. Retrying would double-pay.` }
    : { status: 'failed_on_chain', safeToRetry: true, detail: `Failed on-chain in ledger ${record.ledger}; fee ${record.fee_charged} stroops charged, no funds moved. Safe to plan recovery.` };
  if (maxTime && now.getTime() / 1000 > Number(maxTime))
    return { status: 'expired_never_landed', safeToRetry: true, detail: 'Not found on Horizon and timebounds have expired; the transaction can never land now. Safe to re-issue (through Duplicate Guard).' };
  const age = submittedAt ? ` ${Math.round((now - new Date(submittedAt)) / 1000)}s after submission` : '';
  return { status: 'uncertain_held', safeToRetry: false,
    detail: `Not found on Horizon${age} and timebounds not yet expired. It may still land. DO NOT retry yet — wait for expiry or on-chain proof, then re-check.` };
}
export async function detectTx(hash, { submittedAt, maxTime, fetchFn = fetch } = {}) {
  const r = await fetchFn(`${HORIZON}/transactions/${hash}`);
  if (r.status === 404) return { hash, ...classifyTxStatus({ record: null, submittedAt, maxTime }) };
  if (!r.ok) throw new Error(`Horizon ${r.status}`);
  return { hash, ...classifyTxStatus({ record: await r.json(), submittedAt, maxTime }) };
}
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
