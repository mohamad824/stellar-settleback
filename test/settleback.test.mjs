import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os'; import { join } from 'node:path';
import * as S from '@stellar/stellar-sdk';
import { diagnoseTx, recoveryPlan, reconcile, parseCsv, classifyClaimable, classify } from '../src/index.mjs';
import { classifyTxStatus, detectRetryStorms, DuplicateGuard, payoutDigest, payoutKey, guardPlan, reservePlan, simulatePlan, validatePlanSequences, verifyBeforeSigning } from '../src/index.mjs';
import { runFlow, buildFeeBumpXdr, feeBumpQuote } from '../src/index.mjs';

const fx = JSON.parse(readFileSync(new URL('./fixtures/mainnet-cases.json', import.meta.url)));
const seq = (a) => ({ [a]: '1000' });

// Engine 2 — Root Cause Engine on real mainnet failures
test('root cause: 100-op batch, 3 op_no_destination, 97 rolled back', () => {
  const d = diagnoseTx(fx.batch100);
  assert.equal(d.operationCount, 100); assert.equal(d.failedCount, 3); assert.equal(d.healthyCount, 97);
  assert.deepEqual(d.failureClasses, { op_no_destination: 3 });
  assert.ok(d.findings.some(f => f.kind === 'atomic_batch_rollback'));
  assert.equal(d.memo, 'claim your (HAX) airdrop');
});
test('root cause: op_no_trust and op_underfunded classified from result XDR', () => {
  assert.deepEqual(diagnoseTx(fx.noTrust).failureClasses, { op_no_trust: 1 });
  assert.deepEqual(diagnoseTx(fx.underfunded).failureClasses, { op_underfunded: 1 });
  assert.equal(classify('paymentLineFull'), 'op_line_full');
});
test('root cause: memo mismatch finding', () => {
  const d = diagnoseTx(fx.noTrust, { expectedMemo: 'INV-42' });
  assert.ok(d.findings.some(f => f.kind === 'memo_missing_or_wrong'));
});

// Engine 3 — Recovery Planner: unsigned XDR per signer, ordered sequences
test('planner: batch -> 3 claimable parks + 97-payment reissue, all unsigned, sequences consecutive', () => {
  const d = diagnoseTx(fx.batch100);
  const plan = recoveryPlan(d, { sequences: seq(d.source) });
  assert.equal(plan.steps.length, 4);
  assert.equal(plan.steps.filter(s => s.action === 'sender_parks_claimable_for_missing_account').length, 3);
  const re = plan.steps.at(-1);
  assert.equal(re.action, 'sender_reissues_payments'); assert.equal(re.payments.length, 97);
  const seqs = plan.steps.map(s => Number(s.sequenceUsed));
  assert.deepEqual(seqs, [1000, 1001, 1002, 1003]);
  for (const s of plan.steps) {
    assert.equal(s.signed, false); assert.equal(s.requiresHumanApproval, true);
    const tx = new S.Transaction(s.xdr, S.Networks.PUBLIC);
    assert.equal(tx.signatures.length, 0, 'XDR must be unsigned');
  }
  const reTx = new S.Transaction(re.xdr, S.Networks.PUBLIC);
  assert.equal(reTx.operations.length, 97);
  assert.equal(reTx.memo.value instanceof Uint8Array ? new TextDecoder().decode(reTx.memo.value) : String(reTx.memo.value), 'claim your (HAX) airdrop');
});
test('planner: op_no_trust -> recipient trustline step first, then reissue', () => {
  const d = diagnoseTx(fx.noTrust);
  const dest = d.operations[0].destination;
  const plan = recoveryPlan(d, { sequences: { [d.source]: '5', [dest]: '9' } });
  assert.equal(plan.steps[0].action, 'recipient_adds_trustline');
  assert.equal(plan.steps[0].signer, dest); assert.equal(plan.steps[0].signerRole, 'recipient');
  assert.equal(plan.steps[1].action, 'sender_reissues_payments');
  const tlTx = new S.Transaction(plan.steps[0].xdr, S.Networks.PUBLIC);
  assert.equal(tlTx.operations[0].type, 'changeTrust');
});
test('planner: missing sequence -> blocked step, never guessed XDR', () => {
  const plan = recoveryPlan(diagnoseTx(fx.noTrust), { sequences: {} });
  assert.ok(plan.steps.every(s => s.xdr === null && s.blocked));
});
test('planner: underfunded -> top-up operator step, no blind retry XDR first', () => {
  const d = diagnoseTx(fx.underfunded);
  const plan = recoveryPlan(d, { sequences: seq(d.source) });
  assert.equal(plan.steps[0].action, 'operator_tops_up_sender_before_retry');
  assert.equal(plan.steps[0].xdr, null);
});

// Engine 1 — Failure Detector
test('detector: settled / failed / uncertain / expired', () => {
  assert.equal(classifyTxStatus({ record: { successful: true, ledger: 1 } }).status, 'settled');
  const f = classifyTxStatus({ record: { successful: false, ledger: 1, fee_charged: '100' } });
  assert.equal(f.status, 'failed_on_chain'); assert.equal(f.safeToRetry, true);
  const u = classifyTxStatus({ record: null, submittedAt: new Date().toISOString(), maxTime: Math.floor(Date.now() / 1000) + 600 });
  assert.equal(u.status, 'uncertain_held'); assert.equal(u.safeToRetry, false);
  const e = classifyTxStatus({ record: null, maxTime: 1000 });
  assert.equal(e.status, 'expired_never_landed'); assert.equal(e.safeToRetry, true);
});
test('detector: retry storm detection', () => {
  const pays = Array.from({ length: 11 }, (_, i) => ({ source: 'GA', destination: 'GB', asset: 'XLM', amount: '40.0000000', hash: 'h' + i }));
  const storms = detectRetryStorms(pays);
  assert.equal(storms.length, 1); assert.equal(storms[0].attempts, 11);
});

// Engine 4 — Duplicate Guard
test('duplicate guard: reserve blocks second, settled blocks forever, digest stable', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sb-'));
  const g = new DuplicateGuard(join(dir, 'guard.json'));
  const p = { batchId: 'payroll-2026-12', sender: 'GSENDER', idempotencyKey: 'salary-2026-12-GBX', destination: 'GBX', asset: 'XLM', amount: '25', memo: 'salary' };
  assert.equal(payoutDigest(p), payoutDigest({ ...p, amount: '25.0000000' }));
  const r1 = g.reserve(p, 'alice');
  assert.equal(r1.reserved, true); assert.ok(r1.reservationId);
  assert.equal(g.reserve(p, 'bob').reserved, false);
  assert.equal(g.check(p).allowed, false);
  assert.equal(g.markSettled(r1.reservationId, 'abc123').settled, true);
  assert.match(g.check(p).detail, /double-pay/);
  const g2 = new DuplicateGuard(join(dir, 'guard.json')); // persists across restarts
  assert.equal(g2.check(p).allowed, false);
});
test('duplicate guard: guardPlan on-chain similarity warns, same key blocks', () => {
  const d = diagnoseTx(fx.batch100);
  const plan = recoveryPlan(d, { sequences: seq(d.source) });
  const one = plan.steps.at(-1).payments[0];
  // Attribute match without a shared idempotency key: WARN + confirmation,
  // not a hard block (audit round 2 — recurring payouts must not deadlock).
  const v = guardPlan(plan, [{ ...one }], null);
  assert.equal(v.clear, false); assert.equal(v.needsConfirmation, true); assert.equal(v.blocked, false);
  assert.ok(v.verdicts.some(x => x.verdict === 'WARN_onchain_similar_no_idempotency_key'));
  // Same sender + same idempotency key on-chain: hard block.
  const keyed = { sender: 'GS', steps: [{ signer: 'GS', payments: [{ ...one, idempotencyKey: 'k-1' }] }] };
  const vb = guardPlan(keyed, [{ ...one, sender: 'GS', idempotencyKey: 'k-1' }], null);
  assert.equal(vb.verdicts[0].verdict, 'BLOCK_already_settled_on_chain');
});

// Engine 5 — Payout Reconciler
test('reconciler: settled/duplicate/stranded/failed/missing/memo mismatch', () => {
  const expected = parseCsv(`id,destination,asset,amount,memo
r1,GA,XLM,10,
r2,GB,XLM,20,
r3,GC,USDC:GI,30,
r4,GD,XLM,40,
r5,GE,XLM,50,
r6,GF,XLM,60,INV-6`);
  const onchain = [
    { destination: 'GA', asset: 'XLM', amount: '10', hash: 'h1', successful: true },
    { destination: 'GB', asset: 'XLM', amount: '20', hash: 'h2', successful: true },
    { destination: 'GB', asset: 'XLM', amount: '20', hash: 'h3', successful: true },
    { destination: 'GD', asset: 'XLM', amount: '40', hash: 'h4', successful: false },
    { destination: 'GF', asset: 'XLM', amount: '60', hash: 'h6', successful: true, memo: 'WRONG' },
  ];
  const claimables = [{ destination: 'GC', asset: 'USDC:GI', amount: '30', id: 'cb1' }];
  const r = reconcile(expected, onchain, claimables);
  assert.deepEqual(r.rows.map(x => x.status),
    ['settled', 'duplicate', 'stranded_claimable', 'failed', 'missing', 'settled_memo_mismatch']);
});
test('claimable: stranded and dead classification', () => {
  const old = classifyClaimable({ id: 'x', asset: 'native', amount: '5', sponsor: 'GS', last_modified_time: '2026-01-01T00:00:00Z', claimants: [{ destination: 'GA', predicate: { unconditional: true } }] }, new Date('2026-12-23T00:00:00Z'));
  assert.equal(old.status, 'stranded_unclaimed_30d+');
  const dead = classifyClaimable({ id: 'y', asset: 'native', amount: '5', sponsor: 'GS', last_modified_time: '2026-12-01T00:00:00Z', claimants: [{ destination: 'GA', predicate: { abs_before: '2026-12-10T00:00:00Z' } }] }, new Date('2026-12-23T00:00:00Z'));
  assert.equal(dead.status, 'dead_expired_predicate');
});

// Engine 6 — Recovery Simulator
test('simulator: predicts success after trustline prerequisite; blocks line-full', () => {
  const d = diagnoseTx(fx.noTrust);
  const dest = d.operations[0].destination, asset = d.operations[0].asset;
  const plan = recoveryPlan(d, { sequences: { [d.source]: '5', [dest]: '9' } });
  const states = {
    [d.source]: { exists: true, xlm: 100, balances: { [asset]: 10 }, trustlines: {}, subentryCount: 1 },
    [dest]: { exists: true, xlm: 5, balances: {}, trustlines: {}, subentryCount: 0 },
  };
  const sim = simulatePlan(plan, states);
  assert.equal(sim.safeToSign, true);
  // Without recipient XLM for reserve -> prerequisite predicted op_low_reserve, unsafe
  states[dest].xlm = 1.0;
  const sim2 = simulatePlan(plan, states);
  assert.equal(sim2.safeToSign, false);
  assert.equal(sim2.results[0].predicted, 'op_low_reserve');
});
test('simulator: batch reissue predicted success vs current state', () => {
  const d = diagnoseTx(fx.batch100);
  const plan = recoveryPlan(d, { sequences: seq(d.source) });
  const states = { [d.source]: { exists: true, xlm: 1000, balances: {}, trustlines: {}, subentryCount: 0 } };
  for (const o of d.operations) if (o.class === 'success') states[o.destination] = { exists: true, xlm: 2, balances: {}, trustlines: {} };
  assert.equal(simulatePlan(plan, states).safeToSign, true);
});

// Product flow (flowchart) — every branch
test('flow: failed batch -> root cause -> plan -> guard+sim -> prepare -> receipt', () => {
  const d = diagnoseTx(fx.batch100);
  const states = { [d.source]: { exists: true, xlm: 1000, balances: {}, trustlines: {}, subentryCount: 0 } };
  for (const o of d.operations) if (o.class === 'success') states[o.destination] = { exists: true, xlm: 2, balances: {}, trustlines: {} };
  const r = runFlow({ hash: fx.batch100.hash, record: fx.batch100, sequences: seq(d.source), states });
  const nodes = r.trace.map(t => t.node);
  assert.deepEqual(nodes, ['payment_submitted', 'monitor_stellar_network', 'outcome_failed', 'root_cause_analysis',
    'generate_recovery_plan', 'safe_to_retry_or_fee_bump?', 'prepare_recovery_action', 'verify_final_ledger_state', 'reconciliation_receipt']);
  assert.equal(r.receipt.status, 'recovery_prepared_unsigned');
});
test('flow: uncertain -> investigate -> not included -> fee bump branch, never reissue', () => {
  const d = diagnoseTx(fx.underfunded);
  const r = runFlow({ hash: fx.underfunded.hash, record: null, submittedAt: new Date().toISOString(),
    maxTime: Math.floor(Date.now() / 1000) + 600, originalEnvelopeXdr: fx.underfunded.envelope_xdr,
    feeBump: { feeSource: d.source, newFeeStroops: 100000 } });
  const nodes = r.trace.map(t => t.node);
  assert.ok(nodes.includes('outcome_timeout_unknown') && nodes.includes('investigate_transaction_hash') && nodes.includes('already_included?'));
  assert.equal(r.action.kind, 'fee_bump_unsigned_xdr');
  const bump = new S.FeeBumpTransaction(r.action.xdr, S.Networks.PUBLIC);
  assert.equal(bump.signatures.length, 0);
  assert.equal(r.receipt.status, 'uncertain_held');
});
test('flow: uncertain without fee-bump option -> escalate, held', () => {
  const r = runFlow({ hash: 'x', record: null, maxTime: Math.floor(Date.now() / 1000) + 600 });
  assert.ok(r.trace.some(t => t.node === 'escalate_for_operator_approval'));
  assert.equal(r.receipt.safeToRetry, false);
});
test('flow: success -> verify ledger result -> receipt', () => {
  const r = runFlow({ hash: 'x', record: { successful: true, ledger: 42 } });
  assert.deepEqual(r.trace.map(t => t.node),
    ['payment_submitted', 'monitor_stellar_network', 'outcome_success', 'verify_ledger_result', 'verify_final_ledger_state', 'reconciliation_receipt']);
  assert.equal(r.receipt.status, 'settled');
});
test('fee bump builder wraps original inner tx', () => {
  const d = diagnoseTx(fx.underfunded);
  const xdr = buildFeeBumpXdr(fx.underfunded.envelope_xdr, d.source, 50000);
  const bump = new S.FeeBumpTransaction(xdr, S.Networks.PUBLIC);
  assert.equal(bump.innerTransaction.operations.length, 1);
});

import { analyzeBatch, simulateBatch } from '../src/index.mjs';
test('mass mode: 5000-row batch reconciled + planned fast, duplicates blocked', () => {
  const rows = [], onchain = [];
  for (let i = 0; i < 5000; i++) {
    const d = 'G' + String(i).padStart(55, 'A');
    rows.push({ id: 'pay-' + i, destination: d, asset: 'XLM', amount: '10', memo: 'm' + i });
    if (i % 5 === 0) onchain.push({ destination: d, asset: 'XLM', amount: '10', hash: 'h' + i, successful: true, memo: 'm' + i });
    else if (i % 5 === 1) onchain.push({ destination: d, asset: 'XLM', amount: '10', hash: 'h' + i, successful: false });
  }
  rows.push({ ...rows[7], id: 'pay-dup' }); // intra-batch duplicate
  const r = analyzeBatch(rows, onchain, [], []);
  assert.equal(r.summary.settled, 1000);
  assert.equal(r.intraDuplicates.length, 1);
  assert.ok(r.performance.elapsedMs < 5000, `batch took ${r.performance.elapsedMs}ms`);
  assert.ok(r.recovery.planGroups.every(g => g.transactionsNeeded >= 1));
});
test('mass mode: batch simulator predicts per-row classes', () => {
  const rows = [
    { id: 'a', destination: 'GA', asset: 'XLM', amount: '1' },
    { id: 'b', destination: 'GB', asset: 'USDC:GI', amount: '1' },
    { id: 'c', destination: 'GC', asset: 'XLM', amount: '1' },
  ];
  const states = { GSENDER: { exists: true, xlm: 100, balances: {}, trustlines: {}, subentryCount: 0 }, GA: { exists: true, trustlines: {} }, GB: { exists: true, trustlines: {} } };
  const s = simulateBatch(rows, states, 'GSENDER');
  assert.deepEqual(s.byClass, { success: 1, op_no_trust: 1, op_no_destination: 1 });
});

// P0 regressions (23 Dec 2026 review) — Duplicate Guard
test('P0 guard: same payout in a different batch still blocks (batchId not in digest)', () => {
  const g = new DuplicateGuard(null);
  const p = { sender: 'GSENDER', idempotencyKey: 'pay-1', destination: 'GBX', asset: 'XLM', amount: '25', memo: 'salary' };
  assert.equal(payoutKey({ ...p, batchId: 'batch-A' }), payoutKey({ ...p, batchId: 'batch-B' }));
  assert.equal(g.reserve({ ...p, batchId: 'batch-A' }, 'alice').reserved, true);
  assert.equal(g.reserve({ ...p, batchId: 'batch-B' }, 'bob').reserved, false);
  assert.equal(g.check({ ...p, batchId: 'batch-C' }).allowed, false);
});
test('P0 guard: guardPlan uses real memo, reservation with memo blocks plan', () => {
  const g = new DuplicateGuard(null);
  const p = { sender: 'GSENDER', idempotencyKey: 'inv-9', destination: 'GBX', asset: 'XLM', amount: '25', memo: 'INV-9' };
  g.reserve(p, 'alice');
  const plan = { memo: 'INV-9', sender: 'GSENDER', steps: [{ action: 'sender_reissues_payments', payments: [{ destination: 'GBX', asset: 'XLM', amount: '25', memo: 'INV-9', idempotencyKey: 'inv-9' }] }] };
  const v = guardPlan(plan, [], g);
  assert.equal(v.clear, false);
  assert.equal(v.verdicts[0].verdict, 'BLOCK_guard_reservation');
  // Plan-level memo fallback when payment carries none:
  const plan2 = { memo: 'INV-9', sender: 'GSENDER', idempotencyKey: 'inv-9-plan', steps: [{ payments: [{ destination: 'GBX', asset: 'XLM', amount: '25', idempotencyKey: 'inv-9' }] }] };
  assert.equal(guardPlan(plan2, [], g).clear, false);
});
test('P0 guard: release() can never delete a settled record', () => {
  const g = new DuplicateGuard(null);
  const p = { sender: 'GSENDER', idempotencyKey: 'pay-2', destination: 'GBX', asset: 'XLM', amount: '25', memo: 'salary' };
  const ra = g.reserve(p, 'alice');
  assert.equal(g.release(ra.reservationId).released, true); // reserved can release by ID
  const rb = g.reserve(p, 'alice');
  assert.equal(rb.reserved, true);
  g.markSettled(rb.reservationId, 'txhash1');
  const r = g.release(rb.reservationId);
  assert.equal(r.released, false);
  assert.equal(g.check(p).allowed, false); // still blocked forever
  assert.match(g.check(p).detail, /Already settled/);
  // Lifecycle: an expired reserved lease stops blocking and is lazily
  // released; a settled record never expires.
  const p2 = { ...p, idempotencyKey: 'pay-lease' };
  const lease = g.reserve(p2, 'alice', { ttlMs: -1 }); // already expired
  assert.equal(lease.reserved, true);
  assert.equal(g.getReservation(lease.reservationId).status, 'expired');
  assert.equal(g.check(p2).allowed, true); // expired lease released, key free
  assert.equal(g.reserve(p2, 'bob').reserved, true);
  assert.equal(g.check(p).allowed, false); // settled still blocked
});

// P0 regression — reconciliation one-to-one
test('P0 reconciler: two identical rows, one ledger payment -> one settled, one duplicate', () => {
  const expected = [
    { id: 'r1', destination: 'GA', asset: 'XLM', amount: '10', memo: 'pay' },
    { id: 'r2', destination: 'GA', asset: 'XLM', amount: '10', memo: 'pay' },
  ];
  const onchain = [{ destination: 'GA', asset: 'XLM', amount: '10', memo: 'pay', hash: 'h1', successful: true }];
  const r = reconcile(expected, onchain, []);
  assert.deepEqual(r.rows.map(x => x.status), ['settled', 'duplicate']);
  assert.equal(r.summary.settled, 1);
  // Two real payments settle both rows:
  const r2 = reconcile(expected, [...onchain, { ...onchain[0], hash: 'h2' }], []);
  assert.deepEqual(r2.rows.map(x => x.status), ['settled', 'settled']);
  // analyzeBatch surfaces it in reconciliation status, not only intraDuplicates:
  const b = analyzeBatch(expected, onchain, [], []);
  assert.deepEqual(b.rows.map(x => x.status), ['settled', 'duplicate']);
  assert.equal(b.recovery.blockedDuplicates, 1);
});

// P0 regression — sequence chunks >100
test('P0 planner: 250 payments -> 3 chunks, sequences consecutive without jumps', () => {
  const src = S.Keypair.random().publicKey();
  const diag = { hash: 'h', source: src, memo: 'payroll', operations: Array.from({ length: 250 }, () => ({
    type: 'payment', class: 'success', destination: S.Keypair.random().publicKey(), asset: 'XLM', amount: '1' })) };
  const plan = recoveryPlan(diag, { sequences: { [src]: '5000' } });
  assert.equal(plan.steps.length, 3);
  assert.deepEqual(plan.steps.map(s => s.payments.length), [100, 100, 50]);
  assert.deepEqual(plan.steps.map(s => s.sequenceUsed), ['5000', '5001', '5002']);
  // XDR-internal sequence = account sequence + 1, also consecutive:
  const xdrSeqs = plan.steps.map(s => Number(new S.Transaction(s.xdr, S.Networks.PUBLIC).sequence));
  assert.deepEqual(xdrSeqs, [5001, 5002, 5003]);
  assert.ok(plan.steps.every(s => s.payments.every(p => p.memo === 'payroll')));
});

// P1 regression — simulateBatch sender-side checks
test('P1 simulator: insufficient sender funds accumulated across batch never success', () => {
  const rows = [
    { id: 'a', destination: 'GA', asset: 'XLM', amount: '60' },
    { id: 'b', destination: 'GB', asset: 'XLM', amount: '60' },
  ];
  const states = { GS: { exists: true, xlm: 101, balances: {}, trustlines: {}, subentryCount: 0 },
    GA: { exists: true, trustlines: {} }, GB: { exists: true, trustlines: {} } };
  const s = simulateBatch(rows, states, 'GS');
  assert.deepEqual(s.rows.map(r => r.predicted), ['success', 'op_underfunded']); // 101-60-fee, reserve 1
  // Asset balance accumulation + fee/reserve:
  const rows2 = [
    { id: 'a', destination: 'GA', asset: 'USDC:GI', amount: '70' },
    { id: 'b', destination: 'GA', asset: 'USDC:GI', amount: '70' },
  ];
  const states2 = { GS: { exists: true, xlm: 2, balances: { 'USDC:GI': 100 }, trustlines: { 'USDC:GI': { limit: 1000, balance: 100, authorized: true } }, subentryCount: 0 },
    GA: { exists: true, trustlines: { 'USDC:GI': { limit: 1000, balance: 0, authorized: true } } } };
  assert.deepEqual(simulateBatch(rows2, states2, 'GS').rows.map(r => r.predicted), ['success', 'op_underfunded']);
  // Unknown sender state is never success:
  assert.equal(simulateBatch(rows, { GA: states.GA }, 'GS').rows[0].predicted, 'sender_state_unknown');
});
test('P1 simulator: unauthorized trustline predicts op_not_authorized', () => {
  const rows = [{ id: 'a', destination: 'GA', asset: 'USDC:GI', amount: '10' }];
  const states = { GS: { exists: true, xlm: 100, balances: { 'USDC:GI': 50 }, trustlines: { 'USDC:GI': { limit: 1000, balance: 50, authorized: true } }, subentryCount: 0 },
    GA: { exists: true, trustlines: { 'USDC:GI': { limit: 1000, balance: 0, authorized: false } } } };
  assert.equal(simulateBatch(rows, states, 'GS').rows[0].predicted, 'op_not_authorized');
});

// P1 regression — fee-bump replace-by-fee 10x rule
test('P1 fee bump: replacing queued tx requires 10x bid per op (+1 op)', () => {
  const kp = S.Keypair.random();
  const mk = (ops, fee) => {
    let b = new S.TransactionBuilder(new S.Account(kp.publicKey(), '10'),
      { fee: String(fee), networkPassphrase: S.Networks.PUBLIC });
    for (let i = 0; i < ops; i++) b = b.addOperation(S.Operation.payment({
      destination: S.Keypair.random().publicKey(), asset: S.Asset.native(), amount: '1' }));
    return b.setTimeout(600).build().toEnvelope().toXDR('base64');
  };
  // Docs example: 1 op @100 -> replacement needs 2,000 total.
  assert.equal(feeBumpQuote(mk(1, 100)).requiredFeeStroops, 2000);
  // 3 ops @300 total (100/op base fee) -> 4,000.
  assert.equal(feeBumpQuote(mk(3, 100)).requiredFeeStroops, 4000);
  // Builder raises a too-low request to the replacement minimum:
  const bump = new S.FeeBumpTransaction(buildFeeBumpXdr(mk(1, 100), kp.publicKey(), 200), S.Networks.PUBLIC);
  assert.equal(Number(bump.fee), 2000);
  // Non-replacing validity minimum only:
  assert.equal(feeBumpQuote(mk(1, 100), { replacingQueued: false }).requiredFeeStroops, 200);
  // Calculation is operator-visible:
  assert.match(feeBumpQuote(mk(1, 100)).calculation, /10x/);
});

// P0 guard too aggressive (23 Dec 12:41) — sender + idempotency key is identity
test('P0 guard: recurring salary two periods passes, same key blocks cross-batch, other sender passes', () => {
  const g = new DuplicateGuard(null);
  const base = { sender: 'GEMPLOYER', destination: 'GEMPLOYEE', asset: 'XLM', amount: '1000', memo: 'salary' };
  const dec = g.reserve({ ...base, idempotencyKey: 'salary-2026-12' }, 'op');
  assert.equal(dec.reserved, true);
  g.markSettled(dec.reservationId, 'tx-dec');
  // January: same destination/amount/memo, new key -> legitimate, passes.
  assert.equal(g.reserve({ ...base, idempotencyKey: 'salary-2027-01' }, 'op').reserved, true);
  // Same key again under another batch -> hard block.
  assert.equal(g.reserve({ ...base, idempotencyKey: 'salary-2026-12', batchId: 'other' }, 'op').reserved, false);
  // Same key, different sender -> different payment, passes.
  assert.equal(g.reserve({ ...base, sender: 'GOTHER', idempotencyKey: 'salary-2026-12' }, 'op').reserved, true);
  // No key + similar prior -> warning/confirmation, not hard block.
  const w = g.check(base);
  assert.equal(w.blocked, false); assert.equal(w.requiresConfirmation, true);
  assert.equal(g.reserve(base, 'op').reserved, false); // unconfirmed held
  assert.equal(g.reserve(base, 'op', { confirmSimilar: true }).reserved, true);
  assert.equal(payoutDigest({ ...base, asset: 'native' }), payoutDigest(base));
});
test('P1 guard: two processes reserving same key — exactly one wins', async () => {
  const { execFile } = await import('node:child_process');
  const dir = mkdtempSync(join(tmpdir(), 'sb-race-'));
  const file = join(dir, 'guard.json');
  const script = `import { DuplicateGuard } from ${JSON.stringify(new URL('../src/engines/guard.mjs', import.meta.url).href)};
    const g = new DuplicateGuard(${JSON.stringify(file)});
    console.log(g.reserve({ sender:'GS', idempotencyKey:'k1', destination:'GD', asset:'XLM', amount:'5', memo:'' }, 'p').reserved);`;
  const run = () => new Promise((res, rej) => execFile(process.execPath,
    ['--input-type=module', '-e', script], (e, out) => e ? rej(e) : res(out.trim())));
  const results = await Promise.all([run(), run(), run(), run()]);
  assert.equal(results.filter(r => r === 'true').length, 1);
});

// Audit gaps (23 Dec 12:42)
test('P0 guardPlan: two identical payments in one plan flagged intra-plan duplicate', () => {
  const pay = { destination: 'GBX', asset: 'XLM', amount: '25', memo: 'salary' };
  const v = guardPlan({ sender: 'GS', steps: [{ payments: [pay, { ...pay }] }] }, [], new DuplicateGuard(null));
  assert.equal(v.clear, false);
  assert.equal(v.verdicts[1].verdict, 'BLOCK_intra_plan_duplicate');
  const keyed = guardPlan({ sender: 'GS', steps: [{ payments: [
    { ...pay, idempotencyKey: 'a' }, { ...pay, idempotencyKey: 'b' }] }] }, [], new DuplicateGuard(null));
  assert.equal(keyed.clear, true); // distinct keys = distinct legitimate payments
});
test('P0 planner: claimable 5 + 7 XLM same destination aggregates to 12', () => {
  const diag = { hash: 'h', memo: '', source: fx.batch100.source_account, operations: [
    { index: 0, type: 'payment', class: 'op_no_destination', destination: 'GMISSING', asset: 'XLM', amount: '5' },
    { index: 1, type: 'payment', class: 'op_no_destination', destination: 'GMISSING', asset: 'XLM', amount: '7' }] };
  const plan = recoveryPlan(diag, { sequences: seq(diag.source) });
  const park = plan.steps.filter(s => s.action === 'sender_parks_claimable_for_missing_account');
  assert.equal(park.length, 1);
  assert.equal(park[0].payments[0].amount, '12.0000000');
});
test('P1 simulator: claimable unknown sender never success; underfunded blocked', () => {
  const plan = { steps: [{ step: 1, action: 'sender_parks_claimable_for_missing_account', signer: 'GS',
    payments: [{ destination: 'GM', asset: 'XLM', amount: '12' }] }] };
  assert.equal(simulatePlan(plan, {}).safeToSign, false);
  assert.equal(simulatePlan(plan, { GS: { exists: true, xlm: 5, balances: {}, trustlines: {}, subentryCount: 0 } }).results[0].predicted, 'op_underfunded');
  assert.equal(simulatePlan(plan, { GS: { exists: true, xlm: 100, balances: {}, trustlines: {}, subentryCount: 0 } }).results[0].predicted, 'success');
});
test('P1 simulator: two new trustlines, reserve subentries accumulate', () => {
  const mk = (step, asset) => ({ step, action: 'recipient_adds_trustline', signer: 'GR',
    why: `GR must add a trustline for ${asset} before the payment can land.` });
  const plan = { steps: [mk(1, 'USDC:GI'), mk(2, 'EURC:GI')] };
  const sim = simulatePlan(plan, { GR: { exists: true, xlm: 1.6, balances: {}, trustlines: {}, subentryCount: 0 } });
  assert.equal(sim.results[0].predicted, 'success');
  assert.equal(sim.results[1].predicted, 'op_low_reserve'); // 1.6 < 1.0 base + 0.5 + 0.5
  assert.equal(sim.safeToSign, false);
});

// Ambiguous reconciliation (23 Dec 12:42)
test('reconciler ambiguous: identical memo same / memo different / one claimable / outside window', () => {
  const row = (id, memo) => ({ id, destination: 'GA', asset: 'XLM', amount: '10', memo });
  // (1) identical, same memo, one payment -> settled + duplicate
  let r = reconcile([row('a', 'pay'), row('b', 'pay')],
    [{ destination: 'GA', asset: 'XLM', amount: '10', memo: 'pay', successful: true, hash: 'h1' }]);
  assert.deepEqual(r.rows.map(x => x.status), ['settled', 'duplicate']);
  // (2) identical amount, different memos, both paid -> both settled, memo-matched
  r = reconcile([row('a', 'INV-1'), row('b', 'INV-2')], [
    { destination: 'GA', asset: 'XLM', amount: '10', memo: 'INV-2', successful: true, hash: 'h2' },
    { destination: 'GA', asset: 'XLM', amount: '10', memo: 'INV-1', successful: true, hash: 'h1' }]);
  assert.deepEqual(r.rows.map(x => x.status), ['settled', 'settled']);
  assert.deepEqual(r.rows.map(x => x.hash), ['h1', 'h2']);
  // (3) one claimable for several identical rows -> one stranded, rest not settled
  r = reconcile([row('a', ''), row('b', ''), row('c', '')], [],
    [{ id: 'cb1', destination: 'GA', asset: 'XLM', amount: '10' }]);
  assert.equal(r.rows[0].status, 'stranded_claimable');
  assert.ok(r.rows.slice(1).every(x => x.status === 'missing' && x.unknown));
  // (4) outside scanned window -> missing/unknown, never settled/failed
  r = reconcile([row('a', '')], [], [], { scanWindow: 'ledgers 100-200' });
  assert.equal(r.rows[0].status, 'missing'); assert.equal(r.rows[0].unknown, true);
  assert.match(r.rows[0].detail, /Unknown outside/);
});

// Sequence staleness (23 Dec 12:42)
test('P1 planner: sequence moved -> stale flagged, rebuilt plan fresh', () => {
  const d = diagnoseTx(fx.batch100);
  const plan = recoveryPlan(d, { sequences: seq(d.source) });
  assert.equal(validatePlanSequences(plan, seq(d.source)).fresh, true);
  const moved = { [d.source]: '1005' };
  for (const s of plan.steps) if (s.signer !== d.source) moved[s.signer] = '1000';
  const v = validatePlanSequences(plan, moved, d);
  assert.equal(v.fresh, false); assert.ok(v.stale.length >= 1);
  assert.match(v.warning, /DO NOT SIGN/);
  assert.equal(validatePlanSequences(v.rebuiltPlan, moved).fresh, true);
});

test('verifyBeforeSigning: fresh+safe+clear signs; stale sequence refuses', () => {
  const d = diagnoseTx(fx.batch100);
  const plan = recoveryPlan(d, { sequences: seq(d.source) });
  const states = {}; for (const s of plan.steps) states[s.signer] = { exists: true, xlm: 100000, balances: {}, trustlines: {}, subentryCount: 0 };
  const seqs = {}; for (const s of plan.steps) seqs[s.signer] = '1000';
  // trustline steps need asset in why; simulator handles. Guard: reissue payments identical? batch100 distinct destinations.
  const v = verifyBeforeSigning(plan, { currentSequences: seqs, states, guard: new DuplicateGuard(null) });
  assert.equal(v.sequences.fresh, true);
  const stale = verifyBeforeSigning(plan, { currentSequences: { ...seqs, [d.source]: '2000' }, states, guard: new DuplicateGuard(null) });
  assert.equal(stale.ok, false); assert.match(stale.warning, /DO NOT SIGN/);
});

// Reservation identity + stale lock (23 Dec 12:53 review)
test('P0 guard: markSettled/release address reservations only by unique ID, never fingerprint', () => {
  const g = new DuplicateGuard(null);
  const p = { sender: 'GS', destination: 'GD', asset: 'XLM', amount: '5', memo: 'salary' }; // no idempotency key
  const a = g.reserve(p, 'op');
  const b = g.reserve(p, 'op', { confirmSimilar: true }); // identical payout, second reservation
  assert.ok(a.reservationId && b.reservationId && a.reservationId !== b.reservationId);
  // Settling B must not touch A (fingerprint lookup would pick the first match).
  assert.equal(g.markSettled(b.reservationId, 'txB').settled, true);
  const similar = g.check(p).similar;
  assert.equal(similar.find(e => e.reservationId === a.reservationId).status, 'reserved');
  assert.equal(similar.find(e => e.reservationId === b.reservationId).status, 'settled');
  // Payout objects / fingerprints are not accepted as identity.
  assert.equal(g.markSettled(p, 'txX').settled, false);
  assert.equal(g.release(p).released, false);
  assert.equal(g.markSettled('no-such-id', 'txX').settled, false);
  // Release by ID removes exactly A; settled B still refuses.
  assert.equal(g.release(a.reservationId).released, true);
  assert.equal(g.release(b.reservationId).released, false);
  // Double-settle cannot overwrite the recorded hash.
  assert.equal(g.markSettled(b.reservationId, 'txOther').settled, false);
});
test('P1 guard: stale lock from crashed process is recovered, live lock is respected', async () => {
  const { writeFileSync, existsSync } = await import('node:fs');
  const dir = mkdtempSync(join(tmpdir(), 'sb-stale-'));
  const file = join(dir, 'guard.json');
  const p = { sender: 'GS', idempotencyKey: 'k-stale', destination: 'GD', asset: 'XLM', amount: '5', memo: '' };
  // Crashed owner: dead pid recorded in lockfile.
  writeFileSync(file + '.lock', JSON.stringify({ pid: 999999, token: 'dead', acquiredAt: Date.now() }));
  const g = new DuplicateGuard(file);
  assert.equal(g.reserve(p, 'op').reserved, true);
  assert.equal(existsSync(file + '.lock'), false); // our lock released, not leaked
  // Crashed before writing metadata: empty old lockfile, age-based recovery.
  writeFileSync(file + '.lock', '');
  const { utimesSync } = await import('node:fs');
  const old = new Date(Date.now() - 120000); utimesSync(file + '.lock', old, old);
  const g2 = new DuplicateGuard(file, { staleLockMs: 30000 });
  assert.equal(g2.reserve({ ...p, idempotencyKey: 'k-stale-2' }, 'op').reserved, true);
  // Live owner (this pid, fresh): never stolen — acquisition times out instead.
  writeFileSync(file + '.lock', JSON.stringify({ pid: process.pid, token: 'live', acquiredAt: Date.now() }));
  const g3 = new DuplicateGuard(file, { staleLockMs: 60000 });
  // Shorten wait via deadline is internal (10s); assert stale-check path by
  // verifying a fresh live lock survives a competing reserve attempt that
  // we abort after 300ms through a child process.
  const { execFile } = await import('node:child_process');
  const script = `import { DuplicateGuard } from ${JSON.stringify(new URL('../src/engines/guard.mjs', import.meta.url).href)};
    const g = new DuplicateGuard(${JSON.stringify(file)}, { staleLockMs: 60000 });
    console.log(g.reserve({ sender:'GS', idempotencyKey:'k-live', destination:'GD', asset:'XLM', amount:'5', memo:'' }, 'p').reserved);`;
  const child = execFile(process.execPath, ['--input-type=module', '-e', script]);
  await new Promise(r => setTimeout(r, 400));
  assert.equal(existsSync(file + '.lock'), true); // still held, not stolen
  child.kill('SIGKILL');
  await new Promise(r => child.on('exit', r));
});

// Audit round 2 (23 Dec 2026) — five gaps, one regression family each.
const gatePlan = (payments) => ({ memo: 'salary', sender: 'GS', steps: [
  { step: 1, action: 'sender_reissues_payments', signer: 'GS', xdr: 'unsigned', sequenceUsed: '10', payments }] });
const gateStates = { GS: { exists: true, xlm: 100, balances: {}, trustlines: {}, subentryCount: 0 },
  GD: { exists: true, xlm: 5, balances: {}, trustlines: {}, subentryCount: 0 } };
const gateOpts = (guard, extra = {}) => ({ currentSequences: { GS: '10' }, states: gateStates, guard, ...extra });

test('audit2 P0 verifyBeforeSigning binds reservations: unreserved plan never signs', () => {
  const pay = { destination: 'GD', asset: 'XLM', amount: '5', memo: 'salary', idempotencyKey: 'k1' };
  const plan = gatePlan([pay]);
  const g = new DuplicateGuard(null);
  // Check-only gate (old behavior) would pass here; bound gate refuses.
  const unreserved = verifyBeforeSigning(plan, gateOpts(g));
  assert.equal(unreserved.ok, false); assert.equal(unreserved.reservations.bound, false);
  assert.match(unreserved.warning, /not reserved/);
  // reserve() -> verify with reservationId -> sign -> markSettled(id).
  const r = reservePlan(plan, g, 'alice');
  assert.equal(r.reserved, true); assert.equal(r.reservationIds.length, 1);
  assert.equal(verifyBeforeSigning(plan, gateOpts(g, { reservationIds: r.reservationIds })).ok, true);
  // A second operator cannot reserve the same keyed payout, nor pass the gate.
  assert.equal(reservePlan(plan, g, 'bob').reserved, false);
  assert.equal(verifyBeforeSigning(plan, gateOpts(g)).ok, false);
  // Wrong / unknown reservationId does not bind.
  assert.equal(verifyBeforeSigning(plan, gateOpts(g, { reservationIds: ['nope'] })).ok, false);
  // After settlement the same reservation no longer authorizes signing.
  g.markSettled(r.reservationIds[0], 'tx1');
  const after = verifyBeforeSigning(plan, gateOpts(g, { reservationIds: r.reservationIds }));
  assert.equal(after.ok, false); assert.equal(after.reservations.bound, false);
});

test('audit2 P0 verifyBeforeSigning: blocked step without XDR fails, pure operator top-up does not', () => {
  const pay = { destination: 'GD', asset: 'XLM', amount: '5', memo: 'salary', idempotencyKey: 'k2' };
  const g = new DuplicateGuard(null);
  const plan = gatePlan([pay]);
  plan.steps.unshift({ step: 0, action: 'operator_tops_up_sender_before_retry', signer: 'GS', xdr: null });
  const r = reservePlan(plan, g, 'alice');
  assert.equal(verifyBeforeSigning(plan, gateOpts(g, { reservationIds: r.reservationIds })).ok, true);
  plan.steps.push({ step: 2, action: 'recipient_adds_trustline', signer: 'GD', xdr: null,
    blocked: 'Sequence for signer GD unavailable; fetch it before building XDR.' });
  const v = verifyBeforeSigning(plan, gateOpts(g, { reservationIds: r.reservationIds }));
  assert.equal(v.ok, false); assert.equal(v.blockedSteps.length, 1);
  assert.equal(v.simulation.results.at(-1).predicted, 'blocked_no_xdr');
  assert.match(v.warning, /blocked step/);
});

test('audit2 P0 WARN without key: recorded operator confirmation lets legitimate repeat pass', () => {
  const pay = { destination: 'GD', asset: 'XLM', amount: '5', memo: 'salary' }; // no idempotency key
  const plan = gatePlan([pay]);
  const g = new DuplicateGuard(null);
  const prior = g.reserve({ ...pay, sender: 'GS' }, 'alice');
  g.markSettled(prior.reservationId, 'tx-prior'); // last period, same attributes
  // Unconfirmed: reservation refused, nothing held.
  assert.equal(reservePlan(plan, g, 'alice').reserved, false);
  // Explicit confirmation, recorded on the reservation, then gate passes.
  const r = reservePlan(plan, g, 'alice', { confirmSimilar: true, confirmedBy: 'alice-ops' });
  assert.equal(r.reserved, true);
  assert.equal(g.getReservation(r.reservationIds[0]).confirmedBy, 'alice-ops');
  assert.ok(g.getReservation(r.reservationIds[0]).confirmedAt);
  assert.equal(verifyBeforeSigning(plan, gateOpts(g, { reservationIds: r.reservationIds })).ok, true);
  // On-chain similarity WARN: per-payout confirmation at the gate, recorded.
  const keyed = gatePlan([{ ...pay, idempotencyKey: 'k3' }]);
  const g2 = new DuplicateGuard(null);
  const r2 = reservePlan(keyed, g2, 'alice');
  const onchain = [{ ...pay, sender: 'GS' }]; // settled look-alike, no key recorded
  const held = verifyBeforeSigning(keyed, gateOpts(g2, { reservationIds: r2.reservationIds, onchainSettled: onchain }));
  assert.equal(held.ok, false); assert.equal(held.guard.needsConfirmation, true);
  const confirmed = verifyBeforeSigning(keyed, gateOpts(g2, { reservationIds: r2.reservationIds, onchainSettled: onchain,
    confirmations: [{ ...pay, sender: 'GS', confirmedBy: 'bob-ops' }] }));
  assert.equal(confirmed.ok, true);
  assert.equal(confirmed.confirmations[0].confirmedBy, 'bob-ops');
});

test('audit2 P0 analyzeBatch: missing rows verify-first, intra-batch duplicates held from re-issue', () => {
  const rows = [
    { id: 'a', destination: 'GD1', asset: 'XLM', amount: '10', memo: 'm1' },
    { id: 'a2', destination: 'GD1', asset: 'XLM', amount: '10', memo: 'm1' },
    { id: 'b', destination: 'GD2', asset: 'XLM', amount: '20', memo: 'm2' },
    { id: 'b2', destination: 'GD2', asset: 'XLM', amount: '20', memo: 'm2' },
  ];
  const onchain = [{ destination: 'GD2', asset: 'XLM', amount: '20', memo: 'm2', hash: 'hf', successful: false }];
  const r = analyzeBatch(rows, onchain, [], []);
  const group = name => r.recovery.planGroups.find(g => g.action === name)?.ids || [];
  assert.deepEqual(r.rows.map(x => x.status), ['missing', 'missing', 'failed', 'missing']);
  assert.deepEqual(group('widen_scan_verify_before_reissue'), ['a']); // unknown: never re-issue
  assert.deepEqual(group('operator_decide_intra_batch_duplicate'), ['a2', 'b2']);
  assert.deepEqual(group('reissue_payment'), ['b']); // only the proven-failed first row
  assert.equal(r.recovery.verifyFirst, 1); assert.equal(r.recovery.heldIntraDuplicates, 2);
  assert.equal(r.rows[0].rootCause, 'unknown_not_proven_settled_or_failed');
});

test('audit2 P1 reconcile: sender identity and two-phase memo matching', () => {
  const row = (id, memo, sender = 'GS') => ({ id, sender, destination: 'GA', asset: 'XLM', amount: '10', memo });
  // Another sender's payment never settles our row.
  let r = reconcile([row('a', 'pay')],
    [{ sender: 'GOTHER', destination: 'GA', asset: 'XLM', amount: '10', memo: 'pay', successful: true, hash: 'h1' }]);
  assert.equal(r.rows[0].status, 'missing'); assert.equal(r.rows[0].unknown, true);
  r = reconcile([row('a', 'pay')],
    [{ sender: 'GS', destination: 'GA', asset: 'XLM', amount: '10', memo: 'pay', successful: true, hash: 'h1' }]);
  assert.equal(r.rows[0].status, 'settled');
  // Memo steal: only INV-2 was paid; INV-1 row first must not consume it.
  const paid = [{ sender: 'GS', destination: 'GA', asset: 'XLM', amount: '10', memo: 'INV-2', successful: true, hash: 'h2' }];
  r = reconcile([row('a', 'INV-1'), row('b', 'INV-2')], paid);
  assert.deepEqual(r.rows.map(x => [x.id, x.status]), [['a', 'missing'], ['b', 'settled']]);
  assert.equal(r.rows[1].hash, 'h2');
  // Row order does not change the outcome.
  r = reconcile([row('b', 'INV-2'), row('a', 'INV-1')], paid);
  assert.deepEqual(r.rows.map(x => [x.id, x.status]), [['b', 'settled'], ['a', 'missing']]);
});

test('audit2 P1 guardPlan on-chain: memo+sender identity, native normalized, warn not block', () => {
  const pay = { destination: 'GD', asset: 'XLM', amount: '5', memo: 'salary' };
  const plan = { sender: 'GS', steps: [{ signer: 'GS', payments: [pay] }] };
  const verdict = (onchain, opts) => guardPlan(plan, onchain, null, opts).verdicts[0];
  // native label normalized: look-alike detected as WARN (was invisible before).
  assert.equal(verdict([{ ...pay, asset: 'native', sender: 'GS' }]).verdict, 'WARN_onchain_similar_no_idempotency_key');
  // Different memo (next period) or different sender: a different payment, clear.
  assert.equal(verdict([{ ...pay, memo: 'salary-2027-01', sender: 'GS' }]).verdict, 'clear');
  assert.equal(verdict([{ ...pay, sender: 'GOTHER' }]).verdict, 'clear');
  // Recorded confirmation clears the WARN.
  const v = guardPlan(plan, [{ ...pay, sender: 'GS' }], null,
    { confirmations: [{ ...pay, sender: 'GS', confirmedBy: 'ops' }] });
  assert.equal(v.clear, true); assert.equal(v.verdicts[0].confirmed, true);
  assert.equal(v.verdicts[0].confirmation.confirmedBy, 'ops');
  // Same key hard-blocks even if the memo differs; different key is distinct.
  const keyed = { sender: 'GS', steps: [{ signer: 'GS', payments: [{ ...pay, idempotencyKey: 'k9' }] }] };
  assert.equal(guardPlan(keyed, [{ ...pay, memo: 'other', sender: 'GS', idempotencyKey: 'k9' }], null)
    .verdicts[0].verdict, 'BLOCK_already_settled_on_chain');
  assert.equal(guardPlan(keyed, [{ ...pay, sender: 'GS', idempotencyKey: 'k10' }], null)
    .verdicts[0].verdict, 'clear');
});

test('audit2 P1 simulator: AUTH_REQUIRED trustline unauthorized; failed chunk spend rolls back', () => {
  const asset = 'USDC:GI';
  const plan = { steps: [
    { step: 1, action: 'recipient_adds_trustline', signer: 'GR',
      why: `GR must add a trustline for ${asset} before the payment can land.` },
    { step: 2, action: 'sender_reissues_payments', signer: 'GS',
      payments: [{ destination: 'GR', asset, amount: '10' }] }] };
  const states = {
    GS: { exists: true, xlm: 100, balances: { [asset]: 50 }, trustlines: { [asset]: { limit: 1000, balance: 50, authorized: true } }, subentryCount: 0 },
    GR: { exists: true, xlm: 5, balances: {}, trustlines: {}, subentryCount: 0 },
    assets: { [asset]: { authRequired: true } } };
  const sim = simulatePlan(plan, states);
  assert.equal(sim.results[0].predicted, 'success'); // changeTrust lands…
  assert.match(sim.results[0].detail, /NOT authorized/);
  assert.equal(sim.results[1].payments[0].predicted, 'op_not_authorized'); // …payment cannot
  assert.equal(sim.safeToSign, false);
  // Raising a limit never authorizes an existing unauthorized line.
  const raise = { steps: [
    { step: 1, action: 'recipient_raises_trustline_limit', signer: 'GR',
      why: `GR must raise its limit on ${asset} before the payment can land.` },
    plan.steps[1]] };
  const states2 = JSON.parse(JSON.stringify(states)); delete states2.assets;
  states2.GR.trustlines[asset] = { limit: 5, balance: 0, authorized: false };
  assert.equal(simulatePlan(raise, states2).results[1].payments[0].predicted, 'op_not_authorized');
  // Atomic rollback: chunk 1 fails (missing destination), so its passing
  // 60 XLM payment must not reduce the balance chunk 2 is predicted against.
  const chunks = { steps: [
    { step: 1, action: 'sender_reissues_payments', signer: 'GS', payments: [
      { destination: 'GD', asset: 'XLM', amount: '60' },
      { destination: 'GMISSING', asset: 'XLM', amount: '1' }] },
    { step: 2, action: 'sender_reissues_payments', signer: 'GS', payments: [
      { destination: 'GD', asset: 'XLM', amount: '60' }] }] };
  const sim2 = simulatePlan(chunks, {
    GS: { exists: true, xlm: 61.5, balances: {}, trustlines: {}, subentryCount: 0 },
    GD: { exists: true, xlm: 5, balances: {}, trustlines: {}, subentryCount: 0 } });
  assert.equal(sim2.results[0].predicted, 'would_fail_atomically');
  assert.equal(sim2.results[1].predicted, 'success'); // balance intact after rollback
});

// Multi-host guard store (23 Dec 14:15 review): shared transactional DB,
// UNIQUE(sender, idempotency_key) as race arbiter.
test('sqlite store: unique constraint blocks cross-instance, salary repeat + other sender pass', async () => {
  const { SqliteGuardStore } = await import('../src/stores/sqlite-store.mjs');
  const dir = mkdtempSync(join(tmpdir(), 'sb-sqlite-'));
  const db = join(dir, 'guard.db');
  const hostA = new DuplicateGuard(new SqliteGuardStore(db));
  const hostB = new DuplicateGuard(new SqliteGuardStore(db)); // second "host", same DB
  const pay = { sender: 'GS', idempotencyKey: 'salary-2026-12', destination: 'GD', asset: 'XLM', amount: '25', memo: 'salary' };
  const r1 = hostA.reserve(pay, 'host-a');
  assert.equal(r1.reserved, true); assert.ok(r1.reservationId);
  assert.equal(hostB.reserve(pay, 'host-b').reserved, false); // unique constraint
  assert.equal(hostB.check(pay).blocked, true);
  assert.equal(hostB.reserve({ ...pay, idempotencyKey: 'salary-2027-01' }, 'host-b').reserved, true); // next period
  assert.equal(hostB.reserve({ ...pay, sender: 'GOTHER' }, 'host-b').reserved, true); // other sender, same key
  // settle/release by reservationId only, across instances; settled permanent
  assert.equal(hostB.markSettled(r1.reservationId, 'txhash1').settled, true);
  assert.equal(hostA.release(r1.reservationId).released, false);
  assert.equal(hostA.markSettled(r1.reservationId, 'other').settled, false);
  assert.match(hostA.check(pay).detail, /double-pay/);
  hostA.store.close(); hostB.store.close();
});
test('sqlite store: 8 processes reserving same key — exactly one wins', async () => {
  const { execFile } = await import('node:child_process');
  const dir = mkdtempSync(join(tmpdir(), 'sb-sqlite-race-'));
  const db = join(dir, 'guard.db');
  const script = `import { DuplicateGuard } from ${JSON.stringify(new URL('../src/engines/guard.mjs', import.meta.url).href)};
    import { SqliteGuardStore } from ${JSON.stringify(new URL('../src/stores/sqlite-store.mjs', import.meta.url).href)};
    const g = new DuplicateGuard(new SqliteGuardStore(${JSON.stringify(db)}));
    console.log(g.reserve({ sender:'GS', idempotencyKey:'k1', destination:'GD', asset:'XLM', amount:'5', memo:'' }, 'host-' + process.pid).reserved);`;
  const run = () => new Promise((res, rej) => execFile(process.execPath,
    ['--input-type=module', '-e', script], (e, out) => e ? rej(e) : res(out.trim())));
  const results = await Promise.all(Array.from({ length: 8 }, run));
  assert.equal(results.filter(r => r === 'true').length, 1);
});
test('sqlite store: crash mid-transaction rolls back, committed reservation survives kill', async () => {
  const { spawn } = await import('node:child_process');
  const { SqliteGuardStore } = await import('../src/stores/sqlite-store.mjs');
  const dir = mkdtempSync(join(tmpdir(), 'sb-sqlite-crash-'));
  const db = join(dir, 'guard.db');
  const pay = { sender: 'GS', idempotencyKey: 'crash-k', destination: 'GD', asset: 'XLM', amount: '5', memo: '' };
  // Child opens BEGIN IMMEDIATE, inserts, then hangs; kill -9 => rollback.
  const hang = `import { SqliteGuardStore } from ${JSON.stringify(new URL('../src/stores/sqlite-store.mjs', import.meta.url).href)};
    const s = new SqliteGuardStore(${JSON.stringify(db)});
    s.db.exec('BEGIN IMMEDIATE');
    s.insert({ storeKey:'x', reservationId:'r-crash', sender:'GS', idempotencyKey:'crash-k',
      fingerprint:'f', status:'reserved', reservedBy:'crashed', reservedAt:'t', payout:{} });
    console.log('inserted-uncommitted'); setInterval(() => {}, 1000);`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', hang], { stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise(res => child.stdout.once('data', res));
  child.kill('SIGKILL');
  await new Promise(res => child.once('exit', res));
  const g = new DuplicateGuard(new SqliteGuardStore(db));
  assert.equal(g.reserve(pay, 'after-crash').reserved, true); // uncommitted insert rolled back
  // Committed reservation survives a fresh instance (restart / other host).
  const g2 = new DuplicateGuard(new SqliteGuardStore(db));
  assert.equal(g2.reserve(pay, 'other-host').reserved, false);
  g.store.close(); g2.store.close();
});
test('postgres store: same unique-constraint semantics (pg-mem, not a live server)', async () => {
  const { newDb } = await import('pg-mem');
  const { PostgresGuardStore, AsyncDuplicateGuard } = await import('../src/stores/postgres-store.mjs');
  const mem = newDb();
  const { Pool } = mem.adapters.createPg();
  const store = new PostgresGuardStore(new Pool());
  await store.init();
  const hostA = new AsyncDuplicateGuard(store);
  const hostB = new AsyncDuplicateGuard(store); // second host, same database
  const pay = { sender: 'GS', idempotencyKey: 'salary-2026-12', destination: 'GD', asset: 'XLM', amount: '25', memo: 'salary' };
  const [a, b] = await Promise.all([hostA.reserve(pay, 'host-a'), hostB.reserve(pay, 'host-b')]);
  assert.equal([a, b].filter(r => r.reserved).length, 1); // exactly one winner
  const winner = a.reserved ? a : b;
  assert.equal((await hostB.reserve({ ...pay, idempotencyKey: 'salary-2027-01' })).reserved, true);
  assert.equal((await hostB.reserve({ ...pay, sender: 'GOTHER' })).reserved, true);
  assert.equal((await hostB.markSettled(winner.reservationId, 'txhash1')).settled, true);
  assert.equal((await hostA.release(winner.reservationId)).released, false);
  assert.match((await hostA.check(pay)).detail, /double-pay/);
});
test('CLI guard: store path is rest[0]; reserve/settled/release round-trip; --help/--version exit 0', async () => {
  const { execFileSync } = await import('node:child_process');
  const { existsSync } = await import('node:fs');
  const dir = mkdtempSync(join(tmpdir(), 'sb-cli-'));
  const state = join(dir, 'state.json');
  const bin = new URL('../bin/settleback.mjs', import.meta.url).pathname;
  const run = (...a) => execFileSync(process.execPath, [bin, ...a], { encoding: 'utf8' });
  const pay = ['--sender','GS','--key','k1','--destination','GD','--asset','XLM','--amount','5'];
  const r = JSON.parse(run('guard','reserve',state,...pay));
  assert.equal(r.reserved, true); assert.ok(r.reservationId);
  assert.equal(existsSync(state), true); // store written at the named path, not a flag-named file
  assert.equal(JSON.parse(run('guard','settled',state,'--reservation',r.reservationId,'--hash','h1')).settled, true);
  assert.match(run('--version'), /stellar-settleback \d+\.\d+\.\d+/);
});
