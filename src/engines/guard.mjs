// Engine 4 — Duplicate Guard. Design rules (23 Dec 2026 reviews, by construction):
//  * HARD key = sender account + stable per-payment idempotency key. The same
//    key from the same sender blocks across batches, retries and restarts;
//    the same key from a different sender is a different payment.
//  * Attribute similarity (destination|asset|amount|memo) is NOT identity:
//    legitimate recurring payouts (monthly salary, same amount+memo) collide
//    on it. Without an idempotency key a similar prior payout is therefore a
//    WARNING requiring explicit operator confirmation, never a hard block.
//    Honest limit: without a stable key the guard cannot prove a repeat is a
//    duplicate — it can only surface the similarity for a human decision.
//  * every path uses the payout's REAL memo (per-payment, else plan memo).
//  * a settled record can never be released — it is permanent proof of payment.
//  * every reservation carries a unique reservationId returned by reserve();
//    markSettled()/release() take ONLY that ID. Lookup by fingerprint is
//    forbidden: among several similar payouts it can pick the wrong record.
//  * on-chain similarity (destination|asset|amount|memo, sender-compatible,
//    native normalized to XLM) without the same idempotency key is a WARN
//    requiring explicit recorded operator confirmation, never a hard block;
//    the same sender + idempotency key on-chain is a hard block. A different
//    memo, a different sender, or a different key is a different payment.
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync, existsSync, openSync, closeSync, unlinkSync, renameSync, statSync } from 'node:fs';
const sha = s => createHash('sha256').update(s).digest('hex');
// Similarity fingerprint only — never used as a hard identity on its own.
export function payoutDigest({ destination, asset, amount, memo = '' }) {
  return sha([destination, asset === 'native' ? 'XLM' : asset, Number(amount).toFixed(7), memo ?? ''].join('|'));
}
// Hard identity, or null when the payout carries no stable idempotency key.
export function payoutKey(payout) {
  if (!payout?.idempotencyKey) return null;
  return sha(['key', payout.sender ?? '', payout.idempotencyKey].join('|'));
}
export const normalizeAssetLabel = a => (a === 'native' ? 'XLM' : a);
export const senderOf = r => r?.sender ?? r?.source ?? r?.from ?? null;
const senderCompat = (a, b) => !a || !b || a === b;
// Single source for extracting a plan's payouts with sender/memo/key resolved.
export function planPayouts(plan) {
  const out = [];
  for (const s of plan.steps || []) for (const p of s.payments || [])
    out.push({ step: s.step, signer: s.signer, payout: { ...p,
      sender: p.sender ?? s.signer ?? plan.sender,
      memo: p.memo ?? plan.memo ?? '',
      idempotencyKey: p.idempotencyKey ?? (plan.idempotencyKey ? `${plan.idempotencyKey}:${p.destination}` : undefined) } });
  return out;
}
export class DuplicateGuard {
  constructor(file, { staleLockMs = 30000 } = {}) { this.file = file; this.staleLockMs = staleLockMs; this.state = this.#load(); }
  #load() { return this.file && existsSync(this.file) ? JSON.parse(readFileSync(this.file, 'utf8')) : {}; }
  // Atomic reservation across processes: exclusive lockfile (open 'wx') +
  // reload-inside-lock (compare-and-swap) + write-temp-then-rename. Two
  // processes reserving the same sender+key: exactly one wins. Honest limit:
  // single-host filesystem only — multi-host production needs a transactional
  // store with a unique constraint (e.g. Postgres/SQLite unique key).
  // Stale-lock recovery: the lockfile records {pid, token, acquiredAt}. A
  // lock is stale when its owner pid is dead on this host, or it is older
  // than staleLockMs (owner crashed between create and write, or hung).
  // Stealing is race-safe: the stale lock is renamed aside atomically (only
  // one stealer's rename succeeds), its content is verified to be the exact
  // lock judged stale, and only then is a fresh lock taken with 'wx'. If
  // the renamed content differs (a new owner slipped in), it is restored
  // when the path is free and acquisition retries. Release only unlinks a
  // lock still carrying our token, never someone else's.
  #lockStale(lock) {
    let raw; try { raw = readFileSync(lock, 'utf8'); } catch { return null; }
    let meta = null; try { meta = JSON.parse(raw); } catch {}
    const age = Date.now() - (meta?.acquiredAt ?? (() => { try { return statSync(lock).mtimeMs; } catch { return Date.now(); } })());
    if (meta?.pid && meta.pid !== process.pid) {
      try { process.kill(meta.pid, 0); } catch (e) { if (e.code === 'ESRCH') return raw; }
    }
    return age > this.staleLockMs ? raw : null;
  }
  #withLock(fn) {
    if (!this.file) return fn();
    const lock = this.file + '.lock', deadline = Date.now() + 10000;
    const token = randomUUID();
    for (;;) {
      try { const fd = openSync(lock, 'wx');
        writeFileSync(fd, JSON.stringify({ pid: process.pid, token, acquiredAt: Date.now() }));
        closeSync(fd); break; }
      catch (e) { if (e.code !== 'EEXIST') throw e;
        const stale = this.#lockStale(lock);
        if (stale !== null) {
          const aside = `${lock}.stale-${process.pid}-${token}`;
          try { renameSync(lock, aside); } catch { continue; }
          let moved = null; try { moved = readFileSync(aside, 'utf8'); } catch {}
          if (moved === stale) { try { unlinkSync(aside); } catch {} continue; }
          // Not the lock we judged stale: put it back if the path is free.
          try { renameSync(aside, lock); } catch { try { unlinkSync(aside); } catch {} }
          continue;
        }
        if (Date.now() > deadline) throw e;
        const until = Date.now() + 5; while (Date.now() < until); } }
    try { this.state = this.#load(); return fn(); }
    finally { try { const meta = JSON.parse(readFileSync(lock, 'utf8'));
      if (meta.token === token) unlinkSync(lock); } catch {} }
  }
  #save() { if (!this.file) return; const tmp = `${this.file}.tmp-${process.pid}`;
    writeFileSync(tmp, JSON.stringify(this.state, null, 2)); renameSync(tmp, this.file); }
  #similar(payout) {
    const fp = payoutDigest(payout);
    return Object.values(this.state).filter(e => e.fingerprint === fp &&
      (!payout.sender || !e.payout?.sender || e.payout.sender === payout.sender));
  }
  check(payout) {
    if (this.file) this.state = this.#load(); // see other processes' reservations
    const key = payoutKey(payout), fingerprint = payoutDigest(payout);
    if (key) {
      const e = this.state[key];
      if (!e) return { key, digest: key, fingerprint, allowed: true, blocked: false, requiresConfirmation: false,
        detail: 'No prior reservation or settlement for this sender + idempotency key.' };
      return { key, digest: key, fingerprint, allowed: false, blocked: true, requiresConfirmation: false, existing: e,
        detail: e.status === 'settled' ? `Already settled (tx ${e.hash}) under this idempotency key; sending again would double-pay.` :
          `Already reserved by ${e.reservedBy} at ${e.reservedAt} under this idempotency key; a second send would risk double-pay.` };
    }
    const similar = this.#similar(payout);
    if (!similar.length) return { key: null, digest: fingerprint, fingerprint, allowed: true, blocked: false,
      requiresConfirmation: false, detail: 'No idempotency key and no similar prior payout. Supply a stable idempotency key for hard duplicate protection.' };
    return { key: null, digest: fingerprint, fingerprint, allowed: true, blocked: false, requiresConfirmation: true,
      similar: similar.map(e => ({ reservationId: e.reservationId, status: e.status, hash: e.hash, reservedBy: e.reservedBy, reservedAt: e.reservedAt })),
      detail: `No idempotency key: ${similar.length} similar prior payout(s) (same destination/asset/amount/memo) exist. ` +
        'This may be a legitimate recurring payout or a duplicate — operator confirmation required; not hard-blocked.' };
  }
  reserve(payout, reservedBy = 'operator', { confirmSimilar = false, confirmedBy = null } = {}) { return this.#withLock(() => this.#reserve(payout, reservedBy, { confirmSimilar, confirmedBy })); }
  #reserve(payout, reservedBy = 'operator', { confirmSimilar = false, confirmedBy = null } = {}) {
    const c = this.check(payout);
    if (c.blocked) return { ...c, reserved: false };
    if (c.requiresConfirmation && !confirmSimilar) return { ...c, reserved: false };
    const storeKey = c.key ?? `sim:${c.fingerprint}:${Object.keys(this.state).length}:${Date.now()}`;
    const reservationId = randomUUID();
    const now = new Date().toISOString();
    this.state[storeKey] = { reservationId, status: 'reserved', reservedBy, reservedAt: now,
      fingerprint: c.fingerprint, keyed: !!c.key, confirmedSimilar: !!c.requiresConfirmation,
      // Explicit operator confirmation of a similar payout is recorded on the
      // reservation itself, so the final gate can audit who accepted the risk.
      confirmedBy: c.requiresConfirmation ? (confirmedBy ?? reservedBy) : null,
      confirmedAt: c.requiresConfirmation ? now : null, payout };
    this.#save();
    return { ...c, digest: storeKey, reservationId, reserved: true,
      confirmedBy: this.state[storeKey].confirmedBy, confirmedAt: this.state[storeKey].confirmedAt,
      detail: c.key ? 'Reserved under sender + idempotency key. Only this reservation may proceed to signing.'
        : 'Reserved after operator confirmation of a similar prior payout (no idempotency key — similarity alone cannot prove duplication).' };
  }
  #byReservationId(reservationId) {
    if (!reservationId || typeof reservationId !== 'string') return [null, null];
    const k = Object.keys(this.state).find(k => this.state[k].reservationId === reservationId);
    return k ? [k, this.state[k]] : [null, null];
  }
  getReservation(reservationId) {
    if (this.file) this.state = this.#load();
    const [, e] = this.#byReservationId(reservationId);
    return e ? { ...e } : null;
  }
  // Settle/release address a reservation ONLY by the unique ID reserve()
  // returned. No fingerprint fallback: with several similar payouts a
  // fingerprint search can settle or release the wrong record.
  markSettled(reservationId, hash) { return this.#withLock(() => this.#markSettled(reservationId, hash)); }
  #markSettled(reservationId, hash) {
    const [storeKey, e] = this.#byReservationId(reservationId);
    if (!e) return { reservationId, settled: false,
      detail: 'Unknown reservationId. markSettled requires the ID returned by reserve(); fingerprint lookup is not accepted.' };
    if (e.status === 'settled') return { reservationId, digest: storeKey, settled: false, status: 'settled', hash: e.hash,
      detail: `Already settled (tx ${e.hash}); refusing to overwrite the settlement record.` };
    this.state[storeKey] = { ...e, status: 'settled', hash, settledAt: new Date().toISOString() };
    this.#save(); return { reservationId, digest: storeKey, settled: true, status: 'settled', hash };
  }
  release(reservationId) { return this.#withLock(() => this.#release(reservationId)); }
  #release(reservationId) {
    const [storeKey, e] = this.#byReservationId(reservationId);
    if (!e) return { reservationId, released: false,
      detail: 'Unknown reservationId. release requires the ID returned by reserve(); fingerprint lookup is not accepted.' };
    if (e.status === 'settled')
      return { reservationId, digest: storeKey, released: false, detail: `Refused: payout already settled (tx ${e.hash}); settled records can never be released.` };
    delete this.state[storeKey]; this.#save(); return { reservationId, digest: storeKey, released: true };
  }
}
export function guardPlan(plan, onchainSettled = [], guard = null, { reservationIds = [], confirmations = [] } = {}) {
  const verdicts = [], seenInPlan = new Map();
  const ownIds = new Set(reservationIds || []);
  // Explicit operator confirmations, one per WARN payout, recorded in the
  // verdict. A confirmation without confirmedBy is not explicit — ignored.
  const confirmationFor = payout => (confirmations || []).find(c => c?.confirmedBy &&
    c.destination === payout.destination &&
    normalizeAssetLabel(c.asset) === normalizeAssetLabel(payout.asset) &&
    Number(c.amount).toFixed(7) === Number(payout.amount).toFixed(7) &&
    (c.memo ?? '') === (payout.memo ?? '') &&
    senderCompat(c.sender ?? null, payout.sender ?? null)) || null;
  for (const { payout } of planPayouts(plan)) {
    const p = payout;
    // On-chain identity: same sender + same idempotency key = same payment,
    // hard block. Attribute match (destination|asset|amount|memo, sender
    // compatible, native=XLM) without that key is similarity only — a WARN
    // for recorded operator confirmation, so legitimate recurring payouts
    // (next period, same amount+memo) are not permanently blocked. Different
    // memo / sender / key = a different payment and does not match at all.
    // A field absent on the on-chain record (memo/sender unknown) is
    // compatible-but-unproven, which is exactly why it only warns.
    const keyMatch = payout.idempotencyKey ? onchainSettled.find(o =>
      o.idempotencyKey && o.idempotencyKey === payout.idempotencyKey &&
      senderCompat(senderOf(o), payout.sender ?? null)) : null;
    const similarOnchain = keyMatch ? null : onchainSettled.find(o =>
      o.destination === p.destination &&
      normalizeAssetLabel(o.asset) === normalizeAssetLabel(p.asset) &&
      Number(o.amount).toFixed(7) === Number(p.amount).toFixed(7) &&
      (o.memo === undefined || (o.memo ?? '') === (payout.memo ?? '')) &&
      senderCompat(senderOf(o), payout.sender ?? null) &&
      !(o.idempotencyKey && payout.idempotencyKey && o.idempotencyKey !== payout.idempotencyKey));
    const g = guard ? guard.check(payout) : { allowed: true, blocked: false, requiresConfirmation: false };
    // Own reservation (reserve() -> verify with that reservationId) is the
    // intended holder, not a duplicate of itself. Someone else's reservation
    // or a settled record still blocks.
    const ownReserved = !!(g.blocked && g.existing?.status === 'reserved' && ownIds.has(g.existing.reservationId));
    let guardWarn = !!g.requiresConfirmation;
    if (guardWarn && ownIds.size) {
      const others = (g.similar || []).filter(e => !ownIds.has(e.reservationId));
      const own = (g.similar || []).find(e => ownIds.has(e.reservationId) && e.status === 'reserved');
      const ownRecord = own && guard ? guard.getReservation(own.reservationId) : null;
      // Cleared when the only similar record is our own reservation, or the
      // operator confirmation was recorded on it at reserve() time.
      if (own && (!others.length || ownRecord?.confirmedSimilar)) guardWarn = false;
    }
    // Intra-plan duplicate: identical identity twice in ONE plan is a
    // double-pay inside a single recovery, even with an empty guard.
    // Distinct idempotency keys are distinct payments and pass.
    const identity = payoutKey(payout) ?? `sim:${payoutDigest(payout)}`;
    const intraDup = seenInPlan.has(identity); seenInPlan.set(identity, true);
    const warn = !keyMatch && !intraDup && !(g.blocked && !ownReserved) && (!!similarOnchain || guardWarn);
    const confirmation = warn ? confirmationFor(payout) : null;
    const verdict = keyMatch ? 'BLOCK_already_settled_on_chain'
      : intraDup ? 'BLOCK_intra_plan_duplicate'
      : (g.blocked && !ownReserved) ? 'BLOCK_guard_reservation'
      : similarOnchain ? 'WARN_onchain_similar_no_idempotency_key'
      : guardWarn ? 'WARN_similar_payout_no_idempotency_key' : 'clear';
    verdicts.push({ ...p, verdict, confirmed: !!confirmation,
      ...(confirmation ? { confirmation: { confirmedBy: confirmation.confirmedBy,
        confirmedAt: confirmation.confirmedAt ?? null, note: confirmation.note ?? null } } : {}),
      ...(ownReserved ? { ownReservationId: g.existing.reservationId } : {}),
      detail: keyMatch ? 'A successful on-chain payment carries the same sender + idempotency key; re-issuing would double-pay.'
        : intraDup ? 'Identical payout appears twice in this plan; sending both would double-pay. Give each a distinct idempotency key if both are legitimate.'
        : (g.blocked && !ownReserved) ? g.detail
        : similarOnchain ? `A successful on-chain payment matches destination/asset/amount/memo${senderOf(similarOnchain) ? '/sender' : ''} but no shared idempotency key proves it is this payment. Legitimate recurring payout or duplicate — explicit operator confirmation required; not hard-blocked.${confirmation ? ` Confirmed by ${confirmation.confirmedBy}.` : ''}`
        : guardWarn ? `${g.detail}${confirmation ? ` Confirmed by ${confirmation.confirmedBy}.` : ''}`
        : ownReserved ? 'Held by this plan\'s own reservation; only this reservation may proceed to signing.'
        : (g.detail || 'Clear.') });
  }
  const unconfirmedWarn = v => v.verdict.startsWith('WARN') && !v.confirmed;
  return { clear: verdicts.every(v => v.verdict === 'clear' || (v.verdict.startsWith('WARN') && v.confirmed)),
    blocked: verdicts.some(v => v.verdict.startsWith('BLOCK')),
    needsConfirmation: verdicts.some(unconfirmedWarn), verdicts };
}
// Reserve every payout in a plan before the final gate. Each reserve() is
// atomic; plan-level reservation is sequential with rollback — if any payout
// cannot be reserved (blocked, or similar without confirmSimilar), the
// reservations made by this call are released so no partial plan is held.
// Honest limit: two operators racing the same plan can interleave, but
// neither can pass verifyBeforeSigning without holding every reservationId.
export function reservePlan(plan, guard, reservedBy = 'operator', { confirmSimilar = false, confirmedBy = null } = {}) {
  if (!guard) return { reserved: false, reservationIds: [], detail: 'No Duplicate Guard supplied; a plan cannot be reserved or signed safely.' };
  const intra = guardPlan(plan, [], null).verdicts.filter(v => v.verdict === 'BLOCK_intra_plan_duplicate');
  if (intra.length) return { reserved: false, reservationIds: [], verdicts: intra,
    detail: 'Plan contains identical payouts; refusing to reserve any of it until each legitimate payment carries a distinct idempotency key.' };
  const made = [];
  for (const { payout } of planPayouts(plan)) {
    const r = guard.reserve(payout, reservedBy, { confirmSimilar, confirmedBy });
    if (!r.reserved) {
      const rolledBack = made.map(m => m.reservationId);
      for (const id of rolledBack) guard.release(id);
      return { reserved: false, reservationIds: [], rolledBack, failedPayout: payout, verdict: r,
        detail: `Reservation refused for ${payout.destination} (${r.detail}); rolled back ${rolledBack.length} reservation(s) from this call.` };
    }
    made.push({ reservationId: r.reservationId, destination: payout.destination, asset: payout.asset,
      amount: payout.amount, memo: payout.memo, confirmedBy: r.confirmedBy ?? null });
  }
  return { reserved: true, reservationIds: made.map(m => m.reservationId), reservations: made,
    detail: `Reserved ${made.length} payout(s). Verify with these reservationIds, sign, then markSettled(reservationId, hash) per payout.` };
}
