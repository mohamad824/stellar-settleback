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
  const r = await fetchFn(`${HORIZON}/accounts/${account}`);
  return r.ok ? r.json() : null;
}
export async function sequencesFor(accounts, fetchFn = fetch) {
  const out = {};
  for (const a of [...new Set(accounts)]) { const j = await fetchAccount(a, fetchFn); if (j) out[a] = j.sequence; }
  return out;
}
// Account-state snapshot for the simulator, incl. trustline authorization.
export async function fetchAccountStates(accounts, fetchFn = fetch) {
  const out = {}, issuerFlags = {};
  for (const a of [...new Set(accounts)]) {
    const j = await fetchAccount(a, fetchFn);
    if (!j) { out[a] = { exists: false, xlm: 0, balances: {}, trustlines: {} }; continue; }
    const balances = {}, trustlines = {}; let xlm = 0;
    for (const b of j.balances) {
      if (b.asset_type === 'native') xlm = Number(b.balance);
      else { const k = `${b.asset_code}:${b.asset_issuer}`;
        balances[k] = Number(b.balance);
        trustlines[k] = { limit: Number(b.limit), balance: Number(b.balance), authorized: b.is_authorized !== false }; }
    }
    // Issuer AUTH_REQUIRED flags, so the simulator knows a brand-new
    // trustline for such an asset is not authorized until the issuer acts.
    const assetAuthRequired = {};
    for (const b of j.balances) if (b.asset_type !== 'native') {
      if (!(b.asset_issuer in issuerFlags)) {
        const ij = await fetchAccount(b.asset_issuer, fetchFn);
        issuerFlags[b.asset_issuer] = ij?.flags?.auth_required === true;
      }
      assetAuthRequired[`${b.asset_code}:${b.asset_issuer}`] = issuerFlags[b.asset_issuer];
    }
    out[a] = { exists: true, xlm, balances, trustlines, assetAuthRequired, subentryCount: j.subentry_count };
  }
  return out;
}
