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
  `totalOut` computed server-side, plus `lowStockThreshold` (number or null;
  low = 0 < availableStock <= threshold, out = availableStock <= 0).
  Entries include lines with rates.
- Staff: only assigned business; items WITHOUT prices/stock/threshold fields (id, businessId,
  categoryId, name, barcode, unit only); categories of that business (no counts
  needed client-side); parties id+name only; staff list = only self (id,name,role,
  businessId); entries = own only (addedBy = their name), lines qty only (rate: 0
  or omitted — frontend must not render money for staff); counters only for
  store_in/store_out of assigned business.
- `permissions` object same shape the UI already uses (see CONTRACT.md).

## Mutations (all server-side permission-checked; staff violations → 403)
- Categories: `POST /api/categories` {businessId,name} · `PATCH /api/categories/[id]` {name} · `DELETE /api/categories/[id]` (owner only)
- Items: `POST /api/items` · `PATCH /api/items/[id]` · `DELETE /api/items/[id]`
  (owner only; delete blocked 409 if item used in entries). Item names are
  unique per business (case-insensitive index) — duplicate create/rename →
  409 `An item named "…" already exists in this business.`
  Both accept optional `lowStockThreshold` (number >= 0, or null/"" for no
  alert; PATCH omitting it keeps the existing value).
- CSV import: `POST /api/items/import` (owner only; staff -> 403)
  `{businessId, duplicateMode: "update"|"skip", rows: [...]}`. Rows are
  parsed client-side (`src/lib/csv.ts`, papaparse) for preview and
  re-validated server-side with the same rules; cap 2,000 rows (2 MB file
  cap client-side). Columns: name (required), category (auto-created,
  case-insensitive reuse), unit, opening_stock, barcode,
  low_stock_threshold — pure inventory, no price columns (unknown/price
  columns in a file are ignored). Duplicate match: barcode, else
  case-insensitive name; update overwrites category/unit/barcode/threshold
  but opening_stock only when the item has no entries (else kept, counted
  as `stockKept`). One transaction, all-or-nothing. Response:
  `{ok, created, updated, skipped, stockKept, categoriesCreated,
  categoryNames, issues: [{rowNumber, reason}]}`.
- Parties: `POST /api/parties` · `PATCH /api/parties/[id]` · `DELETE /api/parties/[id]` (owner only)
- Staff: `POST /api/staff` {name,phone} · `PATCH /api/staff/[id]` {name?,phone?,role?,businessId?} · `DELETE /api/staff/[id]` (owner only; cannot delete owner row / self)
- Entries: `POST /api/entries` {businessId,type,partyId,lines:[{itemId,qty,rate}],date?,note?,number?,clientId?}
  - Offline write-queue (Phase 3 Option A): `clientId` is a client-generated
    UUID stored in `entries.client_id` (unique partial index). Re-submitting
    the same `clientId` as the same login → 200 `{duplicate:true}` with the
    existing entry, stock counted once; another login's `clientId` → 409
    `code:"duplicate"` with no entry data. Server assigns the entry number
    at sync; device-recorded `date` is kept (absurd future dates clamped).
    Oversell → 409 `code:"oversell"`; owner `details:{itemId,available,requested}`,
    staff `details:{itemId}` only (no quantities). Warehouse violation →
    403 `code:"forbidden"`. Client queues only store_in/store_out offline
    (IndexedDB outbox per login), syncs FIFO on launch/online/visibility/
    manual tap + Background Sync (Chromium); 409/403/400 → needs-attention
    on device, network/5xx → backoff retry. Service worker `public/sw.js`
    caches the app shell (versioned), never API responses; bootstrap is
    cached per login in IndexedDB (already permission-filtered).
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
