#!/usr/bin/env node
// Two-host simulation for the Duplicate Guard Postgres backend.
//
// Stronger than scripts/multiserver-simulation.mjs (separate processes
// behind TCP proxies): here host A and host B run in *separate Linux
// network namespaces* — separate network stacks, interfaces, IP
// addresses (10.77.0.12 / 10.77.0.13) and routes — connected by veth
// pairs to a bridge in the orchestrator namespace, where a real
// PostgreSQL primary (10.77.0.1:5541) and a streaming-replication
// standby (10.77.0.1:5542) run. Phases:
//   1. Race: A and B reserve the same sender+idempotency key
//      concurrently across namespaces -> exactly one wins
//      UNIQUE(sender, idempotency_key).
//   2. Partition: B's veth link is brought down (real link partition,
//      not a proxy cut). B must fail closed (error, never reserved);
//      A still reserves a second key exactly once.
//   3. Heal: link up; B retrying the partitioned key is blocked by A's
//      committed reservation — no double-pay across the partition.
//   4. Failover: primary postmaster SIGKILLed, standby promoted; both
//      hosts reconnect to the promoted standby — pre-failover key stays
//      blocked, a new-key race yields exactly one winner, settle works.
//
// Honest scope: this is a *simulation of two hosts* on one VM (network
// namespaces + veth + bridge), NOT a production multi-host deployment:
// no separate physical servers, no WAN, no managed HA/failover service,
// no load balancer. Replication is asynchronous — a primary dying before
// WAL shipment can lose the last committed reservation(s); synchronous
// commit is operator configuration. Independent reproduction and a
// customer pilot still do not exist; this script does not change that.
//
// Requires: Linux with unshare/ip/setpriv, root-in-userns (the script
// re-execs itself into a user+network namespace mapping uid 0 and 1000;
// PostgreSQL runs as uid 65534 (nobody) because it refuses root), and PostgreSQL
// binaries: SETTLEBACK_PG_BIN=/path/to/pg/bin node scripts/two-host-simulation.mjs
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, appendFileSync, readFileSync, existsSync, rmSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const self = fileURLToPath(import.meta.url);
const pay = key => ({ sender: 'GSENDER', idempotencyKey: key, destination: 'GDEST',
  asset: 'XLM', amount: '25', memo: 'salary' });
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---- worker mode: one host, inside its own network namespace ----
if (process.argv[2] === '--worker') {
  const [, , , host, dir] = process.argv;
  const { Pool } = await import('pg');
  const { PostgresGuardStore, AsyncDuplicateGuard } =
    await import('../src/stores/postgres-store.mjs');
  let done = 0;
  for (;;) {
    const cmdFile = join(dir, `cmd-${host}.json`);
    if (existsSync(cmdFile)) {
      const cmd = JSON.parse(readFileSync(cmdFile, 'utf8'));
      if (cmd.seq > done) {
        done = cmd.seq;
        const pool = new Pool({ connectionString: cmd.url,
          connectionTimeoutMillis: 3000, query_timeout: 5000, max: 2 });
        let out;
        try {
          const store = new PostgresGuardStore(pool); try { await store.init(); } catch { await sleep(300); await store.init(); } const guard = new AsyncDuplicateGuard(store);
          if (cmd.action === 'reserve') {
            const r = await guard.reserve(pay(cmd.key), host);
            out = { host, reserved: !!r.reserved, blocked: !!r.blocked,
              reservationId: r.reservationId ?? null };
          } else if (cmd.action === 'settle') {
            const r = await guard.markSettled(cmd.reservationId, cmd.hash);
            out = { host, outcome: r.outcome ?? (r.settled ? 'settled' : 'unknown') };
          }
        } catch (e) {
          // Fail closed: partitioned host reports error, never reserved.
          out = { host, reserved: false, error: String(e.code || e.message).slice(0, 80) };
        } finally { await pool.end().catch(() => {}); }
        writeFileSync(join(dir, `res-${host}-${cmd.seq}.json`), JSON.stringify(out));
        continue;
      }
    }
    await sleep(100);
  }
}

// ---- launcher: re-exec into user+net namespace (uid 0 + 1000 mapped) ----
if (!process.env.SETTLEBACK_TWOHOST_INNER) {
  const py = `
import os, ctypes, time, sys
libc = ctypes.CDLL("libc.so.6", use_errno=True)
r, w = os.pipe()
pid = os.fork()
if pid == 0:
    os.close(w)
    if libc.unshare(0x10000000 | 0x40000000) != 0: os._exit(1)
    os.read(r, 1)
    os.environ["SETTLEBACK_TWOHOST_INNER"] = "1"
    os.execvp(sys.argv[1], sys.argv[1:])
os.close(r); time.sleep(0.3)
open(f"/proc/{pid}/setgroups", "w").write("deny")
open(f"/proc/{pid}/uid_map", "w").write("0 0 1\\n65534 65534 1")
open(f"/proc/{pid}/gid_map", "w").write("0 0 1\\n65534 65534 1")
os.write(w, b"x"); os.close(w)
_, status = os.waitpid(pid, 0)
sys.exit(os.waitstatus_to_exitcode(status))`;
  const child = spawn('python3', ['-c', py, process.execPath, self, ...process.argv.slice(2)],
    { stdio: 'inherit', env: process.env });
  child.on('exit', code => process.exit(code ?? 1));
} else {
  await main();
}

async function main() {
  const pgBin = process.env.SETTLEBACK_PG_BIN;
  if (!pgBin) { console.error('SETTLEBACK_PG_BIN not set (dir with initdb/postgres/pg_ctl/pg_basebackup)'); process.exit(2); }
  const dir = mkdtempSync(join(tmpdir(), 'settleback-twohost-'));
  chmodSync(dir, 0o777);
  const sh = (cmd, opts = {}) => execFileSync('bash', ['-c', cmd], { stdio: 'pipe', ...opts }).toString();
  const asPg = cmd => sh(`setpriv --reuid=65534 --regid=65534 --keep-groups bash -c ${JSON.stringify(cmd)}`);
  const children = [];
  const cleanup = () => {
    for (const c of children) try { c.kill('SIGKILL'); } catch {}
    for (const d of ['pg1', 'pg2']) try {
      asPg(`${pgBin}/pg_ctl -D ${dir}/${d} -m immediate stop`); } catch {}
    try { rmSync(dir, { recursive: true, force: true }); } catch {}
  };
  process.on('SIGINT', () => { cleanup(); process.exit(130); });
  try {
    // Orchestrator namespace network: bridge 10.77.0.1, hosts .12/.13.
    sh('ip link set lo up');
    try { sh('sysctl -qw net.ipv4.conf.all.rp_filter=0 net.ipv4.ip_forward=1'); } catch {}
    // Bridge when the kernel has it (CI runner); fallback: parent veth
    // ends each carry 10.77.0.1/32 (PG listen address).
    let bridged = true;
    try { sh('ip link add br-sb type bridge'); sh('ip addr add 10.77.0.1/24 dev br-sb'); sh('ip link set br-sb up'); }
    catch { bridged = false; }

    // PostgreSQL primary + streaming standby (uid 65534 (nobody)).
    asPg(`${pgBin}/initdb -D ${dir}/pg1 -U postgres --auth=trust -E UTF8 >/dev/null`);
    const conf = port => `port=${port}\nlisten_addresses='*'\nwal_level=replica\nmax_wal_senders=4\nhot_standby=on\nunix_socket_directories='${dir}'\n`;
    appendFileSync(`${dir}/pg1/pg_hba.conf`,
      'host all all 10.77.0.0/24 trust\nhost replication all 10.77.0.0/24 trust\n');
    writeFileSync(`${dir}/pg1/postgresql.auto.conf`, conf(5541)); chmodSync(`${dir}/pg1/postgresql.auto.conf`, 0o666);
    asPg(`${pgBin}/pg_ctl -D ${dir}/pg1 -l ${dir}/pg1.log -w start >/dev/null`);
    // Embedded PG ships no pg_basebackup/psql: online backup via SQL.
    const { Pool } = await import('pg');
    const admin = new Pool({ connectionString: 'postgres://postgres@127.0.0.1:5541/postgres' });
    await admin.query("select pg_backup_start('twohost', true)");
    sh(`cp -a ${dir}/pg1 ${dir}/pg2 && rm -f ${dir}/pg2/postmaster.pid && touch ${dir}/pg2/standby.signal && chown -R 65534:65534 ${dir}/pg2`);
    await admin.query('select pg_backup_stop(true)');
    writeFileSync(`${dir}/pg2/postgresql.auto.conf`,
      conf(5542) + `primary_conninfo='host=10.77.0.1 port=5541 user=postgres'\n`);
    chmodSync(`${dir}/pg2/postgresql.auto.conf`, 0o666);
    asPg(`${pgBin}/pg_ctl -D ${dir}/pg2 -l ${dir}/pg2.log -w start >/dev/null`);
    const version = (await admin.query('show server_version')).rows[0].server_version;
    await admin.end();
    console.log(`postgres ${version} primary=10.77.0.1:5541 standby=10.77.0.1:5542 (streaming replication)`);

    // Hosts A/B in separate network namespaces.
    const hosts = { A: '10.77.0.12', B: '10.77.0.13' };
    for (const [host, ip] of Object.entries(hosts)) {
      const worker = spawn('unshare', ['-n', 'bash', '-c',
        `for i in $(seq 1 100); do ip link show veth-${host}-ns >/dev/null 2>&1 && break; sleep 0.1; done; ` +
        `sysctl -qw net.ipv4.conf.all.rp_filter=0 2>/dev/null; ip link set lo up; ip addr add ${ip}/24 dev veth-${host}-ns; ip link set veth-${host}-ns up; ` +
        `ip route add default via 10.77.0.1; exec ${process.execPath} ${self} --worker ${host} ${dir}`],
        { stdio: 'ignore' });
      children.push(worker);
      await sleep(400);
      sh(`ip link add veth-${host} type veth peer name veth-${host}-ns`);
      sh(`ip link set veth-${host}-ns netns ${worker.pid}`);
      if (bridged) sh(`ip link set veth-${host} master br-sb`);
      else sh(`ip addr add 10.77.0.1/32 dev veth-${host}`);
      sh(`ip link set veth-${host} up`);
      console.log(`host ${host}: separate netns, ${ip}/24 via veth-${host} -> 10.77.0.1`);
    }
    await sleep(800);

    let seq = 0;
    const url = port => `postgres://postgres@10.77.0.1:${port}/postgres`;
    async function cmd(host, c) {
      const s = ++seq;
      writeFileSync(join(dir, `cmd-${host}.json`), JSON.stringify({ seq: s, ...c }));
      const resFile = join(dir, `res-${host}-${s}.json`);
      for (let i = 0; i < 150; i++) {
        if (existsSync(resFile)) return JSON.parse(readFileSync(resFile, 'utf8'));
        await sleep(100);
      }
      throw new Error(`host ${host} no result for seq ${s}`);
    }
    const assert = (cond, msg) => { if (!cond) throw new Error('ASSERT: ' + msg); console.log('  ok:', msg); };

    console.log('phase1 race across namespaces, same sender+key');
    const [a1, b1] = await Promise.all([
      cmd('A', { action: 'reserve', url: url(5541), key: 'twohost-key-1' }),
      cmd('B', { action: 'reserve', url: url(5541), key: 'twohost-key-1' })]);
    console.log(' ', JSON.stringify([a1, b1]));
    assert([a1, b1].filter(r => r.reserved).length === 1, 'exactly 1 winner across two netns hosts');

    console.log('phase2 partition: veth-B link down');
    sh('ip link set veth-B down');
    const b2 = await cmd('B', { action: 'reserve', url: url(5541), key: 'twohost-key-2' });
    const a2 = await cmd('A', { action: 'reserve', url: url(5541), key: 'twohost-key-2' });
    console.log(' ', JSON.stringify([a2, b2]));
    assert(!b2.reserved && b2.error, 'partitioned host B fails closed (error, never reserved)');
    assert(a2.reserved, 'host A reserves second key during partition');

    console.log('phase3 heal: veth-B link up, B retries partitioned key');
    sh('ip link set veth-B up');
    await sleep(500);
    const b3 = await cmd('B', { action: 'reserve', url: url(5541), key: 'twohost-key-2' });
    console.log(' ', JSON.stringify(b3));
    assert(!b3.reserved && b3.blocked, 'B blocked by A committed reservation after heal (no double-pay)');

    console.log('phase4 failover: SIGKILL primary, promote standby');
    await sleep(1000); // let async WAL ship (window stated in header)
    const pid1 = Number(readFileSync(`${dir}/pg1/postmaster.pid`, 'utf8').split('\n')[0]);
    process.kill(pid1, 'SIGKILL');
    await sleep(500);
    asPg(`${pgBin}/pg_ctl -D ${dir}/pg2 -w promote >/dev/null`);
    const b4 = await cmd('B', { action: 'reserve', url: url(5542), key: 'twohost-key-1' });
    const [a5, b5] = await Promise.all([
      cmd('A', { action: 'reserve', url: url(5542), key: 'twohost-key-3' }),
      cmd('B', { action: 'reserve', url: url(5542), key: 'twohost-key-3' })]);
    console.log(' ', JSON.stringify([b4, a5, b5]));
    assert(!b4.reserved && b4.blocked, 'pre-failover key still blocked on promoted standby');
    assert([a5, b5].filter(r => r.reserved).length === 1, 'post-failover race exactly 1 winner');
    const winner = [a5, b5].find(r => r.reserved);
    const s = await cmd(winner.host, { action: 'settle', url: url(5542),
      reservationId: winner.reservationId, hash: 'twohost-tx-hash' });
    console.log(' ', JSON.stringify(s));
    assert(s.outcome === 'settled', 'settle works on promoted standby');
    const { Pool: Pool2 } = await import('pg');
    const check = new Pool2({ connectionString: 'postgres://postgres@127.0.0.1:5542/postgres' });
    const rows = (await check.query(
      "select idempotency_key||'='||status as r from settleback_reservations order by idempotency_key"))
      .rows.map(r => r.r).join('\n');
    await check.end();
    console.log('final rows:\n' + rows.split('\n').map(r => '  ' + r).join('\n'));
    console.log('TWO-HOST SIMULATION PASSED (simulation, not production deployment)');
  } finally { cleanup(); }
}
