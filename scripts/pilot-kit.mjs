#!/usr/bin/env node
// Self-serve pilot kit — one command, any operator, read-only against Horizon.
//
//   node scripts/pilot-kit.mjs                 # public mainnet batch case + sample CSV
//   node scripts/pilot-kit.mjs --offline       # same, from the recorded mainnet fixture
//   node scripts/pilot-kit.mjs --csv my.csv --account G...   # your own batch, live window
//   node scripts/pilot-kit.mjs --hash <tx>     # diagnose your own failed tx
//   node scripts/pilot-kit.mjs --guard guard-state.json      # persistent Duplicate Guard
//                                                            # (CLI default: <out>/guard-state.json)
//
// FINAL GATE (23 Dec 2026 review): recoveryPlan() alone only produces DRAFT
// unsigned XDR. This kit therefore runs the full pre-signing sequence —
// reservePlan() binds every payout to an anti-duplicate reservation, then
// verifyBeforeSigning() re-checks sequence freshness (sequences re-fetched
// AFTER reserving), simulation against current account state, and the guard.
// The receipt carries the gate verdict: XDR is "ready to sign" ONLY when the
// gate passes; otherwise every step is labelled DRAFT — DO NOT SIGN. Even a
// passed gate must be re-run immediately before signing, because signer
// sequences can move after this receipt is generated.
//
// HONEST LABEL: this is a self-serve mechanism, not a customer pilot.
// Running it is operator-run usage; it is not traction, not a pilot user,
// and not independent validation. No keys, no custody, no submission:
// the output is a diagnosis, a gated unsigned recovery plan, a
// reconciliation, and a receipt you can check against Horizon yourself.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { diagnoseTx, recoveryPlan, reconcile, parseCsv, fetchTx, sequencesFor,
  fetchAccountStates, DuplicateGuard, reservePlan, releasePlanReservations, verifyBeforeSigning, HORIZON } from '../src/index.mjs';

export const PILOT_LABEL = 'operator-run self-serve pilot kit — NOT a customer pilot, NOT traction, NOT independent validation';
export const PUBLIC_CASE_HASH = '890a4c02557fc5dc57f16b18f132ae49d297154792a793d76ced785f1814efae';
export const DRAFT_LABEL = 'DRAFT — final gate NOT passed: DO NOT SIGN';
export const READY_LABEL = 'FINAL GATE PASSED — XDR ready to sign (re-run the gate immediately before signing; sequences can move)';

export function receiptMarkdown(r) {
  const g = r.gate;
  const lines = [
    '# SettleBack pilot-kit receipt', '',
    `> ${PILOT_LABEL}.`, '',
    `- Generated: ${r.generatedAt} · mode: ${r.mode}`,
    `- Case tx: \`${r.diagnosis.hash}\` (ledger ${r.diagnosis.ledger}, verdict **${r.diagnosis.verdict}**)`,
    `- Operations: ${r.diagnosis.operationCount} (${r.diagnosis.healthyCount} healthy, ${r.diagnosis.failedCount} failed)`,
    `- Failure classes: ${JSON.stringify(r.diagnosis.failureClasses)}`,
    `- Recovery plan: ${r.plan.steps.length} unsigned step(s), every step requires human approval, 0 signatures`,
    `- Reconciliation (${r.reconciliation.source}): ${JSON.stringify(r.reconciliation.summary)}`, '',
    '## Final gate (reservePlan → verifyBeforeSigning)', '',
    `**${g.label}**`, '',
    `- Gate verdict: ok=${g.ok} — ${g.warning}`,
    `- Reservations: ${g.reservation.detail} (guard store: ${g.reservation.guardStore})`,
    `- Reservation IDs: ${g.reservation.reservationIds.length ? g.reservation.reservationIds.map(id => `\`${id}\``).join(', ') : '(none held)'}`,
    ...(g.reservation.releasedOnGateFailure?.length
      ? [`- Reservation lifecycle: final gate failed, so this run's ${g.reservation.releasedOnGateFailure.length} reservation(s) were released — the DRAFT plan does not lock the payouts; rebuild, re-reserve, re-verify. Settled records are never released.`]
      : g.ok ? ['- Reservation lifecycle: held for signing (lease expires; re-run the gate immediately before signing).'] : []),
    `- Sequence freshness: fresh=${g.sequences.fresh} — ${g.sequences.warning}`,
    `- Simulation: safeToSign=${g.simulation.safeToSign} (${g.simulation.results.map(x => `step ${x.step}: ${x.predicted}`).join('; ')})`,
    `- Duplicate Guard: clear=${g.guard.clear}, blocked=${g.guard.blocked}, needsConfirmation=${g.guard.needsConfirmation}`,
    ...(g.blockedSteps.length ? [`- Blocked steps: ${g.blockedSteps.map(b => `step ${b.step} (${b.reason})`).join('; ')}`] : []),
    ...(g.ok
      ? ['- After signing each step in your own wallet, record settlement per payout: `settleback guard settled <guard-state> --reservation <reservationId> --hash <txHash>`.']
      : ['- The XDR below is a DRAFT for review only. Fix the gate reasons above, rebuild against current sequences, reserve, and re-verify before anyone signs.']),
    '',
    `## Recovery steps (unsigned XDR — ${g.ok ? 'final gate passed, sign in your own wallet after re-verifying' : 'DRAFT, DO NOT SIGN'})`, '',
    ...r.plan.steps.map(s => `${s.step}. **${s.action}** — signer \`${s.signer}\`${s.sequenceUsed ? ` · sequence ${s.sequenceUsed}` : ''}${s.xdr ? ` · XDR ${s.xdr.length} chars` : ' · no XDR (operator action)'}${s.note ? ` · ${s.note}` : ''}`),
    '', '## Verify it yourself', '',
    `- Horizon: ${HORIZON}/transactions/${r.diagnosis.hash}`,
    '- Re-run: `node scripts/pilot-kit.mjs` (live) or `--offline` (recorded fixture, same diagnosis; offline XDR is always DRAFT because current sequences/state cannot be fetched)',
    '- Full evidence reproduction: `npm run reproduce` (see docs/VALIDATION.md)', '',
    'Pilot status, stated plainly: no customer pilot and no independent validation exist yet.',
    'This receipt proves the mechanism runs end-to-end on real mainnet data — nothing more.', ''];
  return lines.join('\n');
}

export async function runPilotKit({ hash = PUBLIC_CASE_HASH, csvText, fixture, account, offline = false,
  fetchFn = fetch, guard = null, guardPath = null, reservedBy = 'pilot-kit-operator',
  confirmSimilar = false, confirmedBy = null } = {}) {
  let record, mode;
  if (offline) {
    const fx = JSON.parse(readFileSync(new URL('../test/fixtures/mainnet-cases.json', import.meta.url), 'utf8'));
    record = fx.batch100; mode = 'offline (recorded real mainnet fixture)';
    if (hash !== PUBLIC_CASE_HASH) throw new Error('--offline only carries the public batch case; drop --offline for your own hash');
  } else {
    record = await fetchTx(hash, fetchFn); mode = 'live Horizon mainnet (read-only)';
  }
  const diag = diagnoseTx(record);
  const signers = [diag.source, ...diag.operations.map(o => o.destination).filter(Boolean)];
  const sequences = offline ? {} : await sequencesFor(signers, fetchFn).catch(() => ({}));
  const plan = recoveryPlan(diag, { sequences });
  // Deterministic per-payout idempotency keys derived from the failed tx:
  // re-running the kit for the same case against a persistent guard is
  // blocked as a duplicate recovery instead of silently re-issuing.
  for (const s of plan.steps) (s.payments || []).forEach((p, i) => {
    p.sender ??= s.signer;
    p.idempotencyKey ??= `settleback-recovery:${diag.hash}:${s.step}:${i}`;
  });

  const expected = parseCsv(csvText ?? readFileSync(new URL('../examples/batch.csv', import.meta.url), 'utf8'));
  let onchain = [], claimables = [], source;
  if (account && !offline) {
    source = `live payment window of ${account}`;
    for (const failed of [false, true]) {
      let url = `${HORIZON}/accounts/${account}/payments?limit=200&order=desc&include_failed=${failed}`;
      for (let p = 0; p < 5; p++) {
        const j = await (await fetchFn(url)).json();
        for (const r of j._embedded.records) {
          if (r.type !== 'payment' || r.from !== account) continue;
          onchain.push({ destination: r.to, asset: r.asset_type === 'native' ? 'XLM' : `${r.asset_code}:${r.asset_issuer}`, amount: r.amount, hash: r.transaction_hash, successful: r.transaction_successful, memo: r.memo ?? '' });
        }
        url = j._links.next.href;
      }
    }
  } else {
    const f = fixture ?? JSON.parse(readFileSync(new URL('../examples/onchain-fixture.json', import.meta.url), 'utf8'));
    onchain = f.onchain || []; claimables = f.claimables || [];
    source = 'published sample CSV (real destinations from the public batch) vs recorded on-chain fixture';
  }
  const rec = reconcile(expected, onchain, claimables);

  // --- Final gate: reserve every payout, then verify before signing. ---
  const guardStore = guard ? 'supplied DuplicateGuard instance'
    : guardPath ? `persistent file ${guardPath} (single-host; use a transactional store for multi-host)`
    : 'in-memory ephemeral (binding proven this run only; pass --guard <file> for cross-run duplicate protection)';
  const g = guard ?? new DuplicateGuard(guardPath);
  const reservation = reservePlan(plan, g, reservedBy, { confirmSimilar, confirmedBy });
  // Freshness: sequences and account state are re-fetched AFTER reserving,
  // so the gate judges the XDR against current chain state, not build time.
  // Offline there is nothing current to fetch — the gate must fail and the
  // XDR stays DRAFT.
  const currentSequences = offline ? {} : await sequencesFor(signers, fetchFn).catch(() => ({}));
  const states = offline ? {} : await fetchAccountStates(signers, fetchFn).catch(() => ({}));
  const verdict = verifyBeforeSigning(plan, {
    currentSequences, states, guard: g, diag,
    reservationIds: reservation.reservationIds,
    onchainSettled: onchain.filter(o => o.successful),
  });
  // Lifecycle: a failed final gate must not leave this run's reservations
  // locking the payouts forever. Release exactly the IDs this run made
  // (settled records are refused by the guard and stay protected); a passed
  // gate keeps them held for signing.
  const releasedOnGateFailure = !verdict.ok && reservation.reserved
    ? releasePlanReservations(g, reservation.reservationIds).released : [];
  const gate = {
    ok: verdict.ok, signReady: verdict.ok,
    label: verdict.ok ? READY_LABEL : DRAFT_LABEL,
    warning: verdict.warning,
    reservation: { reserved: reservation.reserved, detail: reservation.detail,
      reservationIds: reservation.reservationIds,
      heldReservationIds: verdict.ok ? reservation.reservationIds : [],
      releasedOnGateFailure, guardStore },
    reservationsBound: verdict.reservations.bound,
    sequences: { checked: !offline, fresh: verdict.sequences.fresh, stale: verdict.sequences.stale,
      warning: verdict.sequences.warning, rebuiltPlanAvailable: !!verdict.sequences.rebuiltPlan },
    simulation: { safeToSign: verdict.simulation.safeToSign,
      results: verdict.simulation.results.map(x => ({ step: x.step, action: x.action, predicted: x.predicted, detail: x.detail })) },
    guard: { clear: verdict.guard.clear, blocked: verdict.guard.blocked,
      needsConfirmation: verdict.guard.needsConfirmation,
      verdicts: verdict.guard.verdicts.filter(v => v.verdict !== 'clear') },
    blockedSteps: verdict.blockedSteps,
  };
  return {
    label: PILOT_LABEL, generatedAt: new Date().toISOString(), mode,
    diagnosis: { hash: diag.hash, ledger: diag.ledger, verdict: diag.verdict, source: diag.source,
      operationCount: diag.operationCount, healthyCount: diag.healthyCount, failedCount: diag.failedCount,
      failureClasses: diag.failureClasses, findings: diag.findings },
    plan: { signReady: gate.signReady, label: gate.label,
      steps: plan.steps.map(s => ({ step: s.step, action: s.action, signer: s.signer, signed: false,
        requiresHumanApproval: true, sequenceUsed: s.sequenceUsed ?? null,
        xdr: s.xdr ?? null, note: s.note ?? s.blocked ?? null })) },
    gate,
    reconciliation: { source, summary: rec.summary, rows: rec.rows },
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const argv = process.argv.slice(2);
  const flag = n => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
  const outDir = flag('--out') || 'pilot-out';
  mkdirSync(outDir, { recursive: true });
  const receipt = await runPilotKit({
    hash: flag('--hash') || PUBLIC_CASE_HASH,
    csvText: flag('--csv') ? readFileSync(flag('--csv'), 'utf8') : undefined,
    account: flag('--account'), offline: argv.includes('--offline'),
    // Persistent guard by default so a second run of the same case is
    // blocked as a duplicate recovery; --guard overrides the location.
    guardPath: flag('--guard') || `${outDir}/guard-state.json`,
    confirmSimilar: argv.includes('--confirm-similar'), confirmedBy: flag('--confirmed-by') || null,
  });
  writeFileSync(`${outDir}/receipt.json`, JSON.stringify(receipt, null, 2));
  writeFileSync(`${outDir}/receipt.md`, receiptMarkdown(receipt));
  console.log(receiptMarkdown(receipt));
  console.log(`wrote ${outDir}/receipt.md and ${outDir}/receipt.json`);
}
