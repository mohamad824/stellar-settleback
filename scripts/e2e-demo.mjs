#!/usr/bin/env node
// End-to-end demo of the SettleBack recovery flow on an OFFLINE FIXTURE.
//
//   node scripts/e2e-demo.mjs             # offline fixture flow (default)
//   node scripts/e2e-demo.mjs --json      # machine-readable receipt only
//   node scripts/e2e-demo.mjs --testnet   # + read the EXISTING testnet
//                                         #   evidence file (read-only)
//
// Honest labels, up front: every account, hash and ledger entry below is a
// synthetic fixture built in this file. Nothing touches the network, no
// key exists anywhere in the demo, the XDR is unsigned, the "human
// approval" is simulated, and the final reconciliation runs against a
// simulated settlement — not a real ledger. This demonstrates the flow
// shape; it is NOT a customer pilot, NOT traction and NOT independent
// validation. The simple re-check step is an internal cross-check by a
// second code path in this same script, not a third-party review.
//
// --testnet does not run anything on testnet and submits nothing: it only
// reads and parses evidence/testnet-proof-2026-12-23.md, the operator-run
// proof recorded on 23 Dec 2026, and reports exactly what that file says.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as S from '@stellar/stellar-sdk';
import {
  analyzeBatch, classify, classifyTxStatus, DuplicateGuard, EXPLAIN,
  parseCsv, payoutDigest, reconcile, recoveryPlan, reservePlan,
  verifyBeforeSigning,
} from '../src/index.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const DEMO_LABEL =
  'OFFLINE FIXTURE DEMO — synthetic accounts/hashes, unsigned XDR, ' +
  'simulated approval, simulated final settlement. Not a pilot, not ' +
  'traction, not independent validation.';

// Deterministic, valid public addresses from fixed bytes. These are
// fixture identifiers only: no secret key is derived or held anywhere.
const fixtureAddress = byte =>
  S.StrKey.encodeEd25519PublicKey(Buffer.alloc(32, byte));

export function buildFixture() {
  const sender = fixtureAddress(0x11);
  const issuer = fixtureAddress(0x99);
  const usd = `USD:${issuer}`;
  const [a, b, c, d, e] = [0x22, 0x33, 0x44, 0x55, 0x66].map(fixtureAddress);
  const memo = 'payroll-2026-12';
  // Batch import surface: a CSV exactly as an operator would export it.
  // pay-004 repeats pay-003 including its idempotency key (the duplicate).
  const csv = [
    'id,sender,destination,asset,amount,memo,idempotency_key',
    `pay-001,${sender},${a},XLM,10.0000000,${memo},pay-001`,
    `pay-002,${sender},${b},${usd},25.0000000,${memo},pay-002`,
    `pay-003,${sender},${c},XLM,5.0000000,${memo},pay-003`,
    `pay-004,${sender},${c},XLM,5.0000000,${memo},pay-003`,
    `pay-005,${sender},${d},XLM,7.0000000,${memo},pay-005`,
    `pay-006,${sender},${e},XLM,3.0000000,${memo},pay-006`,
  ].join('\n');
  // Fixture "ledger" view. Hashes are fixture strings, never real hashes.
  const onchain = [
    { destination: a, asset: 'XLM', amount: '10.0000000', sender, memo,
      successful: true, hash: 'fixture:settled-pay-001' },
    { destination: b, asset: usd, amount: '25.0000000', sender, memo,
      successful: false, hash: 'fixture:failed-pay-002' },
    { destination: c, asset: 'XLM', amount: '5.0000000', sender, memo,
      successful: true, hash: 'fixture:settled-pay-003' },
  ];
  const claimables = [
    { id: 'fixture:claimable-pay-006', destination: e, asset: 'XLM',
      amount: '3.0000000', sponsor: sender },
  ];
  const failures = [
    { destination: b, asset: usd, amount: '25.0000000', class: 'op_no_trust' },
  ];
  return { sender, issuer, usd, memo, recipients: { a, b, c, d, e },
    csv, onchain, claimables, failures };
}

// Simple internal cross-check: recount everything by a second, separate
// code path instead of trusting the engines' own summaries. This catches
// wiring mistakes in the demo; it is not independent validation.
function simpleRecheck({ rows, rec, batch }) {
  const checks = [];
  const add = (name, ok, detail) => checks.push({ name, ok: !!ok, detail });
  const recount = {};
  for (const r of rec.rows) recount[r.status] = (recount[r.status] || 0) + 1;
  add('reconciliation summary recounts exactly',
    JSON.stringify(recount) === JSON.stringify(rec.summary),
    `recount=${JSON.stringify(recount)}`);
  add('every imported row classified exactly once',
    rec.rows.length === rows.length &&
      new Set(rec.rows.map(r => r.id)).size === rows.length,
    `${rec.rows.length}/${rows.length} rows`);
  const settledRows = rec.rows.filter(r => r.status === 'settled').length;
  add('one-to-one: settled rows never exceed settled fixture payments',
    settledRows <= 2, `${settledRows} settled rows vs 2 settled payments`);
  const dup = batch.intraDuplicates;
  add('intra-batch duplicate is pay-004 repeating pay-003',
    dup.length === 1 && dup[0].id === 'pay-004' && dup[0].duplicatesId === 'pay-003',
    JSON.stringify(dup.map(x => `${x.id}->${x.duplicatesId}`)));
  const pay003 = rows.find(r => r.id === 'pay-003');
  const pay004 = rows.find(r => r.id === 'pay-004');
  add('duplicate rows share one payout digest',
    payoutDigest(pay003) === payoutDigest(pay004),
    payoutDigest(pay003).slice(0, 16) + '…');
  add('missing row stays unknown, never marked failed or settled',
    rec.rows.find(r => r.id === 'pay-005')?.unknown === true,
    'pay-005 unknown=true (widen scan / verify first, do not re-issue)');
  return { label: 'simple internal re-check (second code path in this ' +
      'script) — NOT independent validation by a third party',
    ok: checks.every(c => c.ok), checks };
}

export function runE2eDemo({ testnet = false, root = ROOT } = {}) {
  const fx = buildFixture();
  const steps = [];
  const step = (name, detail, data = {}) =>
    steps.push({ step: steps.length + 1, name, detail, ...data });

  // 1. Batch import.
  const rows = parseCsv(fx.csv).map(r => ({ ...r, idempotencyKey: r.idempotency_key }));
  step('batch_import',
    `Imported ${rows.length} payout rows from fixture CSV (synthetic).`,
    { rows: rows.map(r => r.id) });

  // 2. Detect: failed batch is safe to plan recovery for; the missing
  //    row's transaction is not found and its timebounds are still alive,
  //    so it is held as uncertain — never safe to retry blindly.
  const failedTx = classifyTxStatus({ record:
    { successful: false, ledger: '(fixture)', fee_charged: '100' } });
  const uncertainTx = classifyTxStatus({ record: null,
    submittedAt: '2026-12-23T00:00:00Z',
    maxTime: Math.floor(Date.parse('2026-12-24T00:00:00Z') / 1000),
    now: new Date('2026-12-23T01:00:00Z') });
  step('detect',
    `pay-002 batch: ${failedTx.status} (safeToRetry=${failedTx.safeToRetry}). ` +
    `pay-005: ${uncertainTx.status} (safeToRetry=${uncertainTx.safeToRetry}) — held, not re-issued.`,
    { failedTx, uncertainTx });

  // 3. Root cause from the raw result code.
  const rootCauseClass = classify('paymentNoTrust');
  step('root_cause',
    `paymentNoTrust -> ${rootCauseClass}: ${EXPLAIN[rootCauseClass]}`,
    { rawCode: 'paymentNoTrust', class: rootCauseClass });

  // 4. Reconcile expected rows against the fixture ledger view.
  const batch = analyzeBatch(rows, fx.onchain, fx.claimables, fx.failures);
  const rec = reconcile(rows, fx.onchain, fx.claimables);
  step('reconcile',
    `Before recovery: ${JSON.stringify(rec.summary)} ` +
    `(root causes: ${JSON.stringify(batch.rootCauses)}).`,
    { summary: rec.summary, rootCauses: batch.rootCauses,
      rows: rec.rows.map(r => ({ id: r.id, status: r.status })) });

  // 5. Duplicate proposal: what the operator is proposed to do about the
  //    duplicate and each recovery group. The duplicate is held out of
  //    every re-issue group until a human decides which row is real.
  step('duplicate_proposal',
    `Intra-batch duplicate held for operator decision: ` +
    batch.intraDuplicates.map(x => `${x.id} duplicates ${x.duplicatesId}`).join(', ') +
    `. Recovery groups: ${batch.recovery.planGroups.map(g => `${g.action}=[${g.ids.join(',')}]`).join('; ')}.`,
    { intraDuplicates: batch.intraDuplicates,
      planGroups: batch.recovery.planGroups });

  // 6. Simple independent re-check (internal, labelled as such).
  const recheck = simpleRecheck({ rows, rec, batch });
  step('independent_recheck_simple',
    `${recheck.checks.filter(c => c.ok).length}/${recheck.checks.length} ` +
    `cross-checks pass. ${recheck.label}.`,
    { recheck });

  // 7. Unsigned XDR recovery plan + Duplicate Guard reservation + final
  //    gate. Sequences and account states are fixture values; in real use
  //    they are re-fetched from Horizon immediately before signing.
  const diag = { hash: 'fixture:failed-pay-002', source: fx.sender,
    memo: fx.memo, operations: [
      { index: 0, type: 'payment', destination: fx.recipients.b,
        asset: fx.usd, amount: '25.0000000', class: rootCauseClass,
        resultCode: 'paymentNoTrust' } ] };
  const sequences = { [fx.sender]: '1000', [fx.recipients.b]: '2000' };
  const plan = recoveryPlan(diag, { sequences });
  // Bind the batch row's stable idempotency key onto the plan payout so
  // the guard's hard duplicate protection applies to the re-issue.
  for (const s of plan.steps) for (const p of s.payments || []) {
    p.sender = fx.sender; p.idempotencyKey = 'pay-002';
  }
  const guard = new DuplicateGuard(null);
  const reservation = reservePlan(plan, guard, 'demo-operator-1');
  const secondOperator = reservePlan(plan, guard, 'demo-operator-2');
  const states = {
    [fx.sender]: { exists: true, xlm: 100, subentryCount: 1,
      balances: { [fx.usd]: 100 },
      trustlines: { [fx.usd]: { limit: 1e9, balance: 100, authorized: true } } },
    [fx.recipients.b]: { exists: true, xlm: 10, subentryCount: 0,
      balances: {}, trustlines: {} },
  };
  const gate = verifyBeforeSigning(plan, {
    currentSequences: sequences, states, guard,
    reservationIds: reservation?.reservationIds || [],
    onchainSettled: fx.onchain.filter(p => p.successful) });
  const xdrChecks = plan.steps.map(s => {
    if (!s.xdr) return { step: s.step, action: s.action, unsigned: null };
    const tx = new S.Transaction(s.xdr, plan.networkPassphrase);
    return { step: s.step, action: s.action, signer: s.signer,
      operations: tx.operations.length, signatures: tx.signatures.length,
      unsigned: tx.signatures.length === 0 && s.signed === false };
  });
  step('unsigned_xdr',
    `${plan.steps.length} unsigned step(s): ` +
    plan.steps.map(s => `${s.action} (signer ${s.signer.slice(0, 6)}…)`).join('; ') +
    `. Reserved by operator-1 (${reservation?.reservationIds.length ?? 0} reservation); ` +
    `operator-2 duplicate reservation refused: ${secondOperator.reserved === false}. ` +
    `Final gate ok=${gate.ok}. Nothing is signed or submitted.`,
    { planSteps: plan.steps.map(s => ({ step: s.step, action: s.action,
        signer: s.signer, signerRole: s.signerRole,
        requiresHumanApproval: s.requiresHumanApproval, signed: s.signed,
        xdr: s.xdr })),
      xdrChecks,
      reservation: { reserved: reservation?.reserved ?? false,
        reservationIds: reservation?.reservationIds || [] },
      secondOperatorRefused: secondOperator.reserved === false,
      gate: { ok: gate.ok, warning: gate.warning } });

  // 8. Human approval — simulated. A real deployment stops here until
  //    the named signer reviews the unsigned XDR in their own wallet.
  const approval = gate.ok
    ? { status: 'SIMULATED_APPROVAL',
        approvedBy: 'demo operator (simulated — not a real person)',
        scope: 'review of unsigned XDR only; no signing, no submission' }
    : { status: 'NOT_APPROVED', reason: gate.warning };
  step('human_approval', `${approval.status}: ${approval.scope || approval.reason}.`,
    { approval });

  // 9. Final reconciliation against a SIMULATED settlement of the
  //    re-issued payment. The duplicate, missing and stranded rows stay
  //    flagged — the demo does not pretend they resolved themselves.
  const simulatedOnchain = [...fx.onchain,
    { destination: fx.recipients.b, asset: fx.usd, amount: '25.0000000',
      sender: fx.sender, memo: fx.memo, successful: true,
      hash: 'fixture:simulated-settlement-pay-002' }];
  const finalRec = reconcile(rows, simulatedOnchain, fx.claimables);
  step('final_reconcile_simulated',
    `After simulated settlement: ${JSON.stringify(finalRec.summary)}. ` +
    'Simulated ledger only — no real payment moved.',
    { summary: finalRec.summary,
      rows: finalRec.rows.map(r => ({ id: r.id, status: r.status })) });

  const receipt = { label: DEMO_LABEL,
    mode: testnet ? 'offline-fixture + existing testnet evidence (read-only)'
      : 'offline-fixture',
    steps,
    summary: { before: rec.summary, afterSimulated: finalRec.summary },
    gateOk: gate.ok,
    ok: recheck.ok && gate.ok && secondOperator.reserved === false &&
      xdrChecks.every(c => c.unsigned !== false) };
  if (testnet) receipt.testnetEvidence = readTestnetEvidence(root);
  return receipt;
}

// --testnet: read the existing recorded evidence only. No network, no
// new accounts, no submission, and nothing is inferred beyond the file.
export function readTestnetEvidence(root = ROOT) {
  const file = 'evidence/testnet-proof-2026-12-23.md';
  let text;
  try { text = readFileSync(join(root, file), 'utf8'); }
  catch { throw new Error(`existing testnet evidence not found: ${file} ` +
    '(refusing to fabricate a testnet result)'); }
  const sender = text.match(/^- sender (G[A-Z2-7]{55})$/m)?.[1] ?? null;
  const transactions = [...text.matchAll(
    /^- (.+?) tx ([0-9a-f]{64}) ledger (\d+)$/gm)]
    .map(m => ({ role: m[1], hash: m[2], ledger: Number(m[3]) }));
  if (!sender || !transactions.length)
    throw new Error(`could not parse sender/transactions from ${file}; ` +
      'reporting the file as-is is not possible, refusing to invent values');
  return { source: file,
    label: 'existing operator-run testnet evidence (23 Dec 2026), read ' +
      'only — not re-run by this demo, nothing submitted, not a ' +
      'third-party audit, not independent validation',
    sender, transactions,
    honestLabelsPresent: /not traction/.test(text) &&
      /no independent validation/.test(text),
    reproduced: false, submitted: false, networkUsed: false };
}

const isMain = process.argv[1] &&
  fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  const args = process.argv.slice(2);
  const known = new Set(['--json', '--testnet', '--help']);
  const unknown = args.filter(a => !known.has(a));
  if (args.includes('--help') || unknown.length) {
    console.error('usage: node scripts/e2e-demo.mjs [--json] [--testnet]');
    process.exit(unknown.length ? 2 : 0);
  }
  try {
    const receipt = runE2eDemo({ testnet: args.includes('--testnet') });
    if (!args.includes('--json')) {
      console.log(receipt.label);
      for (const s of receipt.steps)
        console.log(`\n${s.step}. ${s.name}\n   ${s.detail}`);
      if (receipt.testnetEvidence) {
        const t = receipt.testnetEvidence;
        console.log(`\ntestnet evidence (${t.source}): ${t.label}`);
        console.log(`   sender ${t.sender}`);
        for (const tx of t.transactions)
          console.log(`   ${tx.role}: ${tx.hash} (ledger ${tx.ledger})`);
      }
      console.log('\n--- receipt JSON ---');
    }
    console.log(JSON.stringify(receipt, null, 2));
    process.exit(receipt.ok ? 0 : 1);
  } catch (e) {
    console.error(`e2e-demo failed: ${e.message}`);
    process.exit(1);
  }
}
