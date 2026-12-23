# SettleBack daily payout-failure scan

> operator-run daily scan — NOT user traction, NOT a customer pilot, NOT independent validation.

- Source: **GitHub Actions workflow**
- Generated: 2026-12-23T08:01:04.464Z
- Window: ledgers 66144273–66144289 (2026-12-23T07:59:34Z → 2026-12-23T08:00:54Z)
- Scanned: **5,000 mainnet transactions** · failed: **756** (15.12%)
- Payment + path-payment operation failures: 463
- Payout-relevant failures (filtered, definition below): **154**
- Trading-offer failures excluded from that number: 436 (of which underfunded: 90)

Definition: payout-relevant = raw result codes in the payment, path-payment, or create-account families whose class is op_underfunded, op_no_destination, op_no_trust, op_line_full, or op_not_authorized; trading-offer failures (manageSellOffer*/manageBuyOffer*/createPassiveSellOffer*), claimable/trustline/contract failures, and slippage guards (op_under_destmin/op_over_sendmax/op_too_few_offers) are excluded.

| payout class (payment/path-payment/create-account only) | count |
|---|---|
| op_underfunded | 145 |
| op_no_destination | 0 |
| op_no_trust | 9 |
| op_line_full | 0 |
| op_not_authorized | 0 |

| failure family (raw result code) | count |
|---|---|
| trading_offer | 436 |
| path_payment | 353 |
| payment | 110 |
| contract | 22 |
| create_account | 15 |
| other | 1 |
| trustline | 1 |

Honest scope: most mainnet failures are trading-bot slippage guards
(`op_under_destmin` / `op_over_sendmax`) and trading-offer failures;
those are counted in the failure rate but are not payout pain and are
not claimed as such. Correction (23 Dec 2026): an earlier version of
this scan counted every `op_underfunded` — including trading-offer
underfunded — as payout-relevant; the filtered definition above
replaces those numbers wherever they were published.
Consistency, stated plainly: so far there is exactly one successful
daily-scan workflow result; multi-day consistency is not yet proven.
An operator local re-run is labelled as such in the history below and
is not a workflow result. Canonical daily results publish to the
`daily-scan` branch; the copy on `main` is a dated snapshot.

Reproduce: `node scripts/daily-scan.mjs` · pilot kit: `npm run pilot` · evidence: `npm run reproduce`

## History (operator-run)

| generated (UTC) | source | scanned | failed | payout-relevant (filtered) |
|---|---|---|---|---|
| 2026-12-23T08:01:04.464Z | GitHub Actions workflow (payout-relevant corrected 244 -> 154 same day; trading-offer underfunded excluded) | 5000 | 756 | 154 |
| 2026-12-23T08:25:44.247Z | operator local re-run (not a workflow result) | 5000 | 1004 | 94 |

Correction: 23 Dec 2026: originally published payout-relevant 244 counted all op_underfunded including 79 manageSellOfferUnderfunded + 11 manageBuyOfferUnderfunded (trading). Family-filtered figure for this same window is 154.
