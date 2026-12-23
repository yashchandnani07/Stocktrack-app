# StockTrack

Mobile-first **pure inventory** web app for the GD / Glow business — stock
in/out quantities only. There are no prices, rates, amounts or balances
anywhere in the app, for either role. Items, categories, parties (a plain
name/phone reference on entries), staff with warehouse permissions. Built to
replace a paid-subscription inventory app, and designed to be packaged as an
Android APK later.

## Run it

```bash
cd ~/workspace/stocktrack
npm install
npm run build
npm run start        # http://localhost:3000  (PORT=3100 npm run start for another port)
```

For development: `npm run dev`.

Open it on a phone-sized screen first — it is designed phone-first and also
works on desktop. Data lives in Neon Postgres behind the API routes (see
"Backend" below); `DATABASE_URL` must be set (`.env.local` locally) and the
database seeded once with `scripts/seed.mjs` before first use.

## Login

The app opens on a login screen (id + password). Login is verified
server-side against scrypt-hashed passwords in the `users` table and sets an
httpOnly `st_session` cookie (30 days; only its SHA-256 hash is stored in
`sessions`). Settings → Account → Log out ends the session server-side.
Owner login = full access to GD/Glow; staff login = assigned warehouse,
Stock In/Out only. There is no "View as" preview and no reset endpoint —
permissions are enforced by the API on every request.

## What's built

Bottom navigation: **Party · Entries · Stock · Items · Settings**.

- **Stock** — business switcher (GD/Glow), Daily/Weekly/Monthly quantity
  movement (net, Stock In qty, Stock Out qty), category filter, item search
  (name/barcode), item cards with available stock, big Stock In / Stock Out
  buttons. **Reports** (`/reports`) — quantity movement for Today / This
  week / This month / Last month, movement by category, and current stock
  quantity by item and by category.
- **Entries** — entry list with All / Stock In / Stock Out tabs, date
  ranges, search, this-month Stock In/Out quantities; entry detail with a
  printable entry slip (items and quantities); owner can edit (including
  **Add item** to add new lines to an existing entry) or delete previous
  entries and stock recalculates automatically.
- **Transfer checker** — Stock Out from the godown is mostly a transfer
  (e.g. GD to Manora), so every Stock Out entry has a **Check** button.
  The receiver (any logged-in user — owner, staff, anyone) counts what
  arrived against the pre-listed sent items (Sent / Received per item,
  unit shown, "All received as sent" fast path, tap Sent to fill, extra
  items can be added by search). Submit records **Matched** or
  **Mismatch** with a red **Not matching** section (short / not received
  / extra per product), shown live while counting, on the result and in
  the entry detail. Cards show "Stock out by <name> · Checked by <name>"
  with a tick/warning; once checked, the Check button is replaced by
  tappable "Checked by <name>" opening the check detail + re-check
  (latest check wins, history kept). Counted quantities autosave as a
  per-user draft; offline counting works but Submit needs internet
  (draft kept). A check never creates a Stock In and never changes stock.
- **New Entry** — Stock In / Stock Out forms with optional party selector
  sheet, category sheet with counts, item picker with available stock and
  quantity entry, auto entry numbers (IN19, OUT3297). Overselling is blocked.
- **Items & Categories** — item list with available stock, add/edit/delete
  items (name, category, unit, barcode, opening stock, optional low-stock
  alert threshold; delete blocked if used in past entries), manage
  categories, and **CSV bulk import** (owner only; preview with problem
  rows, sample file at `/sample-items.csv`, duplicate update/skip modes).
  Items at/below their threshold show **Low** chips (Stock home filter +
  Reports summary link); zero stock shows **Out**. Item cards on Stock
  home are view-only — Stock In/Out starts from the big buttons / Entries.
- **Offline write-queue** — Stock In/Out entries made offline (or dropped
  mid-save) are saved on the phone (IndexedDB outbox, per login) and sync
  automatically when back online, with client-UUID idempotency so stock is
  never double-counted. Overselling or permission failures park as
  "Needs attention" in Entries (edit quantity or discard). The app shell
  is precached by a service worker; API data is never SW-cached.
- **Dark Finora UI** — near-black background (#0A0A0C), #16161A cards with
  hairline borders, Fraunces serif headings + Inter body, white pill
  buttons, dark bottom nav. No glow/gradients.
- **Party** — plain name/phone reference (who stock came from / went to),
  Stock In/Out quantity totals per party, party detail with their entries
  and quick Stock In / Stock Out actions. No balances.
- **Staff & Settings** — staff grouped by role (Owner / Stock Operator /
  No Role Assigned), add staff, assign role + warehouse, permissions
  explainer, logged-in account + log out.

### Permission rules (enforced server-side in the API, not just hidden UI)

- **Staff**: Stock In / Stock Out only, only in the warehouse the owner
  assigned; cannot view inventory (no stock quantities or reports);
  cannot delete items; cannot edit or delete previous entries; sees their
  own entries plus Stock Out entries (for transfer checking).
- **Transfer checking**: any logged-in user may check any Stock Out
  entry, whichever warehouse — the checker only ever shows that entry's
  sent quantities and the check result, never stock totals.
- **Owner**: full access, including editing previous entries to fix mistakes
  (stock recalculates), managing staff, items, categories and parties.

Stock is always derived: opening stock + Stock In quantities − Stock Out
quantities. The only entry types are `store_in` and `store_out`.

## Backend (Neon Postgres)

Data lives in Neon Postgres; the API routes under `src/app/api/**` are the
only data layer and enforce permissions server-side on every route.
`schema.sql` is idempotent (`if not exists` throughout) and mirrors
`src/lib/types.ts`: businesses, categories, items, parties, staff, entries,
entry_lines, entry_counters, entry_checks + entry_check_lines (transfer
checker), plus `users` (scrypt-hashed passwords), DB
`sessions` (only the SHA-256 hash of the `st_session` cookie token is
stored, 30-day expiry) and an `item_stock` view. Stock is always derived:
opening stock + Stock In quantities − Stock Out quantities. Entry creation,
edit and delete run in one transaction under a per-business advisory lock,
so counter increments, oversell checks and negative-stock guards are atomic.

`schema.sql` also carries the Phase 4 pure-inventory migration for
databases created earlier: legacy purchase entries become Stock In and
legacy sale entries become Stock Out (quantities and entry numbers
preserved), item price columns / entry-line rates / party type are dropped,
and legacy entry counters are deleted. It is idempotent — applying the
schema (which the seed script does) is the whole migration.

API: `POST /api/auth/login|logout`, `GET /api/auth/me`,
`GET /api/bootstrap` (role-filtered full state — staff get only their
assigned business, no stock quantities/phones, their own entries plus
Stock Out entries with latest-check summaries),
`GET|POST /api/entries/[id]/check` + `GET /api/transfer-checks`
(transfer checker, any logged-in user, sent quantities only),
owner-only CSV import (`POST /api/items/import`), and owner-only CRUD for
categories/items/parties/staff plus entry
create/edit/delete (staff may create store_in/store_out in their assigned
warehouse only; `addedBy` is forced server-side). No API payload carries
price/rate/amount fields for either role.
See `docs/API_CONTRACT.md` for the full contract.

### Environment

Only `DATABASE_URL` is required (see `.env.example`); set the same var in
Vercel → Project → Settings → Environment Variables. Locally it lives in
`.env.local` (gitignored — never commit it). No JWT secret is needed:
sessions are DB rows.

### Seed / reset

`scripts/seed.mjs` applies `schema.sql` (including the pure-inventory
migration), then loads the demo data (same ids, counters and quantities as
before; entries are Stock In/Stock Out only, dates relative to the seed
day). It is idempotent; `--reset` truncates everything first and
reseeds, restoring pristine demo data. Login users (owner + staff linked to
`staff-prashant`) are created/updated only when the `SEED_*` env vars are
set — passwords are read from env at seed time and stored as scrypt hashes:

```bash
SEED_OWNER_ID=<owner login id> SEED_OWNER_PASSWORD=<...> \
SEED_STAFF_ID=<staff login id> SEED_STAFF_PASSWORD=<...> \
node --env-file=.env.local scripts/seed.mjs            # idempotent
node --env-file=.env.local scripts/seed.mjs --reset    # wipe + reseed
```

There is no reset endpoint in production; resetting is this script only.

### Test database

Tests never touch the real database. Each feature suite gets its own
database on the same Neon project, `stocktrack_test_<feature>`, created
(if needed) and reseeded to pristine demo data by `scripts/test-db.mjs`:

```bash
node scripts/test-db.mjs stock-home   # -> stocktrack_test_stock_home
```

It reads `DATABASE_URL` from the process env, else `.env.local`, swaps the
database name at runtime (the value is never printed), and runs
`scripts/seed.mjs --reset` against the test database with `SEED_*` env
passed through (falling back to the matching `TEST_*` vars, see "Tests").
Idempotent: re-running reuses the database and wipes it back to seed data,
so suites can run in parallel against different feature databases/ports
and the real database stays pristine. Full recipe under "Tests" below.

## APK later

The app is PWA-ready (`public/manifest.json`, icon, standalone display).
To ship an APK once it is hosted on HTTPS:

- **TWA route (simplest):** deploy the site, then wrap it with Bubblewrap /
  PWABuilder into a signed APK. Database/login keep working because the app
  loads the live site.
- **Capacitor route:** if native features (camera barcode scanning, push
  notifications) are wanted, wrap the build in Capacitor and call the same
  backend API.

## Tests

Browser tests (Playwright, phone viewport 390x844) live in `tests/` — one
script per feature (`tests/test-<feature>.mjs`), sharing `tests/harness.mjs`.
The app is API/DB-backed, so a suite needs three things running in order:
a seeded per-feature test database, the app server pointed at it, and the
test login env vars. End to end, for a feature named e.g. `stock-home`:

```bash
cd ~/workspace/stocktrack
FEATURE=stock-home        # test database: stocktrack_test_stock_home

# 1. Test logins. Same values seed the users and drive loginAs() in the
#    harness. Export them in your shell only — never commit or print them.
#    (SEED_OWNER_ID/SEED_OWNER_PASSWORD/SEED_STAFF_ID/SEED_STAFF_PASSWORD
#    may be set instead for seeding; test-db falls back to TEST_*.)
export TEST_OWNER_ID=<owner login id>  TEST_OWNER_PASSWORD=<...>
export TEST_STAFF_ID=<staff login id>  TEST_STAFF_PASSWORD=<...>

# 2. Create (if needed) + reseed the feature's test database.
node scripts/test-db.mjs "$FEATURE"

# 3. Build.
npm run build

# 4. Start the server against the TEST database on port 3600.
#    This derives DATABASE_URL from .env.local with the database name
#    swapped, without printing it. A DATABASE_URL already set in the
#    process env overrides .env.local in Next, so the test database wins.
export DATABASE_URL="$(FEATURE="$FEATURE" node -e 'const fs=require("fs");const line=fs.readFileSync(".env.local","utf8").split(/\n/).find(l=>l.startsWith("DATABASE_URL="));const u=new URL(line.slice("DATABASE_URL=".length).trim().replace(/^"|"$/g,""));u.pathname="/stocktrack_test_"+process.env.FEATURE.replace(/-/g,"_");process.stdout.write(u.toString())')"
PORT=3600 npm run start   # leave running; use another terminal for step 5

# 5. Run the suite (STOCKTRACK_URL defaults to http://localhost:3600).
node tests/test-stock-home.mjs
```

Notes:

- Env vars a suite needs: `TEST_OWNER_ID`, `TEST_OWNER_PASSWORD`,
  `TEST_STAFF_ID`, `TEST_STAFF_PASSWORD` (harness `loginAs(page, "owner" |
  "staff")` fails with a clear message if unset), plus optional
  `STOCKTRACK_URL` when the server is not on `http://localhost:3600`.
  `SEED_*` are only needed at seed time (step 2) and default to `TEST_*`.
- Re-run step 2 between suites (or whenever a suite mutated data) to get
  pristine seed data back. Parallel suites: different `FEATURE`, different
  `PORT`, matching `STOCKTRACK_URL`.
- After testing, `unset DATABASE_URL` in that shell so a later plain
  `npm run start` goes back to the real database from `.env.local`.
- Harness API (`tests/harness.mjs`): `launch()`, `newPhonePage(browser)`,
  `loginAs(page, "owner" | "staff")` (real login UI), `logout(page)`,
  `apiFetch(page, path, { method, body, headers })` — fetches with the
  page's session cookie, for permission-attack checks (staff hitting
  owner-only routes must get 403); returns `{ status, ok, body, headers }`.
  `check(name, condition, detail)` counts assertions, `summary()` prints
  totals and sets the exit code (non-zero on any failure), and
  `screenshot(page, name)` saves to `screenshots/phase2/<name>.png`.

## Deploy to Vercel

Prepared and ready:

- `vercel.json` pins serverless functions to **sin1 (Singapore)** — same city
  as the Neon database (ap-southeast-1), lowest latency from India.
- `.env.example` lists required env vars. Set `DATABASE_URL` (Neon connection
  string) in Vercel → Project → Settings → Environment Variables before the
  database wiring goes live. The app needs Neon connected (env var set and
  database seeded) to log in or load data.
- Production build verified clean (`npm run build`).

Deploy options:

1. **GitHub import (recommended):** push this folder to a GitHub repo, then
   vercel.com → Add New → Project → import the repo. Framework preset
   Next.js is auto-detected; no settings to change. Every push auto-deploys.
2. **Vercel CLI:** `npm i -g vercel && vercel --prod` from this folder
   (first run asks to log in and link the project).
