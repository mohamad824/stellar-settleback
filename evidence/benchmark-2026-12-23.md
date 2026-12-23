# SettleBack scenario benchmark — 23 Dec 2026

1000 scenarios, 1450/1450 checks passed (reconcile and planner scenarios assert 2 checks each; scenarios and checks are different units) across guard identity, reconciliation ambiguity, planner aggregation/intra-plan, simulator honesty. Deterministic seeded synthetic scenarios (seed 20261223), run `node bench/scenarios.mjs`. Not traction; failures published as-is.

- guard: 400 scenarios, 400/400 checks
- reconcile: 300 scenarios, 600/600 checks
- planner: 150 scenarios, 300/300 checks
- simulator: 150 scenarios, 150/150 checks
