# SettleBack daily payout-failure scan

> operator-run daily scan — NOT user traction, NOT a customer pilot, NOT independent validation.

- Generated: 2026-12-23T08:01:04.464Z
- Window: ledgers 66144273–66144289 (2026-12-23T07:59:34Z → 2026-12-23T08:00:54Z)
- Scanned: **5,000 mainnet transactions** · failed: **756** (15.12%)
- Payment-family operation failures: 463
- Payout-relevant failures (the operator pain SettleBack recovers): **244**

| class | count |
|---|---|
| op_underfunded | 235 |
| op_no_destination | 0 |
| op_no_trust | 9 |
| op_line_full | 0 |
| op_not_authorized | 0 |

Honest scope: most mainnet failures are trading-bot slippage guards
(`op_under_destmin` / `op_over_sendmax`); those are counted above in the
failure rate but are not payout pain and are not claimed as such.

Reproduce: `node scripts/daily-scan.mjs` · pilot kit: `npm run pilot` · evidence: `npm run reproduce`
