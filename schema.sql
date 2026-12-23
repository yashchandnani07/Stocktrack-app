-- StockTrack — Postgres schema (Neon)
-- Pure inventory: quantities only. There are no prices, rates or amounts
-- anywhere in this schema, for either role.
-- Idempotent: safe to run repeatedly (create ... if not exists throughout,
-- plus the migration block below for databases created before Phase 4).
-- Table/column names mirror src/lib/types.ts one-to-one.
-- Apply to production as SQL ONLY, after a DB backup, immediately before
-- deploying matching code:
--   psql "$DATABASE_URL" --single-transaction -v ON_ERROR_STOP=1 -f schema.sql
-- NEVER run scripts/seed.mjs against production (it upserts demo data).
-- Local/test: node --env-file=.env.local scripts/seed.mjs (seed applies this)

create extension if not exists pgcrypto;

create table if not exists businesses (
  id          text primary key,
  name        text not null,
  created_at  timestamptz not null default now()
);

create table if not exists categories (
  id           text primary key,
  business_id  text not null references businesses(id) on delete cascade,
  name         text not null
);
create unique index if not exists categories_business_name_uidx
  on categories (business_id, lower(name));

create table if not exists items (
  id              text primary key,
  business_id     text not null references businesses(id) on delete cascade,
  category_id     text references categories(id) on delete set null,
  name            text not null,
  barcode         text not null default '',
  unit            text not null default 'Piece',
  opening_stock   numeric not null default 0,
  -- null = no low-stock alert. Low when 0 < available_stock <= threshold.
  low_stock_threshold numeric
    check (low_stock_threshold is null or low_stock_threshold >= 0),
  created_at      timestamptz not null default now()
);
-- For databases created before low_stock_threshold existed:
alter table items add column if not exists low_stock_threshold numeric
  check (low_stock_threshold is null or low_stock_threshold >= 0);
create index if not exists items_business_idx on items (business_id);
-- Item names are unique per business (case-insensitive), same style as
-- categories. CSV import duplicate-matching relies on this.
create unique index if not exists items_business_name_uidx
  on items (business_id, lower(name));
create index if not exists items_barcode_idx on items (business_id, barcode);

-- A party is only an optional plain reference on an entry (who the stock
-- came from / went to). No balances, no supplier/customer split.
create table if not exists parties (
  id           text primary key,
  business_id  text not null references businesses(id) on delete cascade,
  name         text not null,
  phone        text not null default ''
);
create index if not exists parties_business_idx on parties (business_id);

-- role: 'owner' | 'operator' | null (no role assigned yet)
-- business_id: the warehouse the owner assigned this staff member to.
create table if not exists staff (
  id           text primary key,
  name         text not null,
  phone        text not null default '',
  role         text check (role in ('owner', 'operator')),
  business_id  text references businesses(id) on delete set null,
  added_on     timestamptz not null default now()
);

-- Login accounts. id is the login id typed on the login screen (lowercase).
-- password_hash: 'scrypt:<saltHex>:<hashHex>' (Node crypto.scrypt).
-- staff_id links a staff login to its staff row; null for the owner login.
create table if not exists users (
  id            text primary key,
  password_hash text not null,
  role          text not null check (role in ('owner', 'staff')),
  staff_id      text references staff(id) on delete set null,
  display_name  text not null default '',
  created_at    timestamptz not null default now()
);

-- DB sessions: only the SHA-256 hash of the random cookie token is stored.
create table if not exists sessions (
  token_hash text primary key,
  user_id    text not null references users(id) on delete cascade,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
create index if not exists sessions_user_idx on sessions (user_id);

-- type: 'store_in' adds stock; 'store_out' removes stock. These are the
-- only two entry types (shown in the UI as Stock In / Stock Out).
-- added_by is the display name (matches UI); added_by_user_id is the login
-- account that created the entry, for robust own-entries filtering.
create table if not exists entries (
  id               text primary key,
  business_id      text not null references businesses(id) on delete cascade,
  type             text not null
                   check (type in ('store_in', 'store_out')),
  number           text not null,           -- human number: IN18, OUT3296
  date             timestamptz not null default now(),
  party_id         text references parties(id) on delete set null,
  added_by         text not null,           -- staff/owner display name
  added_by_user_id text references users(id) on delete set null,
  note             text not null default '',
  unique (business_id, type, number)
);
-- For databases created before added_by_user_id existed:
alter table entries add column if not exists added_by_user_id
  text references users(id) on delete set null;
-- Offline write-queue idempotency: client-generated UUID per queued entry.
-- Re-submitting the same client_id returns the existing entry (no double
-- stock). Null for entries created without a client id (older clients).
alter table entries add column if not exists client_id text;
create unique index if not exists entries_client_id_uidx
  on entries (client_id) where client_id is not null;
create index if not exists entries_business_date_idx on entries (business_id, date desc);
create index if not exists entries_added_by_user_idx on entries (added_by_user_id);

create table if not exists entry_lines (
  id        bigint generated always as identity primary key,
  entry_id  text not null references entries(id) on delete cascade,
  item_id   text not null references items(id),
  qty       numeric not null check (qty > 0)
);
create index if not exists entry_lines_entry_idx on entry_lines (entry_id);
create index if not exists entry_lines_item_idx on entry_lines (item_id);

-- Next human entry number per business + type (IN19, OUT3297, ...).
create table if not exists entry_counters (
  business_id  text not null references businesses(id) on delete cascade,
  type         text not null,
  next_number  integer not null default 1,
  primary key (business_id, type)
);

-- ---------------------------------------------------------------------------
-- Phase 4 migration: pure inventory (idempotent; no-ops on a fresh database).
-- Databases created before Phase 4 had money columns and four entry types.
-- This block converts them in place WITHOUT touching entry quantities:
--   * legacy 'purchase' entries become 'store_in', legacy 'sale' entries
--     become 'store_out' (same direction, same lines, same quantities,
--     same human number — e.g. an old P7 stays number P7, now a Stock In);
--   * item price columns and the entry-line rate column are dropped;
--   * the party supplier/customer type column is dropped (parties stay as
--     a plain name/phone reference);
--   * legacy entry counters for the removed types are deleted (the IN/OUT
--     counters already track the surviving number series).
-- Safe to run repeatedly: every step is guarded or naturally idempotent.
-- ---------------------------------------------------------------------------

-- Drop the old four-type check so legacy rows can be converted.
alter table entries drop constraint if exists entries_type_check;

-- Convert legacy types. The unique (business_id, type, number) constraint
-- could clash only if a manual number was reused across types (e.g. a
-- manual Stock In "P7" next to a legacy P7); colliding legacy rows get an
-- "-old-<id>" suffix on their number first so nothing is lost or merged.
update entries e
   set number = e.number || '-old-' || right(e.id, 6)
 where e.type = 'purchase'
   and exists (select 1 from entries o
                where o.business_id = e.business_id
                  and o.type = 'store_in'
                  and o.number = e.number);
update entries e
   set number = e.number || '-old-' || right(e.id, 6)
 where e.type = 'sale'
   and exists (select 1 from entries o
                where o.business_id = e.business_id
                  and o.type = 'store_out'
                  and o.number = e.number);
update entries set type = 'store_in'  where type = 'purchase';
update entries set type = 'store_out' where type = 'sale';

-- Two entry types only, from now on.
alter table entries
  add constraint entries_type_check check (type in ('store_in', 'store_out'));

-- Money columns go away. Entry quantity history is untouched.
alter table items       drop column if exists purchase_price;
alter table items       drop column if exists sale_price;
alter table entry_lines drop column if exists rate;
alter table parties     drop column if exists type;

-- Counters for the removed types are meaningless now.
delete from entry_counters where type not in ('store_in', 'store_out');

-- Available stock is always derived, never stored:
--   opening_stock + sum(store_in qty) - sum(store_out qty)
create or replace view item_stock as
select
  i.id as item_id,
  i.business_id,
  i.opening_stock
    + coalesce(sum(case when e.type = 'store_in' then l.qty end), 0)
    - coalesce(sum(case when e.type = 'store_out' then l.qty end), 0)
    as available_stock
from items i
left join entry_lines l on l.item_id = i.id
left join entries e on e.id = l.entry_id
group by i.id, i.business_id, i.opening_stock;

-- Permission rules (enforced in the API layer, src/app/api/**):
--   * Owner: full access, may edit/delete previous entries, manage staff/catalog.
--   * Staff (operator): may create store_in/store_out entries ONLY for their
--     assigned business_id; may NOT delete items, edit/delete entries, manage
--     catalog/staff, or read inventory quantities (item_stock, reports).
--     Staff bootstrap is filtered server-side.

-- Failed login attempts, for rate limiting POST /api/auth/login:
-- max 10 failures per login id per 10 minutes, then 429. A successful
-- login deletes that id's rows; rows older than the window are pruned
-- on each new failure. login_id is the typed id (may not be a real user).
create table if not exists login_attempts (
  id           bigint generated always as identity primary key,
  login_id     text not null,
  attempted_at timestamptz not null default now()
);
create index if not exists login_attempts_login_time_idx
  on login_attempts (login_id, attempted_at desc);

-- Phase 4 growth indexes (idempotent; see docs/phase4-speed-plan.md).
-- Staff bootstrap: own entries in the assigned business, newest first.
create index if not exists entries_staff_business_date_idx
  on entries (added_by_user_id, business_id, date desc);
-- Stock aggregate joins lines by item and needs the entry id.
create index if not exists entry_lines_item_entry_idx
  on entry_lines (item_id, entry_id);
-- Ordered catalog reads per business.
create index if not exists items_business_name_idx
  on items (business_id, name);

-- ---------------------------------------------------------------------------
-- Activity log (audit trail) for the owner-only Activities tab.
-- One row per successful mutation (entry/item/category/party/staff
-- create-edit-delete, CSV import, transfer check, login/logout),
-- written server-side in the SAME transaction (or same single SQL
-- statement) as the mutation — see src/lib/server/activity.ts. A
-- logging failure therefore rolls the mutation back; the log cannot
-- be bypassed from the UI, and there is no update/delete path for
-- these rows anywhere in the API or UI. Retention: keep everything.
-- Deliberately NO foreign keys: actor/entity/warehouse names are
-- snapshotted as text so a row stays readable after the entry, item
-- or staff row it describes is deleted. Pure inventory: quantities
-- only, no money fields. No backfill — logging starts when this
-- table is created.
-- ---------------------------------------------------------------------------
create table if not exists activity_logs (
  id            bigint generated always as identity primary key,
  -- clock_timestamp(): the actual insert moment (now() would be the
  -- transaction start). Displayed in IST by the Activities tab.
  created_at    timestamptz not null default clock_timestamp(),
  actor_user_id text not null,             -- login id (snapshot, no FK)
  actor_name    text not null,             -- display name at the time
  actor_role    text not null check (actor_role in ('owner', 'staff')),
  action        text not null,             -- e.g. entry.stock_out, item.edit
  entity_type   text,                      -- entry/item/category/party/staff/import/auth/transfer_check
  entity_id     text,                      -- snapshot, no FK (survives delete)
  entity_label  text,                      -- entry number / item name / ...
  business_id   text,                      -- warehouse id snapshot, no FK
  business_name text,                      -- warehouse name snapshot
  summary       text not null,             -- plain-words line for the owner
  detail        text not null default '',  -- what changed / line items
  metadata      jsonb not null default '{}'::jsonb
);
create index if not exists activity_logs_created_idx
  on activity_logs (created_at desc, id desc);
create index if not exists activity_logs_actor_idx
  on activity_logs (actor_user_id, id desc);
create index if not exists activity_logs_action_idx
  on activity_logs (action, id desc);
-- Transfer checker: receiver verification of a Stock Out entry.
-- Stock Out from the godown is mostly a transfer (e.g. GD to Manora):
-- the receiver counts what actually arrived and records it here.
-- A check NEVER creates a Stock In entry and never changes stock.
-- Re-checking inserts a new row; the latest check per entry wins and
-- the full history is kept. sent_qty is a snapshot of the entry line
-- at check time, so a later owner edit of the entry cannot rewrite
-- what was checked. Extra items that arrived but were not on the
-- entry are lines with sent_qty = 0.
-- Idempotent like the rest of this file. Apply to production as SQL
-- ONLY, after a DB backup, immediately before deploying matching code.
-- ---------------------------------------------------------------------------
create table if not exists entry_checks (
  id                 text primary key,
  entry_id           text not null references entries(id) on delete cascade,
  status             text not null check (status in ('matched', 'mismatch')),
  checked_by         text not null,           -- checker display name
  checked_by_user_id text references users(id) on delete set null,
  -- Client-generated idempotency key: a retried submit returns the
  -- existing check instead of recording a second one.
  client_id          text,
  created_at         timestamptz not null default now()
);
create unique index if not exists entry_checks_client_id_uidx
  on entry_checks (client_id) where client_id is not null;
create index if not exists entry_checks_entry_time_idx
  on entry_checks (entry_id, created_at desc, id desc);

create table if not exists entry_check_lines (
  id           bigint generated always as identity primary key,
  check_id     text not null references entry_checks(id) on delete cascade,
  item_id      text not null references items(id),
  sent_qty     numeric not null check (sent_qty >= 0),
  received_qty numeric not null check (received_qty >= 0),
  unique (check_id, item_id)
);
create index if not exists entry_check_lines_check_idx
  on entry_check_lines (check_id);
create index if not exists entry_check_lines_item_idx
  on entry_check_lines (item_id);

-- Permission rules for checks (enforced in src/app/api/entries/[id]/check):
--   * ANY logged-in user (owner, staff, no-role staff) may check ANY
--     Stock Out entry -- the receiver can be anyone on the app.
--   * The checker payload carries only that entry's sent quantities,
--     the check result, and the entry warehouse's item name/unit
--     catalog for extra items -- never stock totals or inventory
--     quantities. Someone else's Stock In stays invisible to staff.
