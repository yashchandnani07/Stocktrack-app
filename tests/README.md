# StockTrack tests — fast recipe (Phase 4)

```bash
export TEST_OWNER_ID=<owner login id>  TEST_OWNER_PASSWORD=<...>
export TEST_STAFF_ID=<staff login id>  TEST_STAFF_PASSWORD=<...>
node tests/run-all.mjs              # all 10 suites, concurrency 3
node tests/run-all.mjs login items  # subset
node tests/run-all.mjs --concurrency 2 --keep-dbs
```

The runner prepares one logical-clone database per suite in parallel
(`scripts/test-db.mjs`, template seeded once per schema/day/login
change), starts each suite's server on a dynamically allocated free
port with **both** `DATABASE_URL` and `DATABASE_URL_POOLED` pointed at
its test database (the app prefers pooled — swapping only
`DATABASE_URL` silently serves pooled production), runs suites with a
concurrency cap, writes per-suite logs to `tests/logs/`, prints a
summary table, and drops the run's databases afterwards.

Single-suite manual recipe still works: `node scripts/test-db.mjs
<feature>` (logical clone; falls back to in-place reseed if that
database is in use), start the server against it with both env vars
swapped, then `STOCKTRACK_URL=http://localhost:<port> node
tests/test-<feature>.mjs`.

## Measured (21 Dec 2026, agent VM -> Neon Singapore)

| Step | Before | After |
|---|---|---|
| Seed one suite DB | 31-47s (`seed.mjs`, ~75 sequential queries) | ~1.3s logical clone (3.5-5s under parallel load) |
| Seed 7 suite DBs | ~245s sequential; ~130s *each* if seeded in parallel | ~8s wall, all parallel (template warm) |
| Template seed | n/a | 30-40s, once per schema/day/login change |
| `CREATE DATABASE ... TEMPLATE` | ~9s each, serialized, fails if template touched | not used |
| Fixed sleeps in suites | 81 sleeps, ~34s total | 4 deliberate waits left (observation windows / poll interval); rest are condition waits (`waitForDomStable`/`waitForBodyText` in harness) |
| Login role check | extra `/api/auth/me` round trip per login | read from login response `{ok,user,bootstrap}` |

VM load from concurrent agents dominates suite wall time on this box
(load average 35-66 during measurement, 19 Next servers); database
setup and parallelism are the wins that hold regardless.

## PGlite verdict (evaluated, not adopted)

Prototype with `@electric-sql/pglite` in isolation: schema applies in
124ms (after handling the `pgcrypto` extension line — nothing uses
pgcrypto; it needs the contrib import), 75 sequential inserts in 45ms,
`item_stock` view ~2ms, advisory xact locks work. Queries are
100-400x faster than Neon RTT from the VM. Blockers: PGlite init is
5.4-7.3s per instance on this VM, and the app connects via the Neon
HTTP/WS drivers, neither of which speaks to PGlite's socket server
(plain pg wire protocol). Adopting it needs a `src/` change (a `pg`
driver path for local test URLs, type-parity checks) plus a 28MB
dependency — worth doing as a follow-up if suite time still hurts
after the runner, with Neon kept for one smoke suite. It is not a
test-infra-only change, so it was not forced here.
