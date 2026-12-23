# Demo headless-Chromium verification — 23 Dec 2026

> Operator-run log. The demo page (`index.html`, same code GitHub Pages
> serves) was served locally and driven in headless Chromium with
> `#autorun` (demo60 + sample/synthetic batch + live diagnose). Horizon
> data was live mainnet; on this VM Chromium cannot use the egress
> proxy, so `horizon.stellar.org` was mapped to a local TLS relay that
> forwards to the real Horizon — page code and data unchanged, only
> transport differed. Generated 2026-12-23T10:28:35.844117+00:00.

## demo60 output (verbatim)

```
▶ 100 payouts, nobody paid → diagnosis, unsigned recovery plan, double-pay guard, safe-to-sign verdict — in one click.

1 · Failure Detector: failed_on_chain — Failed on-chain in ledger 66142288; fee 10000 stroops charged, no funds moved. Safe to plan recovery.

2 · Root Cause Engine: 100 ops decoded, 97 healthy, failures {"op_no_destination":3}, memo "claim your (HAX) airdrop". 97 of 100 operations were healthy but rolled back because 3 failed. Recipients of the healthy operations were NOT paid.

3 · Recovery Planner: 4 unsigned steps — #1 sender_parks_claimable_for_missing_account signer=GBIZJDCU… seq=282449380236091482 xdr=AAAAAgAAAABRlIxUMyLQEkPaVx5ZxDIgLuW3izpD5+Rxcz7G… | #2 sender_parks_claimable_for_missing_account signer=GBIZJDCU… seq=282449380236091483 xdr=AAAAAgAAAABRlIxUMyLQEkPaVx5ZxDIgLuW3izpD5+Rxcz7G… | #3 sender_parks_claimable_for_missing_account signer=GBIZJDCU… seq=282449380236091484 xdr=AAAAAgAAAABRlIxUMyLQEkPaVx5ZxDIgLuW3izpD5+Rxcz7G… | #4 sender_reissues_payments signer=GBIZJDCU… seq=282449380236091485 xdr=AAAAAgAAAABRlIxUMyLQEkPaVx5ZxDIgLuW3izpD5+Rxcz7G…

4 · Duplicate Guard: reservePlan bound 100 payout(s), each to its own reservationId (first c48d7444…); a second operator reserving the same plan: reserved=false — same sender + idempotency key can never be sent twice, any batch; without a key, similar payouts only warn for operator confirmation; settle/release address the unique reservationId only, never fingerprint lookup.

5 · Payout Reconciler: see Mass mode below — same core reconcile(), one-to-one matching.

6 · Recovery Simulator: safeToSign=true — #1:success #2:success #3:success #4:success

Final gate · verifyBeforeSigning(): before reserving ok=false (DO NOT SIGN: plan not reserved.) → after binding every payout ok=true, reservations bound=true (100 payouts), blockedSteps=0. Fresh sequences, current conditions simulated safe, guard clear, every payout bound to its reservation — operator may sign, then markSettled(reservationId, hash).

Flow trace: payment_submitted → monitor_stellar_network → outcome_failed → root_cause_analysis → generate_recovery_plan → safe_to_retry_or_fee_bump? → prepare_recovery_action → verify_final_ledger_state → reconciliation_receipt

Receipt: status=recovery_prepared_unsigned · ledger=66142288 · fee_charged=10000 stroops
```

## Batch output (verbatim; synthetic run overwrites sample in same pane)

```
SYNTHETIC 5,000-row CSV (generated in browser, core reconciler): 5000 rows through core analyzeBatch() in 0 ms
summary={"settled":1000,"failed":1000,"missing":3000} rootCauses={"see_diagnose":1000,"unknown_not_proven_settled_or_failed":3000}
intraDuplicates=0 blockedDuplicates=0 rowsNeedingRecovery=4000
planGroups=[{"action":"reissue_payment","rows":1000,"txs":10},{"action":"widen_scan_verify_before_reissue","rows":3000,"txs":30}]
pay-0 GAAAAAAA… 10 XLM -> settled
pay-1 GAAAAAAA… 10 XLM -> failed
pay-2 GAAAAAAA… 10 XLM -> missing
pay-3 GAAAAAAA… 10 XLM -> missing
pay-4 GAAAAAAA… 10 XLM -> missing
pay-5 GAAAAAAA… 10 XLM -> settled
pay-6 GAAAAAAA… 10 XLM -> failed
pay-7 GAAAAAAA… 10 XLM -> missing
```

## Live diagnose output (XDR lines truncated in this log)

```
verdict=failed ledger=66142288 ops=100 healthy=97 failed=3
failureClasses={"op_no_destination":3} memo=claim your (HAX) airdrop source=GBIZJDCUGMRNAESD3JLR4WOEGIQC5ZNXRM5EHZ7EOFZT5RX5MCKHWQT7
op#56 payment 0.0000001 XLM -> GBIEOUGHKQVGRVDSNEWJY6YLEQLBSO75OHDWKELJDNSH6KAM5RE5NQXJ : op_no_destination (paymentNoDestination)
op#74 payment 0.0000001 XLM -> GB7CNPHZ7KCIYG4L7KUZ7Z3GWVDWVWGWPE4H42CEFHULNWBAVWMCZBUY : op_no_destination (paymentNoDestination)
op#95 payment 0.0000001 XLM -> GDRI3YCBF5LSKMGCVNVESPTFAMRPG3OKQTXWSABL2KBFU54Q273RSACC : op_no_destination (paymentNoDestination)
plan steps=4 guardClear=true safeToSign=true
step 1 sender_parks_claimable_for_missing_account signer=GBIZJDCUGMRNAESD3JLR4WOEGIQC5ZNXRM5EHZ7EOFZT5RX5MCKHWQT7 seq=282449380236091490
unsigned XDR: AAAAAgAAAABRlIxUMyLQEkPaVx5ZxDIgLuW3izpD5+Rxcz7G/WCUewAAAGQD63Y3AABgYwAAAAEAAAAAAAAAAAAAAABrNNyCAAAAAQAAABhjbGFpbSB5b3VyIChIQVgpIGFpcmRyb3AAAAABAA…[truncated in log]
step 2 sender_parks_claimable_for_missing_account signer=GBIZJDCUGMRNAESD3JLR4WOEGIQC5ZNXRM5EHZ7EOFZT5RX5MCKHWQT7 seq=282449380236091491
unsigned XDR: AAAAAgAAAABRlIxUMyLQEkPaVx5ZxDIgLuW3izpD5+Rxcz7G/WCUewAAAGQD63Y3AABgZAAAAAEAAAAAAAAAAAAAAABrNNyCAAAAAQAAABhjbGFpbSB5b3VyIChIQVgpIGFpcmRyb3AAAAABAA…[truncated in log]
step 3 sender_parks_claimable_for_missing_account signer=GBIZJDCUGMRNAESD3JLR4WOEGIQC5ZNXRM5EHZ7EOFZT5RX5MCKHWQT7 seq=282449380236091492
unsigned XDR: AAAAAgAAAABRlIxUMyLQEkPaVx5ZxDIgLuW3izpD5+Rxcz7G/WCUewAAAGQD63Y3AABgZQAAAAEAAAAAAAAAAAAAAABrNNyCAAAAAQAAABhjbGFpbSB5b3VyIChIQVgpIGFpcmRyb3AAAAABAA…[truncated in log]
step 4 sender_reissues_payments signer=GBIZJDCUGMRNAESD3JLR4WOEGIQC5ZNXRM5EHZ7EOFZT5RX5MCKHWQT7 seq=282449380236091493
unsigned XDR: AAAAAgAAAABRlIxUMyLQEkPaVx5ZxDIgLuW3izpD5+Rxcz7G/WCUewAOW2QD63Y3AABgZgAAAAEAAAAAAAAAAAAAAABrNNyCAAAAAQAAABhjbGFpbSB5b3VyIChIQVgpIGFpcmRyb3AAAABhAA…[truncated in log]
verifyBeforeSigning: unreserved ok=false -> reserved 100 payout(s) -> ok=true bound=true blockedSteps=0
Fresh sequences, current conditions simulated safe, guard clear, every payout bound to its reservation — operator may sign, then markSettled(reservationId, hash).
receipt=recovery_prepared_unsigned
```

What this proves: the in-browser core (`src/index.mjs`) executed the
full flow — detector, root cause (100 ops, 3 op_no_destination), 4
unsigned planner steps, reservePlan binding 100 payouts with a second
operator blocked (`reserved=false`), simulator safe, final gate
`ok=false` before reserving → `ok=true` after binding. It does not
prove any external user ran it; pilot users remain zero.
