// SettleBack product flow — the exact operator loop:
// Payment submitted → Monitor Stellar network → Transaction outcome?
//   Success → Verify ledger result
//   Timeout/Unknown → Investigate transaction hash → Already included?
//       Yes → Verify ledger result · No → Root cause analysis
//   Failed → Root cause analysis
// → Generate recovery plan → Safe to retry or fee bump?
//   Yes → Prepare recovery action (Duplicate Guard on this branch)
//   No  → Escalate for operator approval
// → Verify final ledger state → Reconciliation receipt
import * as S from '@stellar/stellar-sdk';
import { diagnoseTx, recoveryPlan, NETWORK } from './core.mjs';
import { classifyTxStatus, simulatePlan, guardPlan } from './engines.mjs';

// Unsigned fee-bump envelope wrapping the original transaction. The fee source
// signs in their own wallet; SettleBack never signs or submits.
export function buildFeeBumpXdr(originalEnvelopeXdr, feeSource, newFeeStroops) {
  const inner = new S.Transaction(originalEnvelopeXdr, NETWORK);
  const fee = Math.max(Number(newFeeStroops), Number(inner.fee) + 100); // fee bump must exceed inner fee
  const bump = S.TransactionBuilder.buildFeeBumpTransaction(feeSource, String(fee), inner, NETWORK);
  return bump.toEnvelope().toXDR('base64');
}

// Pure state machine over already-fetched evidence (unit-testable, demo-friendly).
// input: { record|null, submittedAt, maxTime, now, sequences, states, onchainSettled, guard, batchId, feeBump:{feeSource,newFeeStroops} }
export function runFlow(input) {
  const trace = [];
  const go = (node, detail) => trace.push({ node, detail });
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
        // Not included YET and timebounds alive: the safe recovery action is a
        // fee bump of the SAME transaction (same hash lineage, cannot double-pay),
        // never a fresh re-issue. Duplicate Guard still gates it.
        plan = { steps: [] };
        if (input.feeBump && input.originalEnvelopeXdr) {
          action = { kind: 'fee_bump_unsigned_xdr', signer: input.feeBump.feeSource,
            xdr: buildFeeBumpXdr(input.originalEnvelopeXdr, input.feeBump.feeSource, input.feeBump.newFeeStroops),
            why: 'Same inner transaction, higher fee. It can land at most once, so no double-pay is possible.' };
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
    } else {
      go('outcome_failed', det.detail);
    }
    // Failed on-chain, or expired-never-landed with a known envelope: root cause → plan.
    if (input.record) {
      diag = diagnoseTx(input.record, { expectedMemo: input.expectedMemo });
      go('root_cause_analysis', `${diag.verdict}; classes=${JSON.stringify(diag.failureClasses)}`);
      plan = recoveryPlan(diag, { sequences: input.sequences || {} });
      go('generate_recovery_plan', `${plan.steps.length} step(s), unsigned XDR per signer`);
      simulation = input.states ? simulatePlan(plan, input.states) : null;
      guardVerdict = guardPlan(plan, input.onchainSettled || [], input.guard || null, input.batchId || '');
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
