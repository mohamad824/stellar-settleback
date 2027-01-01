# SettleBack daily payout-failure scan

> operator-run daily scan — NOT user traction, NOT a customer pilot, NOT independent validation.

- Source: **GitHub Actions workflow**
- Generated: 2027-01-01T10:16:09.695Z
- Window: ledgers 66301385–66301405 (2027-01-01T10:14:23Z → 2027-01-01T10:16:03Z)
- Scanned: **5,000 mainnet transactions** · failed: **1,780** (35.60%)
- Payment + path-payment operation failures: 1,715
- Payout-relevant failures (filtered, definition below): **70**
- Trading-offer failures excluded from that number: 61 (of which underfunded: 36)

Definition: payout-relevant = raw result codes in the payment, path-payment, or create-account families whose class is op_underfunded, op_no_destination, op_no_trust, op_line_full, or op_not_authorized; trading-offer failures (manageSellOffer*/manageBuyOffer*/createPassiveSellOffer*), claimable/trustline/contract failures, and slippage guards (op_under_destmin/op_over_sendmax/op_too_few_offers) are excluded.

| payout class (payment/path-payment/create-account only) | count |
|---|---|
| op_underfunded | 68 |
| op_no_destination | 0 |
| op_no_trust | 0 |
| op_line_full | 2 |
| op_not_authorized | 0 |

| failure family (raw result code) | count |
|---|---|
| path_payment | 1653 |
| payment | 62 |
| trading_offer | 61 |
| claimable | 32 |
| contract | 30 |
| trustline | 6 |
| other | 4 |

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
| 2026-12-24T09:24:47.096Z | GitHub Actions workflow | 5000 | 2201 | 174 |
| 2026-12-25T09:32:03.130Z | GitHub Actions workflow | 5000 | 1650 | 205 |
| 2026-12-26T09:06:36.968Z | GitHub Actions workflow | 5000 | 1139 | 58 |
| 2026-12-27T09:27:54.620Z | GitHub Actions workflow | 5000 | 586 | 166 |
| 2026-12-28T10:25:14.611Z | GitHub Actions workflow | 5000 | 1571 | 71 |
| 2026-12-29T10:02:09.952Z | GitHub Actions workflow | 5000 | 1375 | 186 |
| 2026-12-30T09:54:45.787Z | GitHub Actions workflow | 5000 | 1220 | 287 |
| 2026-12-31T09:52:50.486Z | GitHub Actions workflow | 5000 | 1539 | 84 |
| 2027-01-01T10:16:09.695Z | GitHub Actions workflow | 5000 | 1780 | 70 |
