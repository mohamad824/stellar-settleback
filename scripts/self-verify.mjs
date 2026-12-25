#!/usr/bin/env node
// Self-verification of this repo's own claims and evidence.
//
//   node scripts/self-verify.mjs              # tests + all checks below
//   node scripts/self-verify.mjs --skip-tests # evidence/lineage/guard only
//   node scripts/self-verify.mjs --json
//
// Label, stated plainly: this is the project checking ITSELF. It is NOT
// independent validation, NOT a customer pilot and NOT traction.
// Independent validation is a reviewer outside the project publishing
// where results disagree with CLAIMS.md (docs/VALIDATION.md). A green run
// here only means the repo is internally consistent at this commit:
//   * test suite passes (unless --skip-tests, reported as a warning);
//   * evidence artifacts agree with each other (benchmark/scan/daily-scan
//     arithmetic, pilot receipt unsigned, inventory present);
//   * lineage holds (every repo path cited in CLAIMS.md exists; the
//     recorded mainnet batch hash is the same in the fixture, the claims
//     table, the example fixture and the case report; testnet evidence
//     hashes/sender are well-formed);
//   * Duplicate Guard semantics (hard key blocks, settled is permanent,
//     intra-plan duplicate blocked);
//   * reconciler one-to-one matching (duplicate/missing/failed/stranded);
//   * custody surface (no signing/key/submission code in src/, bin/,
//     scripts/) and the honest "no independent validation" labels remain.
// Documented-count drift (e.g. the test-suite size quoted in CLAIMS.md
// after new tests land) is a WARNING, not a failure: it must be fixed in
// the docs, but it does not make the evidence itself inconsistent.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DuplicateGuard, guardPlan, reconcile } from '../src/index.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const SELF_VERIFY_LABEL =
  'SELF-VERIFICATION by the project itself — NOT independent ' +
  'validation, NOT a customer pilot, NOT traction.';

const read = (root, p) => readFileSync(join(root, p), 'utf8');
const readJson = (root, p) => JSON.parse(read(root, p));

function checkTests(root, checks) {
  let out = '';
  try {
    out = execFileSync(process.execPath,
      ['--test', '--test-reporter=tap'],
      { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (e) { out = `${e.stdout || ''}\n${e.stderr || ''}`; }
  const num = name => Number(out.match(new RegExp(`^# ${name} (\\d+)`, 'm'))?.[1] ?? NaN);
  const [pass, fail, skipped] = [num('pass'), num('fail'), num('skipped')];
  const ok = Number.isFinite(pass) && fail === 0 && pass > 0;
  checks.push({ name: 'test suite passes', status: ok ? 'pass' : 'fail',
    detail: ok ? `${pass} pass, ${fail} fail, ${skipped} skipped ` +
        '(Postgres integration skips without SETTLEBACK_PG_URL)'
      : `pass=${pass} fail=${fail} skipped=${skipped} — run npm test for detail` });
  return ok ? { pass, fail, skipped, total: pass + skipped } : null;
}

function checkEvidence(root, checks) {
  const inventory = ['CLAIMS.md', 'docs/VALIDATION.md', 'evidence/README.md',
    'evidence/scan-2026-12-23.json', 'evidence/case-batch100-report.md',
    'evidence/benchmark-2026-12-23.json', 'evidence/benchmark-2026-12-23.md',
    'evidence/external-mainnet-benchmark-2026-12-23.json',
    'evidence/testnet-proof-2026-12-23.md',
    'evidence/postgres-integration-2026-12-23.md',
    'evidence/clean-clone-reproduce-2026-12-23.md',
    'evidence/pilot-live-2026-12-23/receipt.json',
    'evidence/pilot-live-2026-12-23/receipt.md',
    'data/daily-scan.json', 'data/daily-scan-history.json', 'evidence.html'];
  const missing = inventory.filter(f => !existsSync(join(root, f)));
  checks.push({ name: 'evidence inventory present',
    status: missing.length ? 'fail' : 'pass',
    detail: missing.length ? `missing: ${missing.join(', ')}`
      : `${inventory.length} evidence files present (presence only)` });
  if (missing.length) return;

  const bench = readJson(root, 'evidence/benchmark-2026-12-23.json');
  const fam = Object.values(bench.byFamily || {});
  const sum = (list, k) => list.reduce((n, x) => n + (x[k] || 0), 0);
  const benchOk = bench.pass + bench.fail === bench.checks &&
    sum(fam, 'scenarios') === bench.scenarios &&
    sum(fam, 'checks') === bench.checks && sum(fam, 'pass') === bench.pass;
  checks.push({ name: 'benchmark evidence arithmetic consistent',
    status: benchOk ? 'pass' : 'fail',
    detail: `${bench.scenarios} scenarios, ${bench.pass}/${bench.checks} ` +
      'checks; per-family sums match totals (synthetic, as labelled)' });

  const scan = readJson(root, 'evidence/scan-2026-12-23.json');
  const scanOk = scan.failed <= scan.scanned &&
    Math.abs(scan.failRatePct - (100 * scan.failed) / scan.scanned) < 0.05;
  checks.push({ name: 'mainnet scan evidence arithmetic consistent',
    status: scanOk ? 'pass' : 'fail',
    detail: `${scan.failed}/${scan.scanned} failed = ${scan.failRatePct}%` });

  const daily = readJson(root, 'data/daily-scan.json');
  const payoutSum = Object.values(daily.payoutRelevant || {})
    .reduce((n, x) => n + x, 0);
  const dailyOk = payoutSum === daily.payoutRelevantTotal &&
    Math.abs(daily.failureRate - daily.failedTransactions / daily.scanned) < 0.001 &&
    /NOT independent validation/.test(daily.label || '');
  checks.push({ name: 'daily-scan evidence consistent + honestly labelled',
    status: dailyOk ? 'pass' : 'fail',
    detail: `payout-relevant ${payoutSum}=${daily.payoutRelevantTotal}, ` +
      `label: ${daily.label}` });

  const pilot = readJson(root, 'evidence/pilot-live-2026-12-23/receipt.json');
  const pilotOk = Array.isArray(pilot.plan?.steps) &&
    pilot.plan.steps.length > 0 && pilot.plan.steps.every(s => !s.signed);
  checks.push({ name: 'pilot receipt plan is unsigned',
    status: pilotOk ? 'pass' : 'fail',
    detail: pilotOk ? `${pilot.plan.steps.length} unsigned steps in recorded receipt`
      : 'recorded pilot receipt missing steps or carries a signed step' });
}

function checkLineage(root, checks) {
  const claims = read(root, 'CLAIMS.md');
  const cited = [...new Set([...claims.matchAll(
    /`((?:evidence|docs|src|scripts|test|bench|data|examples)\/[A-Za-z0-9_./-]+)`/g)]
    .map(m => m[1]))];
  const missing = cited.filter(p => !existsSync(join(root, p)));
  checks.push({ name: 'lineage: every repo path cited in CLAIMS.md exists',
    status: missing.length ? 'fail' : 'pass',
    detail: missing.length ? `cited but missing: ${missing.join(', ')}`
      : `${cited.length} cited paths all present` });

  const fixture = readJson(root, 'test/fixtures/mainnet-cases.json');
  const hash = fixture.batch100?.hash || '';
  const example = readJson(root, 'examples/onchain-fixture.json');
  const caseReport = read(root, 'evidence/case-batch100-report.md');
  const hashOk = /^[0-9a-f]{64}$/.test(hash) && claims.includes(hash) &&
    example.onchain?.[0]?.hash === hash && caseReport.includes(hash);
  checks.push({ name: 'lineage: recorded batch hash identical across fixture/claims/example/report',
    status: hashOk ? 'pass' : 'fail',
    detail: hashOk ? `batch100 hash ${hash.slice(0, 12)}… consistent in 4 places`
      : 'batch100 hash missing or differs between fixture, CLAIMS.md, ' +
        'examples/onchain-fixture.json, evidence/case-batch100-report.md' });

  const testnet = read(root, 'evidence/testnet-proof-2026-12-23.md');
  const sender = testnet.match(/^- sender (G[A-Z2-7]{55})$/m)?.[1];
  const txs = [...testnet.matchAll(/^- .+? tx ([0-9a-f]{64}) ledger (\d+)$/gm)];
  checks.push({ name: 'lineage: testnet evidence sender/hashes well-formed',
    status: sender && txs.length ? 'pass' : 'fail',
    detail: sender && txs.length
      ? `sender ${sender.slice(0, 6)}…, ${txs.length} tx hashes with ledgers ` +
        '(format only — this check does not re-query testnet)'
      : 'testnet evidence sender or tx hashes not parseable' });

  const pkg = readJson(root, 'package.json');
  let head = null;
  try {
    head = execFileSync('git', ['rev-parse', '--short', 'HEAD'],
      { cwd: root, encoding: 'utf8' }).trim();
  } catch { /* tarball/clone without .git: lineage is weaker, warn below */ }
  checks.push({ name: 'lineage: package version + git HEAD recorded',
    status: /^\d+\.\d+\.\d+$/.test(pkg.version) ? (head ? 'pass' : 'warn') : 'fail',
    detail: `${pkg.name}@${pkg.version}` +
      (head ? ` at git HEAD ${head}` : ' (no .git — HEAD unverifiable here)') });
}

function checkDuplicate(checks) {
  const sender = 'G' + 'A'.repeat(55);
  const payout = { sender, destination: 'G' + 'B'.repeat(55), asset: 'XLM',
    amount: '5.0000000', memo: 'payroll', idempotencyKey: 'pay-003' };
  const guard = new DuplicateGuard(null);
  const first = guard.reserve(payout, 'operator-1');
  const second = guard.reserve(payout, 'operator-2');
  const settled = first.reservationId
    ? guard.markSettled(first.reservationId, 'fixture:settled') : {};
  const afterSettle = guard.reserve(payout, 'operator-3');
  const releaseSettled = first.reservationId
    ? guard.release(first.reservationId) : {};
  const plan = { memo: 'payroll', steps: [{ step: 1,
    action: 'sender_reissues_payments', signer: sender,
    payments: [payout, payout] }] };
  const intra = guardPlan(plan, [], null).verdicts
    .some(v => v.verdict === 'BLOCK_intra_plan_duplicate');
  const ok = first.reserved && !second.reserved && settled.settled &&
    !afterSettle.reserved && !releaseSettled.released && intra;
  checks.push({ name: 'duplicate guard: hard key blocks, settled permanent, intra-plan blocked',
    status: ok ? 'pass' : 'fail',
    detail: `first reserved=${!!first.reserved}, second blocked=${!second.reserved}, ` +
      `settled=${!!settled.settled}, re-reserve after settle blocked=${!afterSettle.reserved}, ` +
      `settled release refused=${!releaseSettled.released}, intra-plan blocked=${intra}` });
}

function checkReconciliation(checks) {
  const row = (id, destination, amount) => ({ id, destination, asset: 'XLM',
    amount, memo: 'payroll' });
  const expected = [row('r1', 'GA', '10'), row('r2', 'GB', '5'),
    row('r3', 'GB', '5'), row('r4', 'GC', '7'), row('r5', 'GD', '3'),
    row('r6', 'GE', '2')];
  const onchain = [
    { destination: 'GA', asset: 'XLM', amount: '10', memo: 'payroll',
      successful: true, hash: 'fixture:1' },
    { destination: 'GB', asset: 'XLM', amount: '5', memo: 'payroll',
      successful: true, hash: 'fixture:2' },
    { destination: 'GD', asset: 'XLM', amount: '3', memo: 'payroll',
      successful: false, hash: 'fixture:3' }];
  const claimables = [{ id: 'fixture:cb', destination: 'GE', asset: 'XLM',
    amount: '2' }];
  const rec = reconcile(expected, onchain, claimables);
  const byId = Object.fromEntries(rec.rows.map(r => [r.id, r.status]));
  const total = Object.values(rec.summary).reduce((n, x) => n + x, 0);
  const ok = byId.r1 === 'settled' && byId.r2 === 'settled' &&
    byId.r3 === 'duplicate' && byId.r4 === 'missing' &&
    byId.r5 === 'failed' && byId.r6 === 'stranded_claimable' &&
    total === expected.length &&
    rec.rows.find(r => r.id === 'r4')?.unknown === true;
  checks.push({ name: 'reconciliation: one-to-one settled/duplicate/missing/failed/stranded',
    status: ok ? 'pass' : 'fail',
    detail: `${JSON.stringify(rec.summary)}; missing stays unknown ` +
      '(never re-issue blindly)' });
}

function checkCustodyAndLabels(root, checks) {
  // Banned custody tokens, assembled so this checker does not trip its
  // own scan (or the CLAIMS.md grep it mirrors).
  const banned = ['.sig' + 'n(', 'from' + 'Secret', 'submit' + 'Transaction',
    'Keypair' + '.random'];
  const hits = [];
  const walk = dir => {
    for (const e of readdirSync(join(root, dir), { withFileTypes: true })) {
      const p = `${dir}/${e.name}`;
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.mjs')) {
        const text = read(root, p);
        for (const token of banned) if (text.includes(token)) hits.push(`${p}:${token}`);
      }
    }
  };
  for (const dir of ['src', 'bin', 'scripts']) walk(dir);
  checks.push({ name: 'custody: no signing/key/submission code in src/, bin/, scripts/',
    status: hits.length ? 'fail' : 'pass',
    detail: hits.length ? `found: ${hits.join(', ')}`
      : 'grep clean (bench/testnet-proof.mjs is the stated exception, outside product code)' });

  const validation = read(root, 'docs/VALIDATION.md');
  const claims = read(root, 'CLAIMS.md');
  const labelsOk = /no independent validation/i.test(validation) &&
    /[Nn]o independent validation/.test(claims);
  checks.push({ name: 'honest labels: "no independent validation" stated in CLAIMS + VALIDATION',
    status: labelsOk ? 'pass' : 'fail',
    detail: labelsOk ? 'zero-validation / zero-pilot status still stated plainly'
      : 'honest zero-validation label missing from CLAIMS.md or docs/VALIDATION.md' });
}

function checkDocCountDrift(root, checks, testCounts) {
  const claims = read(root, 'CLAIMS.md');
  const m = claims.match(/(\d+)-test suite: (\d+) pass \+ (\d+)/);
  if (!m) {
    checks.push({ name: 'documented test count', status: 'warn',
      detail: 'no "N-test suite" claim found in CLAIMS.md to compare' });
    return;
  }
  if (!testCounts) {
    checks.push({ name: 'documented test count', status: 'warn',
      detail: `CLAIMS.md quotes ${m[1]} tests; not compared (--skip-tests or suite failed)` });
    return;
  }
  const claimed = Number(m[1]);
  checks.push({ name: 'documented test count matches suite',
    status: claimed === testCounts.total ? 'pass' : 'warn',
    detail: claimed === testCounts.total
      ? `${claimed} tests claimed and counted`
      : `DRIFT: CLAIMS.md/docs quote ${claimed} tests, suite now has ` +
        `${testCounts.total} (${testCounts.pass} pass + ${testCounts.skipped} skipped) — ` +
        'update CLAIMS.md and docs/VALIDATION.md counts' });
}

export function runSelfVerify({ skipTests = false, root = ROOT } = {}) {
  const checks = [];
  let testCounts = null;
  if (skipTests) {
    checks.push({ name: 'test suite passes', status: 'warn',
      detail: 'skipped via --skip-tests (not evidence the suite passes)' });
  } else {
    testCounts = checkTests(root, checks);
  }
  checkEvidence(root, checks);
  checkLineage(root, checks);
  checkDuplicate(checks);
  checkReconciliation(checks);
  checkCustodyAndLabels(root, checks);
  checkDocCountDrift(root, checks, testCounts);
  const count = s => checks.filter(c => c.status === s).length;
  return { label: SELF_VERIFY_LABEL, root,
    passed: count('pass'), warnings: count('warn'), failed: count('fail'),
    ok: count('fail') === 0, checks };
}

const isMain = process.argv[1] &&
  fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  const args = process.argv.slice(2);
  const known = new Set(['--json', '--skip-tests', '--help']);
  const unknown = args.filter(a => !known.has(a));
  if (args.includes('--help') || unknown.length) {
    console.error('usage: node scripts/self-verify.mjs [--skip-tests] [--json]');
    process.exit(unknown.length ? 2 : 0);
  }
  const result = runSelfVerify({ skipTests: args.includes('--skip-tests') });
  if (args.includes('--json')) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(result.label);
    for (const c of result.checks)
      console.log(`${c.status.toUpperCase().padEnd(4)}  ${c.name} — ${c.detail}`);
    console.log(`\n${result.passed} pass, ${result.warnings} warning(s), ` +
      `${result.failed} fail. Self-verification only — not independent validation.`);
  }
  process.exit(result.ok ? 0 : 1);
}
