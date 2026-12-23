# StockTrack — shared contract for feature builders

Stack: Next.js 15 App Router, TypeScript, Tailwind 3. All pages are client components
(`"use client"`). Import alias `@/` → `src/`.

## Store API (`@/lib/store`)
`const { state, actions, permissions, currentBusiness, currentStaff, hydrated, online, usingCache, lastSyncAt, outbox, syncing, syncNow, toast, dismissToast } = useStore();`

State shape: see `@/lib/types` (AppState). Data persists in localStorage automatically.

Actions (all return `{ok:true, value?}` or `{ok:false, error}` — always surface `error` to the user):
- `setBusiness(id)`, `setSession(role, staffId?)`
- `addCategory(name)`, `renameCategory(id, name)`, `deleteCategory(id)`
- `addItem({categoryId, name, barcode, unit, openingStock, lowStockThreshold})`,
  `importItems(rows, duplicateMode)` (CSV bulk import, owner only),
  `updateItem(id, patch)`, `deleteItem(id)`
- `addParty({name, phone})`, `updateParty(id, patch)`, `deleteParty(id)`
- `addStaff({name, phone})`, `updateStaff(id, patch)`, `removeStaff(id)`
- `addEntry({type, partyId, lines:[{itemId, qty}], date?, note?, number?})`
  (queues offline in IndexedDB when offline; syncs with clientId idempotency),
  `discardQueuedEntry(clientId)`, `updateQueuedEntryQty(clientId, lines)`
- `updateEntry(id, {partyId?, lines?, date?, note?, type?})`, `deleteEntry(id)`
- `resetDemoData()`

Entry types: `store_in | store_out` only (Stock In adds stock, Stock Out
subtracts). Pure inventory: no prices/rates/amounts anywhere, either role.
Parties are an optional plain name/phone reference on entries.
Overselling is blocked with a clear error. Owner entry edit can add new
item lines via the same item picker as new entry (one line per item —
picking an existing item merges into its quantity).

Selectors (pure, import from `@/lib/store`):
- `availableStock(state, itemId)`, `itemStockSummary(state, itemId)` → {opening, totalIn, totalOut, available},
  `isLowStock(item, available)`, `isOutOfStock(available)`
- `entryQtyTotal(entry)`, `categoryItemCount(state, categoryId)`
- `summaryForRange(state, businessId, from, to)` → {qtyIn, qtyOut, netQty, inEntries, outEntries}
- `nextEntryNumber(state, businessId, type)` → "IN19" / "OUT3297" etc.

Permissions (`permissions` from useStore, enforced in store actions too):
- Owner: everything.
- Staff: `canViewInventory=false` (NEVER show stock quantities/reports),
  `canDeleteItems=false`, `canEditEntries=false`, `canManageCatalog=false`,
  `canManageStaff=false`, `allowedEntryTypes=['store_in','store_out']`,
  `assignedBusinessId` = only warehouse they may use. Staff bootstrap carries
  their own entries plus Stock Out entries in the assigned warehouse
  (transfer checker); other warehouses' Stock Out comes from
  `GET /api/transfer-checks`.
- Transfer checker: `canCheckEntries=true` for ANY logged-in user — anyone
  may check any Stock Out entry (`/entry/[id]/check`,
  `GET|POST /api/entries/[id]/check`). Entry `check` summary rides the
  bootstrap; `actions.applyEntryCheck(id, summary)` patches badges after a
  submit. Checker payloads carry sent quantities only, never stock totals.
  A check never creates a Stock In. Offline submit is blocked (draft in
  `src/lib/checkDraft.ts` keeps counted quantities).

Formatting: `@/lib/format` → `formatQty`, `formatDate`, `formatDateTime`, `monthName`, `toDateInputValue`.

## UI (`@/components/ui`)
`Card, Button (variant primary|danger|outline|ghost|dark), Chip, SearchInput, Field, inputClass,
Sheet (bottom sheet), EmptyState, ErrorBanner, PageHeader`.
`@/components/BusinessSwitcher` — GD/Glow pills (locked for staff).

Design rules (strict, dark Finora): near-black `bg-paper` (#0A0A0C), `bg-card`
(#16161A) cards, hairline `border-line`, ink text, Fraunces serif headings +
Inter body, white pill primary buttons, Finora chips, dark bottom nav.
`accent` green for Stock In, `danger` red only for Stock Out/destructive.
NO glow, NO gradients, NO purple/blue, NO emoji icons (inline SVG only).
Big tap targets (min 44px), phone-first, `px-4` page padding, content max-w-3xl already in layout.
Bottom nav already rendered by layout — do not add another.

## Routes
- `/` Stock home · `/entry` Entries · `/entry/new?type=store_in|store_out`
- `/entry/[id]` entry detail · `/entry/[id]/check` transfer checker ·
  `/items` Items & Categories · `/party` Party · `/party/[id]` party detail
- `/settings` Staff & Settings · `/reports` Reports / Detailed Summary

Wait for `hydrated` before rendering data-dependent UI (show nothing or a simple "Loading…" text).
Filter everything by `state.currentBusinessId` unless noted.
