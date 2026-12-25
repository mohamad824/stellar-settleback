// E2E demo (offline fixture) + self-verify: flow order, unsigned XDR,
// simulated approval/settlement labels, read-only testnet evidence.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as S from '@stellar/stellar-sdk';
import { runE2eDemo, readTestnetEvidence, DEMO_LABEL }
  from '../scripts/e2e-demo.mjs';
import { runSelfVerify, SELF_VERIFY_LABEL }
  from '../scripts/self-verify.mjs';
import { NETWORK } from '../src/index.mjs';

const stepNamed = (receipt, name) =>
  receipt.steps.find(s => s.name === name);

test('e2e demo offline: full flow in order, before/after summaries', () => {
  const r = runE2eDemo();
  assert.equal(r.label, DEMO_LABEL);
  assert.match(r.label, /OFFLINE FIXTURE/);
  assert.match(r.label, /not independent validation/i);
  assert.equal(r.mode, 'offline-fixture');
  assert.deepEqual(r.steps.map(s => s.name), [
    'batch_import', 'detect', 'root_cause', 'reconcile',
    'duplicate_proposal', 'independent_recheck_simple', 'unsigned_xdr',
    'human_approval', 'final_reconcile_simulated']);
  assert.deepEqual(r.summary.before, { settled: 2, failed: 1, duplicate: 1,
    missing: 1, stranded_claimable: 1 });
  assert.deepEqual(r.summary.afterSimulated, { settled: 3, duplicate: 1,
    missing: 1, stranded_claimable: 1 });
  assert.equal(r.ok, true);
  assert.equal(r.gateOk, true);
});

test('e2e demo: detect holds uncertain, root cause classified, recheck labelled internal', () => {
  const r = runE2eDemo();
  const detect = stepNamed(r, 'detect');
  assert.equal(detect.failedTx.status, 'failed_on_chain');
  assert.equal(detect.failedTx.safeToRetry, true);
  assert.equal(detect.uncertainTx.status, 'uncertain_held');
  assert.equal(detect.uncertainTx.safeToRetry, false);
  const root = stepNamed(r, 'root_cause');
  assert.equal(root.rawCode, 'paymentNoTrust');
  assert.equal(root.class, 'op_no_trust');
  const recheck = stepNamed(r, 'independent_recheck_simple').recheck;
  assert.equal(recheck.ok, true);
  assert.ok(recheck.checks.every(c => c.ok));
  assert.match(recheck.label, /NOT independent validation/);
});

test('e2e demo: unsigned XDR, gate passes, second operator refused, approval simulated', () => {
  const r = runE2eDemo();
  const xdr = stepNamed(r, 'unsigned_xdr');
  assert.equal(xdr.planSteps.length, 2);
  assert.deepEqual(xdr.planSteps.map(s => s.action),
    ['recipient_adds_trustline', 'sender_reissues_payments']);
  for (const s of xdr.planSteps) {
    assert.equal(s.signed, false);
    assert.equal(s.requiresHumanApproval, true);
    const tx = new S.Transaction(s.xdr, NETWORK);
    assert.equal(tx.signatures.length, 0, 'XDR must carry no signatures');
    assert.ok(tx.operations.length >= 1);
  }
  assert.equal(xdr.reservation.reserved, true);
  assert.equal(xdr.reservation.reservationIds.length, 1);
  assert.equal(xdr.secondOperatorRefused, true);
  assert.equal(xdr.gate.ok, true);
  const approval = stepNamed(r, 'human_approval').approval;
  assert.equal(approval.status, 'SIMULATED_APPROVAL');
  assert.match(approval.approvedBy, /simulated/);
  assert.match(approval.scope, /no signing, no submission/);
});

test('e2e demo: duplicate held out of re-issue, missing/stranded stay flagged after simulation', () => {
  const r = runE2eDemo();
  const proposal = stepNamed(r, 'duplicate_proposal');
  assert.equal(proposal.intraDuplicates.length, 1);
  assert.equal(proposal.intraDuplicates[0].id, 'pay-004');
  assert.equal(proposal.intraDuplicates[0].duplicatesId, 'pay-003');
  const grouped = proposal.planGroups.flatMap(g => g.ids);
  assert.ok(!grouped.includes('pay-004'),
    'duplicate row must not enter any re-issue group');
  assert.ok(grouped.includes('pay-002') && grouped.includes('pay-005') &&
    grouped.includes('pay-006'));
  const final = stepNamed(r, 'final_reconcile_simulated');
  const byId = Object.fromEntries(final.rows.map(x => [x.id, x.status]));
  assert.equal(byId['pay-002'], 'settled'); // simulated settlement only
  assert.equal(byId['pay-004'], 'duplicate');
  assert.equal(byId['pay-005'], 'missing');
  assert.equal(byId['pay-006'], 'stranded_claimable');
  assert.match(final.detail, /Simulated ledger only/);
});

test('e2e demo --testnet: reads existing evidence only, submits nothing', () => {
  const t = readTestnetEvidence();
  assert.equal(t.source, 'evidence/testnet-proof-2026-12-23.md');
  assert.match(t.sender, /^G[A-Z2-7]{55}$/);
  assert.equal(t.transactions.length, 2);
  for (const tx of t.transactions) {
    assert.match(tx.hash, /^[0-9a-f]{64}$/);
    assert.ok(Number.isInteger(tx.ledger) && tx.ledger > 0);
  }
  assert.equal(t.honestLabelsPresent, true);
  assert.equal(t.reproduced, false);
  assert.equal(t.submitted, false);
  assert.equal(t.networkUsed, false);
  assert.match(t.label, /not re-run/);
  const r = runE2eDemo({ testnet: true });
  assert.match(r.mode, /read-only/);
  assert.deepEqual(r.testnetEvidence.transactions, t.transactions);
  // Missing evidence is an honest error, never a fabricated result.
  assert.throws(() => readTestnetEvidence('/nonexistent-settleback-root'),
    /refusing to fabricate/);
});

test('e2e demo CLI: --json --testnet emits parseable receipt, bad flag refused', () => {
  const out = execFileSync(process.execPath,
    ['scripts/e2e-demo.mjs', '--json', '--testnet'],
    { encoding: 'utf8' });
  const receipt = JSON.parse(out);
  assert.equal(receipt.ok, true);
  assert.equal(receipt.steps.length, 9);
  assert.equal(receipt.testnetEvidence.submitted, false);
  assert.throws(() => execFileSync(process.execPath,
    ['scripts/e2e-demo.mjs', '--submit-everything'],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }),
    e => e.status === 2);
});

test('self-verify (skip-tests): consistent, labelled not independent validation', () => {
  const r = runSelfVerify({ skipTests: true });
  assert.equal(r.label, SELF_VERIFY_LABEL);
  assert.match(r.label, /NOT independent validation/);
  assert.equal(r.failed, 0, JSON.stringify(
    r.checks.filter(c => c.status === 'fail'), null, 2));
  assert.equal(r.ok, true);
  const byName = Object.fromEntries(r.checks.map(c => [c.name, c.status]));
  assert.equal(byName['test suite passes'], 'warn'); // skipped, not hidden
  assert.ok(Object.entries(byName).some(([n, s]) =>
    n.startsWith('duplicate guard') && s === 'pass'));
  assert.ok(Object.entries(byName).some(([n, s]) =>
    n.startsWith('reconciliation') && s === 'pass'));
  assert.ok(Object.entries(byName).some(([n, s]) =>
    n.startsWith('lineage: every repo path') && s === 'pass'));
  assert.ok(Object.entries(byName).some(([n, s]) =>
    n.startsWith('custody:') && s === 'pass'));
});
