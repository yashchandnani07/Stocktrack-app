# StockTrack — shared contract for feature builders

Stack: Next.js 15 App Router, TypeScript, Tailwind 3. All pages are client components
(`"use client"`). Import alias `@/` → `src/`.

## Store API (`@/lib/store`)
`const { state, actions, permissions, currentBusiness, currentStaff, hydrated } = useStore();`

State shape: see `@/lib/types` (AppState). Data persists in localStorage automatically.

Actions (all return `{ok:true, value?}` or `{ok:false, error}` — always surface `error` to the user):
- `setBusiness(id)`, `setSession(role, staffId?)`
- `addCategory(name)`, `renameCategory(id, name)`, `deleteCategory(id)`
- `addItem({categoryId, name, barcode, unit, openingStock, purchasePrice, salePrice})`,
  `updateItem(id, patch)`, `deleteItem(id)`
- `addParty({name, phone, type})`, `updateParty(id, patch)`, `deleteParty(id)`
- `addStaff({name, phone})`, `updateStaff(id, patch)`, `removeStaff(id)`
- `addEntry({type, partyId, lines:[{itemId, qty, rate}], date?, note?, number?})`
- `updateEntry(id, {partyId?, lines?, date?, note?, type?})`, `deleteEntry(id)`
- `resetDemoData()`

Entry types: `purchase | store_in | sale | store_out`. Purchase/Store In add stock;
Sale/Store Out subtract. Overselling is blocked by the store with a clear error.

Selectors (pure, import from `@/lib/store`):
- `availableStock(state, itemId)`, `itemStockSummary(state, itemId)` → {opening, totalIn, totalOut, available}
- `entryTotal(entry)`, `categoryItemCount(state, categoryId)`
- `summaryForRange(state, businessId, from, to)` → {totalSales, totalPurchase, totalProfit}
- `nextEntryNumber(state, businessId, type)` → "P8" / "OUT3297" etc.

Permissions (`permissions` from useStore, enforced in store actions too):
- Owner: everything.
- Staff: `canViewInventory=false` (NEVER show stock quantities/values/reports/summary money),
  `canDeleteItems=false`, `canEditEntries=false`, `canManageCatalog=false`,
  `canManageStaff=false`, `allowedEntryTypes=['store_in','store_out']`,
  `assignedBusinessId` = only warehouse they may use. Staff see only their own entries
  (filter `entry.addedBy === currentStaff.name`) and no money amounts.

Formatting: `@/lib/format` → `formatINR`, `formatQty`, `formatDate`, `formatDateTime`, `monthName`, `toDateInputValue`.

## UI (`@/components/ui`)
`Card, Button (variant primary|danger|outline|ghost|dark), Chip, SearchInput, Field, inputClass,
Sheet (bottom sheet), EmptyState, ErrorBanner, PageHeader`.
`@/components/BusinessSwitcher` — GD/Glow pills (locked for staff).

Design rules (strict): white/off-white (`bg-paper`, `bg-card`), ink text, ONE accent
(`accent` deep green), `danger` red only for Stock Out/destructive, borders `border-line`,
rounded-card. NO gradients, NO purple/blue, NO emoji icons (inline SVG only), NO glassmorphism.
Big tap targets (min 44px), phone-first, `px-4` page padding, content max-w-3xl already in layout.
Bottom nav already rendered by layout — do not add another.

## Routes
- `/` Stock home · `/entry` Entry & Bill · `/entry/new?type=purchase|store_in|sale|store_out`
- `/entry/[id]` entry detail · `/items` Items & Categories · `/party` Party · `/party/[id]` party detail
- `/settings` Staff & Settings · `/reports` Reports / Detailed Summary

Wait for `hydrated` before rendering data-dependent UI (show nothing or a simple "Loading…" text).
Filter everything by `state.currentBusinessId` unless noted.
