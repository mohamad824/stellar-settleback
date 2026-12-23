// Browser shim: vendored Stellar SDK UMD bundle exposes global StellarSdk.
const S = globalThis.StellarSdk;
export const { Networks, Transaction, FeeBumpTransaction, TransactionBuilder, Account,
  Operation, Asset, Memo, Claimant, Keypair, xdr } = S;
export default S;
