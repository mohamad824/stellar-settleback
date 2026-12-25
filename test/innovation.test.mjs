// Innovation engines: Recovery Confidence, Transaction Recovery Lineage,
// Independent Recovery Verification. Deterministic throughout — fixed clock,
// seed-derived keypairs, seeded PRNG for the property/fuzz cases.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as S from '@stellar/stellar-sdk';
import { assessRecoveryConfidence, DEFAULT_REQUIRED_EVIDENCE } from '../src/engines/confidence.mjs';
import {
  createLineage, appendLineageEvent, recordLedgerOutcome, verifyLineage,
  serializeLineage, parseLineage, canonicalJson,
} from '../src/engines/lineage.mjs';
import { verifyRecovery, decodeUnsignedXdr, amountToStroops } from '../src/engines/verifier.mjs';
import { DuplicateGuard } from '../src/engines/guard.mjs';
import {
  SettleBackError, InvalidInputError, MalformedXdrError, LineageIntegrityError, ERROR_CODES,
} from '../src/errors.mjs';

const NOW = new Date('2026-12-25T12:00:00Z');
const kp = (n) => S.Keypair.fromRawEd25519Seed(Buffer.alloc(32, n));
const SENDER = kp(1).publicKey(), DEST = kp(2).publicKey(), ATTACKER = kp(3).publicKey(), ISSUER = kp(4).publicKey();
const USDC = `USDC:${ISSUER}`;
const HASH = 'a'.repeat(64), HASH2 = 'b'.repeat(64);

// Build an unsigned envelope the way the planner does: Account sequence is
// the CURRENT sequence; the built tx sequence is current+1.
function buildTx({ source = SENDER, sequence = '1000', ops, memo = 'INV-1', fee = null, maxTime = null }) {
  let b = new S.TransactionBuilder(new S.Account(source, sequence),
    { fee: fee ?? String(100 * ops.length), networkPassphrase: S.Networks.PUBLIC });
  for (const op of ops) b = b.addOperation(op);
  if (memo) b = b.addMemo(S.Memo.text(memo));
  b = b.setTimebounds(0, maxTime ?? Math.floor(NOW.getTime() / 1000) + 3600);
  return b.build().toEnvelope().toXDR('base64');
}
const payOp = (destination = DEST, amount = '10', asset = S.Asset.native()) =>
  S.Operation.payment({ destination, asset, amount });

const intent = { sender: SENDER, memo: 'INV-1', payments: [
  { destination: DEST, asset: 'XLM', amount: '10', memo: 'INV-1', idempotencyKey: 'k-1' }] };
const freshStates = () => ({
  asOf: NOW.toISOString(),
  accounts: {
    [SENDER]: { exists: true, xlm: '100', balances: {}, trustlines: {}, subentryCount: 0, sequence: '1000' },
    [DEST]: { exists: true, xlm: '5', balances: {}, trustlines: {}, subentryCount: 0, sequence: '2000' },
  },
});
const reservationFor = (p, extra = {}) => ({ reservationId: 'r-1', status: 'reserved',
  expiresAt: '2026-12-26T12:00:00Z', payout: { sender: SENDER, memo: 'INV-1', ...p }, ...extra });
const happyInput = (over = {}) => ({
  intent, original: { status: 'failed_on_chain', successful: false, ledger: 123, source: SENDER },
  xdr: buildTx({ ops: [payOp()] }), ledgerState: freshStates(),
  reservations: [reservationFor(intent.payments[0])], onchainSettled: [], now: NOW, ...over,
});
const check = (r, id) => r.checks.find((c) => c.id === id);

// ---------------------------------------------------------------- errors
test('errors: typed, coded, machine-readable', () => {
  const e = new MalformedXdrError('bad envelope', { reason: 'decode_failed' });
  assert.ok(e instanceof SettleBackError); assert.ok(e instanceof Error);
  assert.equal(e.code, 'MALFORMED_XDR'); assert.equal(e.name, 'MalformedXdrError');
  assert.deepEqual(e.toJSON(), { name: 'MalformedXdrError', code: 'MALFORMED_XDR',
    message: 'bad envelope', details: { reason: 'decode_failed' } });
  assert.ok(ERROR_CODES.includes('LINEAGE_INTEGRITY'));
  assert.throws(() => { e.details.reason = 'x'; }, TypeError); // frozen details
});

// ------------------------------------------------------------- confidence
const allFresh = () => DEFAULT_REQUIRED_EVIDENCE.map((id) => ({ id, status: 'verified', observedAt: NOW.toISOString(), source: 'test' }));

test('confidence: complete fresh evidence -> SAFE_TO_REVIEW, never a probability', () => {
  const r = assessRecoveryConfidence(allFresh(), { now: NOW });
  assert.equal(r.verdict, 'SAFE_TO_REVIEW'); assert.equal(r.safeToReview, true);
  assert.equal(r.probabilistic, false);
  assert.ok(!('probability' in r) && !('score' in r) && !('confidence' in r));
  assert.deepEqual(r.missing, []); assert.deepEqual(r.blockers, []);
});
test('confidence: missing evidence -> NEEDS_REVALIDATION naming the gap', () => {
  const r = assessRecoveryConfidence(allFresh().filter((e) => e.id !== 'balance'), { now: NOW });
  assert.equal(r.verdict, 'NEEDS_REVALIDATION'); assert.deepEqual(r.missing, ['balance']);
  assert.match(r.nextActions[0], /balance/);
});
test('confidence: stale by timestamp even when labelled fresh; no timestamp is stale', () => {
  const old = allFresh().map((e) => e.id === 'sequence'
    ? { ...e, observedAt: new Date(NOW - 10 * 60 * 1000).toISOString() } : e);
  const r = assessRecoveryConfidence(old, { now: NOW });
  assert.equal(r.verdict, 'NEEDS_REVALIDATION'); assert.deepEqual(r.stale, ['sequence']);
  const noTs = allFresh().map(({ observedAt, ...e }) => e);
  assert.equal(assessRecoveryConfidence(noTs, { now: NOW }).verdict, 'NEEDS_REVALIDATION');
  assert.equal(assessRecoveryConfidence(noTs, { now: NOW, requireTimestamps: false }).verdict, 'SAFE_TO_REVIEW');
});
test('confidence: UNKNOWN fails closed to human investigation', () => {
  const r = assessRecoveryConfidence(
    allFresh().map((e) => e.id === 'original_transaction_status' ? { ...e, status: 'uncertain_held' } : e), { now: NOW });
  assert.equal(r.verdict, 'HUMAN_INVESTIGATION_REQUIRED'); assert.equal(r.safeToReview, false);
  assert.deepEqual(r.unknown, ['original_transaction_status']);
  // Unrecognised vocabulary is UNKNOWN too, never satisfied.
  const weird = assessRecoveryConfidence(
    allFresh().map((e) => e.id === 'duplicate_check' ? { ...e, status: 'probably_fine' } : e), { now: NOW });
  assert.equal(weird.verdict, 'HUMAN_INVESTIGATION_REQUIRED');
});
test('confidence: conflicting reports and future timestamps need a human', () => {
  const conflict = assessRecoveryConfidence([...allFresh(),
    { id: 'duplicate_check', status: 'missing', observedAt: NOW.toISOString() }], { now: NOW });
  assert.equal(conflict.verdict, 'HUMAN_INVESTIGATION_REQUIRED');
  assert.deepEqual(conflict.conflicting, ['duplicate_check']);
  const future = assessRecoveryConfidence(allFresh().map((e) => e.id === 'ledger_state'
    ? { ...e, observedAt: new Date(NOW.getTime() + 3600e3).toISOString() } : e), { now: NOW });
  assert.equal(future.verdict, 'HUMAN_INVESTIGATION_REQUIRED');
});
test('confidence: known-unsafe is BLOCKED and outranks missing/stale', () => {
  const r = assessRecoveryConfidence(allFresh()
    .filter((e) => e.id !== 'balance')
    .map((e) => e.id === 'original_transaction_status' ? { ...e, status: 'already_settled' } : e), { now: NOW });
  assert.equal(r.verdict, 'BLOCKED'); assert.deepEqual(r.blockers, ['original_transaction_status']);
  // Even an optional item reporting a duplicate blocks.
  const opt = assessRecoveryConfidence([...allFresh(),
    { id: 'extra_scan', status: 'duplicate_found', observedAt: NOW.toISOString() }], { now: NOW });
  assert.equal(opt.verdict, 'BLOCKED');
});
test('confidence: object-map input, aliases, empty gate refused', () => {
  const map = Object.fromEntries(DEFAULT_REQUIRED_EVIDENCE.map((id) => [id, { status: 'verified', observedAt: NOW.toISOString() }]));
  assert.equal(assessRecoveryConfidence(map, { now: NOW }).verdict, 'SAFE_TO_REVIEW');
  assert.throws(() => assessRecoveryConfidence([], { requiredEvidence: [] }), InvalidInputError);
  assert.throws(() => assessRecoveryConfidence(null), InvalidInputError);
});

// --------------------------------------------------------------- lineage
const newLineage = () => createLineage({ originalTxHash: HASH, intentId: 'intent-1',
  intent: { sender: SENDER, payments: [{ destination: DEST, asset: 'XLM', amount: '10' }] } });
const fullLineage = () => {
  let l = newLineage();
  l = appendLineageEvent(l, { type: 'ORIGINAL_OBSERVED', at: '2026-12-25T12:00:00Z', refs: { originalTxHash: HASH }, data: { status: 'failed_on_chain', ledger: 123 } });
  l = appendLineageEvent(l, { type: 'DIAGNOSIS', at: '2026-12-25T12:01:00Z', data: { failureClasses: { op_no_trust: 1 } } });
  l = appendLineageEvent(l, { type: 'PLAN_CREATED', at: '2026-12-25T12:02:00Z', refs: { planId: 'plan-1' }, data: { steps: 2 } });
  l = appendLineageEvent(l, { type: 'RESERVATION', at: '2026-12-25T12:03:00Z', refs: { reservationId: 'r-1' }, data: {} });
  l = appendLineageEvent(l, { type: 'VERIFICATION', at: '2026-12-25T12:04:00Z', data: { verdict: 'VERIFIED_FOR_HUMAN_REVIEW' } });
  l = appendLineageEvent(l, { type: 'HUMAN_APPROVAL', at: '2026-12-25T12:05:00Z', data: { approvedBy: 'operator' } });
  return l;
};

test('lineage: stable IDs — same inputs, same lineage and event IDs', () => {
  assert.equal(newLineage().lineageId, newLineage().lineageId);
  assert.equal(fullLineage().entries.at(-1).eventId, fullLineage().entries.at(-1).eventId);
  assert.notEqual(createLineage({ originalTxHash: HASH2 }).lineageId, newLineage().lineageId);
  assert.equal(canonicalJson({ b: 1, a: { d: 2, c: 3 } }), canonicalJson({ a: { c: 3, d: 2 }, b: 1 }));
});
test('lineage: append is immutable; original lineage never changes', () => {
  const l0 = newLineage();
  const l1 = appendLineageEvent(l0, { type: 'NOTE', data: { text: 'hi' } });
  assert.equal(l0.entries.length, 0); assert.equal(l1.entries.length, 1);
  assert.throws(() => { l1.entries.push({}); }, TypeError);
  assert.throws(() => { l1.entries[0].data.text = 'edited'; }, TypeError);
});
test('lineage: intact in-progress chain reports missing stages, not success', () => {
  const v = verifyLineage(fullLineage());
  assert.equal(v.valid, true); assert.equal(v.settled, false); assert.equal(v.status, 'IN_PROGRESS');
  assert.deepEqual(v.missing, ['LEDGER_OUTCOME']);
});
test('lineage: settlement only with ledger evidence', () => {
  const settled = recordLedgerOutcome(fullLineage(),
    { ledgerEvidence: { txHash: HASH2, ledger: 200, successful: true, source: 'horizon' }, at: '2026-12-25T12:06:00Z' });
  const v = verifyLineage(settled);
  assert.equal(v.valid, true); assert.equal(v.settled, true); assert.equal(v.status, 'SETTLED');
  assert.deepEqual(v.missing, []);
  const failed = recordLedgerOutcome(fullLineage(),
    { ledgerEvidence: { txHash: HASH2, ledger: 200, successful: false } });
  assert.equal(verifyLineage(failed).status, 'FAILED_ON_CHAIN');
  assert.equal(verifyLineage(failed).settled, false);
});
test('lineage: success claim without ledger evidence is refused and detected', () => {
  assert.throws(() => appendLineageEvent(fullLineage(),
    { type: 'LEDGER_OUTCOME', data: { outcome: 'settled' } }),
    (e) => e instanceof LineageIntegrityError && e.code === 'LINEAGE_INTEGRITY');
  assert.throws(() => recordLedgerOutcome(fullLineage(), { ledgerEvidence: { successful: true } }),
    LineageIntegrityError);
  // Hand-forged imported chain claiming settlement:
  const forged = JSON.parse(serializeLineage(fullLineage()));
  forged.entries.push({ index: 6, type: 'LEDGER_OUTCOME', at: null, refs: {},
    data: { outcome: 'settled' }, prevHash: forged.headHash, hash: 'f'.repeat(64), eventId: 'sb_event_forged' });
  forged.headHash = 'f'.repeat(64);
  const v = verifyLineage(forged);
  assert.equal(v.valid, false); assert.equal(v.settled, false);
  assert.ok(v.errors.some((e) => e.code === 'success_without_ledger_evidence'));
  assert.throws(() => parseLineage(JSON.stringify(forged)), LineageIntegrityError);
});
test('lineage: tampering, removal, ref mismatch and dangling refs are detected', () => {
  const settled = recordLedgerOutcome(fullLineage(),
    { ledgerEvidence: { txHash: HASH2, ledger: 200, successful: true } });
  const tampered = JSON.parse(serializeLineage(settled));
  tampered.entries[2].data.steps = 99;
  const vt = verifyLineage(tampered);
  assert.equal(vt.valid, false); assert.equal(vt.settled, false);
  assert.ok(vt.errors.some((e) => e.code === 'hash_mismatch' && e.index === 2));

  const removed = JSON.parse(serializeLineage(settled));
  removed.entries.splice(3, 1);
  const vr = verifyLineage(removed);
  assert.equal(vr.valid, false);
  assert.ok(vr.errors.some((e) => ['prev_hash_mismatch', 'index_gap'].includes(e.code)));

  assert.throws(() => appendLineageEvent(newLineage(),
    { type: 'NOTE', refs: { originalTxHash: HASH2 } }), LineageIntegrityError);
  const dangling = appendLineageEvent(newLineage(), { type: 'NOTE', data: { parentEventId: 'sb_event_nope' } });
  assert.ok(verifyLineage(dangling).errors.some((e) => e.code === 'missing_reference'));
});
test('lineage: serialize/parse roundtrip preserves verification', () => {
  const l = fullLineage();
  const back = parseLineage(serializeLineage(l));
  assert.equal(back.lineageId, l.lineageId);
  assert.equal(verifyLineage(back).valid, true);
  assert.throws(() => createLineage({}), InvalidInputError);
  assert.throws(() => appendLineageEvent(l, { type: 'WHATEVER' }), InvalidInputError);
});

// -------------------------------------------------------------- verifier
test('verifier: happy path passes every independent check', () => {
  const r = verifyRecovery(happyInput());
  assert.equal(r.ok, true, r.detail);
  assert.equal(r.verdict, 'VERIFIED_FOR_HUMAN_REVIEW');
  assert.equal(r.authorizesSigning, false);
  assert.ok(r.checks.every((c) => c.status === 'pass'));
  assert.deepEqual(r.checks.map((c) => c.id).sort(),
    ['amount', 'asset', 'balance', 'destination', 'duplicate', 'fee', 'intent_match',
     'ledger_state', 'original_status', 'reservation', 'sender', 'sequence', 'unsigned_xdr']);
});
test('verifier: does not trust the planner — XDR paying an attacker fails', () => {
  const plan = { steps: [{ action: 'sender_reissues_payments', signer: SENDER,
    payments: intent.payments, why: 'totally safe, pays the recipient',
    xdr: buildTx({ ops: [payOp(ATTACKER)] }) }] };
  const { xdr, ...rest } = happyInput();
  const r = verifyRecovery({ ...rest, plan });
  assert.equal(r.ok, false); assert.equal(r.ignoredPlannerClaims, true);
  assert.equal(check(r, 'destination').status, 'fail');
});
test('verifier: malformed XDR throws typed; signed XDR fails unsigned check', () => {
  for (const bad of ['!!!not-xdr', Buffer.from('hello').toString('base64'), '', 42]) {
    assert.throws(() => decodeUnsignedXdr(bad),
      (e) => e instanceof MalformedXdrError && e.code === 'MALFORMED_XDR');
    assert.throws(() => verifyRecovery(happyInput({ xdr: bad })), MalformedXdrError);
  }
  const tx = new S.Transaction(buildTx({ ops: [payOp()] }), S.Networks.PUBLIC);
  tx.sign(kp(1));
  const r = verifyRecovery(happyInput({ xdr: tx.toEnvelope().toXDR('base64') }));
  assert.equal(check(r, 'unsigned_xdr').status, 'fail'); assert.equal(r.ok, false);
});
test('verifier: original settled fails; original unknown fails closed', () => {
  const settled = verifyRecovery(happyInput({ original: { successful: true, ledger: 9, source: SENDER } }));
  assert.equal(check(settled, 'original_status').status, 'fail'); assert.equal(settled.verdict, 'REJECTED');
  const unknown = verifyRecovery(happyInput({ original: { status: 'uncertain_held' } }));
  assert.equal(check(unknown, 'original_status').status, 'unknown');
  assert.equal(unknown.verdict, 'UNKNOWN_FAIL_CLOSED'); assert.equal(unknown.doNotSign, true);
  assert.equal(verifyRecovery(happyInput({ original: null })).ok, false);
});
test('verifier: sender/destination/asset/amount mismatches each fail', () => {
  const wrongSender = verifyRecovery(happyInput({ xdr: buildTx({ source: ATTACKER, ops: [payOp()] }) }));
  assert.equal(check(wrongSender, 'sender').status, 'fail');
  const wrongAsset = verifyRecovery(happyInput({
    xdr: buildTx({ ops: [payOp(DEST, '10', new S.Asset('USDC', ISSUER))] }) }));
  assert.equal(check(wrongAsset, 'asset').status, 'fail');
  // One stroop off is a mismatch — exact integer comparison, no float slack.
  const wrongAmount = verifyRecovery(happyInput({ xdr: buildTx({ ops: [payOp(DEST, '10.0000001')] }) }));
  assert.equal(check(wrongAmount, 'amount').status, 'fail');
  assert.equal(amountToStroops('10.0000001'), 100000001n);
  for (const bad of ['1.00000001', '1e3', '-1', 'NaN', '']) assert.throws(() => amountToStroops(bad), InvalidInputError);
});
test('verifier: sequence must be current+1 consecutive; fee minimum and cap', () => {
  const stale = verifyRecovery(happyInput({ xdr: buildTx({ sequence: '999', ops: [payOp()] }) }));
  assert.equal(check(stale, 'sequence').status, 'fail');
  const lowFee = verifyRecovery(happyInput({ xdr: buildTx({ ops: [payOp()], fee: '50' }) }));
  assert.equal(check(lowFee, 'fee').status, 'fail');
  const capped = verifyRecovery(happyInput({ intent: { ...intent, maxFeeStroops: 50 } }));
  assert.equal(check(capped, 'fee').status, 'fail');
  const noSeq = freshStates(); delete noSeq.accounts[SENDER].sequence;
  assert.equal(check(verifyRecovery(happyInput({ ledgerState: noSeq })), 'sequence').status, 'unknown');
});
test('verifier: balance, reserve and ledger-state freshness', () => {
  const poor = freshStates(); poor.accounts[SENDER].xlm = '10.5'; // pays 10 + fee, reserve 1.0 left unmet
  assert.equal(check(verifyRecovery(happyInput({ ledgerState: poor })), 'balance').status, 'fail');
  const stale = freshStates(); stale.asOf = new Date(NOW - 3600e3).toISOString();
  const r = verifyRecovery(happyInput({ ledgerState: stale }));
  assert.equal(check(r, 'ledger_state').status, 'unknown'); assert.equal(r.ok, false);
  const noTs = freshStates(); delete noTs.asOf;
  assert.equal(check(verifyRecovery(happyInput({ ledgerState: noTs })), 'ledger_state').status, 'unknown');
  const missingDest = freshStates(); delete missingDest.accounts[DEST];
  assert.equal(check(verifyRecovery(happyInput({ ledgerState: missingDest })), 'ledger_state').status, 'unknown');
  const deadDest = freshStates();
  deadDest.accounts[DEST] = { exists: false, confirmedMissing: true };
  assert.equal(check(verifyRecovery(happyInput({ ledgerState: deadDest })), 'ledger_state').status, 'fail');
});
test('verifier: duplicate — same key blocks, similar warns unknown until confirmed', () => {
  const keyed = verifyRecovery(happyInput({ onchainSettled: [
    { destination: DEST, asset: 'XLM', amount: '10', memo: 'INV-1', sender: SENDER, idempotencyKey: 'k-1' }] }));
  assert.equal(check(keyed, 'duplicate').status, 'fail');
  const similar = { destination: DEST, asset: 'XLM', amount: '10', memo: 'INV-1', sender: SENDER };
  const warn = verifyRecovery(happyInput({ onchainSettled: [similar] }));
  assert.equal(check(warn, 'duplicate').status, 'unknown'); assert.equal(warn.ok, false);
  const confirmed = verifyRecovery(happyInput({ onchainSettled: [similar],
    confirmations: [{ confirmedBy: 'operator', destination: DEST, asset: 'XLM', amount: '10' }] }));
  assert.equal(check(confirmed, 'duplicate').status, 'pass'); assert.equal(confirmed.ok, true);
  const { onchainSettled, ...noEvidence } = happyInput();
  assert.equal(check(verifyRecovery(noEvidence), 'duplicate').status, 'unknown');
});
test('verifier: reservation must hold every payment, live and reserved', () => {
  assert.equal(check(verifyRecovery(happyInput({ reservations: [] })), 'reservation').status, 'fail');
  const { reservations, ...none } = happyInput();
  assert.equal(check(verifyRecovery(none), 'reservation').status, 'unknown');
  const expired = reservationFor(intent.payments[0], { expiresAt: '2026-12-25T11:00:00Z' });
  assert.equal(check(verifyRecovery(happyInput({ reservations: [expired] })), 'reservation').status, 'fail');
  const settled = reservationFor(intent.payments[0], { status: 'settled' });
  assert.equal(check(verifyRecovery(happyInput({ reservations: [settled] })), 'reservation').status, 'fail');
  // Integration: a real DuplicateGuard reservation binds by ID.
  const guard = new DuplicateGuard(null);
  const res = guard.reserve({ sender: SENDER, ...intent.payments[0] }, 'operator');
  assert.equal(res.reserved, true);
  const viaGuard = verifyRecovery(happyInput({ reservations: undefined, guard, reservationIds: [res.reservationId] }));
  assert.equal(check(viaGuard, 'reservation').status, 'pass', viaGuard.detail);
});
test('verifier: intent match — memo, expiry, extra operations', () => {
  const memo = verifyRecovery(happyInput({ xdr: buildTx({ ops: [payOp()], memo: 'WRONG' }) }));
  assert.equal(check(memo, 'intent_match').status, 'fail');
  const expired = verifyRecovery(happyInput({
    xdr: buildTx({ ops: [payOp()], maxTime: Math.floor(NOW.getTime() / 1000) - 10 }) }));
  assert.equal(check(expired, 'intent_match').status, 'fail');
  const extra = verifyRecovery(happyInput({ xdr: buildTx({ ops: [payOp(),
    S.Operation.manageData({ name: 'x', value: 'y' })] }) }));
  assert.equal(check(extra, 'intent_match').status, 'fail');
});
test('verifier: aggregated claimable parking matches intent totals', () => {
  const aggIntent = { sender: SENDER, memo: 'INV-1', payments: [
    { destination: DEST, asset: 'XLM', amount: '5', memo: 'INV-1', idempotencyKey: 'k-5' },
    { destination: DEST, asset: 'XLM', amount: '7', memo: 'INV-1', idempotencyKey: 'k-7' }] };
  const states = freshStates();
  states.accounts[DEST] = { exists: false, confirmedMissing: true };
  const xdr = buildTx({ ops: [S.Operation.createClaimableBalance({ asset: S.Asset.native(), amount: '12',
    claimants: [new S.Claimant(DEST, S.Claimant.predicateUnconditional())] })] });
  const r = verifyRecovery(happyInput({ intent: aggIntent, xdr, ledgerState: states,
    reservations: aggIntent.payments.map((p, i) => reservationFor(p, { reservationId: `r-${i}` })) }));
  assert.equal(r.ok, true, r.detail);
});
test('verifier: recipient trustline prerequisite then payment, state evolves', () => {
  const usdcIntent = { sender: SENDER, memo: 'INV-1', payments: [
    { destination: DEST, asset: USDC, amount: '10', memo: 'INV-1', idempotencyKey: 'k-u' }] };
  const states = freshStates();
  states.accounts[SENDER].balances = { [USDC]: '50' };
  states.accounts[SENDER].trustlines = { [USDC]: { limit: '1000', balance: '50', authorized: true } };
  const trustTx = buildTx({ source: DEST, sequence: '2000', memo: null,
    ops: [S.Operation.changeTrust({ asset: new S.Asset('USDC', ISSUER) })] });
  const payTx = buildTx({ ops: [payOp(DEST, '10', new S.Asset('USDC', ISSUER))] });
  const r = verifyRecovery(happyInput({ intent: usdcIntent, xdr: undefined, xdrs: [trustTx, payTx],
    ledgerState: states, reservations: [reservationFor(usdcIntent.payments[0])] }));
  assert.equal(r.ok, true, r.detail);
  // AUTH_REQUIRED asset: new trustline stays unauthorized -> ledger rejects.
  const authStates = freshStates();
  authStates.accounts[SENDER] = states.accounts[SENDER];
  authStates.accounts[DEST].assetAuthRequired = { [USDC]: true };
  const r2 = verifyRecovery(happyInput({ intent: usdcIntent, xdr: undefined, xdrs: [trustTx, payTx],
    ledgerState: authStates, reservations: [reservationFor(usdcIntent.payments[0])] }));
  assert.equal(check(r2, 'ledger_state').status, 'fail'); assert.equal(r2.ok, false);
});

// ------------------------------------------------- deterministic fuzzing
const mulberry32 = (seed) => () => {
  seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

test('fuzz: confidence verdict follows worst evidence, SAFE only when all satisfied', () => {
  const rand = mulberry32(20261225);
  const vocab = ['verified', 'missing', 'stale', 'unknown', 'conflicting', 'blocked', 'gibberish'];
  for (let i = 0; i < 300; i++) {
    const items = DEFAULT_REQUIRED_EVIDENCE.map((id) => ({
      id, status: vocab[Math.floor(rand() * vocab.length)], observedAt: NOW.toISOString() }));
    const r = assessRecoveryConfidence(items, { now: NOW });
    const has = (s) => items.some((e) => e.status === s);
    if (has('blocked')) assert.equal(r.verdict, 'BLOCKED', JSON.stringify(items));
    else if (has('unknown') || has('conflicting') || has('gibberish'))
      assert.equal(r.verdict, 'HUMAN_INVESTIGATION_REQUIRED', JSON.stringify(items));
    else if (has('missing') || has('stale')) assert.equal(r.verdict, 'NEEDS_REVALIDATION');
    else assert.equal(r.verdict, 'SAFE_TO_REVIEW');
    assert.equal(r.safeToReview, r.verdict === 'SAFE_TO_REVIEW');
  }
});
test('fuzz: any single-entry lineage tamper invalidates the chain', () => {
  const rand = mulberry32(42);
  const settled = recordLedgerOutcome(fullLineage(),
    { ledgerEvidence: { txHash: HASH2, ledger: 200, successful: true } });
  for (let i = 0; i < 100; i++) {
    const copy = JSON.parse(serializeLineage(settled));
    const idx = Math.floor(rand() * copy.entries.length);
    copy.entries[idx].data = { ...copy.entries[idx].data, tampered: i };
    const v = verifyLineage(copy);
    assert.equal(v.valid, false, `tamper at ${idx} undetected`);
    assert.equal(v.settled, false);
  }
});
test('fuzz: verifier never passes a wrong amount or destination', () => {
  const rand = mulberry32(7);
  for (let i = 0; i < 60; i++) {
    const stroops = 1 + Math.floor(rand() * 200000000);
    if (BigInt(stroops) === amountToStroops('10')) continue;
    const amount = `${Math.floor(stroops / 1e7)}.${String(stroops % 1e7).padStart(7, '0')}`;
    const r = verifyRecovery(happyInput({ xdr: buildTx({ ops: [payOp(DEST, amount)] }) }));
    assert.equal(r.ok, false); assert.equal(check(r, 'amount').status, 'fail');
  }
  for (let i = 0; i < 30; i++) {
    const other = kp(10 + i).publicKey();
    const r = verifyRecovery(happyInput({ xdr: buildTx({ ops: [payOp(other)] }) }));
    assert.equal(r.ok, false); assert.equal(check(r, 'destination').status, 'fail');
  }
});
test('fuzz: mutated XDR either throws typed or cannot pass with wrong payments', () => {
  const rand = mulberry32(99);
  const good = buildTx({ ops: [payOp()] });
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < 200; i++) {
    const pos = Math.floor(rand() * good.length);
    const mutated = good.slice(0, pos) + alphabet[Math.floor(rand() * alphabet.length)] + good.slice(pos + 1);
    if (mutated === good) continue;
    try {
      const r = verifyRecovery(happyInput({ xdr: mutated }));
      if (r.ok) { // a mutation that still passes must still pay intent exactly
        const ops = r.decoded.flatMap((d) => d.operations).filter((o) => o.type === 'payment');
        assert.equal(ops.length, 1);
        assert.equal(ops[0].destination, DEST);
        assert.equal(ops[0].amountStroops, amountToStroops('10').toString());
      }
    } catch (e) {
      assert.ok(e instanceof MalformedXdrError, `untyped throw: ${e}`);
    }
  }
});
