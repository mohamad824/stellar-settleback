# SettleBack pilot-kit receipt

> operator-run self-serve pilot kit — NOT a customer pilot, NOT traction, NOT independent validation.

- Generated: 2026-12-23T10:26:18.671Z · mode: live Horizon mainnet (read-only)
- Case tx: `890a4c02557fc5dc57f16b18f132ae49d297154792a793d76ced785f1814efae` (ledger 66142288, verdict **failed**)
- Operations: 100 (97 healthy, 3 failed)
- Failure classes: {"op_no_destination":3}
- Recovery plan: 4 unsigned step(s), every step requires human approval, 0 signatures
- Reconciliation (published sample CSV (real destinations from the public batch) vs recorded on-chain fixture): {"failed":1,"missing":2}

## Final gate (reservePlan → verifyBeforeSigning)

**DRAFT — final gate NOT passed: DO NOT SIGN**

- Gate verdict: ok=false — DO NOT SIGN: stale sequence.
- Reservations: Reserved 100 payout(s). Verify with these reservationIds, sign, then markSettled(reservationId, hash) per payout. (guard store: persistent file evidence/pilot-live-2026-12-23/guard-state.json (not published in repo; reservations were released when the gate failed) (single-host; use a transactional store for multi-host))
- Reservation IDs: `52d3fa1e-114d-4349-8a0c-fe759a6be847`, `e4489981-8757-41df-8126-637b591efab8`, `eccadc72-524e-4442-ad60-4c268e44aff5`, `4920a2a5-c673-400d-b3d8-5291ac34efe3`, `eecdb89c-faae-487a-8e6c-88787996de5b`, `b73d5947-8d21-4c26-a256-78c56f20e9e8`, `3bb99ee3-a69b-436a-8be3-950cd123ca68`, `bafe4ab5-e710-4f73-bd8f-0abde116ff54`, `7227275c-e452-4f26-a164-d780813f9db3`, `7c6968bc-e9ac-446a-abce-0fb6a556960c`, `84e4cbab-0932-49aa-8230-23b6552a9b7f`, `320ce115-63d5-43a4-8693-59ae11301cff`, `71d18f11-2751-4c36-aeea-114bfb3f94ea`, `a28eb8b6-e385-49ef-87be-4dd895c913ae`, `bbf7ede5-c4a5-449b-8ac0-9746355e9b8d`, `024740dd-770c-4553-9bdd-1df2188d236f`, `990c8e6c-35c0-43cc-8857-50e6f0cb0822`, `adab5100-e83f-4cc5-bbf6-8a022a2a7731`, `d359247c-d5b3-4436-ad73-575364380d43`, `56883d16-76bb-4f3a-9709-50795e109879`, `5c8cc20f-1e6d-4f03-9ec1-e741c6967f23`, `a356fab7-39ab-483b-867f-1df46ac6a49c`, `8f3a09fb-7d30-4795-af89-cbd658c92a7c`, `73075fcc-01c1-4398-8ea8-99f83aff4ba5`, `7886f5ff-906d-4ee7-baa9-44bcbcceb385`, `d2a16c0c-1118-478c-b6db-a47a00f8965d`, `976a3718-2733-40c3-a549-99564507a583`, `beaf0b63-fa4c-4848-82c3-bb8fcec57a20`, `885ad6bc-5de0-4ded-ad6b-de26b3fdbec5`, `2af65a66-af45-4c9e-ac5a-41d4df322511`, `24dd0527-9fe2-4f4f-86cb-f4975d9dce7f`, `55f88b87-c38c-45c6-983e-ec2d2932299e`, `98cdd333-e5fb-4afe-a87d-eec0e65755aa`, `b7dd00a0-3277-419f-be75-f10f2f482fd3`, `b95d522c-f3cf-499d-b6cb-54a5fa6d0e91`, `97b29166-839c-4e74-9814-bdbcf5fdf0f2`, `e32d5bad-709a-4897-8b89-ed1af2ff21c0`, `7d400cd2-b92a-4ed8-a0c6-96f8baf3bf91`, `897b0004-a693-4dd6-a260-071f4a26da1f`, `93128163-43a0-4b91-9c78-7b59fc256ff7`, `5660b2f6-593c-4eb3-9565-4087aa2214c5`, `91ff32ea-19bb-4741-ba03-c2622d09219c`, `c2152ea7-fce0-4828-9e62-83975d12c1b1`, `5f15e31b-3dbc-4f60-8177-737010746198`, `9f16a4a5-d126-4cc8-b0e8-163266ccfdef`, `39c07ffe-e71f-42e6-a8f9-ec5fd58e31d2`, `90a8f448-f26d-4ab9-b1ac-a61c37f4557c`, `33f987b3-3022-4c18-9991-f1a8360e19f0`, `4b37d196-91d5-432b-a7fe-71ccacbeb5f7`, `2e2311c2-0bde-4bbc-827e-a432f54dd171`, `27e172f3-0872-4fcf-9b46-53bbd7fd2979`, `22d2225d-4f4f-484e-8470-5ebe1f97bed3`, `3348509c-8a79-4afe-aeea-95dc53d9d5b4`, `163b964a-61ab-4901-a7fb-e177f3713d45`, `afa31d15-3a23-4a61-80ff-5f6abb95ecdb`, `d202715a-2692-4d26-9c69-c1c891d9d76e`, `92b8df4c-1aae-40e3-889a-c380841c427c`, `2f1ad3c3-3264-453f-849d-e4f991cceea5`, `b73acba5-73bf-497e-9c5b-cafb00ee2e65`, `269adaea-3c63-4fb6-a2d4-0c6b35a86a11`, `95fab55c-fc10-4706-983f-79692c274194`, `ddd2c366-daeb-4433-85f5-6d720dc55f31`, `92c080df-1660-4a35-a0c7-6f3850940724`, `9e888043-196e-4128-987a-ad3dcedd0bbb`, `6dba59cb-dd65-4bc6-a37c-b77a00821099`, `0594a87e-3937-4cdd-a3fa-0f4812d18756`, `0abe69c2-1b59-485d-a914-68d28d4a2c30`, `7ee7658c-2be5-4044-9ec4-35bb7472b86f`, `18f92b31-352e-4b50-a1a3-4973f58a0b9a`, `c21cd26f-6bd4-4ac2-8e80-dfa6ecb1faed`, `23b60b76-294b-4b87-8c11-350cd325fe21`, `a87bce25-055d-4962-ba19-78614d8fd284`, `fc99be8f-21ca-4993-be4b-514b89d5d4f9`, `1edc688e-9c86-4386-83cf-762c5eb451ba`, `351fc6cc-323d-48e6-95d1-1dc3b36c2fad`, `799208aa-3ada-41e2-83c0-d5770bee336b`, `cf7b28c9-f674-45ec-916d-97f350847553`, `4bf39bf3-ddd3-4f2a-a758-42c060a7a830`, `11c6642f-10fe-4a8c-943e-1a642d6b953e`, `c74168d6-009a-42a7-8ee7-2230a71b15d1`, `66f7a645-e2e4-48fb-85e0-372153559e17`, `bd08630e-c8a4-4799-8e12-bad25cd1dea3`, `c52b56d0-bd25-4bd3-a175-d737ea80eccd`, `9c61aef5-3fd3-4bd8-8b7a-05eeab728022`, `5b23209d-8116-43c0-b229-a12640c66319`, `f263b21c-963e-429b-90ae-8578f6bc60a0`, `8fda8081-89e2-48b3-a7aa-8f0c216335cd`, `a686ff22-3f1c-4479-80fe-53bfde2c1144`, `b08511f3-1f74-47d5-ac12-c150661c0a8f`, `901e4636-830f-47b0-a845-7537e93cbcd6`, `65625298-6704-4217-9c02-2ef68ebe7d50`, `b1f7300d-44f9-45b2-a192-1a33b298b31d`, `4ce7ba38-77a7-4731-85ec-c8f30fcf7647`, `82888bc7-5f62-44b9-b77f-0cb499e6374b`, `1b82e0af-fab1-4ade-a5b7-47d75e78dae5`, `56ca92e1-ce6f-412d-a701-482f2c3387c2`, `71056a05-1942-414c-8c1d-e6e10ee4acc9`, `59acc991-5b56-48c4-8b6b-5282090da744`, `8c9d8f90-238c-411e-ae30-c567e916989e`, `3c28aea2-7c0f-4165-b285-2e0745eef439`
- Reservation lifecycle: final gate failed, so this run's 100 reservation(s) were released — the DRAFT plan does not lock the payouts; rebuild, re-reserve, re-verify. Settled records are never released.
- Sequence freshness: fresh=false — DO NOT SIGN: 4 step(s) stale. Rebuild the plan against current sequences first.
- Simulation: safeToSign=true (step 1: success; step 2: success; step 3: success; step 4: success)
- Duplicate Guard: clear=true, blocked=false, needsConfirmation=false
- The XDR below is a DRAFT for review only. Fix the gate reasons above, rebuild against current sequences, reserve, and re-verify before anyone signs.

## Recovery steps (unsigned XDR — DRAFT, DO NOT SIGN)

1. **sender_parks_claimable_for_missing_account** — signer `GBIZJDCUGMRNAESD3JLR4WOEGIQC5ZNXRM5EHZ7EOFZT5RX5MCKHWQT7` · sequence 282449380236091470 · XDR 248 chars
2. **sender_parks_claimable_for_missing_account** — signer `GBIZJDCUGMRNAESD3JLR4WOEGIQC5ZNXRM5EHZ7EOFZT5RX5MCKHWQT7` · sequence 282449380236091471 · XDR 248 chars
3. **sender_parks_claimable_for_missing_account** — signer `GBIZJDCUGMRNAESD3JLR4WOEGIQC5ZNXRM5EHZ7EOFZT5RX5MCKHWQT7` · sequence 282449380236091472 · XDR 248 chars
4. **sender_reissues_payments** — signer `GBIZJDCUGMRNAESD3JLR4WOEGIQC5ZNXRM5EHZ7EOFZT5RX5MCKHWQT7` · sequence 282449380236091473 · XDR 7400 chars

## Verify it yourself

- Horizon: https://horizon.stellar.org/transactions/890a4c02557fc5dc57f16b18f132ae49d297154792a793d76ced785f1814efae
- Re-run: `node scripts/pilot-kit.mjs` (live) or `--offline` (recorded fixture, same diagnosis; offline XDR is always DRAFT because current sequences/state cannot be fetched)
- Full evidence reproduction: `npm run reproduce` (see docs/VALIDATION.md)

Pilot status, stated plainly: no customer pilot and no independent validation exist yet.
This receipt proves the mechanism runs end-to-end on real mainnet data — nothing more.
