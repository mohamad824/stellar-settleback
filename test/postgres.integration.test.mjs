// Real-PostgreSQL integration test for PostgresGuardStore.
// Runs only when SETTLEBACK_PG_URL points at a real server (CI service
// container or a local instance); skipped otherwise. This is the live-server
// counterpart of the pg-mem unit test: concurrent hosts (separate pools)
// racing one sender+idempotency key, conditional settle/release, and
// transaction rollback freeing the key.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PostgresGuardStore, AsyncDuplicateGuard } from '../src/stores/postgres-store.mjs';

const url = process.env.SETTLEBACK_PG_URL;
const pay = { sender: 'GSENDER', idempotencyKey: 'salary-2026-12', destination: 'GDEST', asset: 'XLM', amount: '25', memo: 'salary' };

test('postgres integration: real server, concurrent hosts, settle/release, rollback', { skip: !url && 'SETTLEBACK_PG_URL not set' }, async () => {
  const { Pool } = await import('pg');
  const admin = new Pool({ connectionString: url });
  await admin.query('DROP TABLE IF EXISTS settleback_reservations');
  const version = (await admin.query('SHOW server_version')).rows[0].server_version;
  console.log(`postgres server_version=${version}`);

  // 8 hosts (separate pools) race the same sender + idempotency key.
  const hosts = [];
  for (let i = 0; i < 8; i++) {
    const store = new PostgresGuardStore(new Pool({ connectionString: url }));
    await store.init();
    hosts.push(new AsyncDuplicateGuard(store));
  }
  const results = await Promise.all(hosts.map((h, i) => h.reserve(pay, `host-${i}`)));
  const winners = results.filter(r => r.reserved);
  assert.equal(winners.length, 1, 'exactly one concurrent host wins the unique constraint');
  const winner = winners[0];
  console.log(`race: 8 hosts, winners=${winners.length}`);

  // Recurring salary (new key) and other sender (same key) still pass.
  assert.equal((await hosts[1].reserve({ ...pay, idempotencyKey: 'salary-2027-01' }, 'host-1')).reserved, true);
  assert.equal((await hosts[2].reserve({ ...pay, sender: 'GOTHER' }, 'host-2')).reserved, true);

  // Conditional settle/release across hosts: settled can never be released
  // or overwritten, whichever host asks.
  assert.equal((await hosts[3].markSettled(winner.reservationId, 'txhash1')).settled, true);
  assert.equal((await hosts[4].release(winner.reservationId)).released, false);
  assert.equal((await hosts[5].markSettled(winner.reservationId, 'txhash2')).settled, false);
  assert.match((await hosts[6].check(pay)).detail, /double-pay/);

  // Rollback: an uncommitted insert in a killed transaction frees the key.
  const crashPay = { ...pay, idempotencyKey: 'crash-2026-12' };
  const client = await admin.connect();
  await client.query('BEGIN');
  await client.query(
    `INSERT INTO settleback_reservations (reservation_id, store_key, sender, idempotency_key, fingerprint, status, record)
     VALUES ('crash-id','crash-key',$1,$2,'fp','reserved','{}'::jsonb)`,
    [crashPay.sender, crashPay.idempotencyKey]);
  client.release(true); // destroy connection mid-transaction -> server rolls back
  await new Promise(r => setTimeout(r, 300));
  assert.equal((await hosts[7].reserve(crashPay, 'host-7')).reserved, true, 'rolled-back key is free');
  console.log('rollback: uncommitted insert freed the key; settled record survived cross-host release attempts');

  await Promise.all(hosts.map(h => h.store.client.end()));
  await admin.end();
});
