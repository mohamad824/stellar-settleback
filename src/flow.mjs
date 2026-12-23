// Product flow — Zul's flowchart as a tested state machine:
// Payment submitted → Monitor → outcome? (Success→verify · Timeout/Unknown→
// investigate hash→already included? · Failed→root cause) → recovery plan →
// safe to retry or fee bump? (Yes→prepare, Duplicate Guard gating · No→
// escalate) → verify final ledger state → reconciliation receipt.
// Fee-bump pricing follows Stellar replace-by-fee: replacing a queued tx
// needs bid-per-op >= 10x queued bid-per-op, fee bump counts as +1 op.
import * as S from '@stellar/stellar-sdk';
import { NETWORK } from './horizon.mjs';
import { classifyTxStatus } from './engines/detector.mjs';
import { diagnoseTx } from './engines/root-cause.mjs';
import { recoveryPlan } from './engines/planner.mjs';
import { guardPlan } from './engines/guard.mjs';
import { simulatePlan } from './engines/simulator.mjs';
export function feeBumpQuote(originalEnvelopeXdr, { requestedFeeStroops = 0, replacingQueued = true } = {}) {
  const inner = new S.Transaction(originalEnvelopeXdr, NETWORK);
  const innerOps = inner.operations.length, innerFee = Number(inner.fee), totalOps = innerOps + 1;
  const validityMin = Math.max(100 * totalOps, Math.ceil(innerFee / innerOps) * totalOps);
  const replacementMin = Math.ceil((10 * innerFee * totalOps) / innerOps);
  const requiredFeeStroops = replacingQueued ? Math.max(validityMin, replacementMin) : validityMin;
  const feeStroops = Math.max(Number(requestedFeeStroops) || 0, requiredFeeStroops);
  return { innerOps, innerFeeStroops: innerFee, innerBidPerOp: innerFee / innerOps, totalOps,
    validityMinStroops: validityMin, replacementMinStroops: replacingQueued ? replacementMin : null,
    requiredFeeStroops, feeStroops, bidPerOp: feeStroops / totalOps, replacingQueued,
    calculation: replacingQueued
      ? `Replace-by-fee: bid/op must be >=10x queued bid/op (${innerFee}/${innerOps}=${innerFee / innerOps} stroops/op); fee bump counts as +1 op (${totalOps} total) => required >= ceil(10x${innerFee}x${totalOps}/${innerOps}) = ${replacementMin} stroops. Using ${feeStroops} stroops (${feeStroops / totalOps}/op).`
      : `No queued tx to replace: validity minimum ${validityMin} stroops (100x${totalOps} ops, bid/op >= inner ${innerFee / innerOps}). Using ${feeStroops} stroops.` };
}
export function buildFeeBumpXdr(originalEnvelopeXdr, feeSource, newFeeStroops, opts = {}) {
  const inner = new S.Transaction(originalEnvelopeXdr, NETWORK);
  const q = feeBumpQuote(originalEnvelopeXdr, { requestedFeeStroops: newFeeStroops, ...opts });
  // SDK buildFeeBumpTransaction takes BASE fee (per operation), not total.
  const bump = S.TransactionBuilder.buildFeeBumpTransaction(feeSource, String(Math.ceil(q.feeStroops / q.totalOps)), inner, NETWORK);
  return bump.toEnvelope().toXDR('base64');
}
export function runFlow(input) {
  const trace = []; const go = (node, detail) => trace.push({ node, detail });
  go('payment_submitted', input.hash || '(hash pending)');
  go('monitor_stellar_network', 'Horizon mainnet, read-only');
  const det = classifyTxStatus(input);
  let diag = null, plan = null, simulation = null, guardVerdict = null, action = null;
  if (det.status === 'settled') {
    go('outcome_success', det.detail);
    go('verify_ledger_result', `ledger ${input.record.ledger}, successful=true`);
  } else {
    if (det.status === 'uncertain_held' || det.status === 'expired_never_landed') {
      go('outcome_timeout_unknown', det.detail);
      go('investigate_transaction_hash', input.hash);
      go('already_included?', input.record ? 'yes' : 'no');
      if (det.status === 'uncertain_held') {
        plan = { steps: [] };
        if (input.feeBump && input.originalEnvelopeXdr) {
          const opts = { replacingQueued: input.feeBump.replacingQueued !== false };
          const quote = feeBumpQuote(input.originalEnvelopeXdr, { requestedFeeStroops: input.feeBump.newFeeStroops, ...opts });
          action = { kind: 'fee_bump_unsigned_xdr', signer: input.feeBump.feeSource,
            xdr: buildFeeBumpXdr(input.originalEnvelopeXdr, input.feeBump.feeSource, input.feeBump.newFeeStroops, opts),
            feeCalculation: quote,
            why: `Same inner transaction, higher fee. It can land at most once, so no double-pay is possible. ${quote.calculation}` };
          go('safe_to_retry_or_fee_bump?', 'fee bump yes — identical inner tx, cannot double-pay; fresh re-issue NO while outcome uncertain');
          go('prepare_recovery_action', 'unsigned fee-bump XDR for human signer');
        } else {
          go('safe_to_retry_or_fee_bump?', 'no — outcome uncertain, wait for expiry or on-chain proof');
          go('escalate_for_operator_approval', 'held: do not re-issue; re-check detector after timebounds expire');
        }
        go('verify_final_ledger_state', 'pending — re-run detector until settled/failed/expired');
        go('reconciliation_receipt', 'status=uncertain_held; no payout marked settled or failed yet');
        return { trace, detector: det, diagnosis: diag, plan, simulation, guard: guardVerdict, action,
          receipt: { hash: input.hash, status: 'uncertain_held', safeToRetry: false } };
      }
    } else go('outcome_failed', det.detail);
    if (input.record) {
      diag = diagnoseTx(input.record, { expectedMemo: input.expectedMemo });
      go('root_cause_analysis', `${diag.verdict}; classes=${JSON.stringify(diag.failureClasses)}`);
      plan = recoveryPlan(diag, { sequences: input.sequences || {} });
      go('generate_recovery_plan', `${plan.steps.length} step(s), unsigned XDR per signer`);
      simulation = input.states ? simulatePlan(plan, input.states) : null;
      guardVerdict = guardPlan(plan, input.onchainSettled || [], input.guard || null,
        { reservationIds: input.reservationIds || [], confirmations: input.confirmations || [] });
      const safe = det.safeToRetry && guardVerdict.clear && (simulation ? simulation.safeToSign : true);
      go('safe_to_retry_or_fee_bump?', safe
        ? `yes — detector=${det.status}, duplicateGuard=clear, simulator=${simulation ? 'safe' : 'not run'}`
        : `no — detector=${det.status}, duplicateGuard=${guardVerdict.clear ? 'clear' : 'BLOCKED'}, simulator=${simulation ? (simulation.safeToSign ? 'safe' : 'would fail again') : 'not run'}`);
      if (safe) { action = { kind: 'recovery_plan_unsigned_xdr', steps: plan.steps.length }; go('prepare_recovery_action', 'unsigned XDR steps ready for named human signers'); }
      else go('escalate_for_operator_approval', 'blocked by guard/simulator/detector — operator decides, nothing auto-sent');
    } else {
      go('root_cause_analysis', 'transaction never landed and timebounds expired; original envelope is dead');
      go('generate_recovery_plan', 're-issue original payments as fresh unsigned XDR through Duplicate Guard');
      go('safe_to_retry_or_fee_bump?', 'yes for re-issue (expired tx can never land), guarded by idempotency digest');
      go('prepare_recovery_action', 'fresh unsigned XDR for sender/operator signer');
      action = { kind: 'reissue_after_expiry' };
    }
  }
  go('verify_final_ledger_state', diag ? `diagnosis verdict=${diag.verdict}` : 'settled on ledger');
  const status = det.status === 'settled' ? 'settled' : action ? 'recovery_prepared_unsigned' : 'escalated';
  go('reconciliation_receipt', `status=${status}`);
  return { trace, detector: det, diagnosis: diag, plan, simulation, guard: guardVerdict, action,
    receipt: { hash: input.hash, status, safeToRetry: det.safeToRetry } };
}
