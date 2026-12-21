# StockTrack — Feature Plan: CSV Import, Low-Stock Threshold, Offline Sync

Status: PLANNING ONLY. No code changed by this document.
Architecture assumed (in progress by the DB-wiring team): Next.js 15 App Router,
Neon Postgres, API routes under `src/app/api/**`, server-side owner/staff
permission enforcement, httpOnly cookie session, PWA manifest present
(`public/manifest.json`, no service worker yet), later APK via TWA/Capacitor.
Current schema: `schema.sql` (businesses, categories, items, parties, staff,
users, sessions, entries, entry_lines, entry_counters, `item_stock` view —
available stock is derived, never stored).

Design constraints for all three features:
- Minimal UI, no AI slop: off-white, one deep-green accent, red only for
  Stock Out, no gradients/emoji/badges. Big tap targets, bottom nav unchanged
  (Party · Entry & Bill · Stock · Items · Settings).
- A non-technical owner must never be confused. New controls hide inside
  existing screens/sheets; no new tabs, no new top-level buttons competing
  with Stock In / Stock Out.
- Staff rules are absolute: stock in/out only in assigned warehouse, no
  inventory/money visibility, no delete, no editing previous entries. Every
  feature below states its staff behaviour explicitly.

---

## 1. CSV Bulk Import (owner-only)

### Why
Dad has hundreds of items (e.g. Metal 185, Figures 111 in the old app).
Typing them one-by-one into Add Item is the single biggest adoption blocker.
CSV import is how real data gets in. Reference implementation in the old
Expo repo: `app/csv-import.tsx`, `src/features/inventory/csv.ts`
(PapaParse, header aliases, per-row issues with row numbers),
`src/features/inventory/import-service.ts` (manager/owner-gated).

### CSV format
One row per item. Header row required; column order free; header names
case-insensitive with aliases (borrowed from the old repo, extended):

| Column | Aliases | Required | Notes |
|---|---|---|---|
| `name` | item_name, item | yes | ≤120 chars, trimmed |
| `category` | cat | no | auto-created if new (see below) |
| `unit` | — | no | default `Piece` |
| `opening_stock` | quantity, qty, stock | no | default 0; number, ≤2 decimals, ≥0 |
| `purchase_price` | purchase_rate, cost | no | default 0; ≥0 |
| `sale_price` | sale_rate, price, rate | no | default 0; ≥0 |
| `barcode` | sku, code | no | default empty |
| `low_stock_threshold` | threshold, reorder_level | no | only if Feature 2 ships first/together; default null |

Rules:
- UTF-8, comma-separated; also accept Excel's semicolon variant by sniffing
  the delimiter from the header line. Strip BOM. Skip fully empty rows.
- Numbers may contain commas as thousand separators inside quotes
  ("1,250") — strip them. Reject negatives and >2-decimal quantities with a
  row error, never silently round.
- Cap: 2,000 rows / 2 MB per file (plenty for this business; keeps one
  transaction fast). Over-cap = clear error before preview.
- Business is NOT a column: import always targets the currently selected
  business (GD/Glow switcher state), shown explicitly on the preview screen
  ("Importing into GD"). Prevents cross-business accidents.

### UI placement (minimal, no new tab)
- Entry point: Items screen (`src/app/items/page.tsx`), owner only. Add one
  quiet text button next to the existing "Add Item" button: **"Import CSV"**
  (same row, secondary style — outline/text, not a filled accent button, so
  Add Item stays primary). Staff never see the Items admin controls already;
  this follows the same gate.
- Flow is a full-screen sheet (same sheet pattern as ItemFormSheet) with
  three steps, one decision per step:
  1. **Choose file.** One dashed drop area / file picker
     (`accept=".csv,text/csv"`), plus a small "Download sample CSV" text link
     under it. One line of help: "One row per item. Name is required;
     category, stock, prices and barcode are optional."
  2. **Preview.** Summary line first: "248 items ready · 3 new categories ·
     5 rows have problems". Then: new categories listed as plain chips;
     problem rows listed with row number + plain reason ("Row 14: quantity
     is not a number"); first ~10 valid rows in a simple table
     (Name / Category / Stock) with "and 238 more". Duplicate choice
     (see below) as two radio rows. Primary button: "Import 248 items".
     Problem rows are skipped, not blocking — but the button label/count
     always reflects only valid rows.
  3. **Done.** "Imported 248 items into GD. 12 updated, 5 rows skipped."
     Button: "View items" (closes sheet, Items list refreshed). Skipped-row
     reasons remain visible on this screen so dad can fix the sheet and
     re-import (re-import is safe due to duplicate handling).
- No progress bar needed (single request, <2s at this scale); disable the
  import button with "Importing…" state to prevent double-submit.

### Duplicate handling
Match key within the target business: **barcode if present, else
case-insensitive name** (matches existing unique index on
categories(business_id, lower(name)); add the same style of index for items
if not present — check first, items currently has only
items_business_idx/items_barcode_idx).
- Duplicates inside the file itself: last row wins, earlier ones reported
  as skipped in preview ("Row 9 duplicates Row 40").
- Duplicates against existing items: owner picks in preview, default
  **"Update existing items"** (re-importing a corrected sheet is the main
  real-world flow). Update overwrites category/unit/prices/barcode/
  threshold from the file, but **opening_stock is only updated if the item
  has no entries yet** — otherwise changing opening stock would silently
  rewrite history/stock math. If entries exist and opening_stock differs,
  keep the old opening stock and count the row as "updated (stock kept)"
  in the result summary. Alternative radio: "Skip existing items".
- Never delete anything via import. No "replace all" mode.

### Category auto-create
Unknown category names are created in the target business in the same
transaction (case-insensitive match against existing, so "metal" reuses
"Metal"). Preview lists them before commit so there are no surprises.
Empty category = uncategorised (category_id null), same as Add Item.

### API + schema
- `POST /api/items/import` (owner-only; staff → 403).
  Body: `{ businessId, duplicateMode: "update" | "skip", rows: [...] }`
  where rows are already parsed+validated client-side for preview, then
  **re-validated server-side** (never trust the client): same rules, same
  caps. Response: `{ created, updated, skipped, categoriesCreated,
  issues: [{rowNumber, reason}] }`.
  - Why JSON rows, not multipart file upload: preview parsing happens in
    the browser anyway; sending parsed rows keeps the API simple, avoids
    file-storage/multipart handling on Vercel, and the server stays the
    authority via re-validation. File never leaves the device except as
    data rows.
  - Parsing library: `papaparse` (same as old repo, small, handles quotes/
    BOM). Client-only import; no server dependency needed.
- Transaction: one Postgres transaction — create categories, upsert items.
  All-or-nothing: a mid-import failure imports nothing and returns an
  error; dad retries safely.
- Schema changes: none required. Optional: unique index
  `items (business_id, lower(name))` — only add if product decision is
  "item names unique per business" (recommended; Add Item should then also
  enforce it with a friendly error). Decide before building; import
  duplicate-matching works without it, but the index makes it race-proof.
- Audit: record import in an `imports` log? Not required for v1. The
  result summary + entry-less opening stock is enough. (Full audit log was
  judged optional polish in the repo comparison.)

### Permissions
Owner only, enforced in the API route (403 for staff), button hidden for
staff. Import targets one business at a time; owner can import into GD and
Glow separately.

### Implementation steps (in order)
1. Decide item-name uniqueness; add index + Add Item friendly error if yes.
2. `src/lib/csv.ts`: parse + validate (aliases, delimiter sniff, BOM,
   row issues) — pure functions, unit-testable, adapted from old repo.
3. `POST /api/items/import` with server re-validation + transaction.
4. Import sheet component (3 steps) + Items-screen entry button +
   sample CSV (static file `public/sample-items.csv` or generated blob).
5. Wire result → refresh items/bootstrap state.
6. Tests (below), fix cycle, screenshots.

### Test plan (browser, 390px, existing harness style)
- Valid file (50 rows, mixed categories incl. 2 new) → preview counts
  correct → import → items + categories exist, stock = opening stock.
- Problem rows (missing name, bad quantity, negative price, over-long
  name) → listed with row numbers, valid rows still import.
- Re-import same file with "update" → 0 created, counts as updated, no
  duplicates; change a price in file → price updates.
- Item with entries + changed opening_stock in file → stock kept, summary
  says so; available stock unchanged.
- "Skip existing" mode → existing untouched.
- Duplicate rows inside file → last wins, earlier reported.
- Excel-style file (BOM, semicolons, quoted "1,250") parses correctly.
- Staff login: no Import button; direct `POST /api/items/import` → 403.
- Import into Glow does not touch GD data.
- Sample CSV downloads and itself imports cleanly.

### Effort / risks
Effort: **~0.5–1 day** including tests (parser is adapted, UI is one sheet,
API is one route). Risks: messy real-world sheets (mitigated by preview +
row errors + safe re-import); name-uniqueness decision touching Add Item;
very large files (capped). Low risk overall.

---

## 2. Low-Stock Threshold + Filters

### Why
Wholesaler reordering: dad needs "what is running out?" at a glance.
Old repo: `lowStockThresholdHundredths` per item + Low stock / Out of stock
filters. Small feature, high daily value.

### Schema
```sql
alter table items add column if not exists low_stock_threshold numeric
  check (low_stock_threshold is null or low_stock_threshold >= 0);
```
- `null` = no threshold set (default; existing items unaffected).
- Semantics: item is **low** when `available_stock <= threshold` and
  `available_stock > 0`; **out** when `available_stock <= 0` (out filter
  works even without a threshold — zero stock is always worth seeing).
- No change to `item_stock` view; threshold joins in the bootstrap/items
  query. Owner bootstrap already includes availableStock; add
  `lowStockThreshold` to the Item type + API payloads (owner only).

### UI placement (minimal)
- **Item form** (`ItemFormSheet.tsx`): one optional numeric field under
  opening stock: label "Low stock alert at", placeholder "e.g. 5",
  helper "Leave blank for no alert." Owner-only screen already.
- **Stock home** (`src/app/page.tsx`): the category chip row already
  exists. Add two chips at the end of that same row: **"Low stock"** and
  **"Out of stock"**, each with a count when > 0 ("Low stock · 7").
  They behave like category filters (single-select, tap again / All Items
  to clear) and combine with search text. No new row, no banner, no bell
  icon. If both counts are 0, chips still show (predictable layout) but
  without counts.
- **Item card indicator:** when low, the existing "Available Stock" figure
  turns amber (one muted amber, e.g. #B45309) and gains a tiny suffix
  "· low"; when out, figure turns red (existing Stock Out red) with
  "· out of stock". No badges, no icons, no card background change.
  Colour + word together (not colour alone) for clarity.
- **Reports** (`src/app/reports/page.tsx`): add one quiet line in the
  summary area when applicable: "7 items low on stock · 3 out of stock",
  tapping it goes to Stock home with that filter applied. Optional if
  reports layout is tight; the chips are the core feature.
- **CSV import tie-in:** optional `low_stock_threshold` column (Feature 1)
  so dad can set thresholds for hundreds of items at once — otherwise
  thresholds are set item-by-item and adoption will be near zero. This is
  the strongest argument for shipping 1 and 2 together.

### Permissions / leak check
Staff cannot view inventory at all: staff bootstrap is filtered
server-side and carries no availableStock. Threshold + low/out status are
inventory data — they must follow the same rule:
- `lowStockThreshold` and any low/out flags are included **only** in owner
  payloads (bootstrap, items API). Staff item-picker payload stays
  name-only as today.
- Staff UI: no chips, no indicators, no item form (already true).
- Test explicitly: staff API responses contain no threshold/stock fields.

### API changes
- `POST /api/items`, `PATCH /api/items/[id]`: accept optional
  `lowStockThreshold` (number ≥0 or null), owner-only (already).
- Bootstrap/items GET: include `lowStockThreshold` for owner.
- No new routes. Filtering is client-side over already-loaded items
  (hundreds of items — fine; revisit only if catalogue grows to tens of
  thousands).

### Implementation steps
1. Schema column + type + API payload/validation.
2. Item form field.
3. Stock home chips + filter logic + card indicator.
4. Reports summary line (optional).
5. CSV column support if Feature 1 in same cycle.
6. Tests + screenshots.

### Test plan (browser, 390px)
- Set threshold 5 on item with stock 5 → shows low (amber + "· low"),
  appears under Low stock chip with correct count.
- Stock 0 → out (red), under Out of stock chip, even with no threshold.
- Threshold blank + stock 3 → not low, not in Low filter.
- Sale entry dropping stock across threshold → indicator + counts update.
- Edit threshold to blank → low state clears.
- Category filter and Low filter don't stack confusingly (single-select
  behaviour verified); search within Low filter works.
- Staff login: no chips/indicators; staff API payloads have no
  threshold/stock fields (assert on response JSON).
- GD/Glow counts independent.

### Effort / risks
Effort: **~2–4 hours** including tests. Risks: chip row getting crowded
on 390px (mitigated: horizontal scroll row already exists; Low/Out chips
sit after categories); threshold semantics confusion (mitigated by helper
text + "at or below" wording). Very low risk.

---

## 3. Offline Sync — is it compatible with the browser/PWA version?

### Firm answer
**Yes, compatible — with one hard limit.** A PWA can fully support:
opening offline, viewing last-loaded data, and queueing stock in/out
entries offline that sync when connectivity returns. What a browser
cannot guarantee is **uploading after the app is closed on iOS** — that
part is Chromium/Android-only. For this business (Android phones, dad +
staff in Pune), offline write-queue is practical in the browser version;
full offline-first (old Expo app style) is possible but is a phase-2
project, and the last 10% (guaranteed background upload on iOS) needs
Capacitor/native.

### Platform facts (verified Sep–Oct 2026 support data)
- **Service worker + Cache API + IndexedDB:** supported on Chrome Android
  and Safari iOS (SW since iOS 11.3). App shell + last data can load with
  zero signal on both.
- **Background Sync API** (flush queue after app closed, when network
  returns): **Chromium only** — Chrome/Edge/Samsung Internet on Android
  and desktop. **Not in Safari on any platform** (including installed iOS
  PWAs) and not in Firefox. Design must pair it with a foreground
  fallback: flush on app launch, on `online` event, on
  `visibilitychange`. On Android Chrome (the likely devices here),
  background flush works even if Prashant closes the app in the warehouse
  and walks into coverage.
- **iOS Safari PWA limits:** no Background Sync (queue flushes only while
  app is open); storage can be evicted under pressure / after long
  disuse for non-installed sites (installed Home Screen apps are safer);
  push only for installed apps (iOS 16.4+). None of these block the
  write-queue design; they mean iOS users must reopen the app to sync.
- **TWA (Android APK wrapper):** runs in Chrome — service worker,
  IndexedDB, Background Sync all behave as in Chrome Android. Offline
  work done for the PWA carries into the TWA APK unchanged.
- **Capacitor:** native shell + plugins; guaranteed background upload and
  durable SQLite storage become possible, at the cost of a native build/
  release pipeline. Only needed if iOS background upload becomes a hard
  requirement.

### The hard problems are not the browser — they are stock semantics
1. **Entry numbering.** Numbers (P7, OUT3296, S42, IN18) come from
   `entry_counters` on the server, unique per (business, type). Offline
   entries cannot know their number. Solution: offline entries carry a
   client-generated UUID + a temporary label in UI ("OUT · pending");
   server assigns the real number at sync. UI must never show a guessed
   number. Vouchers print only after sync (or print with "pending" mark —
   recommend: voucher button disabled until synced, with one-line reason).
2. **Oversell while offline.** Two phones offline can both stock-out the
   last pieces; or one phone stocks out more than available because its
   cached stock is stale. Server remains authority: at sync, entry is
   validated against current stock. Policy decision needed:
   - **Reject-and-flag (recommended):** sync fails that entry, it stays in
     a "Needs attention" list on the device with plain reason ("Not
     enough stock of X — 2 available, entry was 5"), owner/staff edits
     qty or discards. Never silently drop, never silently go negative.
   - Allow-negative: stock goes negative, owner fixes later. Simpler,
     but corrupts reports/profit until fixed. Not recommended.
   - Client-side guard still applies offline against cached stock (block
     obvious oversell at entry time, with "based on last synced stock"
     wording for owner; staff error must not reveal quantities — existing
     staff-safe error wording reused).
3. **Idempotency.** Flaky reconnects will retry. Every queued entry has a
   client UUID; server stores it (`entries.client_id` unique) and treats
   re-submission as success returning the already-created entry. Without
   this, retries double-count stock. Non-negotiable.
4. **Ordering.** Queue flushes FIFO per device; server timestamps entry
   `date` as the device-recorded time (sent with payload) but orders
   stock math by arrival — stock is a sum, so order doesn't affect totals,
   only the oversell check outcome. Cross-device order is arrival order;
   acceptable for this business.
5. **Stale reads.** Offline screens show last-synced data. Must be
   labelled: one quiet line "Offline — showing data from 11:42 AM" and
   pending entries shown in Entry & Bill with a "Pending sync" tag.
   Money summaries offline = last-synced values, labelled as such.
   Staff offline view: still no inventory/money (cache only what their
   bootstrap contained — permission filtering happens server-side before
   caching, so nothing extra can leak from cache).
6. **Auth offline.** Session cookie persists; app opens offline with
   cached identity. If session expired while offline, queued entries stay
   queued and sync after next login — never discard queue on logout/
   expiry. Queue is per-user: if a different user logs in on same phone,
   previous user's pending entries are not visible/submittable by them
   (they sync only under their owner's session; show count only to that
   user). Simplest safe rule: block user-switch while queue non-empty
   with a plain message, OR namespace queue by user id. Recommend
   namespace by user id (shared warehouse phone is plausible).

### Scope options

**Option A — Write-queue only (recommended first step).**
Service worker caches app shell; bootstrap data cached in IndexedDB;
creating store_in/store_out (and owner purchase/sale) works offline via
outbox; everything else (edit/delete entries, items/parties/staff admin,
reports) requires connection with a clear offline message. Sync status:
small dot/text in header ("Offline · 2 pending" / "Syncing…" / nothing
when clean). Flush on launch/online/visibility + Background Sync where
available.
- Effort: **~2–4 days** including tests. Main work: SW setup (careful
  cache versioning so deploys don't strand users on old UI), IndexedDB
  outbox + bootstrap cache, API idempotency (`client_id`), pending UI
  states, needs-attention flow.
- Covers the real warehouse scenario: entries happen where signal is bad;
  admin happens at a desk with signal.

**Option B — Full offline-first (old Expo app parity).**
Everything readable/writable offline: items, parties, categories, entry
edit/delete, conflict resolution for concurrent edits (last-write-wins
per field? owner-wins?), local stock computation, realtime-ish merge.
- Effort: **~2–3 weeks** to do properly + ongoing conflict edge cases.
  This is what the old repo built with SQLite + RPCs, and even it was
  never device-verified. Not justified before launch; revisit only if
  offline admin proves to be a daily need.

**Option C — Defer offline to APK phase.**
Ship online-only PWA now; add Option A when wrapping TWA/Capacitor.
- Effort now: 0. But warehouse dead-zones then block entries from day
  one, and dad compares against a subscription app that presumably
  works. Also Option A code is identical in PWA and TWA, so deferring
  saves nothing technically — only sequencing.

### Recommended offline design (Option A) in detail
- **Service worker:** hand-rolled or Workbox via `next-pwa`-style setup —
  prefer a small hand-rolled SW to avoid plugin/version friction with
  Next 15: precache app shell routes + static assets, runtime-cache
  navigations (network-first, cache fallback), never cache API POSTs.
  Versioned cache names; `skipWaiting` + clients claim with an
  "Update available — tap to reload" toast instead of silent swap
  mid-entry. Test deploy-update path explicitly.
- **IndexedDB stores:** `bootstrap` (last server payload per user),
  `outbox` (queued entries: client UUID, user id, payload, recorded-at,
  status pending/failed, failure reason), `meta` (last sync time).
  Use a tiny wrapper (idb-keyval style) — no heavy ORM.
- **API change:** `POST /api/entries` accepts `clientId`; unique index
  `entries(client_id)`; duplicate → 200 with existing entry. Oversell at
  sync → 409 with machine-readable reason + available qty (owner) /
  staff-safe message (staff). Schema:
  ```sql
  alter table entries add column if not exists client_id text;
  create unique index if not exists entries_client_id_uidx
    on entries (client_id) where client_id is not null;
  ```
- **Entry numbers:** assigned by server at sync from `entry_counters`
  (existing mechanism unchanged). Pending entries display "Pending"
  instead of a number everywhere (list, detail). After sync, number
  appears; if user is looking at the list, it updates in place.
- **UI changes (minimal):**
  - Header: one small status text right side, only when relevant:
    "Offline" / "2 pending" / "Syncing…". Nothing when online+clean.
  - Entry & Bill: pending entries at top with muted "Pending sync" tag;
    failed ones with red-ish "Needs attention" tag → tap opens sheet:
    reason in plain words, [Edit quantity] [Discard entry]. Discard asks
    confirm. Owner and staff both see their own pending/failed.
  - New Entry offline: works for stock in/out (+ owner purchase/sale);
    party/item pickers use cached lists; "Add new item/party" hidden
    offline (admin needs connection) with one-line note if tapped area
    would be. Save button label unchanged; after save, toast:
    "Saved on this phone — will sync when online."
  - Admin screens offline (Items edit, Party edit, Settings, Reports):
    show cached read-only where harmless, disable write buttons with
    "Needs internet" helper text. No error modals.
- **Permissions:** unchanged and server-enforced at sync; a staff entry
  queued offline for their assigned warehouse only (picker already
  restricts); if owner reassigns warehouse while staff has queued
  entries, sync validates against current assignment and flags failures
  as needs-attention rather than applying to the wrong warehouse.
- **Sync triggers:** launch, `online`, `visibilitychange`→visible,
  manual tap on status text, Background Sync registration (Chromium)
  as enhancement. Exponential backoff on 5xx/network; 409/403 → move to
  needs-attention, stop retrying that entry, continue with rest of queue.

### Test plan (browser, 390px; Playwright offline emulation)
- Go offline → create store_out → appears as Pending; go online →
  syncs, real OUT number assigned, stock decremented once.
- Retry storm: kill connection mid-sync, reconnect → entry exists once
  (idempotency), stock correct.
- Oversell at sync: queue out 5 while stock 5; meanwhile (second
  context) owner sells 3 online; reconnect → needs-attention with
  reason; edit qty to 2 → syncs; stock = 0.
- Staff offline: queue store_in; no inventory/money anywhere offline;
  staff oversell error reveals no quantity.
- App shell loads offline after first visit; offline banner + last-sync
  time shown; admin write buttons disabled with helper text.
- Queue survives app restart (reload) and logout/login same user;
  different user doesn't see/submit other's queue.
- SW update: deploy new version → update toast → reload → new UI,
  queue intact.
- Background Sync path (Chromium): queue offline, close page, restore
  network → entry syncs without reopening (verify via API/DB).
- iOS Safari manual check if a device is available: queue offline,
  reopen online → flushes on launch (documented limitation, not a bug).

### Risks
SW caching bugs stranding users on stale UI (mitigate: versioned caches,
update toast, test update path); IndexedDB eviction on iOS for
non-installed use (mitigate: prompt install to Home Screen; queue loss
risk stated honestly); clock skew on device-recorded entry dates
(mitigate: server clamps absurd future dates); scope creep toward
Option B (mitigate: admin stays online-only in v1).

---

## Recommended sequence

1. **Ship current DB-backed app first** (deploy, dad/staff logins work,
   real usage begins). None of these three features block launch.
2. **CSV import + low-stock threshold together** (~1–1.5 days total):
   CSV is how dad's real catalogue + opening stock + thresholds get in;
   low-stock is the daily-use payoff. One cycle, shared test pass,
   screenshots. This is the highest value-per-effort step.
3. **Offline write-queue (Option A)** (~2–4 days) as the next cycle,
   before or alongside TWA APK wrapping — same code serves both.
   Decide oversell policy (recommend reject-and-flag) and pending-voucher
   behaviour before building.
4. **Full offline-first (Option B)** only if real usage proves admin
   work happens offline daily. Otherwise skip; revisit at Capacitor
   phase if iOS background upload ever becomes a requirement.

### Decisions needed from Yash before building
- Item names unique per business? (Affects CSV duplicate matching + Add
  Item validation.) Recommended: yes.
- CSV duplicate default: update existing (recommended) vs skip.
- Offline oversell policy: reject-and-flag (recommended) vs allow
  negative stock.
- Voucher for pending (unsynced) entries: disable until synced
  (recommended) vs print marked "pending".
