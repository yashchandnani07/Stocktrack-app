# StockTrack — API contract

**Pure inventory (Phase 4): quantities only.** The only entry types are
`store_in` (Stock In) and `store_out` (Stock Out). No payload — for either
role — carries price, rate or amount fields, and parties are a plain
name/phone reference with no type or balance.

All JSON is camelCase, mirroring `src/lib/types.ts`. Errors: HTTP status +
`{ "error": "human message" }`. Success mutations: `{ "ok": true, ... }`.
NEVER print/log/commit credential values. DB creds only from `.env.local`.

## Auth
- `POST /api/auth/login` {id, password} → sets httpOnly cookie `st_session`
  (random token; only its SHA-256 hash stored in `sessions` table; 30-day expiry)
  and returns `{ok, user, bootstrap}` — the full bootstrap payload in the same
  response, so login is one client round trip (no /me + bootstrap chain).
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
  currentBusinessId, session:{role, staffId, authId},
  user:{id, role, staffId, displayName} }
```
- Owner: everything, all businesses. Items include `availableStock`, `totalIn`,
  `totalOut` computed server-side, plus `lowStockThreshold` (number or null;
  low = 0 < availableStock <= threshold, out = availableStock <= 0).
  Entry lines are `{itemId, qty}`.
- Staff: only assigned business; items WITHOUT stock/threshold fields (id, businessId,
  categoryId, name, barcode, unit only); categories of that business (no counts
  needed client-side); parties id+name only; staff list = only self (id,name,role,
  businessId); entries = own only (addedBy = their name), lines `{itemId, qty}`;
  counters only for store_in/store_out of assigned business.
- No `permissions` object (Phase 4 speed): the client derives it from
  session + staff row; server-side enforcement is unchanged. Owner items
  also omit `createdAt`. All API responses carry
  `Cache-Control: private, no-store`.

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
  Sample file: `GET /sample-items.csv`.
- Parties: `POST /api/parties` · `PATCH /api/parties/[id]` · `DELETE /api/parties/[id]` (owner only)
- Staff: `POST /api/staff` {name,phone} · `PATCH /api/staff/[id]` {name?,phone?,role?,businessId?} · `DELETE /api/staff/[id]` (owner only; cannot delete owner row / self)
- Entries: `POST /api/entries` {businessId,type,partyId,lines:[{itemId,qty}],date?,note?,number?,clientId?}
  · `PATCH /api/entries/[id]` (owner only; full line set — added lines are
  accepted and stock/oversell checks cover them) · `DELETE /api/entries/[id]`
  (owner only). Any other `type` value → 400.
  - Staff may POST only type store_in/store_out, businessId = assigned, partyId null
    or existing party of that business. addedBy forced to staff name.
    Staff PATCH/DELETE → 403.
  - Owner addedBy forced to "Owner". Client-sent addedBy always ignored.
  - Transactional: counter increment + entry + lines + oversell/negative-stock
    check in ONE transaction (advisory xact lock per business). Oversell → 409
    `{error, code:"oversell", details}` with staff-safe message (no available
    qty leaked to staff, in message or details; owner may see qty).
    Staff wrong-warehouse → 403 `code:"forbidden"`.
  - Offline idempotency: optional `clientId` (client UUID, <=128 chars) is
    stored on the entry (`entries.client_id`, partial unique index).
    Re-submitting the same clientId from the same login returns the existing
    entry with 200 + `duplicate:true` (stock counted once); another login's
    clientId → 409 `code:"duplicate"`, no data leaked. Device-recorded dates
    more than 24h in the future are clamped to now.
  - Manual number override: validate uniqueness (business,type,number) → 409 on dup.
  - Edit/delete (owner): recompute stock effect; block if result drives any item negative → 409.
- No reset-demo endpoint in production. Test reset = seed script only.

## Activity log (owner-only Activities tab)
- `GET /api/activities` — owner ONLY (staff → 403, logged-out → 401).
  Read-only: no POST/PATCH/DELETE exists, so log rows cannot be created,
  edited or deleted through the API or UI. Retention: keep everything.
  Params: `actor` (actor_user_id), `action` (group: `stock`,
  `entry_changes`, `items`, `categories`, `parties`, `staff`, `import`,
  `checks`, `login` — or an exact action id), `range`
  (`today`|`week`|`all`, IST boundaries), `q` (free-text search),
  `cursor` (keyset paging by id), `limit` (default 50, max 100).
  Response `{ok, activities, nextCursor, total, actors}`; each row has
  `createdAt` (server time; UI displays IST), `actorName`, `actorRole`,
  `action`, `entityLabel`, `businessName`, plain-words `summary`,
  what-changed `detail`, and `href` (tap target; null when the entity
  no longer exists — checked server-side per row, so earlier rows for
  a since-deleted entry/item/party/category/staff do not link to a
  dead page; those rows carry `entityDeleted: true` and stay readable
  from their snapshots). UI action chips filter Stock In
  (`entry.stock_in`) and Stock Out (`entry.stock_out`) separately.
- Table `activity_logs` (schema.sql, idempotent, no FKs — names/labels
  are snapshotted so rows survive entity/staff deletion). No backfill:
  logging starts when the table is created.
- COMPULSORY LOGGING RULE: every successful mutation writes exactly
  one activity row server-side in the SAME transaction (or same single
  SQL statement) as the mutation, via `src/lib/server/activity.ts`
  (`logActivity(client, user, event)` inside `withTransaction`, or
  `activityInsertSql(...)` as a CTE fed by the mutation CTE). A logging
  failure rolls the mutation back — never log fire-and-forget or after
  responding. Actor identity comes from the session, never the body.
  Covered: `entry.stock_in`, `entry.stock_out`, `entry.edit`,
  `entry.delete`, `item|category|party|staff .create/.edit/.delete`
  (staff edits include role/warehouse changes), `import.csv` (one row
  per import with counts; per-item changes inside are covered by it),
  `auth.login`, `auth.logout`. Not logged: theme/font-size (device
  local), failed logins (`login_attempts` covers those), reads,
  idempotent offline entry re-syncs (no new entry), imports with zero
  valid rows (nothing written).
- Transfer checker hook-in: when the check-submit endpoint lands, call
  `logActivity(client, user, {action: "transfer_check.submit",
  entityType: "entry", entityId, entityLabel: entryNumber, businessId,
  summary: "<actor> checked OUT123 — matched|mismatch", detail: ...})`
  as the last step of its transaction. The `checks` filter group and
  the Activities UI already handle the action id.

## Pure-inventory migration (in schema.sql, idempotent)
Applying `schema.sql` to a pre-Phase-4 database converts it in place:
legacy purchase entries → `store_in`, legacy sale entries → `store_out`
(quantities, lines and human numbers preserved; a number that would clash
with an existing Stock In/Out number gets an `-old-<id>` suffix), item
price columns, entry-line rate and party type are dropped, legacy entry
counters are deleted, and the entry-type check allows only
store_in/store_out. Re-running is a no-op. Fresh databases are created
directly in the pure-inventory shape.

## DB additions to schema.sql
- `users(id text PK, password_hash text, role text check owner/staff, staff_id text refs staff, display_name text)`
- `sessions(token_hash text PK, user_id text refs users on delete cascade, expires_at timestamptz)`
- entries.added_by stays display name (matches UI/tests); also add
  `added_by_user_id text` for robust own-entries filtering.
- Keep existing tables/view. schema.sql must be idempotent (`if not exists`).

## Seed (scripts/seed.mjs, idempotent, `--reset` truncates first)
Demo data: same ids, counters and quantities as before, Stock In/Stock Out
entries only, no prices (dates relative to seed day). Users: owner login + staff login, passwords read from env
`SEED_OWNER_PASSWORD` / `SEED_STAFF_PASSWORD` at seed time only (builder reads
current demo values from src/lib/credentials.ts, passes via env, never commits
or prints them; then credentials.ts is deleted).
Test DB: seed script accepts `DATABASE_URL` override; tests use a separate
database (create `stocktrack_test` if permitted) or `--reset`+reseed of a
dedicated test schema — builder documents chosen approach in README.

## Frontend
- Store keeps same `useStore()` shape/actions/selectors; persistence = API.
  Phase 4 speed: load paints a per-user localStorage snapshot instantly and
  revalidates with one bootstrap call (stale-while-revalidate; 24h max age;
  cleared on logout/401/different user). Mutations patch state optimistically
  and reconcile with the returned entity — no bootstrap refetch; exact
  rollback on failure, background resync on 409. Entry create also returns
  `counters` for exact next-number patching.
- Offline write-queue (Phase 3): Stock In/Out entries created offline (or
  dropped mid-save) queue in IndexedDB (`stocktrack-offline`, outbox store,
  namespaced per login, pure-inventory payloads only) and sync FIFO on
  launch/online/foreground/Background Sync with their clientId; 409/403/400
  parks the record as needs-attention (edit qty / discard in Entries).
  The service worker (public/sw.js) precaches the app shell routes +
  static assets, never caches /api/*, and flushes the outbox on Background
  Sync for the signed-in user only. The last permission-filtered bootstrap
  is also cached in IndexedDB for offline opening. Dark Finora UI tokens
  (#0A0A0C bg, #16161A cards, Fraunces + Inter, white pill buttons).
- Remove View-as switcher entirely (production correctness). Settings shows
  logged-in user + Log out. Business switcher owner-only (staff locked).
- Loading state on first bootstrap; error state with Retry if API unreachable.
