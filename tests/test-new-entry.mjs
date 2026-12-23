// StockTrack Phase 4 — New Entry tests (pure inventory, DB-backed, 390px).
//
// Covers: owner Stock In end-to-end (legacy type=purchase URL forced to
// Stock In, party sheet incl. add-new-party plain reference, full-page
// item search with qty box per row, owner rows showing available
// qty + unit under the name incl. zero stock and in search results,
// GD + Glow, Stock In + Stock Out; staff rows unit-only with no
// quantity anywhere in the staff bootstrap payload; no category,
// per-type draft autosave/restore, Total qty, save ->
// IN19 with counters in the response and NO bootstrap refetch, stock up
// via /api/bootstrap), Stock Out (OUT3297, stock down), second Stock In
// (IN20), oversell blocked for owner (error shows available qty) and
// staff (error hides qty), manual entry number duplicate surfaced (409
// "already used"), staff forced to Stock In/Out only (type=sale URL
// forced, no money/available in picker, no add party/item/category),
// staff Stock In save, staff apiFetch legacy purchase/sale 400 +
// other-business store_in 403 + bogus money fields ignored.
// Quantity-only everywhere: no money terms rendered, no money fields in
// any payload (deep scan).
//
// Run (see README "Tests"): seed the per-feature test DB, start the server
// against it, export TEST_OWNER_*/TEST_STAFF_*, then:
//   STOCKTRACK_URL=http://localhost:3603 node tests/test-new-entry.mjs
// Assumes pristine seed data (scripts/test-db.mjs new-entry): GD counters
// IN19 / OUT3297; Bamerica 11, tmetal car 350 21, dnsh teddy small 24,
// bk wall clock 11; staff = GD Stock Operator.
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
  waitForBodyText,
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
const pageErrors = [];
page.on("pageerror", (e) => pageErrors.push(e.message));

const body = async () =>
  (await page.locator("body").innerText()).replace(/ /g, " ");
const btn = (name) => page.getByRole("button", { name, exact: true });

async function waitBody(re, timeout = 15000) {
  await page.waitForFunction(
    ({ src, flags }) => new RegExp(src, flags).test(document.body.innerText),
    { src: re.source, flags: re.flags },
    { timeout }
  );
}
async function waitPath(pathname, timeout = 15000) {
  await page.waitForFunction(
    (p) => window.location.pathname === p,
    pathname,
    { timeout }
  );
}
async function gotoForm(path, headingRe) {
  await go(page, path);
  await waitBody(headingRe);
}
async function clickBtn(name) {
  await btn(name).first().click();
  await waitForDomStable(page);
}
async function bootstrap() {
  const res = await apiFetch(page, "/api/bootstrap");
  if (res.status !== 200) throw new Error(`bootstrap ${res.status}`);
  return res.body;
}
const stockOf = (boot, name) =>
  boot.items.find((i) => i.name === name)?.availableStock;
const entryOf = (boot, type, number) =>
  boot.entries.filter((e) => e.type === type && e.number === number);

/** Full-page search: search, type qty in the row's box, clear search. */
async function pickerAdd(searchText, qty, { shot = null } = {}) {
  await page.getByPlaceholder("Search items or barcode").fill(searchText);
  await waitForDomStable(page);
  const nums = page.locator('input[type="number"]:visible');
  const count = await nums.count();
  const sheetText = await body();
  await page
    .getByLabel(`Quantity for ${searchText}`, { exact: true })
    .fill(String(qty));
  await waitForDomStable(page);
  if (shot) await screenshot(page, shot);
  await page.getByPlaceholder("Search items or barcode").fill("");
  await waitForDomStable(page);
  return { sheetText, numInputs: count };
}

/** Expand the collapsed Entry details (party/date/number) if needed. */
async function openDetails() {
  const expanded = await page
    .locator('button[aria-expanded="true"]')
    .count();
  if (!expanded) {
    await page.locator("button", { hasText: "Entry details" }).first().click();
    await waitForDomStable(page);
  }
}

async function saveAndWaitPath(pathname) {
  await page.getByRole("button", { name: /^Save .* Entry$/ }).click();
  await waitPath(pathname);
  await waitForDomStable(page, { quietMs: 250, timeout: 5000 });
}

try {
  check("viewport is 390px", page.viewportSize()?.width === 390,
    `width=${page.viewportSize()?.width}`);

  // ---------- Owner baseline ----------
  await loginAs(page, "owner");
  let boot = await bootstrap();
  check("owner bootstrap: seed stock Bamerica=11 tmetal=21 dnsh=24 bk=11",
    stockOf(boot, "Bamerica") === 11 &&
      stockOf(boot, "tmetal car 350") === 21 &&
      stockOf(boot, "dnsh teddy small") === 24 &&
      stockOf(boot, "bk wall clock") === 11,
    `Bamerica=${stockOf(boot, "Bamerica")} tmetal=${stockOf(boot, "tmetal car 350")} dnsh=${stockOf(boot, "dnsh teddy small")} bk=${stockOf(boot, "bk wall clock")}`);
  check("owner bootstrap: GD counters IN19/OUT3297 next, store types only",
    boot.counters["biz-gd:store_in"] === 19 &&
      boot.counters["biz-gd:store_out"] === 3297 &&
      Object.keys(boot.counters).every((k) => /:(store_in|store_out)$/.test(k)),
    JSON.stringify(boot.counters));
  check("owner bootstrap: no money fields, entries store_in/store_out only",
    moneyKeys(boot).length === 0 &&
      boot.entries.every((e) => ["store_in", "store_out"].includes(e.type) && lineKeysOk(e)),
    moneyKeys(boot).join(","));

  // ---------- 1. Stock In form (legacy purchase URL forced) ----------
  await gotoForm("/entry/new?type=purchase", /Stock coming into the store/);
  let t = await body();
  await openDetails();
  const dateVal = await page.locator('input[type="date"]').inputValue().catch(() => "");
  const timeVal = await page.locator('input[type="time"]').inputValue().catch(() => "");
  check("type=purchase URL forced to Stock In; toggle Stock In/Out only; date/time",
    t.includes("Stock coming into the store") &&
      (await btn("Stock In").count()) > 0 &&
      (await btn("Stock Out").count()) > 0 &&
      (await btn("Purchase").count()) === 0 &&
      (await btn("Sale").count()) === 0 &&
      !!dateVal && !!timeVal && noMoney(t),
    `date=${dateVal} time=${timeVal}`);
  check("stock-in form: auto number IN19, party selector, item search, Save",
    /\bIN19\b/.test(t) && t.includes("Select party") &&
      t.includes("Bamerica") && /Save Stock In Entry/.test(t) &&
      !/Available stock/i.test(t));
  await screenshot(page, "newentry-stock-in");

  await clickBtn("Save Stock In Entry");
  await waitBody(/Add at least one item/);
  t = await body();
  check("empty stock-in save: validation error, stays on form",
    /Add at least one item/.test(t) && page.url().includes("/entry/new"));

  // ---------- 2. Party sheet ----------
  await btn("Select party").click();
  await waitForDomStable(page);
  t = await body();
  const parties = ["4th setup", "Alto", "Amanora", "Ecco", "missing"];
  check("party sheet lists all GD parties, quantity-only",
    parties.every((p) => t.includes(p)) && noMoney(t),
    parties.filter((p) => t.includes(p)).join(", "));
  await screenshot(page, "newentry-party-sheet");
  await page.getByPlaceholder("Search party by name or phone").fill("alto");
  await waitForDomStable(page);
  t = await body();
  check("party search 'alto' filters to Alto only",
    t.includes("Alto") && !t.includes("Amanora") &&
      !t.includes("Ecco") && !t.includes("4th setup"));
  await page.locator("div.fixed button", { hasText: "Alto" }).first().click();
  await waitForDomStable(page);
  t = await body();
  check("select Alto closes sheet, party on form",
    !t.includes("Search party by name") && t.includes("Alto") &&
      t.includes("Clear party"));

  // Add-new-party inline (owner, plain name/phone), auto-selected.
  await page.getByRole("button", { name: "Party: Alto" }).click();
  await waitForDomStable(page);
  await clickBtn("Add new party");
  await page.getByPlaceholder("Party name").fill("Test Party");
  t = await body();
  check("add-party inline form name+phone only, no type/money",
    noMoney(t) && (await btn("Supplier").count()) === 0 &&
      (await btn("Customer").count()) === 0);
  await clickBtn("Add party");
  await page.waitForFunction(
    () =>
      document.body.innerText.includes("Test Party") &&
      !document.querySelector(
        'input[placeholder="Search party by name or phone"]'
      ),
    null,
    { timeout: 15000 }
  );
  t = await body();
  check("add-new-party inline: created + auto-selected",
    t.includes("Test Party") && !t.includes("Search party by name") &&
      t.includes("Clear party"));

  // ---------- 3. Full-page item search + Stock In save ----------
  t = await body();
  check("entry page: no category chips; owner rows show available qty + unit (incl. 0)",
    !/All Items \(\d+\)/.test(t) && !/Available stock/i.test(t) &&
      !t.includes("Add category") &&
      /Bamerica\s*\n11 Piece/.test(t) &&
      /12panda gks242\s*\n0 Piece/.test(t) &&
      /dnsh teddy small\s*\n24 Piece/.test(t) &&
      /tmetal car 350\s*\n21 Piece/.test(t),
    (t.match(/Bamerica[^\n]*\n[^\n]*/) || [""])[0]);
  await page.getByPlaceholder("Search items or barcode").fill("Bamerica");
  await waitForDomStable(page);
  t = await body();
  check("search Bamerica: only match, row shows 11 Piece, no category",
    /Bamerica\s*\n11 Piece/.test(t) && !t.includes("tmetal car 350") &&
      !/Available stock/i.test(t) && noMoney(t));
  const nums = page.locator('input[type="number"]:visible');
  check("row qty box only: one qty input, no Enter quantity label, no money",
    (await nums.count()) === 1 && !t.includes("Enter quantity") && noMoney(t),
    `numberInputs=${await nums.count()}`);
  await page.getByLabel("Quantity for Bamerica", { exact: true }).fill("4");
  await waitForDomStable(page);
  t = await body();
  check("sticky bar: 1 item, Total qty 4, no money terms; available stays 11 (no projection)",
    /1 item · Total qty\s*\n4\b/.test(t) && noMoney(t) &&
      /Bamerica\s*\n11 Piece/.test(t) && !/Bamerica\s*\n15 Piece/.test(t),
    (t.match(/1 item[^\n]*\n[^\n]*/) || [""])[0]);
  await screenshot(page, "newentry-picker");
  await page.getByPlaceholder("Search items or barcode").fill("");
  await waitForDomStable(page);
  t = await body();
  check("clearing search: full list back, Bamerica qty kept in row",
    t.includes("tmetal car 350") &&
      (await page.getByLabel("Quantity for Bamerica", { exact: true }).inputValue()) === "4" &&
      /1 item · Total qty\s*\n4\b/.test(t) && noMoney(t));

  // Toggle: each type has its own draft; number follows type.
  await clickBtn("Stock Out");
  t = await body();
  check("toggle to Stock Out: OUT3297, its own (empty) draft",
    /\bOUT3297\b/.test(t) && /Save Stock Out Entry/.test(t) &&
      (await page.getByLabel("Quantity for Bamerica", { exact: true }).inputValue()) === "");
  await clickBtn("Stock In");
  t = await body();
  check("toggle back to Stock In: IN19, draft qty 4 restored",
    /\bIN19\b/.test(t) && /Save Stock In Entry/.test(t) &&
      (await page.getByLabel("Quantity for Bamerica", { exact: true }).inputValue()) === "4");

  // Save: entry create returns counters; no bootstrap refetch (speed).
  const apiLog = [];
  const onReq = (r) => {
    if (r.url().includes("/api/")) apiLog.push(`${r.method()} ${new URL(r.url()).pathname}`);
  };
  page.on("request", onReq);
  const createRespP = page.waitForResponse(
    (r) => r.url().includes("/api/entries") && r.request().method() === "POST",
    { timeout: 15000 }
  );
  await page.getByRole("button", { name: /^Save .* Entry$/ }).click();
  const createResp = await createRespP;
  const createBody = await createResp.json().catch(() => ({}));
  await waitPath("/entry");
  await waitForBodyText(page, /\bIN19\b/);
  page.off("request", onReq);
  t = await body();
  check("stock-in save lands on /entry showing IN19",
    new URL(page.url()).pathname === "/entry" && /\bIN19\b/.test(t), page.url());
  check("entry create returns {ok,entry,counters} with next IN20, no money fields",
    createResp.status() >= 200 && createResp.status() < 300 &&
      createBody.ok === true &&
      createBody.entry?.number === "IN19" &&
      createBody.counters?.["biz-gd:store_in"] === 20 &&
      moneyKeys(createBody).length === 0 && lineKeysOk(createBody.entry),
    `status=${createResp.status()} counters=${JSON.stringify(createBody.counters ?? null)}`);
  check("mutation without bootstrap refetch (network log)",
    apiLog.includes("POST /api/entries") &&
      !apiLog.some((x) => x.includes("/api/bootstrap")),
    apiLog.join(", "));
  boot = await bootstrap();
  const in19 = entryOf(boot, "store_in", "IN19");
  check("bootstrap: Bamerica 11 -> 15 after IN19",
    stockOf(boot, "Bamerica") === 15, `available=${stockOf(boot, "Bamerica")}`);
  check("bootstrap: exactly one IN19, line qty 4 only, party Test Party, addedBy Owner",
    in19.length === 1 &&
      in19[0].lines?.[0]?.qty === 4 && lineKeysOk(in19[0]) &&
      boot.parties.find((p) => p.id === in19[0].partyId)?.name === "Test Party" &&
      in19[0].addedBy === "Owner",
    JSON.stringify(in19[0] ?? null));

  // ---------- 4. Stock Out flow ----------
  await gotoForm("/entry/new?type=store_out", /Stock going out of the store/);
  t = await body();
  check("stock-out form: number OUT3297, toggle, quantity-only",
    /\bOUT3297\b/.test(t) && (await btn("Stock In").count()) > 0 &&
      (await btn("Stock Out").count()) > 0 && noMoney(t));
  await openDetails();
  await btn("Select party").click();
  await waitForDomStable(page);
  await page.getByPlaceholder("Search party by name or phone").fill("alto");
  await waitForDomStable(page);
  await page.locator("div.fixed button", { hasText: "Alto" }).first().click();
  await waitForDomStable(page);
  const outPick = await pickerAdd("tmetal car 350", 2, { shot: "newentry-stock-out-picker" });
  check("stock-out search: qty row box, owner row shows 21 Piece, no money",
    outPick.numInputs === 1 &&
      /tmetal car 350\s*\n21 Piece/.test(outPick.sheetText) &&
      !/Available stock/i.test(outPick.sheetText) && noMoney(outPick.sheetText),
    `numberInputs=${outPick.numInputs}`);
  t = await body();
  check("stock-out form Total qty 2, quantity-only",
    /1 item · Total qty\s*\n2\b/.test(t) && noMoney(t));
  await screenshot(page, "newentry-stock-out");
  await saveAndWaitPath("/entry");
  t = await body();
  check("stock-out save lands on /entry showing OUT3297", /\bOUT3297\b/.test(t), page.url());
  boot = await bootstrap();
  check("bootstrap: tmetal 21 -> 19 after OUT3297",
    stockOf(boot, "tmetal car 350") === 19 &&
      entryOf(boot, "store_out", "OUT3297").length === 1,
    `available=${stockOf(boot, "tmetal car 350")}`);

  // ---------- 5. Owner second Stock In ----------
  await gotoForm("/entry/new?type=store_in", /Stock coming into the store/);
  t = await body();
  check("stock_in form: number IN20", /\bIN20\b/.test(t));
  const inPick = await pickerAdd("bk wall clock", 1);
  check("stock_in search: qty row box, owner row shows 11 Piece, no money",
    inPick.numInputs === 1 &&
      /bk wall clock\s*\n11 Piece/.test(inPick.sheetText) &&
      !/Available stock/i.test(inPick.sheetText) && noMoney(inPick.sheetText));
  await saveAndWaitPath("/entry");
  t = await body();
  check("stock_in save lands on /entry showing IN20", /\bIN20\b/.test(t), page.url());
  boot = await bootstrap();
  check("bootstrap: bk 11 -> 12 after IN20",
    stockOf(boot, "bk wall clock") === 12 &&
      entryOf(boot, "store_in", "IN20").length === 1,
    `available=${stockOf(boot, "bk wall clock")}`);

  // ---------- 6. Owner oversell blocked (qty shown) ----------
  await gotoForm("/entry/new?type=store_out", /Stock going out of the store/);
  t = await body();
  check("store_out form: number OUT3298", /\bOUT3298\b/.test(t));
  await pickerAdd("Bamerica", 999);
  t = await body();
  check("owner entry page: row shows 15 Piece, no oversell warning before save",
    /Bamerica\s*\n15 Piece/.test(t) &&
      !/Only 15/.test(t) && !/Available stock/i.test(t));
  await page.getByRole("button", { name: /^Save .* Entry$/ }).click();
  await waitBody(/Only 15 Piece of Bamerica in stock/);
  t = await body();
  check("owner oversell save blocked, server error shows available qty",
    page.url().includes("/entry/new") &&
      /Only 15 Piece of Bamerica in stock\./.test(t),
    (t.match(/Only [^\n]*in stock\.?/g) || []).join(" / "));
  await screenshot(page, "newentry-oversell-owner");
  boot = await bootstrap();
  check("bootstrap: OUT3298 not created, Bamerica still 15",
    entryOf(boot, "store_out", "OUT3298").length === 0 &&
      stockOf(boot, "Bamerica") === 15,
    `available=${stockOf(boot, "Bamerica")}`);

  // ---------- 7. Owner store_out success ----------
  await gotoForm("/entry/new?type=store_out", /Stock going out of the store/);
  t = await body();
  check("returning restores the unsaved draft (Bamerica 999, Draft restored)",
    t.includes("Draft restored") &&
      (await page.getByLabel("Quantity for Bamerica", { exact: true }).inputValue()) === "999");
  await clickBtn("Discard draft");
  await clickBtn("Yes, discard");
  t = await body();
  check("discard clears the draft",
    (await page.getByLabel("Quantity for Bamerica", { exact: true }).inputValue()) === "" &&
      /0 items · Total qty/.test(t));
  const outPick2 = await pickerAdd("bk wall clock", 1);
  check("store_out search: qty row box, owner row shows 12 Piece after Stock In, no money",
    outPick2.numInputs === 1 &&
      /bk wall clock\s*\n12 Piece/.test(outPick2.sheetText) &&
      !/Available stock/i.test(outPick2.sheetText) && noMoney(outPick2.sheetText));
  await saveAndWaitPath("/entry");
  t = await body();
  check("store_out save lands on /entry showing OUT3298",
    /\bOUT3298\b/.test(t), page.url());
  boot = await bootstrap();
  check("bootstrap: bk 12 -> 11 after OUT3298",
    stockOf(boot, "bk wall clock") === 11 &&
      entryOf(boot, "store_out", "OUT3298").length === 1,
    `available=${stockOf(boot, "bk wall clock")}`);

  // ---------- 8. Manual number duplicate -> 409 surfaced ----------
  await gotoForm("/entry/new?type=store_in", /Stock coming into the store/);
  t = await body();
  check("stock-in auto number advanced to IN21", /\bIN21\b/.test(t));
  await openDetails();
  await clickBtn("Edit");
  const numberInput = page.getByLabel("Stock in number");
  await numberInput.fill("IN19");
  await clickBtn("Done");
  t = await body();
  check("manual number IN19 set on form", /\bIN19\b/.test(t) && !/\bIN21\b/.test(t));
  await pickerAdd("Bamerica", 1);
  await page.getByRole("button", { name: /^Save .* Entry$/ }).click();
  await waitBody(/Entry number IN19 is already used/);
  t = await body();
  check("duplicate manual number: 409 error surfaced, stays on form",
    page.url().includes("/entry/new") &&
      /Entry number IN19 is already used\./.test(t),
    (t.match(/Entry number[^\n]*/) || [""])[0]);
  await screenshot(page, "newentry-duplicate");
  boot = await bootstrap();
  check("bootstrap: still exactly one IN19, Bamerica unchanged 15",
    entryOf(boot, "store_in", "IN19").length === 1 &&
      stockOf(boot, "Bamerica") === 15,
    `available=${stockOf(boot, "Bamerica")}`);

  // ---------- 9. Staff: forced Stock In/Out only ----------
  await loginAs(page, "staff");
  boot = await bootstrap();
  check("staff bootstrap: only GD, item keys exactly id/business/category/name/barcode/unit (no qty leak), no money fields",
    boot.businesses.length === 1 && boot.businesses[0].id === "biz-gd" &&
      boot.items.length > 0 &&
      boot.items.every((i) =>
        JSON.stringify(Object.keys(i).sort()) ===
          '["barcode","businessId","categoryId","id","name","unit"]' &&
        i.availableStock === undefined && i.openingStock === undefined &&
        i.totalIn === undefined && i.totalOut === undefined &&
        i.lowStockThreshold === undefined) &&
      moneyKeys(boot).length === 0,
    `businesses=${boot.businesses.map((b) => b.id).join(",")} itemKeys=${JSON.stringify(Object.keys(boot.items[0] ?? {}).sort())}`);
  check("staff bootstrap: counters only store_in/store_out, entries own + others' Stock Out only",
    Object.keys(boot.counters).every((k) => /^biz-gd:(store_in|store_out)$/.test(k)) &&
      boot.entries.every((e) => (e.addedBy === "prashant" || e.type === "store_out") && lineKeysOk(e)),
    `counters=${Object.keys(boot.counters).join(",")} entries=${boot.entries.map((e) => e.number).join(",")}`);

  await gotoForm("/entry/new?type=sale", /Stock coming into the store/);
  t = await body();
  check("staff type=sale URL forced to Stock In (IN21), Stock In/Out toggle only",
    t.includes("Stock coming into the store") &&
      (await btn("Sale").count()) === 0 &&
      (await btn("Purchase").count()) === 0 &&
      (await btn("Stock In").count()) > 0 &&
      (await btn("Stock Out").count()) > 0 &&
      /\bIN21\b/.test(t) && noMoney(t),
    (t.match(/Stock in number\s*\n?\s*(\S+)/) || [])[1] || "?");
  await openDetails();
  t = await body();
  check("staff form: rows unit-only (no qty + unit anywhere), no number-edit",
    noMoney(t) && !/Available stock/i.test(t) &&
      /Bamerica\s*\nPiece\b/.test(t) &&
      !/\d[\d,]* Piece/.test(t) &&
      (await btn("Edit").count()) === 0,
    (t.match(/Bamerica[^\n]*\n[^\n]*/) || [""])[0]);
  await screenshot(page, "newentry-staff");

  // Staff party sheet: no add party, no phones.
  await btn("Select party").click();
  await waitForDomStable(page);
  t = await body();
  check("staff party sheet: parties listed, no Add new party, no phone numbers",
    t.includes("Alto") && !t.includes("Add new party") &&
      !/9000000\d{3}/.test(t) && noMoney(t) &&
      (await page.getByPlaceholder("Search party", { exact: true }).count()) > 0);
  await page.getByRole("button", { name: "Close" }).last().click();
  await waitForDomStable(page);

  // Staff search: qty only, no money/stock, no add item/category.
  await page.getByPlaceholder("Search items or barcode").fill("dnsh teddy small");
  await waitForDomStable(page);
  t = await body();
  check("staff search: row unit-only, no add item/category, no chips, no money",
    !t.includes("Add new item") && !t.includes("Add category") &&
      /dnsh teddy small\s*\nPiece\b/.test(t) &&
      !/\d[\d,]* Piece/.test(t) &&
      !/Available stock/i.test(t) && !/All Items/.test(t) && noMoney(t),
    (t.match(/dnsh teddy small[^\n]*\n[^\n]*/) || [""])[0]);
  const staffNums = page.locator('input[type="number"]:visible');
  check("staff search: qty-only row box",
    (await staffNums.count()) === 1, `numberInputs=${await staffNums.count()}`);
  await page.getByLabel("Quantity for dnsh teddy small", { exact: true }).fill("2");
  await waitForDomStable(page);
  await screenshot(page, "newentry-staff-picker");
  await page.getByPlaceholder("Search items or barcode").fill("");
  await waitForDomStable(page);
  t = await body();
  check("staff form: dnsh qty 2 in row, Total qty 2, no money",
    t.includes("dnsh teddy small") && /1 item · Total qty\s*\n2\b/.test(t) && noMoney(t));
  await saveAndWaitPath("/");
  check("staff Stock In save succeeds, lands on home", page.url().endsWith("/"),
    page.url());
  boot = await bootstrap();
  const in21 = entryOf(boot, "store_in", "IN21");
  check("staff bootstrap: own IN21 present, line qty 2 only",
    in21.length === 1 && in21[0].addedBy === "prashant" &&
      in21[0].lines?.[0]?.qty === 2 && lineKeysOk(in21[0]),
    JSON.stringify(in21[0] ?? null));

  // ---------- 10. Staff oversell blocked (qty hidden) ----------
  await gotoForm("/entry/new?type=store_out", /Stock going out of the store/);
  await pickerAdd("Bamerica", 999);
  t = await body();
  check("staff Stock Out form: row unit-only, no inline available-qty warning",
    /Bamerica\s*\nPiece\b/.test(t) && !/\d[\d,]* Piece/.test(t) &&
      !/Only \d+/.test(t) && !/Available stock/i.test(t) && noMoney(t));
  await page.getByRole("button", { name: /^Save .* Entry$/ }).click();
  await waitBody(/Not enough stock of Bamerica/);
  t = await body();
  const staffErr = (t.match(/Not enough stock[^\n]*/) || [""])[0];
  check("staff oversell blocked, error hides available qty (15)",
    page.url().includes("/entry/new") && !!staffErr &&
      !/\b15\b/.test(staffErr) && !/Only \d+/.test(t),
    `error="${staffErr}"`);
  await screenshot(page, "newentry-oversell-staff");

  // ---------- 11. Staff API attacks + bogus money fields ignored ----------
  for (const legacyType of ["purchase", "sale"]) {
    const legacy = await apiFetch(page, "/api/entries", {
      method: "POST",
      body: {
        businessId: "biz-gd", type: legacyType, partyId: null,
        lines: [{ itemId: "item-bamerica", qty: 1 }],
      },
    });
    check(`staff apiFetch POST legacy type=${legacyType} -> 400`,
      legacy.status === 400,
      `status=${legacy.status} error=${legacy.body?.error ?? ""}`);
  }
  const otherBizAttack = await apiFetch(page, "/api/entries", {
    method: "POST",
    body: {
      businessId: "biz-glow", type: "store_in", partyId: null,
      lines: [{ itemId: "item-glow-star", qty: 1 }],
    },
  });
  check("staff apiFetch POST store_in other business (Glow) -> 403",
    otherBizAttack.status === 403,
    `status=${otherBizAttack.status} error=${otherBizAttack.body?.error ?? ""}`);
  const bogusMoney = await apiFetch(page, "/api/entries", {
    method: "POST",
    body: {
      businessId: "biz-gd", type: "store_in", partyId: null,
      addedBy: "Owner", amount: 9999,
      lines: [{ itemId: "item-dnsh-teddy", qty: 1, rate: 9999, price: 9999 }],
    },
  });
  check("staff store_in with bogus money fields accepted as IN22, fields dropped",
    bogusMoney.status === 201 &&
      bogusMoney.body?.entry?.number === "IN22" &&
      bogusMoney.body?.counters?.["biz-gd:store_in"] === 23 &&
      moneyKeys(bogusMoney.body).length === 0 && lineKeysOk(bogusMoney.body?.entry),
    `status=${bogusMoney.status} number=${bogusMoney.body?.entry?.number ?? "?"}`);

  // ---------- 12. Owner verifies staff entries + final stock ----------
  await loginAs(page, "owner");
  boot = await bootstrap();
  const in21Owner = entryOf(boot, "store_in", "IN21")[0];
  const in22Owner = entryOf(boot, "store_in", "IN22")[0];
  check("owner bootstrap: staff IN21 qty 2 only, addedBy prashant",
    in21Owner?.lines?.[0]?.qty === 2 && lineKeysOk(in21Owner) &&
      in21Owner?.addedBy === "prashant",
    JSON.stringify(in21Owner ?? null));
  check("owner bootstrap: staff IN22 bogus money dropped, addedBy forced prashant",
    in22Owner?.lines?.[0]?.qty === 1 && lineKeysOk(in22Owner) &&
      in22Owner?.addedBy === "prashant" && moneyKeys(boot).length === 0,
    JSON.stringify(in22Owner ?? null));
  check("owner bootstrap final stock: dnsh 24->27, Bamerica 15, tmetal 19, bk 11",
    stockOf(boot, "dnsh teddy small") === 27 &&
      stockOf(boot, "Bamerica") === 15 &&
      stockOf(boot, "tmetal car 350") === 19 &&
      stockOf(boot, "bk wall clock") === 11,
    `dnsh=${stockOf(boot, "dnsh teddy small")} Bamerica=${stockOf(boot, "Bamerica")} tmetal=${stockOf(boot, "tmetal car 350")} bk=${stockOf(boot, "bk wall clock")}`);

  // ---------- 13. Owner warehouse switch: Glow rows, then back to GD ----------
  // Glow seed: glow star figure 20 opening + 10 Stock In = 30;
  // glow metal car 13. Cross-check the row against item-detail remaining.
  const glowDetail = await apiFetch(page, "/api/items/item-glow-star/detail");
  check("item-detail remaining for glow star figure is 30 Piece",
    glowDetail.status === 200 &&
      glowDetail.body?.remaining === 30 &&
      glowDetail.body?.unit === "Piece",
    `status=${glowDetail.status} remaining=${glowDetail.body?.remaining}`);
  await gotoForm("/entry/new?type=store_in&business=biz-glow", /Stock coming into the store/);
  await waitBody(/glow star figure/);
  t = await body();
  check("Glow Stock In rows: glow star 30 Piece, glow metal car 13 Piece, no GD items",
    /glow star figure\s*\n30 Piece/.test(t) &&
      /glow metal car\s*\n13 Piece/.test(t) &&
      !t.includes("Bamerica") && noMoney(t),
    (t.match(/glow star figure[^\n]*\n[^\n]*/) || [""])[0]);
  await page.getByPlaceholder("Search items or barcode").fill("glow star");
  await waitForDomStable(page);
  t = await body();
  check("Glow search result row shows 30 Piece",
    /glow star figure\s*\n30 Piece/.test(t) &&
      !t.includes("glow metal car") && noMoney(t));
  await page.getByPlaceholder("Search items or barcode").fill("");
  await waitForDomStable(page);
  await clickBtn("Stock Out");
  t = await body();
  check("Glow Stock Out rows show same available qty + unit",
    /Save Stock Out Entry/.test(t) &&
      /glow star figure\s*\n30 Piece/.test(t) &&
      /glow metal car\s*\n13 Piece/.test(t) && noMoney(t));
  await gotoForm("/entry/new?type=store_in&business=biz-gd", /Stock coming into the store/);
  await waitBody(/Bamerica/);
  t = await body();
  check("switch back to GD: Bamerica row back to 15 Piece, Glow items gone",
    /Bamerica\s*\n15 Piece/.test(t) &&
      !t.includes("glow star figure") && noMoney(t),
    (t.match(/Bamerica[^\n]*\n[^\n]*/) || [""])[0]);

  check("no pageerrors", pageErrors.length === 0,
    pageErrors.join(" | ") || "none");
} catch (err) {
  check("script completed without exception", false, err.message);
  await screenshot(page, "newentry-exception").catch(() => {});
  console.log("URL at exception:", page.url());
  console.log((await body().catch(() => "")).slice(0, 1500));
} finally {
  await browser.close();
}
summary();
