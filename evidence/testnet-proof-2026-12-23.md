# Testnet recovery proof — 23 Dec 2026 (operator-run, not traction)
Ephemeral friendbot accounts; SettleBack built unsigned XDR. The private key
never enters SettleBack: an ephemeral keypair in the same operator process,
outside the product, signed and submitted to Horizon testnet. This proves the
non-custodial technical flow only — it is not a third-party audit, and there
is no independent validation or customer pilot yet.
Scenario: two op_no_destination payments 5 + 7 XLM to a missing account
aggregated into one 12 XLM claimable park + one 3 XLM re-issue.
verifyBeforeSigning: ok (fresh sequence, simulation safe, guard clear).
- sender GCN3IIOAZODDACI3XV2M2YJKWOQU34YLB4KYYK36335HPQ5TT5QFQJQY
- claimable park tx c5696a76c6b6a108909c85991a2c9cb2e5c64a0c8e5580d810d907893cc4ddc1 ledger 6396203
- re-issue tx 6ae3b39ff45afc25783c7e4f1ee25db837395c8c272841971e13dd13badebb1c ledger 6396204
Reproduce: node bench/testnet-proof.mjs (new ephemeral accounts each run).
