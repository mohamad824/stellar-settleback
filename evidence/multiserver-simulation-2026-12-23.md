# Multi-server simulation evidence — 23 Dec 2026

What was run, on one VM, against a real PostgreSQL 19.0 server
(embedded binaries; the same store semantics run in CI against
`postgres:17`):

## 1. Separate instance processes + network partition + latency

`scripts/multiserver-simulation.mjs` — 8 separate SettleBack instance
*processes* (own pg Pool each) behind two independent TCP proxies
(simulated network paths) sharing one PostgreSQL server:

```
phase1 race: 8 instance processes, one sender+key -> exactly 1 winner, 7 blocked
phase2 partition: proxy B cut -> B instances ECONNREFUSED (fail closed,
  never reserved); A side still exactly 1 winner for a second key
phase3 heal: B retries blocked by the winner's committed reservation
  (no double-pay across the partition boundary)
phase4 latency: 150ms added delay on path A -> exactly 1 winner, third key
final rows: one committed reservation per key (3 keys)
SIMULATION PASSED
```

## 2. Streaming replication + primary kill + standby promotion (failover)

A hot standby was built from the primary (base copy during
`pg_backup_start`, `standby.signal`, `primary_conninfo`) and streamed WAL
(`pg_stat_replication: state=streaming, sync_state=async`;
`pg_is_in_recovery()=true` on the standby). The three simulation
reservations were visible on the standby; a fourth reservation
(`pre-failover-key`) committed on the primary replicated to the standby.
Then the primary postmaster was killed with SIGKILL and the standby
promoted (`pg_ctl promote`, `pg_is_in_recovery()=false`):

```
duplicate pre-failover key blocked after failover: true
post-failover race winners: 1        (4 hosts racing a new key)
settle on promoted standby: true
rows: post-failover-key=settled, pre-failover-key=reserved,
      sim-key-1/2/3=reserved          (nothing lost, nothing duplicated)
```

## Honest scope — what this does NOT prove

- **Not a production multi-server deployment.** Everything ran on one
  VM: separate processes and TCP proxies simulate network paths; there
  were no separate physical hosts, no real WAN partition, no managed
  failover service, no load balancer re-routing live traffic.
- **Replication was asynchronous** (`sync_state=async`) and the
  pre-failover reservation was given time to replicate before the kill.
  With async replication, a primary dying before WAL shipment can lose
  the last committed reservation(s) — a real duplicate-pay window.
  Operators who cannot accept that window must run synchronous commit
  (`synchronous_commit=remote_apply` + `synchronous_standby_names`) or a
  managed HA PostgreSQL; that configuration is operator validation, not
  something this simulation proves.
- Partition behaviour proven here is fail-closed on connection refusal.
  Slow/hung networks (blackhole partitions, asymmetric routing) were
  only approximated by the 150ms latency phase.
- No customer pilot and no independent validation yet. The 1,000-scenario
  benchmark remains synthetic, limited to scenarios we defined — not
  proof against all production conditions.

Reproduce: `SETTLEBACK_PG_URL=postgres://… node
scripts/multiserver-simulation.mjs` (phase 1); the replication/failover
phase needs two PostgreSQL data directories as described above.
