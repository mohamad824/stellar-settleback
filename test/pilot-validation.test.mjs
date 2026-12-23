// Pilot kit / daily-scan mechanisms: honest labels + offline end-to-end.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runPilotKit, receiptMarkdown, PILOT_LABEL } from '../scripts/pilot-kit.mjs';
import { summarizeScan, scanMarkdown, SCAN_LABEL } from '../scripts/daily-scan.mjs';
import { readFileSync } from 'node:fs';
import { DuplicateGuard } from '../src/index.mjs';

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
  // Final gate ran even offline: payouts reserved+bound, but current
  // sequences/state cannot be fetched offline, so XDR stays DRAFT.
  assert.equal(r.gate.reservation.reserved, true);
  assert.equal(r.gate.reservationsBound, true);
  assert.ok(r.gate.reservation.reservationIds.length >= 100);
  assert.equal(r.gate.ok, false);
  // Lifecycle: gate failed offline -> this run's reservations released,
  // nothing held, DRAFT does not lock the payouts.
  assert.equal(r.gate.reservation.releasedOnGateFailure.length, r.gate.reservation.reservationIds.length);
  assert.deepEqual(r.gate.reservation.heldReservationIds, []);
  assert.match(md, /were released/);
  assert.equal(r.plan.signReady, false);
  assert.match(r.gate.label, /DRAFT — final gate NOT passed: DO NOT SIGN/);
  assert.match(md, /Final gate \(reservePlan → verifyBeforeSigning\)/);
  assert.match(md, /DRAFT, DO NOT SIGN/);
});

// Live-shaped pilot kit with a mocked Horizon: batch100 fixture + accounts.
function mockHorizon({ sequence = '1000', sequenceAfterBuild = null } = {}) {
  const fx = JSON.parse(readFileSync(new URL('./fixtures/mainnet-cases.json', import.meta.url), 'utf8'));
  let accountCalls = 0;
  return async (url) => {
    if (url.includes('/transactions/')) return { ok: true, json: async () => fx.batch100 };
    if (url.includes('/accounts/')) {
      accountCalls++;
      // Build-time sequence fetch is the first sequencesFor batch (<=101
      // accounts, concurrency 10); gate re-fetch happens after reserving.
      const seq = sequenceAfterBuild && accountCalls > 101 ? sequenceAfterBuild : sequence;
      return { ok: true, json: async () => ({ sequence: seq, subentry_count: 0,
        balances: [{ asset_type: 'native', balance: '1000000' }], flags: {} }) };
    }
    throw new Error('unexpected url ' + url);
  };
}

test('pilot kit gate: reservePlan binds all payouts, fresh sequences pass', async () => {
  const guard = new DuplicateGuard(null);
  const r = await runPilotKit({ fetchFn: mockHorizon(), guard });
  assert.equal(r.gate.reservation.reserved, true);
  assert.equal(r.gate.reservationsBound, true);
  assert.equal(r.gate.sequences.fresh, true);
  assert.equal(r.gate.ok, true, r.gate.warning);
  assert.equal(r.plan.signReady, true);
  assert.match(receiptMarkdown(r), /FINAL GATE PASSED/);
  // Same case again against the same guard: duplicate recovery blocked,
  // XDR demoted to DRAFT — never silently re-issued.
  const again = await runPilotKit({ fetchFn: mockHorizon(), guard });
  assert.equal(again.gate.reservation.reserved, false);
  assert.equal(again.gate.ok, false);
  assert.match(again.gate.label, /DRAFT/);
  assert.match(receiptMarkdown(again), /DO NOT SIGN/);
});

test('pilot kit gate: sequence moved after build -> stale, DRAFT', async () => {
  const guard = new DuplicateGuard(null);
  const r = await runPilotKit({ fetchFn: mockHorizon({ sequenceAfterBuild: '1005' }), guard });
  assert.equal(r.gate.reservation.reserved, true);
  assert.equal(r.gate.sequences.fresh, false);
  assert.ok(r.gate.sequences.stale.length >= 1);
  assert.equal(r.gate.ok, false);
  assert.match(r.gate.warning, /DO NOT SIGN/);
  assert.match(receiptMarkdown(r), /DRAFT, DO NOT SIGN/);
  // Lifecycle regression: gate failure released this run's reservations, so
  // a rebuilt plan against fresh sequences can reserve the same case again
  // instead of being locked out forever by the stale DRAFT.
  assert.equal(r.gate.reservation.releasedOnGateFailure.length, r.gate.reservation.reservationIds.length);
  assert.deepEqual(r.gate.reservation.heldReservationIds, []);
  const rebuilt = await runPilotKit({ fetchFn: mockHorizon(), guard });
  assert.equal(rebuilt.gate.reservation.reserved, true);
  assert.equal(rebuilt.gate.ok, true, rebuilt.gate.warning);
});

test('pilot kit offline refuses a foreign hash (fixture scope stated)', async () => {
  await assert.rejects(() => runPilotKit({ offline: true, hash: 'a'.repeat(64) }), /only carries the public batch case/);
});

test('daily scan: trading-offer underfunded excluded from payout-relevant (23 Dec correction)', () => {
  // Shape of the corrected 23 Dec scan: 79 sell + 11 buy offer underfunded
  // are trading, not payout. Unfiltered op_underfunded would claim them.
  const rawCodes = { paymentUnderfunded: 40, pathPaymentStrictSendUnderfunded: 10,
    createAccountUnderfunded: 5, paymentNoDestination: 20, paymentNoTrust: 3,
    pathPaymentStrictReceiveLineFull: 2, paymentNotAuthorized: 4,
    manageSellOfferUnderfunded: 79, manageBuyOfferUnderfunded: 11,
    manageSellOfferNotFound: 30, pathPaymentStrictSendUnderDestmin: 900,
    claimClaimableBalanceNoTrust: 7, changeTrustLowReserve: 6 };
  const s = summarizeScan({ scanned: 5000, failedTransactions: 756, failureRate: 0.1512,
    ledgerRange: [1, 2], timeRange: ['a', 'b'], paymentFamilyFailures: 1000,
    failureClasses: { op_underfunded: 145, op_no_destination: 20, op_no_trust: 10,
      op_line_full: 2, op_not_authorized: 4, op_under_destmin: 900 },
    rawCodes }, '2026-12-23T02:47:00Z');
  assert.equal(s.payoutRelevant.op_underfunded, 55); // 40+10+5, not 145
  assert.equal(s.payoutRelevant.op_no_trust, 3); // claimable no-trust excluded
  assert.equal(s.payoutRelevantTotal, 84);
  assert.equal(s.tradingOfferUnderfundedExcluded, 90);
  assert.equal(s.failureFamilies.trading_offer, 120);
  assert.equal(s.failureFamilies.payment, 67);
  assert.equal(s.failureFamilies.path_payment, 912);
  assert.equal(s.failureFamilies.create_account, 5);
  const md = scanMarkdown(s, [s]);
  assert.match(md, /NOT user traction/);
  assert.match(md, /not payout pain/);
  assert.match(md, /Definition: payout-relevant = raw result codes in the payment, path-payment, or create-account families/);
  assert.match(md, /exactly one successful/);
  assert.match(md, /multi-day consistency is not yet proven/);
});
