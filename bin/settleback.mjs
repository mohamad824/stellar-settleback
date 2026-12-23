#!/usr/bin/env node
// settleback — diagnose failed Stellar payments, plan unsigned recovery, reconcile batches.
// Read-only against Horizon mainnet. Never holds keys, never submits.
import { readFileSync, writeFileSync } from 'node:fs';
import { diagnoseTx, recoveryPlan, reconcile, parseCsv, classifyClaimable, fetchTx, sequencesFor, scanRecent, reportMarkdown, HORIZON } from '../src/index.mjs';
import { detectTx, DuplicateGuard, guardPlan, fetchAccountStates, simulatePlan } from '../src/index.mjs';
import { analyzeBatch } from '../src/index.mjs';

const [cmd, arg, ...rest] = process.argv.slice(2);
const argv = process.argv.slice(2);
const flag = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
const out = (obj) => console.log(JSON.stringify(obj, null, 2));

async function planFor(hash) {
  const rec = await fetchTx(hash);
  const diag = diagnoseTx(rec, { expectedMemo: flag('--expected-memo') });
  const signers = [diag.source, ...diag.operations.filter(o => o.destination).map(o => o.destination)];
  const plan = recoveryPlan(diag, { sequences: await sequencesFor(signers) });
  return { diag, plan };
}

try {
  if (cmd === '--version' || cmd === '-v' || cmd === 'version') {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    console.log(`stellar-settleback ${pkg.version}`);
  } else if (cmd === '--help' || cmd === '-h' || cmd === 'help' || !cmd) {
    console.log(`Stellar SettleBack — payment recovery & reconciliation (read-only, no custody)

Usage:
  settleback diagnose <tx-hash> [--expected-memo <memo>]
  settleback plan <tx-hash>                  unsigned recovery XDR per signer
  settleback report <tx-hash> [--out file.md]
  settleback reconcile <batch.csv> --account <G...> [--csv-out file.csv]
  settleback reconcile <batch.csv> --fixture <onchain.json>
  settleback claimable <G...>                stranded/dead claimable balances for a claimant
  settleback detect <tx-hash> [--submitted-at ISO] [--max-time unix]
  settleback simulate <tx-hash>              predict plan outcome vs current state, before signing
  settleback guard reserve|check <state.json|guard.db> --sender G.. --key K --destination G.. --asset XLM --amount N
  settleback guard settled|release <state.json|guard.db> --reservation <reservationId> [--hash h]
  settleback batch <batch.csv> --fixture <onchain.json>   mass mode: thousands of payouts
  settleback scan [--pages 10]               classify recent mainnet failures
  settleback pilot [--offline] [--hash <tx>] [--csv my.csv --account G...]   self-serve pilot kit + receipt (operator-run, not traction)
  settleback --version`);
  } else if (cmd === 'diagnose') {
    out(diagnoseTx(await fetchTx(arg), { expectedMemo: flag('--expected-memo') }));
  } else if (cmd === 'plan') {
    const { diag, plan } = await planFor(arg);
    const accounts = [diag.source, ...diag.operations.map(o => o.destination).filter(Boolean)];
    out({ diagnosis: { hash: diag.hash, verdict: diag.verdict, failureClasses: diag.failureClasses, findings: diag.findings }, plan,
      duplicateGuard: guardPlan(plan, [], null), simulation: simulatePlan(plan, await fetchAccountStates(accounts)) });
  } else if (cmd === 'report') {
    const { diag, plan } = await planFor(arg);
    const md = reportMarkdown(diag, plan);
    const file = flag('--out');
    if (file) { writeFileSync(file, md); console.log(`wrote ${file}`); } else console.log(md);
  } else if (cmd === 'detect') {
    out(await detectTx(arg, { submittedAt: flag('--submitted-at'), maxTime: flag('--max-time') }));
  } else if (cmd === 'simulate') {
    const { diag, plan } = await planFor(arg);
    const accounts = [diag.source, ...diag.operations.map(o => o.destination).filter(Boolean)];
    out({ hash: arg, simulation: simulatePlan(plan, await fetchAccountStates(accounts)) });
  } else if (cmd === 'guard') {
    // settleback guard check|reserve <state.json|guard.db> --sender G.. --key K --destination G.. --asset XLM|CODE:ISSUER --amount N [--memo m] [--confirm-similar]
    // settleback guard settled|release <state.json|guard.db> --reservation <reservationId> [--hash h]
    // reserve returns a unique reservationId; settled/release require that exact ID (never fingerprint lookup).
    // A .db/.sqlite path uses the shared transactional SQLite store
    // (UNIQUE(sender, idempotency_key)); .json is the single-host file store.
    const storePath = rest[0];
    if (!storePath || storePath.startsWith('--')) throw new Error('guard needs a store path: settleback guard reserve|check|settled|release <state.json|guard.db> ...');
    if ((arg==='reserve'||arg==='check') && (!flag('--sender')||!flag('--destination')||!flag('--asset')||!flag('--amount'))) throw new Error('guard reserve/check needs --sender --destination --asset --amount (and --key for hard duplicate identity)');
    if ((arg==='settled'||arg==='release') && !flag('--reservation')) throw new Error('guard settled/release needs --reservation <reservationId>');
    const guard = /\.(db|sqlite|sqlite3)$/.test(storePath || '')
      ? new DuplicateGuard(new (await import('../src/stores/sqlite-store.mjs')).SqliteGuardStore(storePath))
      : new DuplicateGuard(storePath);
    const payout = { sender: flag('--sender'), idempotencyKey: flag('--key'),
      destination: flag('--destination'), asset: flag('--asset'), amount: flag('--amount'), memo: flag('--memo') || '' };
    out(arg === 'reserve' ? guard.reserve(payout, flag('--by') || 'operator', { confirmSimilar: argv.includes('--confirm-similar') })
      : arg === 'settled' ? guard.markSettled(flag('--reservation'), flag('--hash'))
      : arg === 'release' ? guard.release(flag('--reservation'))
      : guard.check(payout));
  } else if (cmd === 'batch') {
    // settleback batch <batch.csv> --fixture <onchain.json> | --account <G...>
    const expected = parseCsv(readFileSync(arg, 'utf8'));
    let onchain = [], claimables = [], failures = [];
    const fixture = flag('--fixture');
    if (fixture) { const f = JSON.parse(readFileSync(fixture, 'utf8')); onchain = f.onchain || []; claimables = f.claimables || []; failures = f.failures || []; }
    else throw new Error('batch currently takes --fixture <onchain.json>; use reconcile --account for live account windows');
    const res = analyzeBatch(expected, onchain, claimables, failures);
    out({ summary: res.summary, rootCauses: res.rootCauses, intraDuplicates: res.intraDuplicates,
      recovery: res.recovery, performance: res.performance,
      rows: flag('--rows') ? res.rows : res.rows.slice(0, 20) });
  } else if (cmd === 'pilot') {
    // Self-serve pilot kit: public mainnet case (or --hash/--csv/--account), receipt out.
    // Operator-run mechanism — NOT a customer pilot, NOT traction.
    const { runPilotKit, receiptMarkdown } = await import('../scripts/pilot-kit.mjs');
    const outDir = flag('--out') || 'pilot-out';
    const { mkdirSync } = await import('node:fs');
    mkdirSync(outDir, { recursive: true });
    const receipt = await runPilotKit({ hash: flag('--hash') || undefined,
      csvText: flag('--csv') ? readFileSync(flag('--csv'), 'utf8') : undefined,
      account: flag('--account'), offline: argv.includes('--offline'),
      guardPath: flag('--guard') || `${outDir}/guard-state.json`,
      confirmSimilar: argv.includes('--confirm-similar'), confirmedBy: flag('--confirmed-by') || null });
    writeFileSync(`${outDir}/receipt.json`, JSON.stringify(receipt, null, 2));
    writeFileSync(`${outDir}/receipt.md`, receiptMarkdown(receipt));
    console.log(receiptMarkdown(receipt));
  } else if (cmd === 'scan') {
    out(await scanRecent({ pages: Number(flag('--pages') || 10) }));
  } else if (cmd === 'claimable') {
    const r = await fetch(`${HORIZON}/claimable_balances?claimant=${arg}&limit=50&order=desc`);
    if (!r.ok) throw new Error(`Horizon ${r.status}`);
    const j = await r.json();
    out(j._embedded.records.map(cb => classifyClaimable(cb)));
  } else if (cmd === 'reconcile') {
    const expected = parseCsv(readFileSync(arg, 'utf8'));
    const account = flag('--account');
    const fixture = flag('--fixture');
    let onchain = [], claimables = [];
    if (fixture) {
      const f = JSON.parse(readFileSync(fixture, 'utf8'));
      onchain = f.onchain || []; claimables = f.claimables || [];
    } else if (account) {
      // Successful + failed payment operations sent by the operator account (recent window).
      for (const failed of [false, true]) {
        let url = `${HORIZON}/accounts/${account}/payments?limit=200&order=desc&include_failed=${failed}`;
        for (let p = 0; p < 5; p++) {
          const j = await (await fetch(url)).json();
          for (const r of j._embedded.records) {
            if (r.type !== 'payment' || r.from !== account) continue;
            onchain.push({ destination: r.to, asset: r.asset_type === 'native' ? 'XLM' : `${r.asset_code}:${r.asset_issuer}`, amount: r.amount, hash: r.transaction_hash, successful: r.transaction_successful });
          }
          url = j._links.next.href;
        }
      }
      const cj = await (await fetch(`${HORIZON}/claimable_balances?sponsor=${account}&limit=200`)).json();
      claimables = cj._embedded.records.flatMap(cb => cb.claimants.map(c => ({ destination: c.destination, asset: cb.asset === 'native' ? 'XLM' : cb.asset, amount: cb.amount, id: cb.id })));
    } else throw new Error('reconcile needs --account <G...> (live) or --fixture <json> (offline)');
    const res = reconcile(expected, onchain, claimables);
    out(res);
    if (flag('--csv-out')) {
      const rows = ['id,destination,asset,amount,status,detail', ...res.rows.map(r => [r.id, r.destination, r.asset, r.amount, r.status, `"${(r.detail || '').replaceAll('"', '""')}"`].join(','))];
      writeFileSync(flag('--csv-out'), rows.join('\n')); console.error(`wrote ${flag('--csv-out')}`);
    }
  } else {
    console.log(`Stellar SettleBack — payment recovery & reconciliation (read-only, no custody)

Usage:
  settleback diagnose <tx-hash> [--expected-memo <memo>]
  settleback plan <tx-hash>                  unsigned recovery XDR per signer
  settleback report <tx-hash> [--out file.md]
  settleback reconcile <batch.csv> --account <G...> [--csv-out file.csv]
  settleback reconcile <batch.csv> --fixture <onchain.json>
  settleback claimable <G...>                stranded/dead claimable balances for a claimant
  settleback detect <tx-hash> [--submitted-at ISO] [--max-time unix]
  settleback simulate <tx-hash>              predict plan outcome vs current state, before signing
  settleback guard reserve|check <state.json|guard.db> --sender G.. --key K --destination G.. --asset XLM --amount N
  settleback guard settled|release <state.json|guard.db> --reservation <reservationId> [--hash h]
  settleback batch <batch.csv> --fixture <onchain.json>   mass mode: thousands of payouts
  settleback scan [--pages 10]               classify recent mainnet failures
  settleback pilot [--offline] [--hash <tx>] [--csv my.csv --account G...]   self-serve pilot kit + receipt (operator-run, not traction)`);
    process.exit(cmd ? 1 : 0);
  }
} catch (e) { console.error('error:', e.message); process.exit(1); }
