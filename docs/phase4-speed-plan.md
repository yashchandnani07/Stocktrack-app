# StockTrack Phase 4 — Speed + Caching: Phase 1 findings & optimization plan

Measured 21 Dec 2026 (evening IST) against live prod
`https://stocktrack-app-psi.vercel.app` (Vercel `sin1`, Neon Postgres
`ap-southeast-1`) and the code at commit `6f58ef7` on branch
`phase4-speed-pure-inventory`. Read-only: login + GET timing only, no data
mutation. Builder C was editing `src/` concurrently; findings are against
HEAD, not their working tree.

## Measurement caveat (read first)

All timings were taken from the agent VM, which reaches prod through an
HTTPS proxy and is far from `sin1`: TLS handshake alone was 98–240 ms and a
no-database 401 response took ~500–800 ms. Absolute numbers therefore
**overstate** what a phone in Pune sees (Pune→Singapore RTT is far lower).
What transfers reliably:

- **Relative** costs (cold vs warm, serial vs parallel, pooled vs direct).
- **Round-trip counts** in code — every serial client↔server or
  server↔DB hop multiplies whatever the user's RTT is.
- Server-side query cost at current data scale (tiny: 2 businesses,
  17 items, 11 entries, 15 entry lines).

Phase 2 before/after must be measured the same way (same vantage point),
plus ideally one real-device check from Pune.

## Measured timings (prod, from VM)

| Request | Result |
|---|---|
| `GET /` (CDN-cached HTML, 6.3 KB) | 276–347 ms, median 320 ms |
| `GET /api/bootstrap` unauthenticated (401, **zero DB queries**) | 688–728 ms warm; 1,489 ms first hit |
| `POST /api/auth/login` | **8,717 ms first hit (cold)**; then 524 / 546 / 705 / 717 ms |
| `GET /api/auth/me` (1 indexed session query) | 496–868 ms, median 641 ms |
| `GET /api/bootstrap` owner (session + 8 parallel queries, 9,378 B; 1,860 B brotli) | 449–726 ms fresh connections, median 677 ms; **356–408 ms on a reused keep-alive connection** |
| scrypt verify (N=16384, r=8, p=1), local | ~67 ms |

Bootstrap payload sections (uncompressed): items 4,932 B, entries 2,865 B,
categories 739 B, parties 639 B, staff 429 B, permissions 263 B,
counters 183 B, businesses 68 B. Payload size is **not** a current problem
(1.9 KB on the wire); it becomes one only because entries/lines are
unbounded (see root cause 4).

### DB round-trips (VM → Neon, read-only SELECTs, median of 5)

Per-query latency from the VM is ~302 ms direct vs ~222 ms pooled — this is
VM↔Singapore distance, **not** prod server cost (function and DB are both
in Singapore). Useful signals only:

- Pooled host is ~25% faster per query than direct even from afar, and the
  first query on a fresh pool (WS connect + `select 1`) cost 1.35–1.53 s
  from the VM — connection establishment is expensive; pooling and
  connection reuse matter most exactly when cold.
- Bootstrap's 8 queries: ~430–510 ms parallel vs ~1,770–2,050 ms
  sequential (VM numbers). Parallelism already in place is doing real work.
- Pool `max: 5` means 8 parallel bootstrap queries run in two waves; the
  first parallel burst also paid ~1.46 s opening extra WS connections.
- Login's two reads: ~470–590 ms sequential vs ~220–260 ms parallel (VM).

## Root causes, ranked

### 1. Cold start is the real pain: 8.7 s first login
First login after idle took 8.7 s vs ~0.55–0.72 s warm. Stack: Vercel
function cold start + Neon compute resume (autosuspend) + new WebSocket
connection(s) to Neon over the **direct** (unpooled) host + scrypt.
`src/lib/server/db.ts` prefers `DATABASE_URL` (verified: direct host) over
`DATABASE_URL_POOLED` (verified: `-pooler` host) — the pooled connection
exists in env but is never used. Every cold serverless instance opens its
own real Postgres connections (pool max 5) against the direct endpoint:
slowest connect path, and it burns Neon's direct-connection budget under
concurrency. Warm, the per-request floor is dominated by client RTT +
function overhead — an unauthenticated 401 with no DB work costs about the
same as a full bootstrap. Query count is not the warm bottleneck at
current scale; **serial round-trips and cold starts are.**

### 2. Serial client round-trips on every flow (store.tsx)
- **App load:** `GET /api/auth/me` → then `GET /api/bootstrap` (which
  re-runs the same session lookup). 2 serial RTTs before first paint;
  spinner (`AuthGate` "Loading…") blocks on both. No cache of any kind:
  every reload / PWA reopen pays this in full, cold or warm.
- **Login:** `POST /api/auth/login` → `GET /api/auth/me` → `GET
  /api/bootstrap`. 3 serial RTTs. The login response already contains the
  user object; the `/me` call is redundant.
- **Every mutation:** `mutate()` awaits the mutation, then awaits a **full
  bootstrap refetch** before resolving — "correctness over optimism" by
  design (store.tsx:511). Entry save = POST (session query + transaction
  of ~9+N sequential queries) + full bootstrap (session + 8 queries +
  whole dataset). The UI cannot update until both complete. This is the
  single biggest *perceived* slowness in daily use, and it scales with
  dataset size.
- All fetches use `cache: "no-store"`; there is no client cache, no
  persistence, no optimistic update, no stale-while-revalidate anywhere.
  In-SPA navigation is already instant (single in-memory state) — the cost
  is concentrated at load, login, and every save.

### 3. Sequential query chains inside requests
- **Login:** rate-limit count → user lookup → scrypt (~67 ms, keep params)
  → delete login attempts → insert session → **awaited** delete of all
  expired sessions (`createSession`). 5 sequential DB hops + scrypt. The
  expired-session sweep on every login is pure overhead on the hot path.
- **Entry create:** session → advisory lock → business exists → party
  check → fetch items → stock aggregate → counter upsert → duplicate-number
  probe (loop) → insert entry → **one insert per line, sequential**.
  ~9+N sequential hops inside the transaction. Several are mergeable
  (business check is implied by FKs; duplicate probe can rely on the
  unique constraint; lines can be one multi-row insert).
- **Session lookup per request:** one indexed join
  (`sessions.token_hash` is the PK — already optimal). Not a problem per
  se; the waste is calling it 2–3× per user flow via serial endpoints
  (cause 2), not within a request. Per-request memoization would change
  nothing today (each route calls `requireUser` once).

### 4. Bootstrap is unbounded and all-businesses
Owner bootstrap returns **all** entries and **all** entry lines for **all**
businesses, forever, plus an items aggregate that joins every line. Fine
at 11 entries / 9.4 KB; at 5,000 entries it is megabytes and a full-history
aggregate on every load *and after every mutation*. This is the main
scaling cliff. Column trimming (e.g. `createdAt`, static `permissions`)
saves bytes in the noise today; windowing entries is the real fix, but it
touches UI assumptions (reports/stock derived from full entry list) and
needs a product decision — see plan.

### 5. Cache headers: static correct, API wrong-ish
- `/_next/static/*`: `public, max-age=31536000, immutable` ✓ (Next default).
- `/api/bootstrap` (authed): `Cache-Control: public, max-age=0,
  must-revalidate`, `X-Vercel-Cache: MISS`, no `Vary: Cookie`. `public` on
  an authenticated response is incorrect hygiene — currently harmless only
  because max-age=0; it must become `private, no-store` before anyone
  adds caching anywhere near it.
- No service worker exists (`public/` has only `manifest.json` +
  `icon.svg`). The Phase 3 plan doc proposes an SW for offline; coordinate
  so Phase 4 doesn't add a second one. As of this writing Phase 3's SW is
  not in this worktree — **unverified** whether it exists elsewhere.

### 6. Indexes: already good; gaps are future-scale only
Present: `entries(business_id, date desc)`, `entry_lines(entry_id)`,
`entry_lines(item_id)`, `items(business_id)`, `items(business_id,
barcode)`, `parties(business_id)`, `sessions` PK on `token_hash`,
`users` PK (login id), `login_attempts(login_id, attempted_at desc)`.
At current row counts everything is a seq scan anyway. Worth adding for
growth, in order: `entries(added_by_user_id, business_id, date desc)`
(staff bootstrap), `entry_lines(item_id, entry_id)` covering for the stock
aggregate, `items(business_id, name)` for ordered catalog reads. The
task's suggested indexes mostly already exist — do not duplicate.

### Not problems (verified, don't "fix")
- Bootstrap queries are already parallel (`Promise.all`, 8 owner / 7 staff).
- Staff bootstrap is properly filtered server-side; payload is smaller.
- scrypt N=16384 ≈ 67 ms — standard, keep. Dummy-hash timing defence good.
- Region alignment: Vercel `sin1` + Neon `ap-southeast-1` — function↔DB
  RTT is minimal. Moving functions to Mumbai (`bom1`) would put ~60–70 ms
  (estimate) on *every* DB hop to save client RTT; with serial chains
  that's a net loss until chains are cut. Revisit only with measurements.
  (Whether Neon offers a Mumbai region for this account is unverified.)
- Bundle: no dynamic imports, all pages client components, but HTML is
  6.3 KB and assets are immutable-cached; not the bottleneck.

## Phase 2 plan (after Builder C lands; rebase onto their tree first)

Ordered by user-visible win per unit risk. Targets (warm, same vantage
point as above, plus real-device sanity): login <800 ms, bootstrap
<600 ms, entry save <600 ms. Note warm login/bootstrap are already near
target *from the VM*; the wins that matter are cold start, serial RTTs,
and mutation latency — measure those explicitly.

1. **Pooled connection first** (`db.ts`): prefer `DATABASE_URL_POOLED`,
   fall back to `DATABASE_URL`. Verify advisory xact locks + transactions
   behave under PgBouncer transaction pooling (they should; xact-scoped).
   Also evaluate Neon's HTTP driver (`neon()`) for non-transactional
   queries (session, bootstrap reads, login): one HTTPS fetch, no WS
   handshake — usually the fastest cold path on serverless. Keep WS Pool
   only for entry/item transactions. Decide by measurement, not taste.
2. **Collapse serial client flows:**
   - Login returns user **and** bootstrap payload (or store uses login's
     user and goes straight to bootstrap): 3 RTTs → 1–2.
   - App load: single bootstrap call; it already returns session +
     permissions. `/me` only as fallback. 2 RTTs → 1.
   - Mutations return the updated entity + affected counters/stock deltas;
     store patches state locally, **no bootstrap refetch** on success.
     Refetch only on 409/conflict or explicit refresh. (Most mutation
     routes already return the entity — the client just ignores it and
     refetches.)
3. **Hand-rolled SWR cache in the store** (not React Query: the app has
   one normalized bootstrap resource, not many queries; RQ's model and
   ~13 KB gz buy little here and fight the existing store shape).
   - Persist last bootstrap snapshot per user id (localStorage; move to
     IndexedDB if payload grows), paint instantly on load, revalidate in
     background, swap in fresh data.
   - Optimistic mutation patch + rollback on error (entry save feels
     instant; server response reconciles number/stock).
   - Namespace by auth id; logout and 401 clear cache. Staff snapshot
     contains only what staff bootstrap already returns (no prices/stock)
     — same server-side filtering, no new exposure. Flag: cached owner
     data on a shared device is a product/security call for Yash.
4. **Login chain:** parallelize rate-limit count + user lookup; merge
   attempts-delete + session-insert into one statement/CTE; make
   expired-session cleanup probabilistic/fire-and-forget (or a cron),
   never awaited on login. 5 hops → 2.
5. **Entry transaction:** single multi-row line insert; drop business
   existence probe (FK + item/party business checks cover it); rely on
   `unique(business_id,type,number)` + retry-on-conflict instead of the
   probe loop (keep manual-number 409 message); merge party+items
   validation into one query where practical. ~9+N hops → ~5.
6. **Headers:** authed API `Cache-Control: private, no-store` (central in
   `http.ts` handle wrapper); keep static immutable as-is. Consider ETag/
   `If-None-Match` on bootstrap for cheap revalidation (304) once client
   cache exists.
7. **Indexes** (growth, cheap): the three listed in root cause 6, added
   to `schema.sql` idempotently. No others without EXPLAIN evidence.
8. **Bootstrap windowing — decision needed, not assumed:** cap entries to
   a recent window (e.g. latest 200/business) + on-demand history fetch,
   once entry count makes payload >~200 KB. Requires UI/report changes
   (stock totals already server-computed, so feasible). Do not do silently
   in Phase 2; propose with numbers when data grows.
9. **Cold start mitigations beyond pooling:** client cache (3) hides most
   cold loads; remaining first-ever login cold cost is Neon resume +
   function start. Options if still painful: Neon paid always-on compute,
   or a keep-warm ping cron (cost/ToS check first). Present as Yash's call
   with prices — not decided here.
10. **Service worker:** app-shell only, and only if Phase 3 hasn't landed
    one by then — check again at Phase 2 start. Never cache `/api/*`
    responses in the SW (client store cache owns data; SW owns shell).

### Verification for Phase 2
- Same curl script, same vantage: cold (after ≥15 min idle) + warm ×5 for
  login, bootstrap, and entry save against a **non-prod** database (entry
  save must not mutate prod; use a Neon branch or local DB).
- Existing test suites green; staff-permission checks re-run after any
  bootstrap/cache change (cache must never leak owner data to staff).
- Report before/after honestly with the VM-vantage caveat intact.
