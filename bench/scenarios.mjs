// Benchmark: 1,000 deterministic payment scenarios (400 guard + 300
// reconcile + 150 planner + 150 simulator) carrying 1,450 checks in
// total (reconcile and planner scenarios assert 2 checks each).
// Scenarios and checks are different units and are reported separately.
// Run: node bench/scenarios.mjs  -> evidence/benchmark-2026-12-23.{json,md}
import { writeFileSync } from 'node:fs';
import { DuplicateGuard, guardPlan, reconcile, recoveryPlan, simulatePlan } from '../src/index.mjs';
let seed = 20261223;
const rnd = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
const pick = a => a[Math.floor(rnd() * a.length)];
const results = [];
const check = (family, name, ok) => results.push({ family, name, ok });

// 1) Guard identity: 400 scenarios
for (let i = 0; i < 400; i++) {
  const g = new DuplicateGuard(null);
  const base = { sender: 'GS' + (i % 7), destination: 'GD' + (i % 11), asset: pick(['XLM', 'USDC:GI']),
    amount: String(1 + (i % 50)), memo: pick(['salary', 'INV', '']) };
  const kind = i % 4;
  g.reserve({ ...base, idempotencyKey: 'k' + i }, 'op');
  if (kind === 0) check('guard', 'same sender+key blocks', !g.reserve({ ...base, idempotencyKey: 'k' + i, batchId: 'x' }, 'op').reserved);
  if (kind === 1) check('guard', 'recurring new key passes', g.reserve({ ...base, idempotencyKey: 'k' + i + '-next' }, 'op').reserved);
  if (kind === 2) check('guard', 'other sender same key passes', g.reserve({ ...base, sender: 'GOTHER', idempotencyKey: 'k' + i }, 'op').reserved);
  if (kind === 3) { const w = g.check(base); check('guard', 'no key similarity warns not blocks', w.requiresConfirmation && !w.blocked); }
}
// 2) Reconciliation ambiguity: 300 scenarios
for (let i = 0; i < 300; i++) {
  const n = 1 + (i % 5), paid = i % (n + 1);
  const rows = Array.from({ length: n }, (_, j) => ({ id: 'r' + j, destination: 'GA', asset: 'XLM', amount: '10', memo: i % 2 ? 'm' + j : 'same' }));
  const onchain = Array.from({ length: paid }, (_, j) => ({ destination: 'GA', asset: 'XLM', amount: '10',
    memo: i % 2 ? 'm' + j : 'same', successful: true, hash: 'h' + j }));
  const r = reconcile(rows, onchain, [], { scanWindow: 'bench' });
  const settled = r.rows.filter(x => x.status === 'settled').length;
  check('reconcile', 'settled never exceeds ledger payments', settled <= paid);
  check('reconcile', 'unpaid rows never settled/failed', r.rows.every(x => x.status !== 'failed'));
}
// 3) Planner aggregation + intra-plan: 150 scenarios
for (let i = 0; i < 150; i++) {
  const a = 1 + (i % 9), b = 1 + (i % 7);
  const diag = { hash: 'h', memo: '', source: 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF', operations: [
    { index: 0, type: 'payment', class: 'op_no_destination', destination: 'GM', asset: 'XLM', amount: String(a) },
    { index: 1, type: 'payment', class: 'op_no_destination', destination: 'GM', asset: 'XLM', amount: String(b) }] };
  const plan = recoveryPlan(diag, { sequences: { [diag.source]: '100' } });
  const park = plan.steps.find(s => s.action.includes('claimable'));
  check('planner', 'claimable aggregate exact', Number(park.payments[0].amount) === a + b);
  const pay = { destination: 'GD', asset: 'XLM', amount: '5', memo: '' };
  const v = guardPlan({ sender: 'GS', steps: [{ payments: [pay, { ...pay }] }] }, [], new DuplicateGuard(null));
  check('planner', 'intra-plan duplicate flagged', !v.clear);
}
// 4) Simulator honesty: 150 scenarios
for (let i = 0; i < 150; i++) {
  const xlm = i % 30;
  const plan = { steps: [{ step: 1, action: 'sender_parks_claimable_for_missing_account', signer: 'GS',
    payments: [{ destination: 'GM', asset: 'XLM', amount: '12' }] }] };
  const sim = simulatePlan(plan, i % 3 === 0 ? {} : { GS: { exists: true, xlm, balances: {}, trustlines: {}, subentryCount: 0 } });
  const shouldPass = i % 3 !== 0 && xlm - 12 - 0.00001 >= 1.5;
  check('simulator', 'claimable success only when funded+known', (sim.results[0].predicted === 'success') === shouldPass);
}
const SCENARIOS = { guard: 400, reconcile: 300, planner: 150, simulator: 150 };
const byFamily = {};
for (const r of results) { byFamily[r.family] ??= { scenarios: SCENARIOS[r.family], checks: 0, pass: 0 }; byFamily[r.family].checks++; if (r.ok) byFamily[r.family].pass++; }
const checks = results.length, pass = results.filter(r => r.ok).length;
const scenarios = Object.values(SCENARIOS).reduce((a, b) => a + b, 0);
const out = { date: '2026-12-23', scenarios, checks, pass, fail: checks - pass, byFamily,
  failures: results.filter(r => !r.ok).slice(0, 20),
  note: 'Deterministic seeded synthetic scenarios against core engines; not mainnet traction. Published as-is including failures.' };
writeFileSync(new URL('../evidence/benchmark-2026-12-23.json', import.meta.url), JSON.stringify(out, null, 2));
writeFileSync(new URL('../evidence/benchmark-2026-12-23.md', import.meta.url),
  `# SettleBack scenario benchmark — 23 Dec 2026\n\n${scenarios} scenarios, ${pass}/${checks} checks passed (reconcile and planner scenarios assert 2 checks each; scenarios and checks are different units) across guard identity, reconciliation ambiguity, planner aggregation/intra-plan, simulator honesty. Deterministic seeded synthetic scenarios (seed 20261223), run \`node bench/scenarios.mjs\`. Not traction; failures published as-is.\n\n` +
  Object.entries(byFamily).map(([f, v]) => `- ${f}: ${v.scenarios} scenarios, ${v.pass}/${v.checks} checks`).join('\n') + '\n');
console.log(JSON.stringify(out, null, 2));
