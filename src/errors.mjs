// Typed errors for SettleBack's innovation engines (confidence, lineage,
// independent verifier). Every failure a caller may need to branch on carries
// a stable machine-readable `code`; messages are for humans and may change,
// codes must not. Errors serialize to plain JSON so they can be logged,
// stored in a lineage entry, or returned over an API without leaking stacks.

export class SettleBackError extends Error {
  constructor(message, { code = 'SETTLEBACK_ERROR', details = null, cause = undefined } = {}) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = new.target.name;
    this.code = code;
    // Frozen copy: an error describing evidence must not be quietly edited
    // after the fact by whoever caught it.
    this.details = details === null ? null : Object.freeze({ ...details });
  }
  toJSON() {
    return { name: this.name, code: this.code, message: this.message, details: this.details };
  }
}

// Caller supplied a malformed intent/input (programmer error), as opposed to
// missing *evidence*, which the engines report as UNKNOWN and fail closed on
// instead of throwing.
export class InvalidInputError extends SettleBackError {
  constructor(message, details = null) {
    super(message, { code: 'INVALID_INPUT', details });
  }
}

// The unsigned XDR could not be decoded as a Stellar transaction envelope.
// This is always a hard failure: an undecodable envelope can never be
// verified, reviewed, or signed.
export class MalformedXdrError extends SettleBackError {
  constructor(message, { reason = null, ...details } = {}) {
    super(message, { code: 'MALFORMED_XDR', details: { reason, ...details } });
    this.reason = reason;
  }
}

// A lineage chain is internally inconsistent: broken hash link, tampered
// entry, missing reference, or a success claim with no ledger evidence.
export class LineageIntegrityError extends SettleBackError {
  constructor(message, { reason = null, ...details } = {}) {
    super(message, { code: 'LINEAGE_INTEGRITY', details: { reason, ...details } });
    this.reason = reason;
  }
}

// Evidence required for a verdict is absent. Engines normally surface this
// as a NEEDS_REVALIDATION / UNKNOWN verdict rather than throwing; this type
// exists for callers that prefer exception flow at their own boundary.
export class MissingEvidenceError extends SettleBackError {
  constructor(message, { missing = [], ...details } = {}) {
    super(message, { code: 'MISSING_EVIDENCE', details: { missing: [...missing], ...details } });
    this.missing = Object.freeze([...missing]);
  }
}

// Evidence exists but is too old to trust for a signing decision.
export class StaleEvidenceError extends SettleBackError {
  constructor(message, { stale = [], ...details } = {}) {
    super(message, { code: 'STALE_EVIDENCE', details: { stale: [...stale], ...details } });
    this.stale = Object.freeze([...stale]);
  }
}

// Evidence is present but its truth is UNKNOWN (e.g. original transaction
// neither found nor provably expired). UNKNOWN always fails closed.
export class UnknownEvidenceError extends SettleBackError {
  constructor(message, { unknown = [], ...details } = {}) {
    super(message, { code: 'UNKNOWN_EVIDENCE', details: { unknown: [...unknown], ...details } });
    this.unknown = Object.freeze([...unknown]);
  }
}

export const ERROR_CODES = Object.freeze([
  'SETTLEBACK_ERROR', 'INVALID_INPUT', 'MALFORMED_XDR', 'LINEAGE_INTEGRITY',
  'MISSING_EVIDENCE', 'STALE_EVIDENCE', 'UNKNOWN_EVIDENCE',
]);

export const isSettleBackError = (e) => e instanceof SettleBackError;
