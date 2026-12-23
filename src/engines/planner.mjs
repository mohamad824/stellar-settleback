// Engine 3 — Recovery Planner. Safest ordered sequence, unsigned XDR per
// signer, human approval per step. Design rule: emit() is the SINGLE source
// of sequence increments (per signer, in order) — chunk callbacks never add
// their own offset, so >100-payment plans stay consecutive (23 Dec review).
import * as S from '@stellar/stellar-sdk';
import { NETWORK } from '../horizon.mjs';
import { simulatePlan } from './simulator.mjs';
import { guardPlan } from './guard.mjs';
export function assetFromLabel(label) {
  if (!label || label === 'XLM') return S.Asset.native();
  const [code, issuer] = label.split(':'); return new S.Asset(code, issuer);
}
export function buildUnsigned({ source, sequence, operations, memo, networkPassphrase = NETWORK }) {
  let b = new S.TransactionBuilder(new S.Account(source, sequence),
    { fee: String(100 * operations.length), networkPassphrase });
  for (const op of operations) b = b.addOperation(op);
  if (memo) b = b.addMemo(S.Memo.text(String(memo).slice(0, 28)));
  return b.setTimeout(7 * 24 * 3600).build().toEnvelope().toXDR('base64');
}
export function recoveryPlan(diag, { sequences = {}, networkPassphrase = NETWORK } = {}) {
  const steps = []; let n = 0;
  const step = s => steps.push({ step: ++n, requiresHumanApproval: true, signed: false, ...s });
  const offset = {};
  const emit = (s, build) => {
    const base = sequences[s.signer] ?? null;
    if (base === null) return step({ ...s, xdr: null, blocked: `Sequence for signer ${s.signer} unavailable (account missing or not fetched); fetch it before building XDR.` });
    const seq = String(BigInt(base) + BigInt(offset[s.signer] || 0));
    try { const r = step({ ...s, sequenceUsed: seq, xdr: build(seq) }); offset[s.signer] = (offset[s.signer] || 0) + 1; return r; }
    catch (e) { return step({ ...s, xdr: null, blocked: `XDR build failed: ${e.message}` }); }
  };
  const failed = diag.operations.filter(o => o.class !== 'success');
  const healthyPays = diag.operations.filter(o => o.class === 'success' && o.type === 'payment');
  const seen = new Set();
  // Aggregate claimable parking per destination+asset: two failed payments
  // 5 + 7 XLM to one missing account park ONE claimable of 12 — never dedup
  // the second amount away.
  const claimableTotals = new Map();
  for (const o of failed) if (o.class === 'op_no_destination' && o.destination && o.asset) {
    const k = `${o.destination}:${o.asset}`;
    const cur = claimableTotals.get(k) || { stroops: 0n, count: 0 };
    cur.stroops += BigInt(Math.round(Number(o.amount) * 1e7)); cur.count++;
    claimableTotals.set(k, cur);
  }
  const fmt = st => `${st / 10000000n}.${String(st % 10000000n).padStart(7, '0')}`;
  for (const o of failed) {
    if (!o.destination || !o.asset) continue;
    const key = `${o.class}:${o.destination}:${o.asset}`;
    if (seen.has(key)) continue; seen.add(key);
    if (o.class === 'op_no_trust' || o.class === 'op_line_full') {
      emit({ action: o.class === 'op_no_trust' ? 'recipient_adds_trustline' : 'recipient_raises_trustline_limit',
        signer: o.destination, signerRole: 'recipient',
        why: `${o.destination} must ${o.class === 'op_no_trust' ? 'add a trustline for' : 'raise its limit on'} ${o.asset} before the payment can land. Only the recipient can sign this.`,
        fallback: 'If the recipient cannot act, the sender can instead park the funds as a claimable balance so value is reserved and claimable later.' },
        seq => buildUnsigned({ networkPassphrase,  source: o.destination, sequence: seq, operations: [S.Operation.changeTrust({ asset: assetFromLabel(o.asset) })] }));
    } else if (o.class === 'op_no_destination') {
      const total = claimableTotals.get(`${o.destination}:${o.asset}`);
      const parkAmount = fmt(total.stroops);
      emit({ action: 'sender_parks_claimable_for_missing_account', signer: diag.source, signerRole: 'sender/operator',
        payments: [{ destination: o.destination, asset: o.asset, amount: parkAmount, memo: diag.memo ?? '' }],
        why: `${o.destination} does not exist on-chain. A claimable balance reserves ${parkAmount} ${o.asset} (aggregated from ${total.count} failed payment(s)) for that address without needing the account to exist yet; the recipient claims after creating the account. (For XLM, createAccount with >=1 XLM is the alternative.)` },
        seq => buildUnsigned({ networkPassphrase,  source: diag.source, sequence: seq, memo: diag.memo,
          operations: [S.Operation.createClaimableBalance({ asset: assetFromLabel(o.asset), amount: parkAmount,
            claimants: [new S.Claimant(o.destination, S.Claimant.predicateUnconditional())] })] }));
    } else if (o.class === 'op_underfunded') {
      step({ action: 'operator_tops_up_sender_before_retry', signer: diag.source, signerRole: 'sender/operator', xdr: null,
        why: `Sender ${diag.source} cannot cover ${o.amount} ${o.asset} plus reserves. Top up first; blind retries only burn fees. No XDR is issued for the top-up itself because the funding source is the operator's choice.` });
    }
  }
  const reissue = [...healthyPays, ...failed.filter(o => o.type === 'payment' && o.class !== 'op_no_destination')];
  for (let i = 0; i < reissue.length; i += 100) {
    const chunk = reissue.slice(i, i + 100);
    emit({ action: 'sender_reissues_payments', signer: diag.source, signerRole: 'sender/operator',
      why: `Re-issues ${chunk.length} payment(s) from the failed transaction (${healthyPays.length} healthy-but-rolled-back, ${failed.filter(o => o.type === 'payment' && o.class !== 'op_no_destination').length} previously failed) after recipient prerequisites above are signed. Original memo preserved. Verify no duplicate settlement in reconciliation before signing.`,
      payments: chunk.map(o => ({ destination: o.destination, asset: o.asset, amount: o.amount, memo: diag.memo ?? '' })) },
      seq => buildUnsigned({ networkPassphrase,  source: diag.source, sequence: seq, memo: diag.memo,
        operations: chunk.map(o => S.Operation.payment({ destination: o.destination, asset: assetFromLabel(o.asset), amount: o.amount })) }));
  }
  return { hash: diag.hash, memo: diag.memo ?? '', networkPassphrase, generatedFrom: 'mainnet Horizon read-only diagnosis',
    custody: 'none — SettleBack never holds keys and never submits; each XDR is unsigned and must be reviewed + signed by the named signer', steps };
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

// Sequence freshness: unsigned XDR built now may be stale hours later if the
// signer sent other transactions. Re-validate against CURRENT sequences
// before signing; stale steps must be rebuilt, never signed as-is.
export function validatePlanSequences(plan, currentSequences, diag = null) {
  const offset = {}, stale = [];
  for (const s of plan.steps) {
    if (!s.xdr || s.sequenceUsed == null) continue;
    const cur = currentSequences[s.signer];
    if (cur == null) { stale.push({ step: s.step, signer: s.signer, reason: 'current sequence unavailable — fetch before signing' }); continue; }
    const expected = String(BigInt(cur) + BigInt(offset[s.signer] || 0));
    offset[s.signer] = (offset[s.signer] || 0) + 1;
    if (expected !== String(s.sequenceUsed))
      stale.push({ step: s.step, signer: s.signer, builtSequence: s.sequenceUsed, currentExpected: expected,
        reason: `signer sequence moved (${s.sequenceUsed} -> ${expected}); XDR is stale and would fail or be rejected` });
  }
  return { fresh: stale.length === 0, stale,
    warning: stale.length ? `DO NOT SIGN: ${stale.length} step(s) stale. Rebuild the plan against current sequences first.` : 'All step sequences match current account sequences.',
    rebuiltPlan: stale.length && diag ? recoveryPlan(diag, { sequences: currentSequences, networkPassphrase: plan.networkPassphrase }) : null };
}

// Final gate immediately before signing: fresh sequences + current account
// conditions (simulator) + duplicate guard, in one operator verdict.
export function verifyBeforeSigning(plan, { currentSequences = {}, states = {}, guard = null, onchainSettled = [], diag = null } = {}) {
  const seq = validatePlanSequences(plan, currentSequences, diag);
  const sim = simulatePlan(plan, states);
  const guardVerdict = guardPlan(plan, onchainSettled, guard);
  const ok = seq.fresh && sim.safeToSign && guardVerdict.clear;
  return { ok, sign: ok, sequences: seq, simulation: sim, guard: guardVerdict,
    warning: ok ? 'Fresh sequences, current conditions simulated safe, guard clear — operator may sign.'
      : `DO NOT SIGN: ${[!seq.fresh && 'stale sequence', !sim.safeToSign && 'simulation unsafe', !guardVerdict.clear && 'guard not clear'].filter(Boolean).join(', ')}.` };
}
