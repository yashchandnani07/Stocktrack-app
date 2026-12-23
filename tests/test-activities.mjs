// Activities tab suite: owner-only audit log.
// Every CRUD type (staff + owner) must produce an activity row with
// the right actor and a current timestamp; staff are blocked in UI
// and API; filters/search/pagination work; all themes + XL font
// render without overflow at 390px. Screenshots -> screenshots/activities/
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  launch, newPhonePage, loginAs, apiFetch,
  check, summary, go, waitForBodyText, waitForNoBodyText,
} from "./harness.mjs";

const SHOT_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "screenshots", "activities");
mkdirSync(SHOT_DIR, { recursive: true });
async function shot(page, name) {
  await page.screenshot({ path: join(SHOT_DIR, `${name}.png`), animations: "disabled" });
  console.log(`  screenshot: screenshots/activities/${name}.png`);
}

const U = `Act${Date.now().toString(36)}`; // unique names for search assertions
const startedAt = Date.now();

async function activities(page, params = "") {
  const res = await apiFetch(page, `/api/activities${params}`);
  return res;
}
function find(rows, action, needle) {
  return rows.find(
    (r) => r.action === action && (!needle || `${r.summary} ${r.detail}`.includes(needle))
  );
}

const browser = await launch();
try {
  const { page: owner } = await newPhonePage(browser);
  const { page: staff } = await newPhonePage(browser);

  // --- Owner login is logged; tab visible -------------------------------
  await loginAs(owner, "owner");
  check("owner nav has Activities tab",
    (await owner.locator('nav a[href="/activities"]').count()) === 1);
  check("owner nav has 6 tabs",
    (await owner.locator("nav a").count()) === 6,
    `got ${await owner.locator("nav a").count()}`);
  await go(owner, "/activities");
  check("activities page heading", await waitForBodyText(owner, "Activities"));
  check("login activity shown in UI", await waitForBodyText(owner, "logged in"));
  check("IST time shown in UI", await waitForBodyText(owner, "IST"));

  let res = await activities(owner);
  check("GET /api/activities owner 200", res.status === 200, `got ${res.status}`);
  const loginRow = find(res.body.activities, "auth.login");
  check("auth.login row exists", !!loginRow);
  check("auth.login actor is owner", loginRow?.actorRole === "owner");
  const loginAge = Date.now() - new Date(loginRow?.createdAt).getTime();
  check("auth.login timestamp is current (<5 min old)",
    loginAge >= -60000 && loginAge < 5 * 60 * 1000, `age ${loginAge}ms`);
  check("actors list includes owner",
    res.body.actors?.some((a) => a.role === "owner"));

  // No write path for logs, even for the owner.
  res = await apiFetch(owner, "/api/activities", { method: "DELETE" });
  check("owner DELETE /api/activities blocked (405)", res.status === 405, `got ${res.status}`);
  res = await apiFetch(owner, "/api/activities", { method: "POST", body: {} });
  check("owner POST /api/activities blocked (405)", res.status === 405, `got ${res.status}`);

  // --- Staff: no tab, blocked page, 403 API ------------------------------
  await loginAs(staff, "staff");
  check("staff nav has no Activities tab",
    (await staff.locator('nav a[href="/activities"]').count()) === 0);
  check("staff nav unchanged (3 tabs)",
    (await staff.locator("nav a").count()) === 3,
    `got ${await staff.locator("nav a").count()}`);
  await go(staff, "/activities");
  check("staff direct visit shows owner-only block",
    await waitForBodyText(staff, "visible to the owner only"));
  await shot(staff, "staff-blocked");
  res = await activities(staff);
  check("staff GET /api/activities -> 403", res.status === 403, `got ${res.status}`);
  res = await apiFetch(staff, "/api/activities", { method: "DELETE" });
  check("staff DELETE /api/activities blocked", res.status >= 400, `got ${res.status}`);

  // --- Staff stock in/out (GD only) --------------------------------------
  res = await apiFetch(staff, "/api/entries", {
    method: "POST",
    body: {
      type: "store_in", businessId: "biz-gd",
      lines: [{ itemId: "item-kgn-robot", qty: 10 }],
      note: `${U} staff in`,
    },
  });
  check("staff stock in created", res.status === 201, `got ${res.status}`);
  const staffInNumber = res.body.entry?.number;
  res = await apiFetch(staff, "/api/entries", {
    method: "POST",
    body: {
      type: "store_out", businessId: "biz-gd",
      lines: [
        { itemId: "item-kgn-robot", qty: 3 },
        { itemId: "item-metal-bike", qty: 2 },
      ],
      note: `${U} staff out`,
    },
  });
  check("staff stock out created", res.status === 201, `got ${res.status}`);
  const staffOut = res.body.entry;
  // Staff cannot do owner CRUD (and those attempts must not log).
  res = await apiFetch(staff, "/api/items", {
    method: "POST",
    body: { businessId: "biz-gd", name: `${U} StaffHackItem` },
  });
  check("staff item create -> 403", res.status === 403, `got ${res.status}`);
  res = await apiFetch(staff, `/api/entries/${staffOut.id}`, { method: "DELETE" });
  check("staff entry delete -> 403", res.status === 403, `got ${res.status}`);

  // --- Owner CRUD: item / category / party / staff -----------------------
  res = await apiFetch(owner, "/api/items", {
    method: "POST",
    body: { businessId: "biz-gd", name: `${U} Widget`, unit: "Piece", openingStock: 20 },
  });
  check("owner item create", res.status === 201, `got ${res.status}`);
  const widget = res.body.item;
  res = await apiFetch(owner, `/api/items/${widget.id}`, {
    method: "PATCH",
    body: { name: `${U} Widget Pro`, unit: "Box", openingStock: 25 },
  });
  check("owner item edit", res.status === 200, `got ${res.status}`);

  res = await apiFetch(owner, "/api/categories", {
    method: "POST", body: { businessId: "biz-gd", name: `${U} Cat` },
  });
  check("owner category create", res.status === 201, `got ${res.status}`);
  const cat = res.body.category;
  res = await apiFetch(owner, `/api/categories/${cat.id}`, {
    method: "PATCH", body: { name: `${U} Cat Renamed` },
  });
  check("owner category edit", res.status === 200, `got ${res.status}`);
  res = await apiFetch(owner, `/api/categories/${cat.id}`, { method: "DELETE" });
  check("owner category delete", res.status === 200, `got ${res.status}`);

  res = await apiFetch(owner, "/api/parties", {
    method: "POST",
    body: { businessId: "biz-gd", name: `${U} Party`, phone: "9000000099" },
  });
  check("owner party create", res.status === 201, `got ${res.status}`);
  const party = res.body.party;
  res = await apiFetch(owner, `/api/parties/${party.id}`, {
    method: "PATCH", body: { name: `${U} Party Renamed` },
  });
  check("owner party edit", res.status === 200, `got ${res.status}`);
  res = await apiFetch(owner, `/api/parties/${party.id}`, { method: "DELETE" });
  check("owner party delete", res.status === 200, `got ${res.status}`);

  res = await apiFetch(owner, "/api/staff", {
    method: "POST", body: { name: `${U} Helper`, phone: "9000000098" },
  });
  check("owner staff create", res.status === 201, `got ${res.status}`);
  const helper = res.body.staff;
  res = await apiFetch(owner, `/api/staff/${helper.id}`, {
    method: "PATCH", body: { role: "operator", businessId: "biz-gd" },
  });
  check("owner staff role+warehouse assign", res.status === 200, `got ${res.status}`);
  res = await apiFetch(owner, `/api/staff/${helper.id}`, {
    method: "PATCH", body: { businessId: "biz-glow" },
  });
  check("owner staff warehouse change", res.status === 200, `got ${res.status}`);
  res = await apiFetch(owner, `/api/staff/${helper.id}`, { method: "DELETE" });
  check("owner staff delete", res.status === 200, `got ${res.status}`);

  // --- Owner entry create / edit / delete, then item delete --------------
  res = await apiFetch(owner, "/api/entries", {
    method: "POST",
    body: {
      type: "store_out", businessId: "biz-gd",
      lines: [{ itemId: widget.id, qty: 5 }],
    },
  });
  check("owner stock out created", res.status === 201, `got ${res.status}`);
  const ownerEntry = res.body.entry;
  res = await apiFetch(owner, `/api/entries/${ownerEntry.id}`, {
    method: "PATCH",
    body: { lines: [{ itemId: widget.id, qty: 7 }] },
  });
  check("owner entry edit", res.status === 200, `got ${res.status}`);
  res = await apiFetch(owner, `/api/entries/${ownerEntry.id}`, { method: "DELETE" });
  check("owner entry delete", res.status === 200, `got ${res.status}`);
  res = await apiFetch(owner, `/api/items/${widget.id}`, { method: "DELETE" });
  check("owner item delete", res.status === 200, `got ${res.status}`);

  // Keeper entities that stay alive: their log rows must KEEP their
  // tap links (contrast with the deleted widget/entry/cat/party/helper
  // above, whose earlier rows must lose theirs — defect 1).
  res = await apiFetch(owner, "/api/items", {
    method: "POST",
    body: { businessId: "biz-gd", name: `${U} KeeperItem`, unit: "Piece", openingStock: 1 },
  });
  check("owner keeper item create", res.status === 201, `got ${res.status}`);
  const keeperItem = res.body.item;
  res = await apiFetch(owner, "/api/categories", {
    method: "POST", body: { businessId: "biz-gd", name: `${U} KeeperCat` },
  });
  check("owner keeper category create", res.status === 201, `got ${res.status}`);
  const keeperCat = res.body.category;
  res = await apiFetch(owner, "/api/parties", {
    method: "POST", body: { businessId: "biz-gd", name: `${U} KeeperParty` },
  });
  check("owner keeper party create", res.status === 201, `got ${res.status}`);
  const keeperParty = res.body.party;
  res = await apiFetch(owner, "/api/staff", {
    method: "POST", body: { name: `${U} KeeperStaff`, phone: "9000000097" },
  });
  check("owner keeper staff create", res.status === 201, `got ${res.status}`);
  const keeperStaff = res.body.staff;

  // --- CSV import ---------------------------------------------------------
  res = await apiFetch(owner, "/api/items/import", {
    method: "POST",
    body: {
      businessId: "biz-gd", duplicateMode: "update",
      rows: [
        { rowNumber: 2, name: `${U} Imported`, category: `${U} ImportCat`, unit: "Piece", openingStock: 4, barcode: "", lowStockThreshold: null },
        { rowNumber: 3, name: `${U} Imported Two`, category: `${U} ImportCat`, unit: "Piece", openingStock: 6, barcode: "", lowStockThreshold: null },
      ],
    },
  });
  check("owner CSV import", res.status === 200 && res.body.created === 2,
    `got ${res.status} created=${res.body?.created}`);

  // --- Staff logout is logged ---------------------------------------------
  res = await apiFetch(staff, "/api/auth/logout", { method: "POST" });
  check("staff logout ok", res.status === 200, `got ${res.status}`);

  // --- Verify every log row ----------------------------------------------
  res = await activities(owner, "?limit=100");
  const rows = res.body.activities;
  check("activities total covers all ops", res.body.total >= 20, `total ${res.body.total}`);
  const ids = rows.map((r) => Number(r.id));
  check("newest first (ids descending)",
    ids.every((v, i) => i === 0 || ids[i - 1] > v), ids.join(","));
  check("all timestamps within this run",
    rows.every((r) => new Date(r.createdAt).getTime() >= startedAt - 5 * 60 * 1000));

  const staffIn = find(rows, "entry.stock_in", staffInNumber);
  check("staff stock-in logged", !!staffIn);
  check("staff stock-in actor is staff", staffIn?.actorRole === "staff");
  check("staff stock-in summary has warehouse+number+qty",
    !!staffIn && staffIn.summary.includes("GD") &&
    staffIn.summary.includes("1 item") && staffIn.summary.includes("total qty 10"),
    staffIn?.summary);
  check("staff stock-in detail names the item",
    !!staffIn && staffIn.detail.includes("kgn robot"), staffIn?.detail);
  check("staff stock-in links to entry", staffIn?.href === `/entry/${staffIn?.entityId}`);

  const staffOutRow = find(rows, "entry.stock_out", staffOut.number);
  check("staff stock-out logged", !!staffOutRow);
  check("staff stock-out summary counts 2 items / qty 5",
    !!staffOutRow && staffOutRow.summary.includes("2 items") &&
    staffOutRow.summary.includes("total qty 5"), staffOutRow?.summary);

  for (const [action, needle] of [
    ["item.create", `${U} Widget`],
    ["item.edit", `${U} Widget`],
    ["item.delete", `${U} Widget Pro`],
    ["category.create", `${U} Cat`],
    ["category.edit", `${U} Cat`],
    ["category.delete", `${U} Cat Renamed`],
    ["party.create", `${U} Party`],
    ["party.edit", `${U} Party`],
    ["party.delete", `${U} Party Renamed`],
    ["staff.create", `${U} Helper`],
    ["staff.delete", `${U} Helper`],
    ["entry.stock_out", ownerEntry.number],
    ["entry.edit", ownerEntry.number],
    ["entry.delete", ownerEntry.number],
    ["import.csv", "imported items from CSV"],
    ["auth.logout", "logged out"],
  ]) {
    const row = find(rows, action, needle);
    check(`logged ${action}`, !!row, row?.summary || "missing");
    if (action !== "auth.logout") {
      check(`${action} actor is owner`, row?.actorRole === "owner");
    }
  }
  const itemEdit = find(rows, "item.edit", `${U} Widget`);
  check("item edit detail shows rename/unit/opening changes",
    !!itemEdit && itemEdit.detail.includes("Widget Pro") &&
    itemEdit.detail.includes("Unit: Piece → Box") &&
    itemEdit.detail.includes("Opening stock: 20 → 25"), itemEdit?.detail);
  const entryEdit = find(rows, "entry.edit", ownerEntry.number);
  check("entry edit detail shows qty change 5 -> 7",
    !!entryEdit && entryEdit.detail.includes("5 → 7"), entryEdit?.detail);
  const staffEdits = rows.filter((r) => r.action === "staff.edit");
  check("staff role+warehouse assignment logged",
    staffEdits.some((r) => r.detail.includes("Role: no role → operator") &&
      r.detail.includes("Warehouse: no warehouse → GD")),
    staffEdits.map((r) => r.detail).join(" | "));
  check("staff warehouse change logged (GD -> Glow)",
    staffEdits.some((r) => r.detail.includes("Warehouse: GD → Glow")),
    staffEdits.map((r) => r.detail).join(" | "));
  const importRow = find(rows, "import.csv");
  check("import detail counts new items + category",
    !!importRow && importRow.summary.includes("2 items (2 new, 0 updated)") &&
    importRow.detail.includes("1 category created"), importRow?.summary);
  check("failed staff item create was NOT logged",
    !rows.some((r) => r.summary.includes("StaffHackItem")));
  check("no money words in any summary/detail",
    !rows.some((r) => /₹|price|amount|rate/i.test(`${r.summary} ${r.detail}`)));
  check("delete rows have no tap link",
    rows.filter((r) => r.action.endsWith(".delete")).every((r) => r.href === null));

  // Defect 1: EARLIER rows for a since-deleted entity must not keep a
  // tap link to the dead entity page (entry/item/party/category/
  // staff), and must be flagged entityDeleted; the rows themselves
  // stay readable (summary/detail snapshots intact, checked above).
  for (const [label, entityId, minRows] of [
    ["entry", ownerEntry.id, 3], // stock_out + edit + delete
    ["item", widget.id, 3], // create + edit + delete
    ["category", cat.id, 3],
    ["party", party.id, 3],
    ["staff", helper.id, 4], // create + 2 edits + delete
  ]) {
    const entityRows = rows.filter((r) => r.entityId === entityId);
    check(`deleted ${label}: all ${minRows} log rows present`,
      entityRows.length >= minRows, `got ${entityRows.length}`);
    check(`deleted ${label}: no row links to the dead entity`,
      entityRows.every((r) => r.href === null),
      entityRows.map((r) => `${r.action}=${r.href}`).join(" | "));
    check(`deleted ${label}: every row flagged entityDeleted`,
      entityRows.every((r) => r.entityDeleted === true));
    check(`deleted ${label}: earlier (non-delete) rows flagged too`,
      entityRows.filter((r) => !r.action.endsWith(".delete"))
        .every((r) => r.href === null && r.entityDeleted === true));
  }
  // Live entities keep their links and are not flagged.
  check("live entry row keeps entry link, not deleted",
    staffIn?.entityDeleted === false);
  for (const [label, entityId, href] of [
    ["item", keeperItem.id, `/items/${keeperItem.id}`],
    ["category", keeperCat.id, "/items"],
    ["party", keeperParty.id, `/party/${keeperParty.id}`],
    ["staff", keeperStaff.id, "/settings"],
  ]) {
    const row = rows.find((r) => r.entityId === entityId);
    check(`live ${label} row keeps tap link ${href}`,
      row?.href === href && row?.entityDeleted === false,
      `href=${row?.href} entityDeleted=${row?.entityDeleted}`);
  }
  check("import row still links to items, not deleted",
    importRow?.href === "/items" && importRow?.entityDeleted === false);

  // --- API filters / search / pagination ----------------------------------
  const staffActor = res.body.actors.find((a) => a.role === "staff");
  check("actors list includes staff", !!staffActor);
  res = await activities(owner, `?actor=${encodeURIComponent(staffActor.userId)}&limit=100`);
  check("actor filter returns only staff rows",
    res.body.activities.length > 0 &&
    res.body.activities.every((r) => r.actorRole === "staff"));
  res = await activities(owner, "?action=stock&limit=100");
  check("action=stock returns only stock in/out",
    res.body.activities.length >= 3 &&
    res.body.activities.every((r) => ["entry.stock_in", "entry.stock_out"].includes(r.action)));
  // Defect 2 (API side of the separate chips): each direction alone.
  res = await activities(owner, "?action=entry.stock_in&limit=100");
  check("action=entry.stock_in returns only Stock In",
    res.body.activities.length >= 1 &&
    res.body.activities.every((r) => r.action === "entry.stock_in") &&
    res.body.activities.some((r) => r.summary.includes(staffInNumber)));
  res = await activities(owner, "?action=entry.stock_out&limit=100");
  check("action=entry.stock_out returns only Stock Out",
    res.body.activities.length >= 2 &&
    res.body.activities.every((r) => r.action === "entry.stock_out") &&
    res.body.activities.some((r) => r.summary.includes(staffOut.number)) &&
    !res.body.activities.some((r) => r.summary.includes(staffInNumber)));
  res = await activities(owner, "?action=item.create&limit=100");
  check("exact action filter works",
    res.body.activities.length >= 1 &&
    res.body.activities.every((r) => r.action === "item.create"));
  res = await activities(owner, "?range=today&limit=100");
  check("range=today includes this run", res.body.total >= 20, `total ${res.body.total}`);
  res = await activities(owner, "?range=week&limit=100");
  check("range=week includes this run", res.body.total >= 20, `total ${res.body.total}`);
  res = await activities(owner, `?q=${encodeURIComponent(`${U} ImportCat`)}`);
  check("search finds import by created category name",
    res.body.activities.some((r) => r.action === "import.csv"),
    `total ${res.body.total}`);
  res = await activities(owner, `?q=${encodeURIComponent(staffOut.number)}`);
  check("search by entry number finds staff stock-out",
    res.body.activities.some((r) => r.action === "entry.stock_out"));
  res = await activities(owner, "?q=zzz-no-such-activity-zzz");
  check("search with no match returns empty", res.body.total === 0);

  const page1 = await activities(owner, "?limit=2");
  check("pagination page 1 has 2 rows + cursor",
    page1.body.activities.length === 2 && !!page1.body.nextCursor);
  const page2 = await activities(owner, `?limit=2&cursor=${page1.body.nextCursor}`);
  check("pagination page 2 continues without overlap",
    page2.body.activities.length === 2 &&
    page2.body.activities.every((r) => !page1.body.activities.some((p) => p.id === r.id)));

  // --- UI filters ----------------------------------------------------------
  await go(owner, "/activities");
  check("UI lists staff stock-out summary",
    await waitForBodyText(owner, staffOut.number));
  // Defect 2: separate Stock In / Stock Out chips (no combined chip).
  check("UI has separate Stock In chip",
    (await owner.getByRole("button", { name: "Stock In", exact: true }).count()) === 1);
  check("UI has separate Stock Out chip",
    (await owner.getByRole("button", { name: "Stock Out", exact: true }).count()) === 1);
  check("UI has no combined Stock In / Out chip",
    (await owner.getByRole("button", { name: "Stock In / Out", exact: true }).count()) === 0);
  await owner.getByRole("button", { name: "Stock Out", exact: true }).click();
  check("UI Stock Out filter keeps stock-out row",
    await waitForBodyText(owner, staffOut.number));
  check("UI Stock Out filter hides stock-in row",
    await waitForNoBodyText(owner, staffInNumber));
  check("UI Stock Out filter hides login rows",
    await waitForNoBodyText(owner, "logged in"));
  await shot(owner, "owner-activities-stock-out");
  await owner.getByRole("button", { name: "Stock In", exact: true }).click();
  check("UI Stock In filter keeps stock-in row",
    await waitForBodyText(owner, staffInNumber));
  check("UI Stock In filter hides stock-out row",
    await waitForNoBodyText(owner, staffOut.number));
  await owner.getByRole("button", { name: "All", exact: true }).first().click();
  check("UI All filter restores stock-out row",
    await waitForBodyText(owner, staffOut.number));
  await owner.getByPlaceholder(/Search person/).fill(`${U} Widget`);
  check("UI search finds item activity",
    await waitForBodyText(owner, `${U} Widget`));
  // Previous rows stay visible while loading (fix 3), so wait for the
  // filtered result to actually replace them before asserting/shooting.
  check("UI search narrows to widget rows only",
    await waitForNoBodyText(owner, "logged out"));
  // Defect 1 (UI): deleted item's earlier rows render readable with a
  // "deleted" hint and NO link to the dead item/entry/party pages.
  check("UI deleted-entity rows show deleted hint",
    await waitForBodyText(owner, "· deleted"));
  check("UI has no link to deleted item",
    (await owner.locator(`a[href="/items/${widget.id}"]`).count()) === 0);
  check("UI has no link to deleted entry",
    (await owner.locator(`a[href="/entry/${ownerEntry.id}"]`).count()) === 0);
  check("UI has no link to deleted party",
    (await owner.locator(`a[href="/party/${party.id}"]`).count()) === 0);
  await shot(owner, "owner-activities-deleted-entity");
  await owner.getByPlaceholder(/Search person/).fill("zzz-no-such-activity-zzz");
  check("UI filtered empty state",
    await waitForBodyText(owner, "No activities match"));
  await owner.getByPlaceholder(/Search person/).fill("");
  await owner.locator("select").selectOption(staffActor.userId);
  check("UI person filter shows staff rows",
    await waitForBodyText(owner, staffOut.number));
  check("UI person filter hides owner import row",
    await waitForNoBodyText(owner, "imported items from CSV"));
  await owner.locator("select").selectOption("all");
  await owner.getByRole("button", { name: "Today", exact: true }).click();
  check("UI Today filter shows today's rows",
    await waitForBodyText(owner, staffOut.number));
  await shot(owner, "owner-activities-filtered");

  // --- Themes + font sizes -------------------------------------------------
  const ownerId = process.env.TEST_OWNER_ID;
  for (const theme of ["dark", "light", "cream", "forest", "slate"]) {
    await owner.evaluate(
      ({ theme, ownerId }) => {
        localStorage.setItem(`stocktrack:theme:v1:${ownerId}`, theme);
      },
      { theme, ownerId }
    );
    await go(owner, "/activities");
    await waitForBodyText(owner, "Showing");
    const applied = await owner.evaluate(() => document.documentElement.dataset.theme);
    check(`theme ${theme} applies on activities`, applied === theme, `got ${applied}`);
    const overflow = await owner.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth
    );
    check(`theme ${theme} no horizontal overflow`, overflow <= 1, `overflow ${overflow}px`);
    if (theme === "dark") await shot(owner, "owner-activities-dark");
    if (theme === "cream") await shot(owner, "owner-activities-cream");
  }
  for (const size of ["small", "default", "large", "xlarge"]) {
    await owner.evaluate(
      ({ size, ownerId }) => {
        localStorage.setItem(`stocktrack:font-size:v1:${ownerId}`, size);
        localStorage.setItem(`stocktrack:theme:v1:${ownerId}`, "dark");
      },
      { size, ownerId }
    );
    await go(owner, "/activities");
    await waitForBodyText(owner, "Showing");
    const applied = await owner.evaluate(() => document.documentElement.dataset.fontSize);
    check(`font size ${size} applies`, applied === size, `got ${applied}`);
    const overflow = await owner.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth
    );
    check(`font size ${size} no horizontal overflow`, overflow <= 1, `overflow ${overflow}px`);
    if (size === "xlarge") {
      const navFit = await owner.evaluate(() => {
        const link = document.querySelector('nav a[href="/activities"]');
        return link ? link.scrollWidth - link.clientWidth : 999;
      });
      check("Activities nav label fits at XL", navFit <= 1, `overflow ${navFit}px`);
      await shot(owner, "owner-activities-dark-xl");
    }
  }
} finally {
  await browser.close();
}
summary();
