// StockTrack Entries tests (Phase 4 pure inventory, DB-backed) — 390px.
// Renamed from test-entry-bill.mjs: there is no bill/money anymore.
//
// Covers: entry list + type tabs (All/Stock In/Stock Out only), date
// ranges, search, month Stock In/Out qty cards, entry detail + printable
// slip (quantities only), owner edit qty -> stock recalculates, owner
// edit -> Add item via picker (new line, merging qty when the item is
// already in the entry, cancel leaves entry+stock unchanged, oversell
// via an added line blocked), owner delete -> stock restored, edit/delete
// driving stock negative blocked, and staff restrictions (own entries
// only, no money terms, no edit/Add item in detail, PATCH/DELETE -> 403).
// No money terms rendered and no money fields in payloads (deep scan).
//
// Setup (README "Tests"): seed the per-feature test DB, start the server
// against it, export TEST_OWNER_*/TEST_STAFF_*, then:
//   STOCKTRACK_URL=http://localhost:3602 node tests/test-entries.mjs
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  launch,
  newPhonePage,
  loginAs,
  apiFetch,
  check,
  summary,
  go,
  waitForDomStable,
} from "./harness.mjs";

const SHOT_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "screenshots", "phase4");
async function screenshot(page, name) {
  mkdirSync(SHOT_DIR, { recursive: true });
  await page.screenshot({ path: join(SHOT_DIR, name + ".png") });
  console.log(`  screenshot: screenshots/phase4/${name}.png`);
}
const MONEY_RE = /₹|\b(price|prices|sale|sales|purchase|purchases|profit|amount|bill|rate|supplier|customer|balance)\b|to receive/i;
const noMoney = (t) => !MONEY_RE.test(t);
function moneyKeys(value, path = "", found = []) {
  if (Array.isArray(value)) value.forEach((v, i) => moneyKeys(v, `${path}[${i}]`, found));
  else if (value && typeof value === "object")
    for (const [k, v] of Object.entries(value)) {
      if (/price|rate|amount|profit|sale|purchase|bill|balance/i.test(k)) found.push(`${path}.${k}`);
      moneyKeys(v, `${path}.${k}`, found);
    }
  return found;
}
const lineKeysOk = (e) =>
  (e?.lines ?? []).every(
    (l) => JSON.stringify(Object.keys(l).sort()) === '["itemId","qty"]'
  );

const browser = await launch();
const { page } = await newPhonePage(browser);
let pageErrors = 0;
page.on("pageerror", () => pageErrors++);
page.on("dialog", async (d) => {
  await d.accept();
});

const body = async (p = page) => p.evaluate(() => document.body.innerText);
// Condition settle instead of fixed sleeps (harness waitForDomStable);
// polling helpers below therefore re-check every ~120ms, not 250ms.
const wait = () => waitForDomStable(page);
const sorted = (a) => [...a].sort();
const sameSet = (a, b) => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));

/** Entry numbers currently listed (card headings like "Stock Out · S42"). */
async function listedNumbers(p = page) {
  const t = await body(p);
  return [...t.matchAll(/·\s((?:OUT|IN|S|P)\d+)\b/g)].map((m) => m[1]);
}

/** Poll until the listed entry numbers match the expected set (any order). */
async function waitForNumbers(expected, timeout = 20000) {
  const start = Date.now();
  let nums = await listedNumbers();
  while (!sameSet(nums, expected) && Date.now() - start < timeout) {
    await wait(250);
    nums = await listedNumbers();
  }
  return nums;
}

async function waitForText(re, timeout = 20000, p = page) {
  const start = Date.now();
  let t = await body(p);
  while (!re.test(t) && Date.now() - start < timeout) {
    await wait(250);
    t = await body(p);
  }
  return t;
}

/** Bootstrap state via the API (session cookie from the page). */
async function bootstrap(p = page) {
  const res = await apiFetch(p, "/api/bootstrap");
  if (res.status !== 200) throw new Error(`bootstrap ${res.status}`);
  return res.body;
}
const stockOf = (state, id) =>
  state.items.find((i) => i.id === id)?.availableStock;
const tmetalStock = (state) => stockOf(state, "item-tmetal-car");
const entryOf = (state, id) => state.entries.find((e) => e.id === id);
const entryQty = (state, id) => entryOf(state, id)?.lines?.[0]?.qty;
const lineQty = (state, entryId, itemId) =>
  entryOf(state, entryId)?.lines?.find((l) => l.itemId === itemId)?.qty;

/** Click a range chip ("Last 7 Days" | "Last 30 Days" | "This Month" | "All"). */
async function setRange(label) {
  const loc =
    label === "All"
      ? page.getByRole("button", { name: "All", exact: true }).first()
      : page.getByRole("button", { name: label, exact: true });
  await loc.click();
  await wait(400);
}

/** Click a type tab (All / Stock In / Stock Out). */
async function setTab(label) {
  const loc =
    label === "All"
      ? page.getByRole("button", { name: "All", exact: true }).nth(1)
      : page.getByRole("button", { name: label, exact: true });
  await loc.click();
  await wait(400);
}

/** Owner: open an entry detail and enter edit mode. */
async function openEdit(entryId) {
  await go(page, `/entry/${entryId}`);
  await page.getByRole("button", { name: "Edit entry", exact: true }).click();
  await waitForText(/Edit entry/);
  await wait(300);
}

/** In edit mode: Add item -> picker search -> set qty -> Done. */
async function editAddItem(searchText, qty) {
  await page.getByRole("button", { name: "Add item", exact: true }).click();
  await page.getByPlaceholder("Search items or barcode").fill(searchText);
  await wait(500);
  // Scope to the picker sheet: the edit form's qty inputs are still in the DOM.
  const nums = page.locator('div.fixed input[type="number"]:visible');
  const count = await nums.count();
  const prefilled = count ? await nums.nth(0).inputValue() : null;
  const sheetText = await body();
  await nums.nth(0).fill(String(qty));
  await wait(250);
  await page.getByRole("button", { name: /^Done/ }).first().click();
  await page.waitForFunction(
    () => !document.querySelector('input[placeholder="Search items or barcode"]'),
    null,
    { timeout: 10000 }
  );
  await wait(350);
  return { count, prefilled, sheetText };
}

async function saveEdit() {
  await page.getByRole("button", { name: "Save changes", exact: true }).click();
  await page
    .waitForFunction(
      () =>
        [...document.querySelectorAll("button")].some(
          (b) => b.textContent.trim() === "Edit entry"
        ) || /below zero/i.test(document.body.innerText),
      null,
      { timeout: 15000 }
    )
    .catch(() => {});
  await wait(350);
}

/** Owner: open an entry detail, edit its first line qty, save. */
async function editQty(entryId, qty) {
  await openEdit(entryId);
  const qtyInput = page.locator('input[type="number"]').first();
  const before = await qtyInput.inputValue();
  await qtyInput.fill(String(qty));
  await wait(200);
  await saveEdit();
  return before;
}

/** Owner: open an entry detail and confirm deletion in the sheet. */
async function deleteEntry(entryId) {
  await go(page, `/entry/${entryId}`);
  await page.getByRole("button", { name: "Delete entry", exact: true }).click();
  await wait(500);
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await page
    .waitForFunction(
      () =>
        /\/entry$/.test(location.pathname) ||
        /Cannot delete/i.test(document.body.innerText),
      null,
      { timeout: 15000 }
    )
    .catch(() => {});
  await wait(300);
}

try {
  // ---------- Owner ----------
  await loginAs(page, "owner");
  let state = await bootstrap();
  const gdEntries = state.entries
    .filter((e) => e.businessId === "biz-gd")
    .sort((a, b) => +new Date(b.date) - +new Date(a.date));
  check(
    "0a bootstrap: 8 GD seed entries, tmetal stock 21, types store_in/out only",
    gdEntries.length === 8 && tmetalStock(state) === 21 &&
      gdEntries.every((e) => ["store_in", "store_out"].includes(e.type) && lineKeysOk(e)),
    `entries=${gdEntries.length} stock=${tmetalStock(state)}`
  );
  check(
    "0b owner bootstrap: no money fields (deep scan), no permissions key",
    moneyKeys(state).length === 0 && !("permissions" in state),
    moneyKeys(state).join(",")
  );

  // Expected sets derived from bootstrap (seed dates are relative to seed day).
  const now = new Date();
  const startOfDay = (d) => {
    const c = new Date(d);
    c.setHours(0, 0, 0, 0);
    return c;
  };
  const endOfDay = (d) => {
    const c = new Date(d);
    c.setHours(23, 59, 59, 999);
    return c;
  };
  const inRange = (from, to) =>
    gdEntries
      .filter((e) => new Date(e.date) >= from && new Date(e.date) <= to)
      .map((e) => e.number);
  const d7from = startOfDay(now);
  d7from.setDate(d7from.getDate() - 6);
  const d30from = startOfDay(now);
  d30from.setDate(d30from.getDate() - 29);
  const monthFrom = new Date(now.getFullYear(), now.getMonth(), 1);
  const monthTo = endOfDay(new Date(now.getFullYear(), now.getMonth() + 1, 0));
  const expected7d = inRange(d7from, endOfDay(now));
  const expected30d = inRange(d30from, endOfDay(now));
  const expectedMonth = inRange(monthFrom, monthTo);
  const allNumbers = gdEntries.map((e) => e.number);

  // Month Stock In/Out qty expected from bootstrap, same math as the UI.
  let monthQtyIn = 0;
  let monthQtyOut = 0;
  for (const e of gdEntries) {
    const d = new Date(e.date);
    if (d < monthFrom || d > monthTo) continue;
    const qty = e.lines.reduce((s, l) => s + l.qty, 0);
    if (e.type === "store_in") monthQtyIn += qty;
    else monthQtyOut += qty;
  }
  const monthLabel = now.toLocaleDateString("en-IN", { month: "long" });

  // ---- 1. Entry list renders (default Last 7 Days) ----
  await go(page, "/entry");
  let t = await waitForText(new RegExp(`${monthLabel} Stock In qty`));
  check(
    "1a month Stock In qty card",
    t.includes(`${monthLabel} Stock In qty`) &&
      new RegExp(`${monthLabel} Stock In qty\\s*\\n${monthQtyIn}\\b`).test(t),
    `expected qty ${monthQtyIn}`
  );
  check(
    "1b month Stock Out qty card, no money terms on list",
    new RegExp(`${monthLabel} Stock Out qty\\s*\\n${monthQtyOut}\\b`).test(t) &&
      noMoney(t),
    `expected qty ${monthQtyOut}`
  );
  let nums = await waitForNumbers(expected7d);
  check(
    "1c default Last 7 Days range lists its entries",
    sameSet(nums, expected7d) &&
      new RegExp(`${expected7d.length} entries`).test(t),
    nums.join(",")
  );
  check(
    "1d newest first (S42 top, then OUT3296)",
    nums[0] === "S42" && nums[1] === "OUT3296",
    nums.join(",")
  );
  for (const tab of ["All", "Stock In", "Stock Out"])
    check(
      `1e tab "${tab}" present`,
      (await page.getByRole("button", { name: tab, exact: true }).count()) >= 1
    );
  check(
    "1e2 no Sale/Purchase/To Receive tabs",
    (await page.getByRole("button", { name: "Sale", exact: true }).count()) === 0 &&
      (await page.getByRole("button", { name: "Purchase", exact: true }).count()) === 0 &&
      (await page.getByRole("button", { name: "To Receive", exact: true }).count()) === 0
  );
  check(
    "1f owner Stock In + Stock Out buttons only",
    (await page.locator('a[href="/entry/new?type=store_in"]').count()) === 1 &&
      (await page.locator('a[href="/entry/new?type=store_out"]').count()) === 1 &&
      (await page.locator('a[href="/entry/new?type=purchase"]').count()) === 0 &&
      (await page.locator('a[href="/entry/new?type=sale"]').count()) === 0
  );
  await screenshot(page, "entries");

  // ---- 2. Date ranges ----
  await setRange("Last 30 Days");
  nums = await waitForNumbers(expected30d);
  t = await body();
  check(
    "2a Last 30 Days range",
    sameSet(nums, expected30d) && new RegExp(`${expected30d.length} entries`).test(t),
    nums.join(",")
  );
  await setRange("This Month");
  nums = await waitForNumbers(expectedMonth);
  check("2b This Month range", sameSet(nums, expectedMonth), nums.join(","));
  await setRange("All");
  nums = await waitForNumbers(allNumbers);
  t = await body();
  check(
    "2c All range shows all 8 GD entries, 'All dates' label",
    sameSet(nums, allNumbers) && /All dates · 8 entries/.test(t),
    nums.join(",")
  );
  await setRange("Last 7 Days");
  nums = await waitForNumbers(expected7d);
  check("2d back to Last 7 Days", sameSet(nums, expected7d), nums.join(","));
  await setRange("All");
  await waitForNumbers(allNumbers);

  // ---- 3. Type tab filters (All range) ----
  await setTab("Stock In");
  nums = await waitForNumbers(["P6", "P7", "IN18"]);
  check("3a Stock In tab only P6/P7/IN18", sameSet(nums, ["P6", "P7", "IN18"]), nums.join(","));
  await setTab("Stock Out");
  nums = await waitForNumbers(["S41", "S42", "OUT3294", "OUT3295", "OUT3296"]);
  check(
    "3b Stock Out tab only S41/S42/OUT entries",
    sameSet(nums, ["S41", "S42", "OUT3294", "OUT3295", "OUT3296"]),
    nums.join(",")
  );
  await setTab("All");
  nums = await waitForNumbers(allNumbers);
  check("3f All tab restores every entry", sameSet(nums, allNumbers), nums.join(","));

  // ---- 4. Search ----
  const search = page.locator('input[placeholder*="Search number" i]').first();
  check("4a search input present", (await search.count()) === 1);
  await search.fill("OUT3296");
  nums = await waitForNumbers(["OUT3296"]);
  check("4b search OUT3296 finds only it", sameSet(nums, ["OUT3296"]), nums.join(","));
  await search.fill("prashant");
  nums = await waitForNumbers(["IN18", "OUT3294", "OUT3295", "OUT3296"]);
  check(
    "4c search prashant finds his 4 entries",
    sameSet(nums, ["IN18", "OUT3294", "OUT3295", "OUT3296"]),
    nums.join(",")
  );
  await search.fill("tmetal");
  nums = await waitForNumbers(["P6", "OUT3296", "S42"]);
  check(
    "4d search tmetal finds entries containing it",
    sameSet(nums, ["P6", "OUT3296", "S42"]),
    nums.join(",")
  );
  await search.fill("amanora");
  nums = await waitForNumbers(["S41"]);
  check("4e search party name finds S41", sameSet(nums, ["S41"]), nums.join(","));
  await search.fill("zzzz-no-match");
  t = await waitForText(/No entries match your search/);
  nums = await listedNumbers();
  check(
    "4f no-match search shows empty state",
    nums.length === 0 && /No entries match your search/.test(t)
  );
  await search.fill("");
  await waitForNumbers(allNumbers);

  // ---- 5. Entry detail (OUT3296 via card click) ----
  await search.fill("OUT3296");
  await waitForNumbers(["OUT3296"]);
  await page.locator('a[href="/entry/entry-out3296"]').first().click();
  await page.waitForURL(/\/entry\/entry-out3296$/, { timeout: 10000 });
  t = await waitForText(/Stock out by/);
  check("5a detail URL", page.url().includes("/entry/entry-out3296"), page.url());
  check("5b detail stock out by prashant", /Stock out by\s*\nprashant/.test(t));
  check(
    "5c detail item line qty 1, Total qty 1, quantity-only",
    t.includes("tmetal car 350") && /1 Piece/.test(t) &&
      /Total qty\s*\n?1\b/.test(t.replace(/\t/g, "\n")) && noMoney(t)
  );
  check(
    "5d owner detail has Edit + Delete buttons",
    (await page.getByRole("button", { name: "Edit entry", exact: true }).count()) === 1 &&
      (await page.getByRole("button", { name: "Delete entry", exact: true }).count()) === 1
  );
  await screenshot(page, "entry-detail-owner");

  // ---- 6. Entry slip (quantities only) ----
  await page
    .getByRole("button", { name: /View stock out entry slip/i })
    .click();
  t = await waitForText(/Stock Out Entry/);
  check("6a slip business GD + title", /\nGD\n/.test(t) && /Stock Out Entry/.test(t));
  check("6b slip number OUT3296", /Number\s*\nOUT3296/.test(t));
  check(
    "6c slip item table qty + Total qty 1, no money terms",
    t.includes("tmetal car 350") && /1 Piece/.test(t) &&
      /Total qty\s*\n?1\b/.test(t.replace(/\t/g, "\n")) && noMoney(t)
  );
  check("6d slip added by prashant", /Added by prashant/.test(t.replace(/\s+/g, " ")));
  await screenshot(page, "entry-slip-owner");
  await page.getByRole("button", { name: "Back to entry", exact: true }).click();
  await waitForText(/Edit entry/);

  // ---- 7. Owner edit qty -> stock recalculates ----
  let beforeQty = await editQty("entry-out3296", 3);
  check("7a edit form qty was 1", beforeQty === "1", `before=${beforeQty}`);
  t = await waitForText(/3 Piece/);
  check("7b detail after edit qty 3 / Total qty 3, no money",
    /3 Piece/.test(t) && noMoney(t));
  state = await bootstrap();
  check(
    "7c bootstrap stock 21 -> 19 after qty 1->3",
    tmetalStock(state) === 19 && entryQty(state, "entry-out3296") === 3,
    `stock=${tmetalStock(state)}`
  );
  beforeQty = await editQty("entry-out3296", 1);
  check("7d edit form qty was 3", beforeQty === "3", `before=${beforeQty}`);
  state = await bootstrap();
  check(
    "7e bootstrap stock back to 21 after qty 3->1",
    tmetalStock(state) === 21 && entryQty(state, "entry-out3296") === 1,
    `stock=${tmetalStock(state)}`
  );

  // ---- 8. Edit driving stock negative is blocked ----
  await editQty("entry-out3296", 100);
  t = await waitForText(/below zero/i);
  check(
    "8a edit qty 100 blocked with below-zero error",
    /would make stock of tmetal car 350 go below zero/i.test(t),
    t.replace(/\s+/g, " ").slice(0, 300)
  );
  await screenshot(page, "entry-edit-blocked");
  state = await bootstrap();
  check(
    "8b entry + stock unchanged after blocked edit",
    entryQty(state, "entry-out3296") === 1 && tmetalStock(state) === 21,
    `qty=${entryQty(state, "entry-out3296")} stock=${tmetalStock(state)}`
  );
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await wait(400);

  // ---- 9. Delete driving stock negative is blocked ----
  // Raise OUT3296 to 20 (stock 21 -> 2), then deleting Stock In P6 (+10
  // tmetal) would drive tmetal to -8, so the delete must be refused.
  await editQty("entry-out3296", 20);
  state = await bootstrap();
  check("9a setup: qty 20, stock 2", tmetalStock(state) === 2, `stock=${tmetalStock(state)}`);
  await deleteEntry("entry-p6");
  t = await waitForText(/Cannot delete/i);
  check(
    "9b delete P6 blocked with below-zero error",
    /Cannot delete: stock of tmetal car 350 would go below zero/i.test(t),
    t.replace(/\s+/g, " ").slice(0, 300)
  );
  check(
    "9c still on P6 detail after blocked delete",
    page.url().includes("/entry/entry-p6"),
    page.url()
  );
  await screenshot(page, "entry-delete-blocked");
  state = await bootstrap();
  check(
    "9d P6 + stock unchanged after blocked delete",
    state.entries.some((e) => e.id === "entry-p6") && tmetalStock(state) === 2,
    `stock=${tmetalStock(state)}`
  );
  await editQty("entry-out3296", 1);
  state = await bootstrap();
  check("9e restored qty 1, stock 21", tmetalStock(state) === 21, `stock=${tmetalStock(state)}`);

  // ---- 10. Owner edit -> Add item (picker) -> save ----
  state = await bootstrap();
  const bikeBefore = stockOf(state, "item-metal-bike");
  check("10a baseline metal bike stock 41", bikeBefore === 41, `stock=${bikeBefore}`);
  await openEdit("entry-out3296");
  t = await body();
  check(
    "10b edit form has Add item, quantity-only, Total qty 1",
    (await page.getByRole("button", { name: "Add item", exact: true }).count()) === 1 &&
      noMoney(t) && /Total qty\s*\n1\b/.test(t)
  );
  await screenshot(page, "entry-edit");
  const picked = await editAddItem("metal bike 220", 3);
  check(
    "10c picker qty box, owner row shows available 41 Piece, no category, no money",
    picked.count === 1 &&
      /metal bike 220\s*\n41 Piece/.test(picked.sheetText) &&
      !/Available stock/i.test(picked.sheetText) &&
      noMoney(picked.sheetText),
    `inputs=${picked.count}`
  );
  t = await body();
  check(
    "10d draft now tmetal + metal bike, Total qty 4",
    t.includes("tmetal car 350") && t.includes("metal bike 220") &&
      /Total qty\s*\n4\b/.test(t) && noMoney(t)
  );
  await screenshot(page, "entry-edit-add-item");
  await saveEdit();
  t = await body();
  check(
    "10e detail after save shows both lines (1 Piece + 3 Piece), no money",
    /1 Piece/.test(t) && /3 Piece/.test(t) && t.includes("metal bike 220") && noMoney(t)
  );
  state = await bootstrap();
  check(
    "10f stock correct: tmetal 21 unchanged, metal bike 41 -> 38, 2 lines qty-only",
    tmetalStock(state) === 21 &&
      stockOf(state, "item-metal-bike") === 38 &&
      entryOf(state, "entry-out3296")?.lines?.length === 2 &&
      lineQty(state, "entry-out3296", "item-tmetal-car") === 1 &&
      lineQty(state, "entry-out3296", "item-metal-bike") === 3 &&
      lineKeysOk(entryOf(state, "entry-out3296")),
    `tmetal=${tmetalStock(state)} bike=${stockOf(state, "item-metal-bike")} lines=${JSON.stringify(entryOf(state, "entry-out3296")?.lines)}`
  );

  // ---- 11. Add item already in entry merges into one line ----
  await openEdit("entry-out3296");
  const merged = await editAddItem("tmetal car 350", 4);
  check(
    "11a picker prefilled with existing tmetal qty 1 (merge, not duplicate)",
    merged.prefilled === "1", `prefilled=${merged.prefilled}`
  );
  t = await body();
  const draftInputs = await page.locator('input[type="number"]').count();
  check(
    "11b draft still 2 lines, Total qty 7 (tmetal 4 + bike 3)",
    draftInputs === 2 && /Total qty\s*\n7\b/.test(t),
    `inputs=${draftInputs}`
  );
  await saveEdit();
  state = await bootstrap();
  check(
    "11c merged save: single tmetal line qty 4, tmetal stock 21 -> 18, bike 38",
    entryOf(state, "entry-out3296")?.lines?.length === 2 &&
      entryOf(state, "entry-out3296").lines.filter((l) => l.itemId === "item-tmetal-car").length === 1 &&
      lineQty(state, "entry-out3296", "item-tmetal-car") === 4 &&
      lineQty(state, "entry-out3296", "item-metal-bike") === 3 &&
      tmetalStock(state) === 18 &&
      stockOf(state, "item-metal-bike") === 38,
    `tmetal=${tmetalStock(state)} bike=${stockOf(state, "item-metal-bike")} lines=${JSON.stringify(entryOf(state, "entry-out3296")?.lines)}`
  );

  // ---- 12. Cancel edit leaves entry + stock unchanged ----
  await openEdit("entry-out3296");
  await page.locator('input[type="number"]').first().fill("9");
  await editAddItem("dnsh teddy small", 5);
  t = await body();
  check(
    "12a draft before cancel shows dnsh added, Total qty 17",
    t.includes("dnsh teddy small") && /Total qty\s*\n17\b/.test(t)
  );
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await wait(500);
  t = await body();
  check(
    "12b cancel returns to detail without dnsh, quantities back to 4 + 3",
    !t.includes("dnsh teddy small") && /4 Piece/.test(t) && /3 Piece/.test(t) &&
      (await page.getByRole("button", { name: "Edit entry", exact: true }).count()) === 1
  );
  state = await bootstrap();
  check(
    "12c entry + stock unchanged after cancel",
    entryOf(state, "entry-out3296")?.lines?.length === 2 &&
      lineQty(state, "entry-out3296", "item-tmetal-car") === 4 &&
      lineQty(state, "entry-out3296", "item-metal-bike") === 3 &&
      tmetalStock(state) === 18 &&
      stockOf(state, "item-metal-bike") === 38 &&
      stockOf(state, "item-dnsh-teddy") === 24,
    `tmetal=${tmetalStock(state)} bike=${stockOf(state, "item-metal-bike")} dnsh=${stockOf(state, "item-dnsh-teddy")}`
  );

  // ---- 13. Oversell via added line blocked ----
  await openEdit("entry-out3296");
  await editAddItem("Bamerica", 999);
  await page.getByRole("button", { name: "Save changes", exact: true }).click();
  t = await waitForText(/below zero/i);
  check(
    "13a oversell via added Bamerica line blocked with below-zero error",
    /would make stock of Bamerica go below zero/i.test(t) &&
      (await page.getByRole("button", { name: "Save changes", exact: true }).count()) === 1,
    t.replace(/\s+/g, " ").slice(0, 300)
  );
  await screenshot(page, "entry-edit-oversell-added-line");
  state = await bootstrap();
  check(
    "13b entry + stock unchanged after blocked added-line oversell",
    entryOf(state, "entry-out3296")?.lines?.length === 2 &&
      stockOf(state, "item-bamerica") === 11 &&
      tmetalStock(state) === 18,
    `bamerica=${stockOf(state, "item-bamerica")} tmetal=${tmetalStock(state)}`
  );
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await wait(400);

  // ---- 14. Restore OUT3296 to seed shape (remove added line, qty 1) ----
  await openEdit("entry-out3296");
  await page.getByRole("button", { name: "Remove metal bike 220", exact: true }).click();
  await wait(300);
  await page.locator('input[type="number"]').first().fill("1");
  await saveEdit();
  state = await bootstrap();
  check(
    "14 restored single tmetal line qty 1, stocks tmetal 21 / bike 41",
    entryOf(state, "entry-out3296")?.lines?.length === 1 &&
      entryQty(state, "entry-out3296") === 1 &&
      tmetalStock(state) === 21 &&
      stockOf(state, "item-metal-bike") === 41,
    `tmetal=${tmetalStock(state)} bike=${stockOf(state, "item-metal-bike")}`
  );

  // ---- 15. Owner delete entry -> stock restored ----
  const created = await apiFetch(page, "/api/entries", {
    method: "POST",
    body: {
      businessId: "biz-gd",
      type: "store_out",
      partyId: null,
      lines: [{ itemId: "item-tmetal-car", qty: 1 }],
    },
  });
  const throwaway = created.body?.entry ?? created.body?.value;
  check(
    "15a throwaway store_out created via API, counters returned, no money fields",
    created.status === 201 && !!throwaway?.id && !!throwaway?.number &&
      typeof created.body?.counters?.["biz-gd:store_out"] === "number" &&
      moneyKeys(created.body).length === 0,
    `status=${created.status} number=${throwaway?.number}`
  );
  state = await bootstrap();
  check("15b stock 21 -> 20 after throwaway", tmetalStock(state) === 20, `stock=${tmetalStock(state)}`);
  await go(page, "/entry");
  await setRange("All");
  const search2 = page.locator('input[placeholder*="Search number" i]').first();
  await search2.fill(throwaway.number);
  nums = await waitForNumbers([throwaway.number]);
  check("15c throwaway appears in list", sameSet(nums, [throwaway.number]), nums.join(","));
  await page.locator(`a[href="/entry/${throwaway.id}"]`).first().click();
  await page.waitForURL(new RegExp(`/entry/${throwaway.id}$`), { timeout: 10000 });
  t = await waitForText(/Stock out by/);
  check("15d throwaway detail opened", t.includes(throwaway.number), page.url());
  await page.getByRole("button", { name: "Delete entry", exact: true }).click();
  await wait(500);
  t = await body();
  check(
    "15e delete confirm sheet shown",
    /Delete this entry\?/.test(t) && t.includes(throwaway.number)
  );
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await page.waitForURL(/\/entry$/, { timeout: 15000 }).catch(() => {});
  await wait(600);
  check("15f delete returns to entry list", /\/entry$/.test(page.url()), page.url());
  state = await bootstrap();
  check(
    "15g bootstrap: throwaway gone, stock restored to 21",
    !state.entries.some((e) => e.id === throwaway.id) && tmetalStock(state) === 21,
    `stock=${tmetalStock(state)}`
  );

  // ---------- Staff ----------
  const { page: staffPage } = await newPhonePage(browser);
  staffPage.on("pageerror", () => pageErrors++);
  await loginAs(staffPage, "staff");
  const staffState = await bootstrap(staffPage);
  check(
    "16a staff bootstrap = own entries + others' Stock Out (checker), no others' Stock In, qty-only lines, no money",
    sameSet(
      staffState.entries.map((e) => e.number),
      ["IN18", "OUT3294", "OUT3295", "OUT3296", "S41", "S42"]
    ) &&
      staffState.entries.every(
        (e) => e.addedBy === "prashant" || e.type === "store_out"
      ) &&
      staffState.entries.every((e) => lineKeysOk(e)) &&
      moneyKeys(staffState).length === 0,
    staffState.entries.map((e) => e.number).join(",")
  );

  await go(staffPage, "/entry");
  await staffPage
    .getByRole("button", { name: "All", exact: true })
    .first()
    .click();
  await waitForDomStable(staffPage, { quietMs: 250, timeout: 5000 });
  let st = await body(staffPage);
  const staffNums = await listedNumbers(staffPage);
  check(
    "16b staff list = own + others' Stock Out (S41/S42 to check), no others' Stock In",
    sameSet(staffNums, ["IN18", "OUT3294", "OUT3295", "OUT3296", "S41", "S42"]),
    staffNums.join(",")
  );
  check("16c staff list quantity-only (no money terms)", noMoney(st));
  check(
    "16d staff NO legacy purchase/sale buttons",
    (await staffPage.locator('a[href="/entry/new?type=purchase"]').count()) === 0 &&
      (await staffPage.locator('a[href="/entry/new?type=sale"]').count()) === 0
  );
  check(
    "16e staff has Stock In / Stock Out buttons",
    (await staffPage.locator('a[href="/entry/new?type=store_in"]').count()) >= 1 &&
      (await staffPage.locator('a[href="/entry/new?type=store_out"]').count()) >= 1
  );
  check(
    "16f staff NO month qty cards",
    !new RegExp(`${monthLabel} Stock (In|Out) qty`).test(st)
  );
  check(
    "16g staff tabs All/Stock In/Stock Out only",
    (await staffPage.getByRole("button", { name: "Sale", exact: true }).count()) === 0 &&
      (await staffPage.getByRole("button", { name: "Purchase", exact: true }).count()) === 0 &&
      (await staffPage.getByRole("button", { name: "To Receive", exact: true }).count()) === 0 &&
      (await staffPage.getByRole("button", { name: "Stock In", exact: true }).count()) === 1 &&
      (await staffPage.getByRole("button", { name: "Stock Out", exact: true }).count()) === 1
  );
  await screenshot(staffPage, "entry-list-staff");

  // Staff detail of own entry: no edit/delete/Add item, no money.
  await staffPage.locator('a[href="/entry/entry-out3296"]').first().click();
  await staffPage.waitForURL(/\/entry\/entry-out3296$/, { timeout: 10000 });
  await waitForDomStable(staffPage, { quietMs: 250, timeout: 5000 });
  st = await body(staffPage);
  check(
    "17a staff detail opened OUT3296 with qty",
    /Stock Out · OUT3296/.test(st) && /1 Piece/.test(st),
    staffPage.url()
  );
  check(
    "17b staff detail NO edit/delete/Add item buttons (UI absent)",
    (await staffPage.getByRole("button", { name: "Edit entry", exact: true }).count()) === 0 &&
      (await staffPage.getByRole("button", { name: "Delete entry", exact: true }).count()) === 0 &&
      (await staffPage.getByRole("button", { name: "Add item", exact: true }).count()) === 0
  );
  check("17c staff detail quantity-only (no money terms)", noMoney(st));
  await screenshot(staffPage, "entry-detail-staff");

  // Staff slip: quantities only.
  await staffPage
    .getByRole("button", { name: /View stock out entry slip/i })
    .click();
  await waitForDomStable(staffPage, { quietMs: 250, timeout: 5000 });
  st = await body(staffPage);
  check(
    "17d staff slip shows item/qty, no money terms",
    /Stock Out Entry/.test(st) && st.includes("tmetal car 350") && noMoney(st)
  );

  // Staff API attacks: PATCH / DELETE an entry must be 403 (own and owner's),
  // including a PATCH that tries to add a line (owner-only Add item path).
  const patchOwn = await apiFetch(staffPage, "/api/entries/entry-out3296", {
    method: "PATCH",
    body: {
      partyId: null,
      lines: [
        { itemId: "item-tmetal-car", qty: 1 },
        { itemId: "item-metal-bike", qty: 3 },
      ],
      date: new Date().toISOString(),
      note: "",
    },
  });
  check("18a staff PATCH own entry (add line) -> 403", patchOwn.status === 403, `got ${patchOwn.status}`);
  const deleteOwn = await apiFetch(staffPage, "/api/entries/entry-out3296", {
    method: "DELETE",
  });
  check("18b staff DELETE own entry -> 403", deleteOwn.status === 403, `got ${deleteOwn.status}`);
  const patchOwner = await apiFetch(staffPage, "/api/entries/entry-s42", {
    method: "PATCH",
    body: {
      partyId: null,
      lines: [{ itemId: "item-tmetal-car", qty: 5 }],
      date: new Date().toISOString(),
      note: "",
    },
  });
  check("18c staff PATCH owner entry -> 403", patchOwner.status === 403, `got ${patchOwner.status}`);
  const deleteOwner = await apiFetch(staffPage, "/api/entries/entry-s42", {
    method: "DELETE",
  });
  check("18d staff DELETE owner entry -> 403", deleteOwner.status === 403, `got ${deleteOwner.status}`);

  state = await bootstrap();
  check(
    "18e entries + stock unchanged after staff attacks",
    entryQty(state, "entry-out3296") === 1 &&
      entryOf(state, "entry-out3296")?.lines?.length === 1 &&
      state.entries.some((e) => e.id === "entry-s42") &&
      tmetalStock(state) === 21 &&
      stockOf(state, "item-metal-bike") === 41,
    `stock=${tmetalStock(state)}`
  );

  check("19 no pageerrors", pageErrors === 0, `pageErrors=${pageErrors}`);
} catch (e) {
  check(`exception: ${e.message}`, false);
  try {
    await screenshot(page, "entry-error");
  } catch {}
} finally {
  await browser.close();
}
summary();
