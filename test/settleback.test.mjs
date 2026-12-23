import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os'; import { join } from 'node:path';
import * as S from '@stellar/stellar-sdk';
import { diagnoseTx, recoveryPlan, reconcile, parseCsv, classifyClaimable, classify } from '../src/core.mjs';
import { classifyTxStatus, detectRetryStorms, DuplicateGuard, payoutDigest, guardPlan, simulatePlan } from '../src/engines.mjs';
import { runFlow, buildFeeBumpXdr } from '../src/flow.mjs';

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
  assert.equal(String(reTx.memo.value), 'claim your (HAX) airdrop');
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
  const p = { batchId: 'payroll-2026-12', destination: 'GBX', asset: 'XLM', amount: '25', memo: 'salary' };
  assert.equal(payoutDigest(p), payoutDigest({ ...p, amount: '25.0000000' }));
  assert.equal(g.reserve(p, 'alice').reserved, true);
  assert.equal(g.reserve(p, 'bob').reserved, false);
  assert.equal(g.check(p).allowed, false);
  g.markSettled(p, 'abc123');
  assert.match(g.check(p).detail, /double-pay/);
  const g2 = new DuplicateGuard(join(dir, 'guard.json')); // persists across restarts
  assert.equal(g2.check(p).allowed, false);
});
test('duplicate guard: guardPlan blocks already-settled reissue', () => {
  const d = diagnoseTx(fx.batch100);
  const plan = recoveryPlan(d, { sequences: seq(d.source) });
  const one = plan.steps.at(-1).payments[0];
  const v = guardPlan(plan, [{ ...one }], null);
  assert.equal(v.clear, false);
  assert.ok(v.verdicts.some(x => x.verdict === 'BLOCK_already_settled_on_chain'));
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

import { analyzeBatch, simulateBatch } from '../src/batch.mjs';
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
  const states = { GA: { exists: true, trustlines: {} }, GB: { exists: true, trustlines: {} } };
  const s = simulateBatch(rows, states, 'GSENDER');
  assert.deepEqual(s.byClass, { success: 1, op_no_trust: 1, op_no_destination: 1 });
});
