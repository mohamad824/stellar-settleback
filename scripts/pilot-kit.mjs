#!/usr/bin/env node
// Self-serve pilot kit — one command, any operator, read-only.
//
//   node scripts/pilot-kit.mjs                 # public mainnet batch case + sample CSV
//   node scripts/pilot-kit.mjs --offline       # same, from the recorded mainnet fixture
//   node scripts/pilot-kit.mjs --csv my.csv --account G...   # your own batch, live window
//   node scripts/pilot-kit.mjs --hash <tx>     # diagnose your own failed tx
//
// HONEST LABEL: this is a self-serve mechanism, not a customer pilot.
// Running it is operator-run usage; it is not traction, not a pilot user,
// and not independent validation. No keys, no custody, no submission:
// the output is a diagnosis, an unsigned recovery plan, a reconciliation,
// and a receipt you can check against Horizon yourself.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { diagnoseTx, recoveryPlan, reconcile, parseCsv, fetchTx, sequencesFor, HORIZON } from '../src/index.mjs';

export const PILOT_LABEL = 'operator-run self-serve pilot kit — NOT a customer pilot, NOT traction, NOT independent validation';
export const PUBLIC_CASE_HASH = '890a4c02557fc5dc57f16b18f132ae49d297154792a793d76ced785f1814efae';

export function receiptMarkdown(r) {
  const lines = [
    '# SettleBack pilot-kit receipt', '',
    `> ${PILOT_LABEL}.`, '',
    `- Generated: ${r.generatedAt} · mode: ${r.mode}`,
    `- Case tx: \`${r.diagnosis.hash}\` (ledger ${r.diagnosis.ledger}, verdict **${r.diagnosis.verdict}**)`,
    `- Operations: ${r.diagnosis.operationCount} (${r.diagnosis.healthyCount} healthy, ${r.diagnosis.failedCount} failed)`,
    `- Failure classes: ${JSON.stringify(r.diagnosis.failureClasses)}`,
    `- Recovery plan: ${r.plan.steps.length} unsigned step(s), every step requires human approval, 0 signatures`,
    `- Reconciliation (${r.reconciliation.source}): ${JSON.stringify(r.reconciliation.summary)}`, '',
    '## Recovery steps (unsigned XDR, sign in your own wallet)', '',
    ...r.plan.steps.map(s => `${s.step}. **${s.action}** — signer \`${s.signer}\`${s.xdr ? ` · XDR ${s.xdr.length} chars` : ' · no XDR (operator action)'}${s.note ? ` · ${s.note}` : ''}`),
    '', '## Verify it yourself', '',
    `- Horizon: ${HORIZON}/transactions/${r.diagnosis.hash}`,
    '- Re-run: `node scripts/pilot-kit.mjs` (live) or `--offline` (recorded fixture, same diagnosis)',
    '- Full evidence reproduction: `npm run reproduce` (see docs/VALIDATION.md)', '',
    'Pilot status, stated plainly: no customer pilot and no independent validation exist yet.',
    'This receipt proves the mechanism runs end-to-end on real mainnet data — nothing more.', ''];
  return lines.join('\n');
}

export async function runPilotKit({ hash = PUBLIC_CASE_HASH, csvText, fixture, account, offline = false, fetchFn = fetch } = {}) {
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
  return {
    label: PILOT_LABEL, generatedAt: new Date().toISOString(), mode,
    diagnosis: { hash: diag.hash, ledger: diag.ledger, verdict: diag.verdict, source: diag.source,
      operationCount: diag.operationCount, healthyCount: diag.healthyCount, failedCount: diag.failedCount,
      failureClasses: diag.failureClasses, findings: diag.findings },
    plan: { steps: plan.steps.map(s => ({ step: s.step, action: s.action, signer: s.signer, signed: false,
      requiresHumanApproval: true, xdr: s.xdr ?? null, note: s.note ?? null })) },
    reconciliation: { source, summary: rec.summary, rows: rec.rows },
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const argv = process.argv.slice(2);
  const flag = n => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
  const receipt = await runPilotKit({
    hash: flag('--hash') || PUBLIC_CASE_HASH,
    csvText: flag('--csv') ? readFileSync(flag('--csv'), 'utf8') : undefined,
    account: flag('--account'), offline: argv.includes('--offline'),
  });
  const outDir = flag('--out') || 'pilot-out';
  mkdirSync(outDir, { recursive: true });
  writeFileSync(`${outDir}/receipt.json`, JSON.stringify(receipt, null, 2));
  writeFileSync(`${outDir}/receipt.md`, receiptMarkdown(receipt));
  console.log(receiptMarkdown(receipt));
  console.log(`wrote ${outDir}/receipt.md and ${outDir}/receipt.json`);
}
