#!/usr/bin/env node
// One-command evidence reproduction for independent reviewers.
//
//   npm run reproduce          # offline tier: tests, benchmark, pilot kit (fixture), evidence inventory
//   npm run reproduce -- --full  # + real PostgreSQL integration (needs SETTLEBACK_PG_URL),
//                                #   multi-server simulation, testnet proof (network + friendbot)
//
// This package exists because no independent validation has happened yet:
// it makes every published claim checkable by a stranger in one command.
// Running it is reproduction, not validation — validation is a reviewer
// publishing where the results disagree with the claims (docs/VALIDATION.md).
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const full = process.argv.includes('--full');
const results = [];
function step(name, fn) {
  const t0 = Date.now();
  try { const detail = fn(); results.push({ name, ok: true, ms: Date.now() - t0, detail }); console.log(`PASS  ${name}${detail ? ` — ${detail}` : ''}`); }
  catch (e) { results.push({ name, ok: false, ms: Date.now() - t0, detail: String(e.message || e).slice(0, 300) }); console.log(`FAIL  ${name} — ${String(e.message || e).slice(0, 300)}`); }
}
const run = (cmd, args, env = {}) => execFileSync(cmd, args, { encoding: 'utf8', env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });

step('unit + regression tests (npm test)', () => {
  const out = run('npm', ['test', '--silent']);
  const m = out.match(/pass (\d+)/); const sk = out.match(/skipped (\d+)/);
  return m ? `${m[1]} tests pass${sk && +sk[1] ? ` + ${sk[1]} skipped (Postgres integration, no SETTLEBACK_PG_URL)` : ''} (${+m[1] + (sk ? +sk[1] : 0)}-test suite)` : 'tests pass';
});
step('synthetic benchmark 1,000 scenarios / 1,450 checks (bench/scenarios.mjs)', () => {
  const out = JSON.parse(run('node', ['bench/scenarios.mjs']));
  if (out.scenarios !== 1000 || out.pass !== out.checks) throw new Error(`${out.scenarios} scenarios, ${out.pass}/${out.checks} checks`);
  return `${out.scenarios} scenarios, ${out.pass}/${out.checks} checks (synthetic — not production proof)`;
});
step('pilot kit offline end-to-end (recorded mainnet batch)', () => {
  // Fresh out dir per run: a stale guard-state from an earlier run must not
  // block reproduction (gate-failure release now frees it, but isolation is
  // what makes the result reproducible).
  const pilotOut = mkdtempSync(join(tmpdir(), 'settleback-pilot-'));
  const out = run('node', ['scripts/pilot-kit.mjs', '--offline', '--out', pilotOut]);
  if (!out.includes('NOT a customer pilot')) throw new Error('honest label missing from receipt');
  const receipt = JSON.parse(readFileSync(join(pilotOut, 'receipt.json'), 'utf8'));
  if (!receipt.plan.steps.length || receipt.plan.steps.some(s => s.signed)) throw new Error('plan missing or signed');
  // Offline XDR must be DRAFT: final gate ran (reservations bound) but
  // current sequences/state cannot be fetched offline.
  if (!receipt.gate || receipt.gate.ok !== false || !/DRAFT/.test(receipt.gate.label) ||
      receipt.gate.reservationsBound !== true) throw new Error('pilot final-gate verdict missing or dishonest offline');
  if (!receipt.gate.reservation.releasedOnGateFailure?.length) throw new Error('gate-failure reservation release missing');
  return `${receipt.diagnosis.operationCount} ops diagnosed, ${receipt.plan.steps.length} unsigned recovery steps, final gate: DRAFT offline (reservations bound, then released on gate failure), receipt written`;
});
step('evidence inventory present (presence only — not correctness)', () => {
  // Scope, stated plainly: this step checks that the published evidence
  // files exist in the clone. It does not re-run the external-data
  // benchmark (live Horizon, `node bench/external-mainnet.mjs 25`), the
  // two-host netns simulation (needs root/netns; CI workflow
  // .github/workflows/two-host-simulation.yml), or the clean-clone run
  // itself — those stand in their own evidence files below.
  const files = ['evidence/README.md', 'evidence/scan-2026-12-23.json',
    'evidence/case-batch100-report.md', 'evidence/benchmark-2026-12-23.md',
    'evidence/benchmark-2026-12-23.json',
    'evidence/external-mainnet-benchmark-2026-12-23.md',
    'evidence/external-mainnet-benchmark-2026-12-23.json',
    'evidence/testnet-proof-2026-12-23.md', 'evidence/postgres-integration-2026-12-23.md',
    'evidence/multiserver-simulation-2026-12-23.md',
    'evidence/two-host-simulation-2026-12-23.md',
    'evidence/clean-clone-reproduce-2026-12-23.md',
    'evidence/perf-batch5000-2026-12-23.md',
    'evidence/demo-headless-2026-12-23.md',
    'evidence/pilot-live-2026-12-23/receipt.md',
    'evidence/pilot-live-2026-12-23/receipt.json',
    'data/daily-scan.json', 'data/daily-scan-history.json',
    'data/daily-scan-local-rerun-2026-12-23.json', 'docs/daily-scan.md',
    'CLAIMS.md', 'docs/VALIDATION.md', 'evidence.html'];
  const missing = files.filter(f => !existsSync(f));
  if (missing.length) throw new Error(`missing: ${missing.join(', ')}`);
  return `${files.length} evidence files present (incl. clean-clone, external benchmark, two-host; presence only)`;
});
if (full) {
  step('real PostgreSQL integration (8-host race, rollback)', () => {
    if (!process.env.SETTLEBACK_PG_URL) throw new Error('SETTLEBACK_PG_URL not set — point it at a real PostgreSQL server');
    run('npm', ['run', 'test:postgres', '--silent']);
    return 'exactly one winner, rollback frees key';
  });
  step('multi-server simulation (partition, failover)', () => {
    run('node', ['scripts/multiserver-simulation.mjs']);
    return 'fail-closed partition, duplicate key blocked after promotion (one VM — see evidence limits)';
  });
  step('testnet proof (non-custodial flow, ephemeral signer)', () => {
    run('node', ['bench/testnet-proof.mjs']);
    return 'recovery XDR signed outside SettleBack, submitted to testnet (operator-run, not an audit)';
  });
} else {
  console.log('SKIP  full tier (PostgreSQL / multi-server / testnet) — re-run with: npm run reproduce -- --full');
  console.log('NOTE  scope: offline tier = tests + synthetic benchmark + pilot fixture + evidence inventory (presence). External-data benchmark (live Horizon) and two-host netns simulation (root/CI) are inventoried, not re-run here.');
}
const failed = results.filter(r => !r.ok);
console.log(JSON.stringify({ label: 'evidence reproduction — NOT independent validation', tier: full ? 'full' : 'offline',
  passed: results.length - failed.length, total: results.length, results }, null, 2));
process.exit(failed.length ? 1 : 0);
