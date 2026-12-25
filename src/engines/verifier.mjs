// Independent Recovery Verification — re-derives everything from the
// operator's INTENT and the decoded unsigned XDR, trusting nothing the
// planner claimed. If a plan object is supplied, only its XDR strings are
// read; its actions, payment lists, "why" text and safety claims are
// explicitly ignored (a planner that pays an attacker while claiming to
// pay the recipient fails here, because the XDR is what would be signed).
//
// Checked independently: original transaction status, sender, destination,
// asset, amount (exact stroops), sequence, fee, balance, duplicate,
// reservation, ledger state (existence/trustline/freshness), and overall
// intent match (memo, timebounds, no extra/unsupported operations,
// unsigned). Every check is pass / fail / unknown; ANY fail rejects, ANY
// unknown fails closed. Missing evidence is unknown, never assumed good.
// Malformed XDR throws MalformedXdrError — undecodable is unverifiable.
//
// Sequence semantics (verified against @stellar/stellar-sdk): a built
// transaction's sequence is the account's CURRENT sequence + 1, and each
// further transaction from the same source increments by one. The verifier
// expects exactly that against the supplied ledger state.
import * as S from '@stellar/stellar-sdk';
import { NETWORK } from '../horizon.mjs';
import { InvalidInputError, MalformedXdrError } from '../errors.mjs';

export const VERIFIER_CHECKS = Object.freeze([
  'original_status', 'unsigned_xdr', 'sender', 'destination', 'asset', 'amount',
  'intent_match', 'sequence', 'fee', 'balance', 'duplicate', 'reservation', 'ledger_state',
]);

const BASE_FEE_STROOPS = 100n;
const RESERVE_STROOPS = 5000000n; // 0.5 XLM

// Exact decimal -> stroops. Rejects exponent notation, >7 decimal places,
// negatives and non-finite values: amount comparison must never go through
// floating point.
export function amountToStroops(amount, field = 'amount') {
  const s = typeof amount === 'number' ? String(amount) : amount;
  if (typeof s !== 'string' || !/^\d+(\.\d{1,7})?$/.test(s.trim()))
    throw new InvalidInputError(`${field} must be a non-negative decimal string with at most 7 decimal places`, { [field]: amount });
  const [whole, frac = ''] = s.trim().split('.');
  return BigInt(whole) * 10000000n + BigInt(frac.padEnd(7, '0'));
}
export const stroopsToAmount = (st) => `${st / 10000000n}.${String(st % 10000000n).padStart(7, '0')}`;

export function normalizeAssetLabel(asset) {
  if (!asset || asset === 'native' || asset === 'XLM') return 'XLM';
  if (typeof asset === 'object') return asset.issuer ? `${asset.code}:${asset.issuer}` : 'XLM';
  const [code, issuer] = String(asset).split(':');
  return issuer ? `${code}:${issuer}` : code;
}

function memoText(memo) {
  if (!memo || memo.type === 'none' || memo.value == null) return '';
  if (memo.type === 'text') return memo.value instanceof Uint8Array ? new TextDecoder().decode(memo.value) : String(memo.value);
  return `${memo.type}:${memo.value}`;
}

// Decode one unsigned envelope into plain data. Throws MalformedXdrError on
// anything that is not a decodable Stellar transaction envelope.
export function decodeUnsignedXdr(xdr, networkPassphrase = NETWORK) {
  if (typeof xdr !== 'string' || !xdr.trim())
    throw new MalformedXdrError('unsigned XDR is missing or not a string', { reason: 'missing' });
  let tx;
  try { tx = new S.Transaction(xdr.trim(), networkPassphrase); }
  catch (e) {
    throw new MalformedXdrError(`unsigned XDR does not decode as a Stellar transaction envelope: ${e.message}`,
      { reason: 'decode_failed' });
  }
  if (tx instanceof S.FeeBumpTransaction)
    throw new MalformedXdrError('fee-bump envelope supplied where a plain unsigned recovery transaction was expected',
      { reason: 'fee_bump_envelope' });
  const operations = tx.operations.map((op, index) => {
    const base = { index, type: op.type, source: op.source ?? null };
    if (op.type === 'payment') return { ...base, destination: op.destination,
      asset: normalizeAssetLabel(op.asset), amount: op.amount, amountStroops: amountToStroops(op.amount).toString() };
    if (op.type === 'createClaimableBalance') return { ...base,
      destinations: (op.claimants ?? []).map((c) => c.destination),
      asset: normalizeAssetLabel(op.asset), amount: op.amount, amountStroops: amountToStroops(op.amount).toString() };
    if (op.type === 'changeTrust') return { ...base, asset: normalizeAssetLabel(op.line), limit: op.limit };
    return base;
  });
  return {
    source: tx.source,
    sequence: String(tx.sequence),
    feeStroops: String(tx.fee),
    memo: memoText(tx.memo),
    timeBounds: tx.timeBounds ? { minTime: String(tx.timeBounds.minTime), maxTime: String(tx.timeBounds.maxTime) } : null,
    operations,
    signatureCount: tx.signatures.length,
    signed: tx.signatures.length > 0,
    hash: tx.hash().toString('hex'),
  };
}

function normalizeIntent(intent) {
  if (!intent || typeof intent !== 'object') throw new InvalidInputError('intent is required: the verifier checks XDR against operator intent, not planner claims');
  const sender = intent.sender ?? intent.source ?? intent.from;
  if (!sender || !S.StrKey.isValidEd25519PublicKey(sender))
    throw new InvalidInputError('intent.sender must be a valid Stellar public key', { sender: sender ?? null });
  const rawPayments = intent.payments ?? (intent.destination
    ? [{ destination: intent.destination, asset: intent.asset ?? 'XLM', amount: intent.amount }] : null);
  if (!Array.isArray(rawPayments) || !rawPayments.length)
    throw new InvalidInputError('intent.payments must be a non-empty array (or intent.destination/asset/amount for one payment)');
  const payments = rawPayments.map((p, i) => {
    if (!p?.destination || !S.StrKey.isValidEd25519PublicKey(p.destination))
      throw new InvalidInputError(`intent.payments[${i}].destination must be a valid Stellar public key`, { destination: p?.destination ?? null });
    const amountStroops = amountToStroops(p.amount, `intent.payments[${i}].amount`);
    if (amountStroops <= 0n) throw new InvalidInputError(`intent.payments[${i}].amount must be positive`);
    return { destination: p.destination, asset: normalizeAssetLabel(p.asset ?? 'XLM'),
      amount: stroopsToAmount(amountStroops), amountStroops,
      memo: p.memo ?? intent.memo ?? '', idempotencyKey: p.idempotencyKey ?? null };
  });
  return { sender, payments, memo: intent.memo, idempotencyKey: intent.idempotencyKey ?? null,
    maxFeeStroops: intent.maxFeeStroops != null ? BigInt(intent.maxFeeStroops) : null,
    feeStroops: intent.feeStroops != null ? BigInt(intent.feeStroops) : null,
    networkPassphrase: intent.networkPassphrase ?? null };
}

// Accept the simulator's addr->state map, {accounts:{...}}, a single sender
// state, or {sender:{...}, destinations:{...}}. Returns cloned accounts so
// state evolution (changeTrust) never mutates the caller's snapshot.
function normalizeStates(ledgerState, sender) {
  if (!ledgerState || typeof ledgerState !== 'object') return { accounts: {}, asOf: null, supplied: false };
  const asOf = ledgerState.asOf ?? ledgerState.observedAt ?? ledgerState.fetchedAt ?? null;
  let accounts = {};
  if (ledgerState.accounts) accounts = ledgerState.accounts;
  else if (ledgerState.sender && typeof ledgerState.sender === 'object') {
    accounts = { [sender]: ledgerState.sender, ...(ledgerState.destinations ?? {}) };
  } else if ('exists' in ledgerState || 'sequence' in ledgerState || 'xlm' in ledgerState) {
    accounts = { [sender]: ledgerState };
  } else accounts = ledgerState;
  const cloned = {};
  for (const [addr, st] of Object.entries(accounts)) {
    if (st && typeof st === 'object') cloned[addr] = JSON.parse(JSON.stringify(st));
  }
  return { accounts: cloned, asOf: asOf ?? cloned[sender]?.asOf ?? cloned[sender]?.observedAt ?? null, supplied: true };
}

const balanceStroops = (state, asset) => {
  if (!state) return null;
  if (asset === 'XLM') return state.xlm != null ? amountToStroops(state.xlm, 'state.xlm') : null;
  const v = state.balances?.[asset] ?? state.trustlines?.[asset]?.balance;
  return v != null ? amountToStroops(v, `state.balances[${asset}]`) : null;
};

export function verifyRecovery(input = {}) {
  const {
    intent: rawIntent, original = null, plan = null,
    ledgerState = null, accountState = null, states = null,
    reservations = undefined, reservationIds = null, guard = null,
    onchainSettled = undefined, settledPayments = undefined, confirmations = [],
    networkPassphrase = NETWORK, now = new Date(),
    maxStateAgeMs = 5 * 60 * 1000, requireFreshState = true,
  } = input;
  const intent = normalizeIntent(rawIntent);
  const nowMs = now instanceof Date ? now.getTime() : Date.parse(now);
  if (!Number.isFinite(nowMs)) throw new InvalidInputError('now must be a Date or parseable timestamp');

  // XDR sources: explicit fields win; a plan contributes ONLY xdr strings.
  let xdrs = input.xdrs ?? input.unsignedXdrs ?? null;
  if (!xdrs) {
    // An explicitly supplied but empty/non-string XDR is malformed, not
    // "missing evidence": decodeUnsignedXdr will throw the typed error.
    if ('xdr' in input || 'unsignedXdr' in input) xdrs = [input.xdr ?? input.unsignedXdr];
  }
  let ignoredPlannerClaims = false;
  if (!xdrs && plan) {
    xdrs = (plan.steps ?? []).map((s) => s.xdr).filter(Boolean);
    ignoredPlannerClaims = true;
  } else if (plan) ignoredPlannerClaims = true;
  // Malformed XDR is a hard typed failure before any verdict is formed.
  const decoded = (xdrs ?? []).map((x) => decodeUnsignedXdr(x, networkPassphrase));

  const checks = [];
  const add = (id, status, detail, extra = {}) => checks.push({ id, status, detail, ...extra });
  const worst = (...ss) => ss.includes('fail') ? 'fail' : ss.includes('unknown') ? 'unknown' : 'pass';

  // --- original status -------------------------------------------------
  {
    const rec = original?.record ?? original;
    const status = String(rec?.status ?? '').toLowerCase();
    const successful = rec?.successful;
    if (!rec || (successful === undefined && !status))
      add('original_status', 'unknown', 'Original transaction status not supplied; cannot prove re-issuing would not double-pay.');
    else if (successful === true || ['settled', 'successful', 'success'].includes(status))
      add('original_status', 'fail', 'Original transaction already settled on-chain; re-issuing would double-pay.');
    else if (successful === false && rec.ledger != null)
      add('original_status', 'pass', `Original failed on-chain in ledger ${rec.ledger}; no funds moved.`);
    else if (['failed_on_chain', 'expired_never_landed'].includes(status))
      add('original_status', 'pass', `Original status is ${status}; it cannot still land.`);
    else if (successful === false)
      add('original_status', 'unknown', 'Original reported unsuccessful but without a ledger reference; failure is unproven.');
    else
      add('original_status', 'unknown', `Original status "${status || 'unknown'}" is not proof it cannot still land; fail closed.`);
    const origSource = rec?.source ?? rec?.sender;
    if (origSource && origSource !== intent.sender)
      add('sender', 'fail', `Original transaction source ${origSource} does not match intent sender ${intent.sender}.`);
  }

  // --- unsigned XDR present & unsigned ---------------------------------
  if (!decoded.length) add('unsigned_xdr', 'unknown', 'No unsigned XDR supplied to verify.');
  else if (decoded.some((d) => d.signed))
    add('unsigned_xdr', 'fail', 'XDR already carries signature(s); independent verification applies to unsigned envelopes only.');
  else add('unsigned_xdr', 'pass', `${decoded.length} unsigned envelope(s) decoded independently of the planner.`);

  const valueOps = [], trustOps = [], otherOps = [];
  for (const [txIndex, d] of decoded.entries()) {
    for (const op of d.operations) {
      const enriched = { ...op, txIndex, txSource: d.source, effectiveSource: op.source ?? d.source };
      if (op.type === 'payment') valueOps.push({ ...enriched, destinations: [op.destination] });
      else if (op.type === 'createClaimableBalance') valueOps.push(enriched);
      else if (op.type === 'changeTrust') trustOps.push(enriched);
      else otherOps.push(enriched);
    }
  }

  // --- sender ------------------------------------------------------------
  if (!checks.some((c) => c.id === 'sender')) {
    if (!decoded.length) add('sender', 'unknown', 'No XDR to check sender against.');
    else {
      const badValue = valueOps.filter((o) => o.effectiveSource !== intent.sender);
      const intentDests = new Set(intent.payments.map((p) => p.destination));
      const badTrust = trustOps.filter((o) => !intentDests.has(o.effectiveSource));
      if (badValue.length) add('sender', 'fail', `Value operation source ${badValue[0].effectiveSource} is not intent sender ${intent.sender}.`);
      else if (badTrust.length) add('sender', 'fail', `changeTrust signer ${badTrust[0].effectiveSource} is not an intent destination; prerequisite steps may only be signed by the recipient.`);
      else add('sender', 'pass', 'Every value operation is sourced from the intent sender; prerequisite trustlines from their recipients.');
    }
  }

  // --- destination / asset / amount as exact multisets -------------------
  const multiset = (rows, key) => { const m = new Map(); for (const r of rows) m.set(key(r), (m.get(key(r)) ?? 0) + 1); return m; };
  const sameMultiset = (a, b) => a.size === b.size && [...a].every(([k, v]) => b.get(k) === v);
  const decodedPayments = valueOps.flatMap((o) => o.destinations.length === 1
    ? [{ destination: o.destinations[0], asset: o.asset, amountStroops: BigInt(o.amountStroops), type: o.type }]
    : [{ destination: null, asset: o.asset, amountStroops: BigInt(o.amountStroops), type: o.type }]);
  // Aggregated claimable parking (several intent payments to one missing
  // account parked as one balance) is legitimate: compare per
  // destination+asset totals in addition to the exact multiset, and accept
  // either — but never a different total.
  const totals = (rows) => { const m = new Map();
    for (const r of rows) { const k = `${r.destination}|${r.asset}`; m.set(k, (m.get(k) ?? 0n) + r.amountStroops); } return m; };
  const exactMatch = sameMultiset(
    multiset(intent.payments, (p) => `${p.destination}|${p.asset}|${p.amountStroops}`),
    multiset(decodedPayments, (p) => `${p.destination}|${p.asset}|${p.amountStroops}`));
  const totalsMatch = (() => { const a = totals(intent.payments), b = totals(decodedPayments);
    return a.size === b.size && [...a].every(([k, v]) => b.get(k) === v); })();
  if (!decoded.length) {
    for (const id of ['destination', 'asset', 'amount']) add(id, 'unknown', 'No XDR to compare against intent.');
  } else {
    const destOk = sameMultiset(multiset(intent.payments, (p) => p.destination), multiset(decodedPayments, (p) => p.destination)) || totalsMatch;
    add('destination', destOk ? 'pass' : 'fail', destOk
      ? 'Decoded destinations match intent destinations.'
      : `Decoded destinations [${decodedPayments.map((p) => p.destination).join(', ')}] do not match intent [${intent.payments.map((p) => p.destination).join(', ')}].`);
    const assetOk = sameMultiset(multiset(intent.payments, (p) => p.asset), multiset(decodedPayments, (p) => p.asset)) || totalsMatch;
    add('asset', assetOk ? 'pass' : 'fail', assetOk ? 'Decoded assets match intent assets.'
      : `Decoded assets [${decodedPayments.map((p) => p.asset).join(', ')}] do not match intent [${intent.payments.map((p) => p.asset).join(', ')}].`);
    add('amount', (exactMatch || totalsMatch) ? 'pass' : 'fail', exactMatch
      ? 'Decoded amounts match intent amounts exactly (stroops).'
      : totalsMatch ? 'Decoded per-destination+asset totals match intent exactly (aggregated claimable parking).'
      : `Decoded amounts [${decodedPayments.map((p) => stroopsToAmount(p.amountStroops)).join(', ')}] do not match intent [${intent.payments.map((p) => p.amount).join(', ')}].`);
  }

  // --- intent match: extra ops, memo, timebounds, network ----------------
  {
    const problems = [], unknowns = [];
    if (!decoded.length) unknowns.push('no XDR decoded');
    if (otherOps.length) problems.push(`unsupported/extra operation type(s): ${[...new Set(otherOps.map((o) => o.type))].join(', ')}`);
    const intentAssets = new Set(intent.payments.map((p) => p.asset));
    for (const o of trustOps) if (!intentAssets.has(o.asset)) problems.push(`changeTrust for ${o.asset} which is not an intent asset`);
    if (valueOps.some((o) => o.destinations.length !== 1)) problems.push('claimable balance must name exactly one claimant destination');
    if (intent.networkPassphrase && intent.networkPassphrase !== networkPassphrase)
      problems.push('network passphrase does not match intent network');
    for (const d of decoded) {
      const isSenderTx = d.source === intent.sender;
      if (isSenderTx && intent.memo !== undefined && d.memo !== String(intent.memo))
        problems.push(`memo "${d.memo}" does not match intent memo "${intent.memo}"`);
      const maxTime = d.timeBounds ? BigInt(d.timeBounds.maxTime) : 0n;
      const minTime = d.timeBounds ? BigInt(d.timeBounds.minTime) : 0n;
      const nowSec = BigInt(Math.floor(nowMs / 1000));
      if (maxTime === 0n) unknowns.push('transaction has no expiry (maxTime=0); it could land at any future time');
      else if (maxTime <= nowSec) problems.push('transaction timebounds have already expired');
      if (minTime > nowSec) problems.push('transaction minTime is in the future');
      if (d.operations.length > 100) problems.push('transaction exceeds 100 operations');
    }
    add('intent_match', problems.length ? 'fail' : unknowns.length ? 'unknown' : 'pass',
      problems.length ? `Intent mismatch: ${problems.join('; ')}.`
        : unknowns.length ? `Intent match unproven: ${unknowns.join('; ')}.`
        : 'No extra operations; memo, timebounds and network match intent.');
  }

  // --- ledger state, sequence, fee, balance ------------------------------
  const { accounts, asOf, supplied: stateSupplied } = normalizeStates(ledgerState ?? accountState ?? states, intent.sender);
  const senderState = accounts[intent.sender];
  {
    const problems = [], unknowns = [];
    if (!stateSupplied) unknowns.push('no ledger/account state supplied');
    else if (requireFreshState) {
      const t = asOf ? Date.parse(asOf) : NaN;
      if (!Number.isFinite(t)) unknowns.push('ledger state has no observation timestamp; freshness unknown');
      else if (nowMs - t > maxStateAgeMs) unknowns.push(`ledger state is ${Math.round((nowMs - t) / 1000)}s old (limit ${Math.round(maxStateAgeMs / 1000)}s)`);
      else if (t - nowMs > 60 * 1000) problems.push('ledger state timestamp is implausibly in the future');
    }
    // Evolve a copy through prerequisite trustlines in XDR order, then
    // judge each value op against the state as it would be at that point.
    const work = accounts;
    const lineUse = new Map();
    for (const d of decoded) {
      for (const op of d.operations) {
        const effSource = op.source ?? d.source;
        if (op.type === 'changeTrust') {
          const acct = work[effSource];
          if (!acct || acct.exists !== true) { unknowns.push(`trustline signer ${effSource} account state unknown`); continue; }
          const asset = normalizeAssetLabel(op.asset);
          const isNew = !acct.trustlines?.[asset];
          const authRequired = !!(acct.assetAuthRequired?.[asset] || work.assets?.[asset]?.authRequired);
          acct.trustlines ??= {};
          acct.trustlines[asset] = { limit: Number(op.limit), balance: acct.trustlines[asset]?.balance ?? 0,
            authorized: isNew ? !authRequired : acct.trustlines[asset].authorized !== false };
          if (isNew) acct.subentryCount = (acct.subentryCount ?? 0) + 1;
        } else if (op.type === 'payment') {
          const dst = work[op.destination];
          if (!dst) { unknowns.push(`destination ${op.destination} state not supplied`); continue; }
          if (dst.exists !== true) {
            if (dst.confirmedMissing === true) problems.push(`payment destination ${op.destination} does not exist on-chain`);
            else unknowns.push(`destination ${op.destination} existence unproven (exists!=true without confirmedMissing)`);
            continue;
          }
          const asset = normalizeAssetLabel(op.asset);
          if (asset !== 'XLM') {
            const tl = dst.trustlines?.[asset];
            if (!tl) problems.push(`destination ${op.destination} has no trustline for ${asset}`);
            else if (tl.authorized === false) problems.push(`destination trustline for ${asset} is not authorized`);
            else {
              const k = `${op.destination}|${asset}`;
              const used = (lineUse.get(k) ?? 0n) + amountToStroops(op.amount);
              lineUse.set(k, used);
              if (tl.limit != null && amountToStroops(tl.balance ?? 0) + used > amountToStroops(tl.limit))
                problems.push(`payment would exceed destination trustline limit for ${asset}`);
            }
          }
        }
        // createClaimableBalance: destination need not exist — that is its
        // purpose — so no existence/trustline demand is made here.
      }
    }
    if (senderState && senderState.exists !== true && senderState.confirmedMissing === true)
      problems.push('sender account does not exist on-chain');
    else if (stateSupplied && (!senderState || senderState.exists !== true))
      unknowns.push('sender account state unknown or unproven');
    add('ledger_state', problems.length ? 'fail' : unknowns.length ? 'unknown' : 'pass',
      problems.length ? `Ledger state rejects this recovery: ${[...new Set(problems)].join('; ')}.`
        : unknowns.length ? `Ledger state unproven: ${[...new Set(unknowns)].join('; ')}.`
        : 'Ledger state is fresh; destinations/trustlines can receive as decoded.');
  }
  {
    if (!decoded.length) add('sequence', 'unknown', 'No XDR to check sequence.');
    else {
      const offset = new Map(); const problems = [], unknowns = [];
      for (const d of decoded) {
        const st = accounts[d.source];
        if (!st || st.sequence == null) { unknowns.push(`current sequence for ${d.source} not supplied`); continue; }
        const expected = BigInt(st.sequence) + 1n + BigInt(offset.get(d.source) ?? 0);
        offset.set(d.source, (offset.get(d.source) ?? 0) + 1);
        if (BigInt(d.sequence) !== expected)
          problems.push(`tx sequence ${d.sequence} != expected ${expected} (current ${st.sequence} + 1 + prior txs from this source); XDR is stale or out of order`);
      }
      add('sequence', problems.length ? 'fail' : unknowns.length ? 'unknown' : 'pass',
        problems.join('; ') || (unknowns.length ? `Sequence unproven: ${[...new Set(unknowns)].join('; ')}.` : 'Every envelope sequence is current+1, consecutive per source.'));
    }
  }
  {
    if (!decoded.length) add('fee', 'unknown', 'No XDR to check fee.');
    else {
      const problems = [];
      let total = 0n;
      for (const d of decoded) {
        const fee = BigInt(d.feeStroops); total += fee;
        if (fee < BASE_FEE_STROOPS * BigInt(d.operations.length))
          problems.push(`fee ${fee} stroops is below the ${BASE_FEE_STROOPS * BigInt(d.operations.length)} minimum for ${d.operations.length} operation(s)`);
      }
      if (intent.maxFeeStroops !== null && total > intent.maxFeeStroops)
        problems.push(`total fee ${total} stroops exceeds intent maximum ${intent.maxFeeStroops}`);
      if (intent.feeStroops !== null && total !== intent.feeStroops)
        problems.push(`total fee ${total} stroops does not equal intent fee ${intent.feeStroops}`);
      add('fee', problems.length ? 'fail' : 'pass',
        problems.join('; ') || `Total fee ${total} stroops meets the per-operation minimum${intent.maxFeeStroops !== null ? ' and intent cap' : ''}.`,
        { totalFeeStroops: total.toString() });
    }
  }
  {
    if (!decoded.length) add('balance', 'unknown', 'No XDR to check balance against.');
    else if (!senderState || senderState.exists !== true) add('balance', 'unknown', 'Sender balance state unknown; affordability unproven.');
    else {
      const problems = [], unknowns = [];
      const need = new Map(); // asset -> stroops leaving sender
      let senderFees = 0n, claimables = 0;
      for (const d of decoded) if (d.source === intent.sender) senderFees += BigInt(d.feeStroops);
      for (const o of valueOps) {
        need.set(o.asset, (need.get(o.asset) ?? 0n) + BigInt(o.amountStroops));
        if (o.type === 'createClaimableBalance') claimables++;
      }
      for (const [asset, amt] of need) {
        if (asset === 'XLM') continue;
        const bal = balanceStroops(senderState, asset);
        if (bal === null) unknowns.push(`sender ${asset} balance not supplied`);
        else if (bal < amt) problems.push(`sender ${asset} balance ${stroopsToAmount(bal)} < required ${stroopsToAmount(amt)}`);
        const tl = senderState.trustlines?.[asset];
        if (tl?.authorized === false) problems.push(`sender trustline for ${asset} is not authorized`);
      }
      const xlmBal = balanceStroops(senderState, 'XLM');
      if (xlmBal === null) unknowns.push('sender XLM balance not supplied');
      else {
        const minReserve = RESERVE_STROOPS * BigInt(2 + (senderState.subentryCount ?? 0) + claimables);
        const xlmOut = (need.get('XLM') ?? 0n) + senderFees;
        if (xlmBal - xlmOut < minReserve)
          problems.push(`sender XLM ${stroopsToAmount(xlmBal)} cannot cover payments+fees ${stroopsToAmount(xlmOut)} while keeping minimum reserve ${stroopsToAmount(minReserve)} (incl. ${claimables} claimable subentr${claimables === 1 ? 'y' : 'ies'})`);
      }
      add('balance', problems.length ? 'fail' : unknowns.length ? 'unknown' : 'pass',
        problems.join('; ') || (unknowns.length ? `Balance unproven: ${unknowns.join('; ')}.` : 'Sender balances cover amounts, fees and minimum reserve.'));
    }
  }

  // --- duplicate -----------------------------------------------------------
  {
    const settled = onchainSettled ?? settledPayments;
    const problems = [], unknowns = [];
    // Intra-intent duplicates without distinct keys cannot be told apart
    // from an accidental double-pay.
    const seen = new Map();
    for (const p of intent.payments) {
      const k = `${p.destination}|${p.asset}|${p.amountStroops}|${p.memo}`;
      if (seen.has(k) && !(seen.get(k) && p.idempotencyKey && seen.get(k) !== p.idempotencyKey))
        unknowns.push('intent contains identical payments without distinct idempotency keys');
      seen.set(k, p.idempotencyKey);
    }
    if (settled === undefined) unknowns.push('on-chain settled-payment evidence not supplied');
    else {
      for (const p of intent.payments) {
        const key = p.idempotencyKey ?? intent.idempotencyKey;
        const keyMatch = key ? settled.find((o) => o.idempotencyKey === key &&
          (!o.sender && !o.source || (o.sender ?? o.source) === intent.sender)) : null;
        if (keyMatch) { problems.push(`a settled on-chain payment already carries idempotency key "${key}"`); continue; }
        const similar = settled.find((o) => o.destination === p.destination &&
          normalizeAssetLabel(o.asset) === p.asset &&
          amountToStroops(o.amount) === p.amountStroops &&
          (o.memo === undefined || (o.memo ?? '') === p.memo) &&
          (!o.sender && !o.source || (o.sender ?? o.source) === intent.sender) &&
          !(o.idempotencyKey && key && o.idempotencyKey !== key));
        if (similar) {
          const confirmed = (confirmations ?? []).some((c) => c?.confirmedBy && c.destination === p.destination &&
            normalizeAssetLabel(c.asset) === p.asset && amountToStroops(c.amount) === p.amountStroops);
          if (!confirmed) unknowns.push(`a similar settled payment to ${p.destination} exists without a shared idempotency key; duplicate vs legitimate repeat is unproven`);
        }
      }
    }
    add('duplicate', problems.length ? 'fail' : unknowns.length ? 'unknown' : 'pass',
      problems.join('; ') || (unknowns.length ? `Duplicate risk unproven: ${[...new Set(unknowns)].join('; ')}.` : 'No settled duplicate found in supplied on-chain evidence.'));
  }

  // --- reservation ---------------------------------------------------------
  {
    let records = reservations;
    if (records === undefined && guard && reservationIds) {
      records = reservationIds.map((id) => guard.getReservation?.(id) ?? null);
    }
    if (records === undefined) {
      add('reservation', 'unknown', 'No reservation evidence supplied; an unreserved recovery can be double-signed by two operators.');
    } else {
      const problems = [], unknowns = [];
      const list = (records ?? []).filter(Boolean);
      if (reservationIds && list.length !== reservationIds.length) problems.push('a supplied reservationId is unknown to the guard');
      const used = new Set();
      for (const p of intent.payments) {
        const key = p.idempotencyKey ?? intent.idempotencyKey;
        const match = list.find((r, i) => !used.has(i) && r.payout &&
          r.payout.destination === p.destination &&
          normalizeAssetLabel(r.payout.asset) === p.asset &&
          amountToStroops(r.payout.amount) === p.amountStroops &&
          (r.payout.memo ?? '') === p.memo &&
          (!r.payout.sender || r.payout.sender === intent.sender) &&
          (!key || r.payout.idempotencyKey === key));
        if (!match) { problems.push(`no reservation holds the payment to ${p.destination} (${p.amount} ${p.asset})`); continue; }
        used.add(list.indexOf(match));
        if (match.status === 'settled') problems.push(`reservation for ${p.destination} is already settled; sending again would double-pay`);
        else if (match.status !== 'reserved') problems.push(`reservation for ${p.destination} is ${match.status}, not reserved`);
        else if (match.expiresAt && Date.parse(match.expiresAt) <= nowMs) problems.push(`reservation for ${p.destination} expired at ${match.expiresAt}`);
      }
      if (reservationIds && used.size !== list.length) problems.push('a supplied reservation does not match any intent payment');
      add('reservation', problems.length ? 'fail' : unknowns.length ? 'unknown' : 'pass',
        problems.join('; ') || 'Every intent payment is held by exactly one live reservation.');
    }
  }

  const failed = checks.filter((c) => c.status === 'fail').map((c) => c.id);
  const unknown = checks.filter((c) => c.status === 'unknown').map((c) => c.id);
  const ok = failed.length === 0 && unknown.length === 0;
  return {
    ok,
    verdict: ok ? 'VERIFIED_FOR_HUMAN_REVIEW' : failed.length ? 'REJECTED' : 'UNKNOWN_FAIL_CLOSED',
    safeToReview: ok,
    // Verification never authorizes signing by itself: human approval and
    // the reservation-bound final gate still apply.
    authorizesSigning: false,
    doNotSign: !ok,
    ignoredPlannerClaims,
    decoded,
    checks,
    failed, unknown,
    detail: ok
      ? 'Independent verification passed every check against intent and decoded XDR. A human may review; signing still requires explicit approval.'
      : `DO NOT SIGN: ${failed.length ? `failed [${failed.join(', ')}]` : ''}${failed.length && unknown.length ? '; ' : ''}${unknown.length ? `unknown [${unknown.join(', ')}]` : ''}.`,
  };
}

export const verifyRecoveryIndependently = verifyRecovery;
