# Two-host (network namespace) simulation evidence — 23 Dec 2026

Host A and host B ran in **separate Linux network namespaces** (separate
network stacks, interfaces, IPs 10.77.0.12/13, routes; veth pairs to a
bridge) against a real PostgreSQL 18.7 primary + streaming-replication
standby, on a GitHub Actions runner
(`.github/workflows/two-host-simulation.yml`, run 51306067584;
`scripts/two-host-simulation.mjs`). The build VM's sandbox blocks TCP
from nested network namespaces, so the evidence run is the CI runner —
same script, reproducible via workflow_dispatch.

```
phase1 race across namespaces, same sender+key
  A reserved, B refused -> exactly 1 winner across two netns hosts
phase2 partition: veth-B link down (real link partition)
  B connection timeout, never reserved (fail closed);
  A reserves second key during partition
phase3 heal: veth-B link up, B retries partitioned key
  B blocked by A committed reservation (no double-pay)
phase4 failover: SIGKILL primary, promote standby
  pre-failover key still blocked on promoted standby
  post-failover race exactly 1 winner; settle works
final rows: twohost-key-1=reserved, twohost-key-2=reserved,
  twohost-key-3=settled
TWO-HOST SIMULATION PASSED (simulation, not production deployment)
```

Honest scope: **simulation of two hosts on one runner, not a production
multi-host deployment** — no separate physical servers, no WAN, no
managed HA/failover service, no load balancer. Replication is
asynchronous (standby given time to catch up before the kill): a primary
dying before WAL shipment can lose the last committed reservation(s);
synchronous commit is operator configuration. No independent
reproduction and no customer pilot yet — this does not change that.
