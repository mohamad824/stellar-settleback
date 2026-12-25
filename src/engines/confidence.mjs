// Recovery Confidence Engine — a deterministic evidence gate, NOT a
// probability. It never emits a score, percentage, or "confidence level":
// a recovery is either supported by fresh, consistent evidence for every
// required check, or it is not, and the verdict says exactly which evidence
// is missing, stale, unknown, conflicting, or blocking.
//
// Verdicts (precedence top-down; the worst applicable verdict wins):
//   BLOCKED                      known-unsafe: original already settled,
//                                duplicate found, reservation held by
//                                someone else, intent mismatch, malformed
//                                XDR, insufficient balance, ... Signing
//                                would risk double-pay or certain failure.
//   HUMAN_INVESTIGATION_REQUIRED evidence conflicts or is UNKNOWN in a way
//                                re-fetching cannot resolve (e.g. original
//                                transaction neither found nor expired, two
//                                sources disagree). UNKNOWN fails closed:
//                                it is never treated as "probably fine".
//   NEEDS_REVALIDATION           required evidence is missing or stale but
//                                re-fetchable (account state, sequence,
//                                balance, ledger state, reservation).
//   SAFE_TO_REVIEW               every required item is present, fresh and
//                                consistent. This means a human may REVIEW
//                                the recovery — it is not a proof of safety
//                                and never authorizes signing by itself.
//
// Input: an array of evidence items, or an object map keyed by evidence id.
// Item: { id|kind|type, status, observedAt|fetchedAt|asOf, source, detail,
//         required? }. Recognised statuses (case-insensitive):
//   verified|present|ok|fresh|pass|passed|confirmed  -> satisfied
//   missing|absent|not_fetched|unavailable           -> missing
//   stale|expired                                    -> stale
//   unknown|uncertain|held|pending                   -> unknown
//   conflicting|inconsistent|ambiguous|mismatch*     -> conflicting
//   blocked|failed|unsafe|settled|duplicate          -> blocked
//   (* intent_mismatch / amount_mismatch etc. are blocked, see below)
// Any unrecognised status is UNKNOWN — fail closed, never satisfied.
// Freshness is also derived from observedAt: older than maxAgeMs (default
// 5 min, per-kind override via options.maxAgeMsByKind) counts as stale even
// if the caller labelled it fresh; a timestamp implausibly in the future
// counts as conflicting. A satisfied item with NO timestamp has unknown
// freshness and counts as stale (revalidate), never as fresh — unless the
// caller explicitly sets options.requireTimestamps=false.
import { InvalidInputError } from '../errors.mjs';

export const CONFIDENCE_VERDICTS = Object.freeze([
  'SAFE_TO_REVIEW', 'NEEDS_REVALIDATION', 'HUMAN_INVESTIGATION_REQUIRED', 'BLOCKED',
]);

// Evidence a recovery decision needs by default. Callers may narrow/widen
// via options.requiredEvidence, but an empty required set is refused: a
// gate that requires nothing would call everything safe.
export const DEFAULT_REQUIRED_EVIDENCE = Object.freeze([
  'original_transaction_status',
  'ledger_state',
  'sender_account_state',
  'destination_state',
  'duplicate_check',
  'reservation',
  'sequence',
  'balance',
  'intent',
  'unsigned_xdr',
]);

// Aliases so callers can use the names their own modules already produce.
const ALIASES = {
  original_status: 'original_transaction_status',
  original: 'original_transaction_status',
  original_tx_status: 'original_transaction_status',
  ledger: 'ledger_state',
  account_state: 'sender_account_state',
  sender_state: 'sender_account_state',
  destination: 'destination_state',
  duplicate: 'duplicate_check',
  duplicates: 'duplicate_check',
  reservations: 'reservation',
  balances: 'balance',
  xdr: 'unsigned_xdr',
  recovery_xdr: 'unsigned_xdr',
};
export const canonicalEvidenceId = (id) => {
  const k = String(id ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  return ALIASES[k] ?? k;
};

const SATISFIED = new Set(['verified', 'present', 'ok', 'fresh', 'pass', 'passed', 'confirmed', 'clear', 'available']);
const MISSING = new Set(['missing', 'absent', 'not_fetched', 'unavailable', 'none', 'not_found_evidence']);
const STALE = new Set(['stale', 'expired']);
const UNKNOWN = new Set(['unknown', 'uncertain', 'held', 'pending', 'uncertain_held', 'inconclusive']);
const CONFLICTING = new Set(['conflicting', 'inconsistent', 'ambiguous', 'conflict', 'disagreement']);
const BLOCKED = new Set(['blocked', 'failed', 'unsafe', 'settled', 'already_settled', 'duplicate', 'duplicate_found',
  'reservation_conflict', 'insufficient_balance', 'malformed_xdr', 'signed_xdr', 'intent_mismatch',
  'amount_mismatch', 'destination_mismatch', 'asset_mismatch', 'sender_mismatch', 'sequence_mismatch']);

// Evidence whose absence/staleness cannot be cured by re-fetching: the
// operator's own intent and the original transaction's fate need a human
// when they are unknown/conflicting, and a missing intent is not something
// a Horizon re-fetch supplies.
const NOT_REFETCHABLE = new Set(['intent']);

function classifyStatus(raw) {
  const s = String(raw ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (!s) return 'unknown';
  if (SATISFIED.has(s)) return 'satisfied';
  if (MISSING.has(s)) return 'missing';
  if (STALE.has(s)) return 'stale';
  if (UNKNOWN.has(s)) return 'unknown';
  if (CONFLICTING.has(s)) return 'conflicting';
  if (BLOCKED.has(s)) return 'blocked';
  if (s.endsWith('_mismatch')) return 'blocked';
  return 'unknown'; // unrecognised vocabulary fails closed
}

function normalizeItems(evidence) {
  if (Array.isArray(evidence)) {
    return evidence.map((item, i) => {
      if (!item || typeof item !== 'object') throw new InvalidInputError(`evidence[${i}] must be an object`);
      const id = canonicalEvidenceId(item.id ?? item.kind ?? item.type);
      if (!id) throw new InvalidInputError(`evidence[${i}] has no id/kind/type`);
      return { ...item, id };
    });
  }
  if (evidence && typeof evidence === 'object') {
    return Object.entries(evidence).map(([key, value]) => {
      const id = canonicalEvidenceId(key);
      if (value === null || value === undefined) return { id, status: 'missing' };
      if (typeof value === 'string') return { id, status: value };
      if (typeof value === 'boolean') return { id, status: value ? 'verified' : 'missing' };
      if (typeof value === 'object') return { ...value, id: canonicalEvidenceId(value.id ?? value.kind ?? value.type ?? key) };
      throw new InvalidInputError(`evidence.${key} has unsupported type ${typeof value}`);
    });
  }
  throw new InvalidInputError('evidence must be an array of items or an object map keyed by evidence id');
}

export function assessRecoveryConfidence(evidence, {
  requiredEvidence = DEFAULT_REQUIRED_EVIDENCE,
  now = new Date(),
  maxAgeMs = 5 * 60 * 1000,
  maxAgeMsByKind = {},
  requireTimestamps = true,
  clockSkewMs = 60 * 1000,
} = {}) {
  const nowMs = now instanceof Date ? now.getTime() : Date.parse(now);
  if (!Number.isFinite(nowMs)) throw new InvalidInputError('now must be a Date or parseable timestamp');
  const required = [...new Set((requiredEvidence ?? []).map(canonicalEvidenceId).filter(Boolean))];
  if (!required.length) throw new InvalidInputError('requiredEvidence must name at least one evidence item; an empty gate proves nothing');
  const requiredSet = new Set(required);

  // Merge duplicates of the same id worst-first: two reports about one item
  // where one says "settled" and the other "clear" is a conflict, not a
  // coin flip. Same-state duplicates keep the freshest timestamp.
  const RANK = { satisfied: 0, missing: 1, stale: 2, unknown: 3, conflicting: 4, blocked: 5 };
  const byId = new Map();
  for (const item of normalizeItems(evidence)) {
    const prev = byId.get(item.id);
    if (!prev) { byId.set(item.id, { items: [item] }); continue; }
    prev.items.push(item);
  }

  const assessed = [];
  const assessOne = (id, items) => {
    const isRequired = requiredSet.has(id) || items.some((i) => i.required === true);
    if (!items.length) {
      return { id, required: isRequired, state: 'missing', status: 'missing', ageMs: null, observedAt: null,
        source: null, detail: `Required evidence "${id}" was not supplied at all.` };
    }
    const states = items.map((i) => classifyStatus(i.status ?? i.state ?? i.verdict));
    let state = states.reduce((worst, s) => (RANK[s] > RANK[worst] ? s : worst), 'satisfied');
    // Satisfied + any non-satisfied report about the same item = conflict,
    // unless the worse report is itself blocking (blocked stays blocked).
    if (states.includes('satisfied') && state !== 'satisfied' && state !== 'blocked' && items.length > 1)
      state = 'conflicting';
    const stamps = items.map((i) => i.observedAt ?? i.fetchedAt ?? i.asOf ?? i.at ?? null)
      .map((t) => (t === null ? null : (t instanceof Date ? t.getTime() : Date.parse(t))));
    const validStamps = stamps.filter((t) => Number.isFinite(t));
    const observedMs = validStamps.length ? Math.max(...validStamps) : null;
    const ageMs = observedMs === null ? null : nowMs - observedMs;
    const limit = maxAgeMsByKind[id] ?? maxAgeMs;
    let detail = items.map((i) => i.detail).filter(Boolean).join(' ') || null;
    if (state === 'satisfied') {
      if (observedMs === null && requireTimestamps) {
        state = 'stale';
        detail = (detail ? detail + ' ' : '') + `No observation timestamp: freshness of "${id}" is unknown, so it must be revalidated.`;
      } else if (ageMs !== null && ageMs < -clockSkewMs) {
        state = 'conflicting';
        detail = (detail ? detail + ' ' : '') + `Observation timestamp for "${id}" is ${Math.round(-ageMs / 1000)}s in the future; clock or source cannot be trusted.`;
      } else if (ageMs !== null && limit !== null && ageMs > limit) {
        state = 'stale';
        detail = (detail ? detail + ' ' : '') + `"${id}" is ${Math.round(ageMs / 1000)}s old (limit ${Math.round(limit / 1000)}s).`;
      }
    }
    return {
      id, required: isRequired, state,
      status: items.map((i) => i.status ?? i.state ?? i.verdict ?? null).filter(Boolean).join('|') || null,
      ageMs, observedAt: observedMs === null ? null : new Date(observedMs).toISOString(),
      source: items.map((i) => i.source).filter(Boolean)[0] ?? null,
      detail: detail ?? defaultDetail(id, state),
    };
  };
  function defaultDetail(id, state) {
    return {
      satisfied: `"${id}" present and fresh.`,
      missing: `"${id}" is missing.`,
      stale: `"${id}" is stale.`,
      unknown: `"${id}" is UNKNOWN; unknown evidence fails closed.`,
      conflicting: `Reports about "${id}" conflict.`,
      blocked: `"${id}" reports a known-unsafe condition.`,
    }[state];
  }

  for (const id of required) assessed.push(assessOne(id, byId.get(id)?.items ?? []));
  for (const [id, group] of byId) if (!requiredSet.has(id)) assessed.push(assessOne(id, group.items));

  const relevant = assessed.filter((a) => a.required);
  const pick = (state) => relevant.filter((a) => a.state === state).map((a) => a.id);
  const blockers = pick('blocked');
  const conflicting = pick('conflicting');
  const unknown = pick('unknown');
  const missing = pick('missing');
  const stale = pick('stale');
  // A blocked/conflicting/unknown OPTIONAL item still matters: evidence the
  // caller bothered to supply that says "duplicate" must not be ignored
  // merely because it was not on the required list.
  const optionalBlockers = assessed.filter((a) => !a.required && a.state === 'blocked').map((a) => a.id);
  const optionalConflicts = assessed.filter((a) => !a.required && (a.state === 'conflicting' || a.state === 'unknown')).map((a) => a.id);

  let verdict;
  if (blockers.length || optionalBlockers.length) verdict = 'BLOCKED';
  else if (conflicting.length || unknown.length || optionalConflicts.length ||
           missing.some((id) => NOT_REFETCHABLE.has(id))) verdict = 'HUMAN_INVESTIGATION_REQUIRED';
  else if (missing.length || stale.length) verdict = 'NEEDS_REVALIDATION';
  else verdict = 'SAFE_TO_REVIEW';

  const reasons = assessed
    .filter((a) => a.state !== 'satisfied' && (a.required || a.state === 'blocked' || a.state === 'conflicting' || a.state === 'unknown'))
    .map((a) => ({ id: a.id, state: a.state, detail: a.detail }));
  const nextActions = {
    BLOCKED: ['Do not sign. Resolve the blocking condition first; if the original settled or a duplicate exists, abandon this recovery.'],
    HUMAN_INVESTIGATION_REQUIRED: ['A human must investigate the unknown/conflicting evidence. Do not retry or sign on a guess.'],
    NEEDS_REVALIDATION: [`Re-fetch the missing/stale evidence (${[...missing, ...stale].join(', ')}) and reassess before review.`],
    SAFE_TO_REVIEW: ['Evidence is complete and fresh enough for human review. Review still decides; this verdict alone never authorizes signing.'],
  }[verdict];

  return {
    verdict,
    safeToReview: verdict === 'SAFE_TO_REVIEW',
    // Deterministic gate, explicitly not a probability or score.
    method: 'deterministic_evidence_gate',
    probabilistic: false,
    disclaimer: 'SAFE_TO_REVIEW means required evidence is present, fresh and consistent enough for human review. It is not a probability of success and not proof the recovery is safe to sign.',
    assessedAt: new Date(nowMs).toISOString(),
    requiredEvidence: required,
    evidence: assessed,
    satisfied: pick('satisfied'),
    missing, stale, unknown, conflicting,
    blockers: [...blockers, ...optionalBlockers],
    reasons,
    nextActions,
  };
}

// Convenience alias matching the engine's name in product language.
export const recoveryConfidence = assessRecoveryConfidence;
