// Transaction Recovery Lineage — an append-only, hash-chained, machine-
// readable record of one recovery: original transaction -> diagnosis ->
// plan -> reservation -> verification -> human approval -> submission ->
// ledger outcome. Design rules:
//   * Stable IDs: lineageId and every eventId are content hashes. The same
//     inputs always produce the same IDs (no wall clock, no randomness in
//     any hash), so two operators building the same lineage agree on IDs.
//   * Hash chain: each entry commits to the previous entry's hash and to
//     its own canonical payload. Editing, reordering, inserting or deleting
//     an entry breaks verification at that point.
//   * Immutable refs: lineages and entries are deep-frozen; append returns
//     a NEW lineage and never mutates the old one. References (original tx
//     hash, intent, plan, reservation, recovery tx) are carried explicitly
//     and cross-checked for consistency across entries.
//   * No success without ledger evidence: an entry claiming settlement is
//     refused at append time, and detected at verify time, unless it carries
//     ledger evidence { txHash, ledger, successful:true }. A planner's or
//     operator's say-so is never settlement.
//   * Machine readable: plain JSON throughout; verifyLineage returns coded
//     errors, never prose-only failures.
import { createHash } from 'node:crypto';
import { InvalidInputError, LineageIntegrityError } from '../errors.mjs';

const sha = (s) => createHash('sha256').update(s).digest('hex');
const GENESIS = '0'.repeat(64);
const TX_HASH_RE = /^[0-9a-f]{64}$/i;

export const LINEAGE_SCHEMA = 'settleback.lineage/v1';
export const LINEAGE_EVENT_TYPES = Object.freeze([
  'ORIGINAL_OBSERVED', 'DIAGNOSIS', 'PLAN_CREATED', 'RESERVATION',
  'VERIFICATION', 'HUMAN_APPROVAL', 'SUBMISSION', 'LEDGER_OUTCOME', 'NOTE',
]);
// Stages a complete recovery lineage is expected to contain, in order.
export const DEFAULT_EXPECTED_STAGES = Object.freeze([
  'ORIGINAL_OBSERVED', 'DIAGNOSIS', 'PLAN_CREATED', 'RESERVATION',
  'VERIFICATION', 'HUMAN_APPROVAL', 'LEDGER_OUTCOME',
]);

// Canonical JSON: object keys sorted recursively, undefined dropped, so the
// hash commits to content, not to key insertion order. BigInt is rejected:
// amounts belong in lineage payloads as decimal strings, exactly as Horizon
// reports them, never as lossy numbers.
export function canonicalJson(value) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new InvalidInputError('lineage payload numbers must be finite');
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
  }
  throw new InvalidInputError(`lineage payload contains unsupported type ${typeof value}; use JSON values with amounts as strings`);
}

const deepFreeze = (v) => {
  if (v && typeof v === 'object' && !Object.isFrozen(v)) {
    for (const child of Object.values(v)) deepFreeze(child);
    Object.freeze(v);
  }
  return v;
};
const clone = (v) => (v === undefined ? undefined : JSON.parse(canonicalJson(v)));

function normalizeRefs(refs = {}) {
  const out = {};
  for (const k of ['originalTxHash', 'intentId', 'planId', 'reservationId', 'recoveryTxHash']) {
    if (refs[k] !== undefined && refs[k] !== null) out[k] = String(refs[k]);
  }
  for (const k of ['originalTxHash', 'recoveryTxHash']) {
    if (out[k] !== undefined && !TX_HASH_RE.test(out[k]))
      throw new InvalidInputError(`refs.${k} must be a 64-hex transaction hash`, { [k]: out[k] });
    if (out[k] !== undefined) out[k] = out[k].toLowerCase();
  }
  return out;
}

// Ledger evidence is the ONLY thing that can support a success claim:
// a transaction hash, the ledger it landed in, and successful=true as
// reported by the ledger (Horizon record), not by the planner.
export function isLedgerEvidence(e) {
  return !!e && typeof e === 'object' &&
    typeof e.txHash === 'string' && TX_HASH_RE.test(e.txHash) &&
    Number.isInteger(e.ledger) && e.ledger > 0 &&
    e.successful === true;
}
const claimsSuccess = (entry) =>
  entry?.type === 'LEDGER_OUTCOME' && (entry?.data?.outcome === 'settled' || entry?.data?.successful === true) ||
  entry?.data?.status === 'settled' || entry?.data?.settled === true;

function entryHash(lineageId, entry) {
  return sha(canonicalJson({
    lineageId, index: entry.index, type: entry.type, at: entry.at ?? null,
    refs: entry.refs ?? {}, data: entry.data ?? {}, prevHash: entry.prevHash,
  }));
}

export function createLineage({ originalTxHash = null, intentId = null, intent = null, refs = {}, at = null } = {}) {
  const rootRefs = normalizeRefs({ ...refs, originalTxHash: originalTxHash ?? refs.originalTxHash, intentId: intentId ?? refs.intentId });
  if (!rootRefs.originalTxHash && !rootRefs.intentId && !intent)
    throw new InvalidInputError('a lineage needs at least an originalTxHash, an intentId, or an intent to anchor its stable ID');
  const seed = canonicalJson({ schema: LINEAGE_SCHEMA, refs: rootRefs, intent: intent ?? null });
  const lineageId = `sb_lineage_${sha(seed)}`;
  return deepFreeze({
    schema: LINEAGE_SCHEMA,
    lineageId,
    refs: rootRefs,
    intent: intent ? clone(intent) : null,
    createdAt: at ?? null,
    entries: [],
    headHash: GENESIS,
  });
}

function assertLineageShape(lineage) {
  if (!lineage || typeof lineage !== 'object' || lineage.schema !== LINEAGE_SCHEMA ||
      typeof lineage.lineageId !== 'string' || !Array.isArray(lineage.entries))
    throw new InvalidInputError(`lineage must be a ${LINEAGE_SCHEMA} object from createLineage/parseLineage`);
}

// Append one event, returning a NEW frozen lineage. Refuses (typed error):
// unknown event type, refs inconsistent with the lineage root, a duplicate
// eventId, and any success claim without ledger evidence.
export function appendLineageEvent(lineage, { type, at = null, refs = {}, data = {} } = {}) {
  assertLineageShape(lineage);
  if (!LINEAGE_EVENT_TYPES.includes(type))
    throw new InvalidInputError(`unknown lineage event type "${type}"`, { allowed: [...LINEAGE_EVENT_TYPES] });
  if (at !== null && Number.isNaN(Date.parse(at)))
    throw new InvalidInputError('event at must be a parseable timestamp or null', { at });
  const eventRefs = normalizeRefs(refs);
  for (const k of ['originalTxHash', 'intentId']) {
    if (eventRefs[k] && lineage.refs?.[k] && eventRefs[k] !== lineage.refs[k])
      throw new LineageIntegrityError(
        `event refs.${k} (${eventRefs[k]}) contradicts lineage root (${lineage.refs[k]}); a lineage follows ONE original transaction and ONE intent`,
        { reason: 'ref_mismatch', field: k });
  }
  const cleanData = clone(data ?? {});
  const draft = { type, at: at ?? null, refs: eventRefs, data: cleanData };
  if (claimsSuccess(draft) && !isLedgerEvidence(cleanData.ledgerEvidence))
    throw new LineageIntegrityError(
      'success/settled claim refused: no ledger evidence {txHash, ledger, successful:true}. Planner or operator assertion is not settlement.',
      { reason: 'success_without_ledger_evidence' });
  if (cleanData.ledgerEvidence !== undefined && cleanData.ledgerEvidence !== null &&
      cleanData.ledgerEvidence.successful === true && !isLedgerEvidence(cleanData.ledgerEvidence))
    throw new LineageIntegrityError(
      'ledgerEvidence claims successful=true but is incomplete (needs 64-hex txHash and positive integer ledger)',
      { reason: 'incomplete_ledger_evidence' });

  const index = lineage.entries.length;
  const prevHash = index === 0 ? GENESIS : lineage.entries[index - 1].hash;
  const entry = { index, type, at: at ?? null, refs: eventRefs, data: cleanData, prevHash };
  entry.hash = entryHash(lineage.lineageId, entry);
  entry.eventId = `sb_event_${sha(canonicalJson({ lineageId: lineage.lineageId, index, hash: entry.hash }))}`;
  if (lineage.entries.some((e) => e.eventId === entry.eventId))
    throw new LineageIntegrityError('duplicate eventId; identical event already recorded at this position', { reason: 'duplicate_event' });

  return deepFreeze({
    ...clone({ schema: lineage.schema, lineageId: lineage.lineageId, refs: lineage.refs, intent: lineage.intent, createdAt: lineage.createdAt }),
    entries: [...lineage.entries.map((e) => clone(e)), entry],
    headHash: entry.hash,
  });
}

// Record a ledger outcome the honest way: settlement requires the evidence
// object; a failed outcome requires the failed record's hash+ledger too
// (successful=false is still a ledger fact, not an opinion).
export function recordLedgerOutcome(lineage, { ledgerEvidence, at = null, refs = {} } = {}) {
  const e = ledgerEvidence;
  if (!e || typeof e.txHash !== 'string' || !TX_HASH_RE.test(e.txHash) ||
      !Number.isInteger(e.ledger) || e.ledger <= 0 || typeof e.successful !== 'boolean')
    throw new LineageIntegrityError(
      'ledger outcome requires evidence {txHash: 64-hex, ledger: positive int, successful: boolean} from the ledger record',
      { reason: 'incomplete_ledger_evidence' });
  return appendLineageEvent(lineage, {
    type: 'LEDGER_OUTCOME', at,
    refs: { ...refs, recoveryTxHash: e.txHash.toLowerCase() },
    data: { outcome: e.successful ? 'settled' : 'failed_on_chain', successful: e.successful,
      ledgerEvidence: { txHash: e.txHash.toLowerCase(), ledger: e.ledger, successful: e.successful,
        ...(e.source ? { source: String(e.source) } : {}) } },
  });
}

// Verify a lineage (possibly imported/hand-edited JSON). Never throws for a
// merely-invalid chain: returns coded errors so callers can report every
// problem at once. Status is SETTLED only for a fully valid chain whose
// ledger outcome carries ledger evidence; anything else is not success.
export function verifyLineage(lineage, { expectedStages = DEFAULT_EXPECTED_STAGES } = {}) {
  const errors = [];
  const err = (code, detail, index = null) => errors.push({ code, index, detail });
  if (!lineage || typeof lineage !== 'object') {
    return { valid: false, ok: false, status: 'INVALID', settled: false,
      errors: [{ code: 'not_an_object', index: null, detail: 'lineage is not an object' }], missing: [...expectedStages], inconsistent: [] };
  }
  if (lineage.schema !== LINEAGE_SCHEMA) err('schema_mismatch', `schema must be ${LINEAGE_SCHEMA}, got ${lineage.schema ?? '(none)'}`);
  if (typeof lineage.lineageId !== 'string' || !lineage.lineageId.startsWith('sb_lineage_'))
    err('missing_lineage_id', 'lineageId missing or not an sb_lineage_ stable ID');
  const entries = Array.isArray(lineage.entries) ? lineage.entries : null;
  if (!entries) err('missing_entries', 'entries must be an array');

  const inconsistent = [];
  const seenIds = new Set();
  let prevHash = GENESIS, prevAt = null, settledEntry = null, failedEntry = null;
  for (const [i, entry] of (entries ?? []).entries()) {
    if (!entry || typeof entry !== 'object') { err('entry_not_object', `entry ${i} is not an object`, i); continue; }
    if (entry.index !== i) { err('index_gap', `entry at position ${i} claims index ${entry.index}; entries are missing, duplicated, or reordered`, i); inconsistent.push(i); }
    if (!LINEAGE_EVENT_TYPES.includes(entry.type)) err('unknown_event_type', `entry ${i} has unknown type "${entry.type}"`, i);
    if (entry.prevHash !== prevHash) { err('prev_hash_mismatch', `entry ${i} prevHash does not match the previous entry hash; chain is broken or an entry was removed/inserted`, i); inconsistent.push(i); }
    let recomputed = null;
    try { recomputed = entryHash(lineage.lineageId, entry); } catch (e) { err('unhashable_entry', `entry ${i} cannot be canonically hashed: ${e.message}`, i); }
    if (recomputed !== null && entry.hash !== recomputed) {
      err('hash_mismatch', `entry ${i} content does not match its hash; entry was edited after recording`, i); inconsistent.push(i);
    }
    const expectedId = recomputed === null ? null
      : `sb_event_${sha(canonicalJson({ lineageId: lineage.lineageId, index: entry.index, hash: recomputed }))}`;
    if (!entry.eventId) err('missing_event_id', `entry ${i} has no stable eventId`, i);
    else if (expectedId && entry.eventId !== expectedId) { err('event_id_mismatch', `entry ${i} eventId does not derive from its content`, i); inconsistent.push(i); }
    if (entry.eventId && seenIds.has(entry.eventId)) err('duplicate_event_id', `entry ${i} duplicates an earlier eventId`, i);
    if (entry.eventId) seenIds.add(entry.eventId);
    for (const k of ['originalTxHash', 'intentId']) {
      const v = entry.refs?.[k];
      if (v && lineage.refs?.[k] && String(v).toLowerCase() !== String(lineage.refs[k]).toLowerCase()) {
        err('ref_mismatch', `entry ${i} refs.${k} contradicts the lineage root`, i); inconsistent.push(i);
      }
    }
    // A reference to a parent event that is not in the chain is a missing
    // link, reported as such rather than silently accepted.
    const parentId = entry.data?.parentEventId ?? entry.refs?.parentEventId;
    if (parentId && ![...(entries ?? [])].some((e) => e?.eventId === parentId))
      err('missing_reference', `entry ${i} references parentEventId ${parentId} which is not in this lineage`, i);
    if (entry.at != null) {
      const t = Date.parse(entry.at);
      if (Number.isNaN(t)) err('invalid_timestamp', `entry ${i} at is not a parseable timestamp`, i);
      else if (prevAt !== null && t < prevAt) err('timestamp_regression', `entry ${i} is timestamped before its predecessor`, i);
      else prevAt = t;
    }
    if (claimsSuccess(entry)) {
      if (!isLedgerEvidence(entry.data?.ledgerEvidence)) {
        err('success_without_ledger_evidence', `entry ${i} claims settled/success without ledger evidence {txHash, ledger, successful:true}`, i);
        inconsistent.push(i);
      } else settledEntry = entry;
    }
    if (entry.type === 'LEDGER_OUTCOME' && entry.data?.outcome === 'failed_on_chain') failedEntry = entry;
    if (typeof entry.hash === 'string') prevHash = entry.hash;
  }
  const head = entries?.length ? entries[entries.length - 1]?.hash : GENESIS;
  if (lineage.headHash !== undefined && lineage.headHash !== head)
    err('head_hash_mismatch', 'headHash does not match the last entry; entries were truncated or appended outside the chain');

  const presentTypes = new Set((entries ?? []).map((e) => e?.type));
  const missing = (expectedStages ?? []).filter((s) => !presentTypes.has(s));
  const valid = errors.length === 0;
  // Settlement is a conclusion of a VALID chain + ledger evidence only.
  const settled = valid && !!settledEntry;
  const status = !valid ? 'INVALID'
    : settled ? 'SETTLED'
    : failedEntry ? 'FAILED_ON_CHAIN'
    : missing.length ? 'IN_PROGRESS' : 'COMPLETE_WITHOUT_SETTLEMENT';
  return {
    valid, ok: valid, status, settled,
    lineageId: lineage.lineageId ?? null,
    entries: entries?.length ?? 0,
    headHash: head ?? null,
    missing, inconsistent: [...new Set(inconsistent)], errors,
    detail: settled
      ? `Settled per ledger evidence in entry ${settledEntry.index} (tx ${settledEntry.data.ledgerEvidence.txHash}, ledger ${settledEntry.data.ledgerEvidence.ledger}).`
      : valid ? 'Chain is intact but carries no ledger-evidenced settlement; not a success.'
      : `Chain invalid: ${errors.length} problem(s) — ${[...new Set(errors.map((e) => e.code))].join(', ')}.`,
  };
}

export const serializeLineage = (lineage) => { assertLineageShape(lineage); return canonicalJson(lineage); };

// Parse + verify imported lineage JSON. Throws LineageIntegrityError on an
// invalid chain unless { verify:false } (for forensic inspection only).
export function parseLineage(json, { verify = true, expectedStages = DEFAULT_EXPECTED_STAGES } = {}) {
  let obj;
  try { obj = typeof json === 'string' ? JSON.parse(json) : clone(json); }
  catch (e) { throw new LineageIntegrityError(`lineage JSON does not parse: ${e.message}`, { reason: 'unparseable' }); }
  if (verify) {
    const v = verifyLineage(obj, { expectedStages: [] });
    // Missing future stages are normal for an in-progress lineage; only
    // integrity errors refuse the import.
    if (!v.valid) throw new LineageIntegrityError(`imported lineage fails verification: ${v.detail}`,
      { reason: 'invalid_chain', errors: v.errors });
  }
  return deepFreeze(obj);
}

export const lineageStatus = (lineage, opts) => verifyLineage(lineage, opts).status;
