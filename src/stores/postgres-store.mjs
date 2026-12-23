// Shared transactional guard store — Postgres backend for multi-host.
// Same semantics as the SQLite reference store, with the identical
// UNIQUE(sender, idempotency_key) constraint as race arbiter across hosts:
// concurrent INSERTs of the same sender+key from different servers —
// exactly one commits, the rest conflict and are refused. Settle/release
// are conditional UPDATE/DELETE ... WHERE status='reserved', so a settled
// record can never be released or overwritten by a racing host.
// The pg driver is async, so this store (and AsyncDuplicateGuard) is async;
// inject any client exposing query(text, params) -> {rows, rowCount}
// (node-postgres Pool/Client). Honest scope: SQL semantics are unit-tested
// against pg-mem and integration-tested against a real PostgreSQL server
// (test/postgres.integration.test.mjs; evidence/
// postgres-integration-2026-12-23.md). A live multi-host production
// deployment has not been run by us yet — that remains operator
// validation, not a claim.
import { payoutDigest, payoutKey, DEFAULT_RESERVATION_TTL_MS, reservationExpired } from '../engines/guard.mjs';
import { randomUUID } from 'node:crypto';

export const POSTGRES_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS settleback_reservations (
  reservation_id TEXT PRIMARY KEY,
  store_key TEXT NOT NULL UNIQUE,
  sender TEXT NOT NULL DEFAULT '',
  idempotency_key TEXT,
  fingerprint TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('reserved','settled')),
  record JSONB NOT NULL,
  UNIQUE (sender, idempotency_key)
);
CREATE INDEX IF NOT EXISTS idx_settleback_fingerprint
  ON settleback_reservations (fingerprint);`;

export class PostgresGuardStore {
  constructor(client) { this.client = client; }
  async init() { await this.client.query(POSTGRES_SCHEMA_SQL); }
  async getByKey(storeKey) {
    const { rows } = await this.client.query(
      'SELECT record FROM settleback_reservations WHERE store_key = $1', [storeKey]);
    return rows[0]?.record ?? null;
  }
  async findSimilar(fingerprint, sender) {
    const { rows } = await this.client.query(
      'SELECT record FROM settleback_reservations WHERE fingerprint = $1', [fingerprint]);
    return rows.map(r => r.record)
      .filter(e => !sender || !e.payout?.sender || e.payout.sender === sender);
  }
  async insert(record) {
    const { rowCount } = await this.client.query(
      `INSERT INTO settleback_reservations
         (reservation_id, store_key, sender, idempotency_key, fingerprint, status, record)
       VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT DO NOTHING`,
      [record.reservationId, record.storeKey, record.sender ?? '',
       record.idempotencyKey ?? null, record.fingerprint, record.status,
       JSON.stringify(record)]);
    return rowCount === 1;
  }
  async getByReservationId(id) {
    if (!id || typeof id !== 'string') return null;
    const { rows } = await this.client.query(
      'SELECT record FROM settleback_reservations WHERE reservation_id = $1', [id]);
    return rows[0]?.record ?? null;
  }
  async settle(id, hash) {
    const e = await this.getByReservationId(id);
    if (!e) return { outcome: 'unknown', record: null };
    if (e.status === 'settled') return { outcome: 'already', record: e };
    const next = { ...e, status: 'settled', hash, settledAt: new Date().toISOString() };
    const { rowCount } = await this.client.query(
      `UPDATE settleback_reservations SET status='settled', record=$2
       WHERE reservation_id=$1 AND status='reserved'`, [id, JSON.stringify(next)]);
    if (rowCount === 0) { const cur = await this.getByReservationId(id);
      return { outcome: cur?.status === 'settled' ? 'already' : 'unknown', record: cur }; }
    return { outcome: 'settled', record: next };
  }
  async release(id) {
    const e = await this.getByReservationId(id);
    if (!e) return { outcome: 'unknown', record: null };
    if (e.status === 'settled') return { outcome: 'settled', record: e };
    const { rowCount } = await this.client.query(
      "DELETE FROM settleback_reservations WHERE reservation_id=$1 AND status='reserved'", [id]);
    if (rowCount === 0) { const cur = await this.getByReservationId(id);
      return { outcome: cur?.status === 'settled' ? 'settled' : 'unknown', record: cur }; }
    return { outcome: 'released', record: e };
  }
}

// Async twin of DuplicateGuard over a PostgresGuardStore. The unique
// constraint — not a check-then-insert sequence — decides races, so no
// explicit transaction is needed for reserve correctness.
export class AsyncDuplicateGuard {
  constructor(store) { this.store = store; }
  async check(payout) {
    const key = payoutKey(payout), fingerprint = payoutDigest(payout);
    if (key) {
      let e = await this.store.getByKey(key);
      if (reservationExpired(e)) { await this.store.release(e.reservationId); e = null; }
      if (!e) return { key, digest: key, fingerprint, allowed: true, blocked: false, requiresConfirmation: false,
        detail: 'No prior reservation or settlement for this sender + idempotency key.' };
      return { key, digest: key, fingerprint, allowed: false, blocked: true, requiresConfirmation: false, existing: e,
        detail: e.status === 'settled' ? `Already settled (tx ${e.hash}) under this idempotency key; sending again would double-pay.`
          : `Already reserved by ${e.reservedBy} at ${e.reservedAt} under this idempotency key; a second send would risk double-pay.` };
    }
    const similar = [];
    for (const e of await this.store.findSimilar(fingerprint, payout.sender ?? null)) {
      if (reservationExpired(e)) await this.store.release(e.reservationId); else similar.push(e);
    }
    if (!similar.length) return { key: null, digest: fingerprint, fingerprint, allowed: true, blocked: false,
      requiresConfirmation: false, detail: 'No idempotency key and no similar prior payout. Supply a stable idempotency key for hard duplicate protection.' };
    return { key: null, digest: fingerprint, fingerprint, allowed: true, blocked: false, requiresConfirmation: true,
      similar: similar.map(e => ({ reservationId: e.reservationId, status: e.status, hash: e.hash, reservedBy: e.reservedBy, reservedAt: e.reservedAt })),
      detail: `No idempotency key: ${similar.length} similar prior payout(s) (same destination/asset/amount/memo) exist. ` +
        'This may be a legitimate recurring payout or a duplicate — operator confirmation required; not hard-blocked.' };
  }
  async reserve(payout, reservedBy = 'operator', { confirmSimilar = false, confirmedBy = null, ttlMs = DEFAULT_RESERVATION_TTL_MS } = {}) {
    const c = await this.check(payout);
    if (c.blocked) return { ...c, reserved: false };
    if (c.requiresConfirmation && !confirmSimilar) return { ...c, reserved: false };
    const reservationId = randomUUID(), now = new Date().toISOString();
    const storeKey = c.key ?? `sim:${c.fingerprint}:${reservationId}`;
    const expiresAt = ttlMs == null ? null : new Date(Date.parse(now) + ttlMs).toISOString();
    const record = { storeKey, reservationId, status: 'reserved', reservedBy, reservedAt: now, expiresAt,
      sender: payout.sender ?? '', idempotencyKey: payout.idempotencyKey ?? null,
      fingerprint: c.fingerprint, keyed: !!c.key, confirmedSimilar: !!c.requiresConfirmation,
      confirmedBy: c.requiresConfirmation ? (confirmedBy ?? reservedBy) : null,
      confirmedAt: c.requiresConfirmation ? now : null, payout };
    if (!await this.store.insert(record)) {
      const e = c.key ? await this.store.getByKey(c.key) : null;
      return { ...c, reserved: false, blocked: true, existing: e,
        detail: e?.status === 'settled' ? `Already settled (tx ${e.hash}) under this idempotency key; sending again would double-pay.`
          : `Already reserved by ${e?.reservedBy} at ${e?.reservedAt} under this idempotency key; a second send would risk double-pay.` };
    }
    return { ...c, digest: storeKey, reservationId, reserved: true, expiresAt,
      confirmedBy: record.confirmedBy, confirmedAt: record.confirmedAt,
      detail: c.key ? 'Reserved under sender + idempotency key. Only this reservation may proceed to signing.'
        : 'Reserved after operator confirmation of a similar prior payout (no idempotency key — similarity alone cannot prove duplication).' };
  }
  async getReservation(id) { const e = await this.store.getByReservationId(id);
    if (!e) return null;
    return reservationExpired(e) ? { ...e, status: 'expired' } : { ...e }; }
  // Final-gate failure lifecycle: release own reservations; settled refused.
  async releasePlanReservations(reservationIds = []) {
    const results = [];
    for (const id of reservationIds || []) results.push(await this.release(id));
    return { released: results.filter(r => r.released).map(r => r.reservationId),
      refused: results.filter(r => !r.released) };
  }
  async markSettled(reservationId, hash) {
    const { outcome, record: e } = await this.store.settle(reservationId, hash);
    if (outcome === 'unknown') return { reservationId, settled: false,
      detail: 'Unknown reservationId. markSettled requires the ID returned by reserve(); fingerprint lookup is not accepted.' };
    if (outcome === 'already') return { reservationId, digest: e.storeKey, settled: false, status: 'settled', hash: e.hash,
      detail: `Already settled (tx ${e.hash}); refusing to overwrite the settlement record.` };
    return { reservationId, digest: e.storeKey, settled: true, status: 'settled', hash };
  }
  async release(reservationId) {
    const { outcome, record: e } = await this.store.release(reservationId);
    if (outcome === 'unknown') return { reservationId, released: false,
      detail: 'Unknown reservationId. release requires the ID returned by reserve(); fingerprint lookup is not accepted.' };
    if (outcome === 'settled') return { reservationId, digest: e.storeKey, released: false,
      detail: `Refused: payout already settled (tx ${e.hash}); settled records can never be released.` };
    return { reservationId, digest: e.storeKey, released: true };
  }
}
