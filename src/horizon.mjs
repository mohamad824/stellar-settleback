// Horizon access — read-only. SettleBack never holds keys and never submits.
import * as S from '@stellar/stellar-sdk';
export const HORIZON = 'https://horizon.stellar.org';
export const NETWORK = S.Networks.PUBLIC;
export async function fetchTx(hash, fetchFn = fetch) {
  const r = await fetchFn(`${HORIZON}/transactions/${hash}`);
  if (!r.ok) throw new Error(`Horizon ${r.status} for tx ${hash}`);
  return r.json();
}
export async function fetchAccount(account, fetchFn = fetch) {
  try {
    const r = await fetchFn(`${HORIZON}/accounts/${account}`,
      fetchFn === fetch && typeof AbortSignal !== 'undefined' && AbortSignal.timeout
        ? { signal: AbortSignal.timeout(8000) } : undefined);
    return r.ok ? r.json() : null;
  } catch { return null; } // timeout/network: treated as not fetched, never as exists
}
async function mapLimit(items, limit, fn) {
  const out = new Array(items.length); let i = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) { const k = i++; out[k] = await fn(items[k]); }
  }));
  return out;
}
export async function sequencesFor(accounts, fetchFn = fetch) {
  const uniq = [...new Set(accounts)];
  const rows = await mapLimit(uniq, 10, a => fetchAccount(a, fetchFn));
  const out = {};
  uniq.forEach((a, i) => { if (rows[i]) out[a] = rows[i].sequence; });
  return out;
}
// Account-state snapshot for the simulator, incl. trustline authorization.
export async function fetchAccountStates(accounts, fetchFn = fetch) {
  const out = {};
  const uniq = [...new Set(accounts)];
  const fetched = await mapLimit(uniq, 10, a => fetchAccount(a, fetchFn));
  // Issuer AUTH_REQUIRED flags, fetched once per issuer in parallel, so the
  // simulator knows a brand-new trustline for such an asset is not
  // authorized until the issuer acts.
  const issuers = [...new Set(fetched.flatMap(j => (j?.balances || [])
    .filter(b => b.asset_type !== 'native').map(b => b.asset_issuer)))];
  const issuerRows = await mapLimit(issuers, 10, a => fetchAccount(a, fetchFn));
  const issuerFlags = {};
  issuers.forEach((a, i) => { issuerFlags[a] = issuerRows[i]?.flags?.auth_required === true; });
  for (let idx = 0; idx < uniq.length; idx++) {
    const a = uniq[idx], j = fetched[idx];
    if (!j) { out[a] = { exists: false, xlm: 0, balances: {}, trustlines: {} }; continue; }
    const balances = {}, trustlines = {}, assetAuthRequired = {}; let xlm = 0;
    for (const b of j.balances) {
      if (b.asset_type === 'native') xlm = Number(b.balance);
      else { const k = `${b.asset_code}:${b.asset_issuer}`;
        balances[k] = Number(b.balance);
        trustlines[k] = { limit: Number(b.limit), balance: Number(b.balance), authorized: b.is_authorized !== false };
        assetAuthRequired[k] = issuerFlags[b.asset_issuer]; }
    }
    out[a] = { exists: true, xlm, balances, trustlines, assetAuthRequired, subentryCount: j.subentry_count, sequence: j.sequence };
  }
  return out;
}
