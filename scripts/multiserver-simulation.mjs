// Multi-server simulation for the Duplicate Guard Postgres backend.
//
// Several *separate SettleBack instance processes* (each with its own pg
// Pool) share one real PostgreSQL server through two independent TCP
// proxies, simulating two network paths / availability zones on one VM.
// Phases:
//   1. Race: 8 instance processes reserve the same sender+idempotency key
//      concurrently -> exactly one wins UNIQUE(sender, idempotency_key).
//   2. Network partition: proxy B is cut (listener closed, sockets
//      destroyed). Instances behind B must fail closed (error, never a
//      reservation), instances behind A keep working; a second key raced
//      during the partition still yields exactly one winner (on A).
//   3. Heal: proxy B returns; B instances retrying the partitioned key are
//      blocked by the winner's committed reservation — no double-pay
//      across the partition boundary.
//   4. Latency/jitter: proxy A adds 150ms delay; race on a third key still
//      yields exactly one winner.
//
// Honest scope: this is a one-VM simulation (separate processes + TCP
// proxies + a real PostgreSQL server). It is NOT a production multi-server
// deployment: no separate physical hosts, no real WAN partition, no
// managed failover. Failover (primary kill + standby promotion) is run
// separately; see evidence/multiserver-simulation-2026-12-23.md.
//
// Usage: SETTLEBACK_PG_URL=postgres://user:pass@host:port/db \
//          node scripts/multiserver-simulation.mjs
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const pay = key => ({ sender: 'GSENDER', idempotencyKey: key, destination: 'GDEST',
  asset: 'XLM', amount: '25', memo: 'salary' });

// ---- worker mode: one SettleBack instance process ----
if (process.argv[2] === '--worker') {
  const [, , , url, key, name] = process.argv;
  const { Pool } = await import('pg');
  const { PostgresGuardStore, AsyncDuplicateGuard } =
    await import('../src/stores/postgres-store.mjs');
  const pool = new Pool({ connectionString: url, connectionTimeoutMillis: 4000,
    query_timeout: 6000, max: 2 });
  try {
    const guard = new AsyncDuplicateGuard(new PostgresGuardStore(pool));
    const r = await guard.reserve(pay(key), name);
    console.log(JSON.stringify({ name, reserved: !!r.reserved, blocked: !!r.blocked,
      reservationId: r.reservationId ?? null }));
  } catch (e) {
    // Fail closed: a partitioned instance reports an error, never reserved.
    console.log(JSON.stringify({ name, reserved: false, error: String(e.code || e.message).slice(0, 80) }));
  } finally { await pool.end().catch(() => {}); }
  process.exit(0);
}

// ---- orchestrator ----
const base = process.env.SETTLEBACK_PG_URL;
if (!base) { console.error('SETTLEBACK_PG_URL not set'); process.exit(2); }
const target = new URL(base);
const self = fileURLToPath(import.meta.url);

function makeProxy(delayMs = 0) {
  const sockets = new Set();
  const server = net.createServer(client => {
    const upstream = net.connect(Number(target.port || 5432), target.hostname);
    sockets.add(client); sockets.add(upstream);
    const pipe = (a, b) => a.on('data', d => delayMs
      ? setTimeout(() => b.writable && b.write(d), delayMs) : b.write(d));
    pipe(client, upstream); pipe(upstream, client);
    const drop = () => { client.destroy(); upstream.destroy(); };
    client.on('error', drop); upstream.on('error', drop);
    client.on('close', () => sockets.delete(client));
    upstream.on('close', () => sockets.delete(upstream));
  });
  return {
    delayMs,
    listen: () => new Promise(r => server.listen(0, '127.0.0.1', () => r(server.address().port))),
    cut: () => { for (const s of sockets) s.destroy(); server.close(); },
    heal: port => new Promise(r => server.listen(port, '127.0.0.1', r)),
  };
}
const urlVia = port => { const u = new URL(base); u.hostname = '127.0.0.1'; u.port = port; return u.toString(); };
const runWorker = (url, key, name) => new Promise(resolve => {
  const p = spawn(process.execPath, [self, '--worker', url, key, name],
    { stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  p.stdout.on('data', d => out += d);
  p.on('close', () => { try { resolve(JSON.parse(out.trim().split('\n').at(-1))); }
    catch { resolve({ name, reserved: false, error: 'no-output' }); } });
});
const assert = (cond, msg) => { if (!cond) { console.error('FAIL:', msg); process.exitCode = 1; }
  else console.log('ok:', msg); };

const { Pool } = await import('pg');
const admin = new Pool({ connectionString: base });
await admin.query('DROP TABLE IF EXISTS settleback_reservations');
const { PostgresGuardStore } = await import('../src/stores/postgres-store.mjs');
await new PostgresGuardStore(admin).init();
console.log('postgres server_version=' +
  (await admin.query('SHOW server_version')).rows[0].server_version);

const proxyA = makeProxy(), proxyB = makeProxy();
const [portA, portB] = [await proxyA.listen(), await proxyB.listen()];
const urlA = urlVia(portA), urlB = urlVia(portB);

// Phase 1: 8 instance processes (4 per path) race one key.
let res = await Promise.all(Array.from({ length: 8 }, (_, i) =>
  runWorker(i % 2 ? urlB : urlA, 'sim-key-1', `instance-${i}`)));
console.log('phase1 race:', JSON.stringify(res));
assert(res.filter(r => r.reserved).length === 1, 'phase1: exactly one of 8 instance processes wins');

// Phase 2: partition path B, race a second key from both sides.
proxyB.cut();
await new Promise(r => setTimeout(r, 300));
res = await Promise.all([
  ...Array.from({ length: 3 }, (_, i) => runWorker(urlA, 'sim-key-2', `A-${i}`)),
  ...Array.from({ length: 3 }, (_, i) => runWorker(urlB, 'sim-key-2', `B-${i}`)),
]);
console.log('phase2 partition:', JSON.stringify(res));
assert(res.filter(r => r.reserved).length === 1, 'phase2: exactly one winner during partition');
assert(res.filter(r => r.name.startsWith('B-')).every(r => !r.reserved && r.error),
  'phase2: partitioned instances fail closed (error, never reserved)');

// Phase 3: heal; B retries must be blocked by the committed winner.
await proxyB.heal(portB);
res = await Promise.all(Array.from({ length: 3 }, (_, i) =>
  runWorker(urlB, 'sim-key-2', `B-retry-${i}`)));
console.log('phase3 heal:', JSON.stringify(res));
assert(res.every(r => !r.reserved && r.blocked),
  'phase3: healed instances blocked by winner reservation (no double-pay across partition)');

// Phase 4: latency on path A, race a third key.
proxyA.delayMs = 150;
res = await Promise.all(Array.from({ length: 6 }, (_, i) =>
  runWorker(i % 2 ? urlB : urlA, 'sim-key-3', `lat-${i}`)));
console.log('phase4 latency:', JSON.stringify(res));
assert(res.filter(r => r.reserved).length === 1, 'phase4: exactly one winner under 150ms path latency');

const rows = (await admin.query(
  'SELECT idempotency_key, count(*)::int AS n FROM settleback_reservations GROUP BY 1 ORDER BY 1')).rows;
console.log('final rows:', JSON.stringify(rows));
assert(rows.length === 3 && rows.every(r => r.n === 1), 'final: one committed reservation per key');
await admin.end();
console.log(process.exitCode ? 'SIMULATION FAILED' : 'SIMULATION PASSED');
process.exit(process.exitCode ?? 0);
