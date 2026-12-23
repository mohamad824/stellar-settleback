// Pilot kit / daily-scan mechanisms: honest labels + offline end-to-end.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runPilotKit, receiptMarkdown, PILOT_LABEL } from '../scripts/pilot-kit.mjs';
import { summarizeScan, scanMarkdown, SCAN_LABEL } from '../scripts/daily-scan.mjs';

test('pilot kit offline: real batch diagnosed, unsigned plan, honest label', async () => {
  const r = await runPilotKit({ offline: true });
  assert.equal(r.label, PILOT_LABEL);
  assert.match(r.label, /NOT a customer pilot/);
  assert.equal(r.diagnosis.operationCount, 100);
  assert.equal(r.diagnosis.failedCount, 3);
  assert.ok(r.plan.steps.length >= 1);
  assert.ok(r.plan.steps.every(s => s.signed === false && s.requiresHumanApproval));
  assert.ok(r.reconciliation.summary);
  const md = receiptMarkdown(r);
  assert.match(md, /no customer pilot and no independent validation exist yet/);
  assert.match(md, /890a4c02/);
});

test('pilot kit offline refuses a foreign hash (fixture scope stated)', async () => {
  await assert.rejects(() => runPilotKit({ offline: true, hash: 'a'.repeat(64) }), /only carries the public batch case/);
});

test('daily scan summary separates payout classes, keeps operator-run label', () => {
  const s = summarizeScan({ scanned: 5000, failedTransactions: 1900, failureRate: 0.38,
    ledgerRange: [1, 2], timeRange: ['a', 'b'], paymentFamilyFailures: 1700,
    rawCodes: { paymentUnderfunded: 180 },
    failureClasses: { op_underfunded: 180, op_no_destination: 20, op_no_trust: 3,
      op_line_full: 7, op_not_authorized: 5, op_under_destmin: 900 } }, '2026-12-23T02:47:00Z');
  assert.equal(s.label, SCAN_LABEL);
  assert.equal(s.payoutRelevantTotal, 215);
  const md = scanMarkdown(s, [s]);
  assert.match(md, /NOT user traction/);
  assert.match(md, /not payout pain and are not claimed as such/);
});
