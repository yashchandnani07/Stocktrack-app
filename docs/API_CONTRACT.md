# StockTrack Phase 2 — API contract (locked by coordinator)

All JSON is camelCase, mirroring `src/lib/types.ts`. Errors: HTTP status +
`{ "error": "human message" }`. Success mutations: `{ "ok": true, ... }`.
NEVER print/log/commit credential values. DB creds only from `.env.local`.

## Auth
- `POST /api/auth/login` {id, password} → sets httpOnly cookie `st_session`
  (random token; only its SHA-256 hash stored in `sessions` table; 30-day expiry).
  Wrong id/password → 401 `{error:"Incorrect id or password."}` (same either way).
  Rate limit: 10 failed attempts per login id per 10 minutes (`login_attempts`
  table) → 429 with a calm wait message; successful login clears attempts.
- `POST /api/auth/logout` → clears cookie + deletes session row.
- `GET /api/auth/me` → `{user:{id, role:'owner'|'staff', staffId, displayName}}` or 401.
- Passwords: Node `crypto.scrypt`, stored `scrypt:<saltHex>:<hashHex>`, timingSafeEqual.
- No new required env vars (Yash already set Vercel env). DB sessions, no JWT secret needed.

## Bootstrap (keeps frontend store shape)
`GET /api/bootstrap` → role-filtered full state:
```
{ businesses, categories, items, parties, staff, entries, counters,
  currentBusinessId, session:{role, staffId, authId}, permissions }
```
- Owner: everything, all businesses. Items include `availableStock`, `totalIn`,
  `totalOut` computed server-side. Entries include lines with rates.
- Staff: only assigned business; items WITHOUT prices/stock fields (id, businessId,
  categoryId, name, barcode, unit only); categories of that business (no counts
  needed client-side); parties id+name only; staff list = only self (id,name,role,
  businessId); entries = own only (addedBy = their name), lines qty only (rate: 0
  or omitted — frontend must not render money for staff); counters only for
  store_in/store_out of assigned business.
- `permissions` object same shape the UI already uses (see CONTRACT.md).

## Mutations (all server-side permission-checked; staff violations → 403)
- Categories: `POST /api/categories` {businessId,name} · `PATCH /api/categories/[id]` {name} · `DELETE /api/categories/[id]` (owner only)
- Items: `POST /api/items` · `PATCH /api/items/[id]` · `DELETE /api/items/[id]`
  (owner only; delete blocked 409 if item used in entries)
- Parties: `POST /api/parties` · `PATCH /api/parties/[id]` · `DELETE /api/parties/[id]` (owner only)
- Staff: `POST /api/staff` {name,phone} · `PATCH /api/staff/[id]` {name?,phone?,role?,businessId?} · `DELETE /api/staff/[id]` (owner only; cannot delete owner row / self)
- Entries: `POST /api/entries` {businessId,type,partyId,lines:[{itemId,qty,rate}],date?,note?,number?}
  · `PATCH /api/entries/[id]` (owner only) · `DELETE /api/entries/[id]` (owner only)
  - Staff may POST only type store_in/store_out, businessId = assigned, partyId null
    or existing party of that business, rate ignored (server sets from item price:
    store_in→purchasePrice, store_out→salePrice). addedBy forced to staff name.
  - Owner addedBy forced to "Owner". Client-sent addedBy always ignored.
  - Transactional: counter increment + entry + lines + oversell/negative-stock
    check in ONE transaction (advisory xact lock per business). Oversell → 409
    with staff-safe message (no available qty leaked to staff; owner may see qty).
  - Manual number override: validate uniqueness (business,type,number) → 409 on dup.
  - Edit/delete (owner): recompute stock effect; block if result drives any item negative → 409.
- No reset-demo endpoint in production. Test reset = seed script only.

## DB additions to schema.sql
- `users(id text PK, password_hash text, role text check owner/staff, staff_id text refs staff, display_name text)`
- `sessions(token_hash text PK, user_id text refs users on delete cascade, expires_at timestamptz)`
- entries.added_by stays display name (matches UI/tests); also add
  `added_by_user_id text` for robust own-entries filtering.
- Keep existing tables/view. schema.sql must be idempotent (`if not exists`).

## Seed (scripts/seed.mjs, idempotent, `--reset` truncates first)
Replicates src/lib/seed.ts exactly (ids, counters, entries, dates relative to
seed day). Users: owner login + staff login, passwords read from env
`SEED_OWNER_PASSWORD` / `SEED_STAFF_PASSWORD` at seed time only (builder reads
current demo values from src/lib/credentials.ts, passes via env, never commits
or prints them; then credentials.ts is deleted).
Test DB: seed script accepts `DATABASE_URL` override; tests use a separate
database (create `stocktrack_test` if permitted) or `--reset`+reseed of a
dedicated test schema — builder documents chosen approach in README.

## Frontend
- Store keeps same `useStore()` shape/actions/selectors; persistence = API.
  Actions become async; UI surfaces errors as before. Optimistic update optional;
  correctness first: await API, then refetch bootstrap (or merge response).
- Remove View-as switcher entirely (production correctness). Settings shows
  logged-in user + Log out. Business switcher owner-only (staff locked).
- Loading state on first bootstrap; error state with Retry if API unreachable.
  Login screen visually unchanged. No UI redesign.
