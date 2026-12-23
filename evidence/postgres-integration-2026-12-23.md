# PostgreSQL integration evidence — 23 Dec 2026

Real PostgreSQL server (not pg-mem): PostgreSQL 19.0 embedded binaries,
run locally in the build VM; the same test runs in CI against a
`postgres:17` service container (`.github/workflows/ci.yml`,
job `postgres-integration`).

Command: `SETTLEBACK_PG_URL=postgres://… npm run test:postgres`
(`test/postgres.integration.test.mjs`)

Result:

```
postgres server_version=19.0
race: 8 concurrent pools (simulated hosts, one machine), winners=1
rollback: uncommitted insert freed the key; settled record survived cross-host release attempts
✔ postgres integration: real server, concurrent pools (simulated hosts, one machine), settle/release, rollback
tests 1, pass 1, fail 0
```

Covered: 8 separate connection pools (hosts) racing one
sender + idempotency key → exactly one reservation wins the
`UNIQUE(sender, idempotency_key)` constraint; recurring salary (new key)
and other sender (same key) pass; conditional settle/release across
hosts (settled never released or overwritten); connection destroyed
mid-transaction → server rollback frees the key.

Honest scope: this proves the store semantics against a real PostgreSQL
server with concurrent connections on one machine. It is not a live
multi-host production deployment (separate servers, network partitions,
failover) — that remains operator validation. No customer pilot and no
independent validation yet.
