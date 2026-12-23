# SettleBack daily payout-failure scan

> operator-run daily scan — NOT user traction, NOT a customer pilot, NOT independent validation.

- Generated: 2026-12-23T08:25:44.247Z
- Window: ledgers 66144562–66144585 (2026-12-23T08:23:40Z → 2026-12-23T08:25:35Z)
- Scanned: **5,000 mainnet transactions** · failed: **1,004** (20.08%)
- Payment + path-payment operation failures: 321
- Payout-relevant failures (filtered, definition below): **94**
- Trading-offer failures excluded from that number: 624 (of which underfunded: 126)

Definition: payout-relevant = raw result codes in the payment, path-payment, or create-account families whose class is op_underfunded, op_no_destination, op_no_trust, op_line_full, or op_not_authorized; trading-offer failures (manageSellOffer*/manageBuyOffer*/createPassiveSellOffer*), claimable/trustline/contract failures, and slippage guards (op_under_destmin/op_over_sendmax/op_too_few_offers) are excluded.

| payout class (payment/path-payment/create-account only) | count |
|---|---|
| op_underfunded | 62 |
| op_no_destination | 0 |
| op_no_trust | 32 |
| op_line_full | 0 |
| op_not_authorized | 0 |

| failure family (raw result code) | count |
|---|---|
| trading_offer | 624 |
| path_payment | 289 |
| contract | 165 |
| payment | 32 |
| create_account | 21 |
| other | 3 |
| trustline | 3 |

Honest scope: most mainnet failures are trading-bot slippage guards
(`op_under_destmin` / `op_over_sendmax`) and trading-offer failures;
those are counted in the failure rate but are not payout pain and are
not claimed as such. Correction (23 Dec 2026): an earlier version of
this scan counted every `op_underfunded` — including trading-offer
underfunded — as payout-relevant; the filtered definition above
replaces those numbers wherever they were published.
Consistency, stated plainly: so far there is exactly one successful
daily-scan workflow result; multi-day consistency is not yet proven.

Reproduce: `node scripts/daily-scan.mjs` · pilot kit: `npm run pilot` · evidence: `npm run reproduce`
