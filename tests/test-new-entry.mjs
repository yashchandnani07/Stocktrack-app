// StockTrack Phase 2 — New Entry tests (DB-backed, real login, 390px).
//
// Covers: owner purchase end-to-end (party sheet incl. add-new-party,
// category chips/filter/add-category, item picker qty/rate, grand total,
// save -> P8, stock up via /api/bootstrap), sale (S43, stock down),
// owner store_in (IN19) / store_out (OUT3297), oversell blocked for owner
// (error shows available qty) and staff (error hides qty), manual entry
// number duplicate surfaced (409 "already used"), staff forced to
// Stock In/Out only (type=sale URL forced, no rates/totals/available in
// picker, no add party/item/category), staff store_in save + rate forced
// server-side, staff apiFetch purchase 403 + other-business store_in 403.
//
// Run (see README "Tests"): seed the per-feature test DB, start the server
// against it, export TEST_OWNER_*/TEST_STAFF_*, then:
//   STOCKTRACK_URL=http://localhost:3603 node tests/test-new-entry.mjs
// Assumes pristine seed data (scripts/test-db.mjs new-entry): GD counters
// P8 / IN19 / S43 / OUT3297; Bamerica 11, tmetal car 350 21,
// dnsh teddy small 24, bk wall clock 11; staff = GD operator.
import {
  launch,
  newPhonePage,
  loginAs,
  apiFetch,
  check,
  summary,
  screenshot,
  go,
} from "./harness.mjs";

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
  await page.waitForTimeout(300);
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

/** Open the item picker, search, set qty on the (single) match, tap Done. */
async function pickerAdd(searchText, qty, { shot = null } = {}) {
  await clickBtn("Add Items");
  await page.getByPlaceholder("Search items or barcode").fill(searchText);
  await page.waitForTimeout(450);
  const nums = page.locator('input[type="number"]:visible');
  const count = await nums.count();
  const rateVal = count > 1 ? await nums.nth(1).inputValue() : null;
  const sheetText = await body();
  await nums.nth(0).fill(String(qty));
  await page.waitForTimeout(250);
  if (shot) await screenshot(page, shot);
  await page.getByRole("button", { name: /^Done/ }).first().click();
  await page.waitForFunction(
    () => !document.querySelector('input[placeholder="Search items or barcode"]'),
    null,
    { timeout: 10000 }
  );
  await page.waitForTimeout(300);
  return { rateVal, sheetText, numInputs: count };
}

async function saveAndWaitPath(pathname) {
  await page.getByRole("button", { name: /^Save .* Entry$/ }).click();
  await waitPath(pathname);
  await page.waitForTimeout(500);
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
  check("owner bootstrap: GD counters P8/IN19/S43/OUT3297 next",
    boot.counters["biz-gd:purchase"] === 8 &&
      boot.counters["biz-gd:store_in"] === 19 &&
      boot.counters["biz-gd:sale"] === 43 &&
      boot.counters["biz-gd:store_out"] === 3297,
    JSON.stringify(boot.counters));

  // ---------- 1. Purchase form ----------
  await gotoForm("/entry/new?type=purchase", /New Purchase Entry/);
  let t = await body();
  const dateVal = await page.locator('input[type="date"]').inputValue().catch(() => "");
  const timeVal = await page.locator('input[type="time"]').inputValue().catch(() => "");
  check("purchase form: title, Purchase/Store In toggle, date/time",
    t.includes("New Purchase Entry") &&
      (await btn("Purchase").count()) > 0 &&
      (await btn("Store In").count()) > 0 &&
      !!dateVal && !!timeVal,
    `date=${dateVal} time=${timeVal}`);
  check("purchase form: auto number P8, party selector, Add Items, Save",
    /\bP8\b/.test(t) && t.includes("Select party") &&
      t.includes("Add Items") && /Save Purchase Entry/.test(t));
  await screenshot(page, "newentry-purchase");

  await clickBtn("Save Purchase Entry");
  await waitBody(/Add at least one item/);
  t = await body();
  check("empty purchase save: validation error, stays on form",
    /Add at least one item/.test(t) && page.url().includes("/entry/new"));

  // ---------- 2. Party sheet ----------
  await page.locator("button", { hasText: "Select party" }).first().click();
  await page.waitForTimeout(400);
  t = await body();
  const parties = ["4th setup", "Alto", "Amanora", "Ecco", "missing"];
  check("party sheet lists all GD parties",
    parties.every((p) => t.includes(p)),
    parties.filter((p) => t.includes(p)).join(", "));
  await screenshot(page, "newentry-party-sheet");
  await page.getByPlaceholder("Search party by name or phone").fill("alto");
  await page.waitForTimeout(450);
  t = await body();
  check("party search 'alto' filters to Alto only",
    t.includes("Alto") && !t.includes("Amanora") &&
      !t.includes("Ecco") && !t.includes("4th setup"));
  await page.locator("button", { hasText: "Alto" }).first().click();
  await page.waitForTimeout(450);
  t = await body();
  check("select Alto closes sheet, party on form",
    !t.includes("Search party by name") && t.includes("Alto") &&
      t.includes("Clear party"));

  // Add-new-party inline (owner), auto-selected.
  await page.locator("button", { hasText: "Alto" }).first().click();
  await page.waitForTimeout(400);
  await clickBtn("Add new party");
  await page.getByPlaceholder("Party name").fill("Test Supplier");
  await clickBtn("Add party");
  await page.waitForFunction(
    () =>
      document.body.innerText.includes("Test Supplier") &&
      !document.querySelector(
        'input[placeholder="Search party by name or phone"]'
      ),
    null,
    { timeout: 15000 }
  );
  t = await body();
  check("add-new-party inline: created + auto-selected",
    t.includes("Test Supplier") && !t.includes("Search party by name") &&
      t.includes("Clear party"));

  // ---------- 3. Category sheet + item picker + purchase save ----------
  await clickBtn("Add Items");
  await page.waitForTimeout(450);
  t = await body();
  const chipTexts = (await page.locator("button:visible").allInnerTexts())
    .map((c) => c.trim())
    .filter((c) => /\(\d+\)$/.test(c));
  check("category chips carry counts (All Items (15), Bh (2))",
    chipTexts.includes("All Items (15)") && chipTexts.includes("Bh (2)") &&
      chipTexts.length >= 5,
    chipTexts.join(" | "));
  await clickBtn("Bh (2)");
  await page.waitForTimeout(400);
  t = await body();
  check("category Bh filters picker (Bamerica+Banya, no tmetal)",
    t.includes("Bamerica") && t.includes("Banya") &&
      !t.includes("tmetal car 350"));
  await clickBtn("+ Add category");
  await page.getByPlaceholder("Category name").fill("TestCat");
  await clickBtn("Add");
  await waitBody(/TestCat \(0\)/);
  await waitBody(/No items found/);
  t = await body();
  check("add category inline: TestCat (0) chip, empty item list",
    t.includes("TestCat (0)") && t.includes("No items found"));
  await clickBtn("All Items (15)");
  await page.getByPlaceholder("Search items or barcode").fill("Bamerica");
  await waitBody(/Available stock\s*\n11 Piece/i);
  t = await body();
  check("picker search Bamerica: owner sees Available stock 11 Piece",
    /Available stock\s*\n11 Piece/i.test(t),
    (t.match(/Available stock\s*\n([^\n]+)/i) || [])[1] || "?");
  const nums = page.locator('input[type="number"]:visible');
  const rateVal = await nums.nth(1).inputValue();
  check("picker Bamerica rate prefilled 220 (purchase price)",
    rateVal === "220", `rate=${rateVal}`);
  await nums.nth(0).fill("4");
  await page.waitForTimeout(300);
  t = await body();
  check("picker total stock value ₹880 for 4 x 220",
    /Total stock value[\s\S]*?₹880/.test(t));
  await screenshot(page, "newentry-picker");
  await page.getByRole("button", { name: /^Done/ }).first().click();
  await page.waitForTimeout(450);
  t = await body();
  check("form line Bamerica + grand total ₹880",
    t.includes("Bamerica") && /Grand total\s*\n₹880/.test(t),
    (t.match(/Grand total\s*\n([^\n]+)/) || [])[1] || "?");

  // Toggle keeps items, number follows type.
  await clickBtn("Store In");
  t = await body();
  check("toggle to Store In: IN19, item kept",
    /\bIN19\b/.test(t) && t.includes("Bamerica"));
  await clickBtn("Purchase");
  t = await body();
  check("toggle back to Purchase: P8, item kept",
    /\bP8\b/.test(t) && t.includes("Bamerica"));

  await saveAndWaitPath("/entry");
  t = await body();
  check("purchase save lands on /entry showing P8",
    new URL(page.url()).pathname === "/entry" && /\bP8\b/.test(t), page.url());
  boot = await bootstrap();
  const p8 = entryOf(boot, "purchase", "P8");
  check("bootstrap: Bamerica 11 -> 15 after P8",
    stockOf(boot, "Bamerica") === 15, `available=${stockOf(boot, "Bamerica")}`);
  check("bootstrap: exactly one P8, line 4x220, party Test Supplier, addedBy Owner",
    p8.length === 1 &&
      p8[0].lines?.[0]?.qty === 4 && p8[0].lines?.[0]?.rate === 220 &&
      boot.parties.find((p) => p.id === p8[0].partyId)?.name === "Test Supplier" &&
      p8[0].addedBy === "Owner",
    JSON.stringify(p8[0] ?? null));

  // ---------- 4. Sale flow ----------
  await gotoForm("/entry/new?type=sale", /New Sale \/ Bill/);
  t = await body();
  check("sale form: number S43, Sale/Store Out toggle",
    /\bS43\b/.test(t) && (await btn("Sale").count()) > 0 &&
      (await btn("Store Out").count()) > 0);
  await page.locator("button", { hasText: "Select party" }).first().click();
  await page.waitForTimeout(400);
  await page.getByPlaceholder("Search party by name or phone").fill("alto");
  await page.waitForTimeout(450);
  await page.locator("button", { hasText: "Alto" }).first().click();
  await page.waitForTimeout(450);
  const salePick = await pickerAdd("tmetal car 350", 2, { shot: "newentry-sale-picker" });
  check("sale picker: tmetal rate prefilled 350, available 21 shown",
    salePick.rateVal === "350" && /Available stock\s*\n21 Piece/i.test(salePick.sheetText),
    `rate=${salePick.rateVal}`);
  t = await body();
  check("sale grand total ₹700", /Grand total\s*\n₹700/.test(t),
    (t.match(/Grand total\s*\n([^\n]+)/) || [])[1] || "?");
  await screenshot(page, "newentry-sale");
  await saveAndWaitPath("/entry");
  t = await body();
  check("sale save lands on /entry showing S43", /\bS43\b/.test(t), page.url());
  boot = await bootstrap();
  check("bootstrap: tmetal 21 -> 19 after S43",
    stockOf(boot, "tmetal car 350") === 19 &&
      entryOf(boot, "sale", "S43").length === 1,
    `available=${stockOf(boot, "tmetal car 350")}`);

  // ---------- 5. Owner store_in ----------
  await gotoForm("/entry/new?type=store_in", /Stock In/);
  t = await body();
  check("store_in form: number IN19", /\bIN19\b/.test(t));
  const inPick = await pickerAdd("bk wall clock", 1);
  check("store_in picker: bk rate prefilled 230 (purchase price)",
    inPick.rateVal === "230", `rate=${inPick.rateVal}`);
  await screenshot(page, "newentry-store-in");
  await saveAndWaitPath("/entry");
  t = await body();
  check("store_in save lands on /entry showing IN19", /\bIN19\b/.test(t), page.url());
  boot = await bootstrap();
  check("bootstrap: bk 11 -> 12 after IN19",
    stockOf(boot, "bk wall clock") === 12 &&
      entryOf(boot, "store_in", "IN19").length === 1,
    `available=${stockOf(boot, "bk wall clock")}`);

  // ---------- 6. Owner oversell blocked (qty shown) ----------
  await gotoForm("/entry/new?type=store_out", /Stock Out/);
  t = await body();
  check("store_out form: number OUT3297", /\bOUT3297\b/.test(t));
  await pickerAdd("Bamerica", 999);
  t = await body();
  check("owner inline oversell warning shows qty (Only 15 Piece in stock)",
    /Only 15 Piece in stock\./.test(t),
    (t.match(/Only [^\n]*in stock\.?/) || [""])[0]);
  await page.getByRole("button", { name: /^Save .* Entry$/ }).click();
  await waitBody(/Only 15 Piece of Bamerica in stock/);
  t = await body();
  check("owner oversell save blocked, server error shows available qty",
    page.url().includes("/entry/new") &&
      /Only 15 Piece of Bamerica in stock\./.test(t),
    (t.match(/Only [^\n]*in stock\.?/g) || []).join(" / "));
  await screenshot(page, "newentry-oversell-owner");
  boot = await bootstrap();
  check("bootstrap: OUT3297 not created, Bamerica still 15",
    entryOf(boot, "store_out", "OUT3297").length === 0 &&
      stockOf(boot, "Bamerica") === 15,
    `available=${stockOf(boot, "Bamerica")}`);

  // ---------- 7. Owner store_out success ----------
  await gotoForm("/entry/new?type=store_out", /Stock Out/);
  const outPick = await pickerAdd("bk wall clock", 1);
  check("store_out picker: bk rate prefilled 449 (sale price)",
    outPick.rateVal === "449", `rate=${outPick.rateVal}`);
  await saveAndWaitPath("/entry");
  t = await body();
  check("store_out save lands on /entry showing OUT3297",
    /\bOUT3297\b/.test(t), page.url());
  boot = await bootstrap();
  check("bootstrap: bk 12 -> 11 after OUT3297",
    stockOf(boot, "bk wall clock") === 11 &&
      entryOf(boot, "store_out", "OUT3297").length === 1,
    `available=${stockOf(boot, "bk wall clock")}`);

  // ---------- 8. Manual number duplicate -> 409 surfaced ----------
  await gotoForm("/entry/new?type=purchase", /New Purchase Entry/);
  t = await body();
  check("purchase auto number advanced to P9", /\bP9\b/.test(t));
  await clickBtn("Edit");
  const numberInput = page.getByLabel("Purchase number");
  await numberInput.fill("P8");
  await clickBtn("Done");
  t = await body();
  check("manual number P8 set on form", /\bP8\b/.test(t) && !/\bP9\b/.test(t));
  await pickerAdd("Bamerica", 1);
  await page.getByRole("button", { name: /^Save .* Entry$/ }).click();
  await waitBody(/Entry number P8 is already used/);
  t = await body();
  check("duplicate manual number: 409 error surfaced, stays on form",
    page.url().includes("/entry/new") &&
      /Entry number P8 is already used\./.test(t),
    (t.match(/Entry number[^\n]*/) || [""])[0]);
  await screenshot(page, "newentry-duplicate");
  boot = await bootstrap();
  check("bootstrap: still exactly one P8, Bamerica unchanged 15",
    entryOf(boot, "purchase", "P8").length === 1 &&
      stockOf(boot, "Bamerica") === 15,
    `available=${stockOf(boot, "Bamerica")}`);

  // ---------- 9. Staff: forced Stock In/Out only ----------
  await loginAs(page, "staff");
  boot = await bootstrap();
  check("staff bootstrap: only GD, items carry no stock/price fields",
    boot.businesses.length === 1 && boot.businesses[0].id === "biz-gd" &&
      boot.items.every((i) => i.availableStock === undefined &&
        i.purchasePrice === undefined && i.salePrice === undefined),
    `businesses=${boot.businesses.map((b) => b.id).join(",")}`);
  check("staff bootstrap: counters only store_in/store_out, entries own only",
    Object.keys(boot.counters).every((k) => /:(store_in|store_out)$/.test(k)) &&
      boot.entries.every((e) => e.addedBy === "prashant"),
    `counters=${Object.keys(boot.counters).join(",")} entries=${boot.entries.map((e) => e.number).join(",")}`);

  await gotoForm("/entry/new?type=sale", /Stock In/);
  t = await body();
  check("staff type=sale URL forced to Stock In (IN20), no Sale/Purchase toggle",
    t.includes("Stock In") && !t.includes("New Sale / Bill") &&
      !t.includes("New Purchase Entry") &&
      (await btn("Sale").count()) === 0 &&
      (await btn("Purchase").count()) === 0 &&
      (await btn("Stock In").count()) > 0 &&
      (await btn("Stock Out").count()) > 0 &&
      /\bIN20\b/.test(t),
    (t.match(/Stock in number\s*\n?\s*(\S+)/) || [])[1] || "?");
  check("staff form: no rates/totals/available/number-edit",
    !/Rate \(₹\)/.test(t) && !/Grand total/.test(t) &&
      !/Available stock/i.test(t) && !/Line total/.test(t) &&
      (await btn("Edit").count()) === 0);
  await screenshot(page, "newentry-staff");

  // Staff party sheet: no add party, no phones.
  await page.locator("button", { hasText: "Select party" }).first().click();
  await page.waitForTimeout(450);
  t = await body();
  check("staff party sheet: parties listed, no Add new party, no phone numbers",
    t.includes("Alto") && !t.includes("Add new party") &&
      !/9000000\d{3}/.test(t) &&
      (await page.getByPlaceholder("Search party", { exact: true }).count()) > 0);
  await page.getByRole("button", { name: "Close" }).last().click();
  await page.waitForTimeout(400);

  // Staff picker: qty only, no money/stock, no add item/category.
  await clickBtn("Add Items");
  await page.getByPlaceholder("Search items or barcode").fill("dnsh teddy small");
  await page.waitForTimeout(450);
  t = await body();
  check("staff picker: no add item/category, no available/rate/total, chips uncounted",
    !t.includes("Add new item") && !t.includes("Add category") &&
      !/Available stock/i.test(t) && !/Rate \(₹\)/.test(t) &&
      !/Total stock value/.test(t) && !/All Items \(\d+\)/.test(t) &&
      t.includes("All Items"));
  const staffNums = page.locator('input[type="number"]:visible');
  check("staff picker: qty-only number input",
    (await staffNums.count()) === 1, `numberInputs=${await staffNums.count()}`);
  await staffNums.nth(0).fill("2");
  await page.waitForTimeout(250);
  await screenshot(page, "newentry-staff-picker");
  await page.getByRole("button", { name: /^Done/ }).first().click();
  await page.waitForTimeout(450);
  t = await body();
  check("staff form line: dnsh qty only, still no rate/total",
    t.includes("dnsh teddy small") && !/Rate \(₹\)/.test(t) &&
      !/Grand total/.test(t));
  await saveAndWaitPath("/");
  check("staff Stock In save succeeds, lands on home", page.url().endsWith("/"),
    page.url());
  boot = await bootstrap();
  const in20 = entryOf(boot, "store_in", "IN20");
  check("staff bootstrap: own IN20 present, line rate hidden (0/omitted)",
    in20.length === 1 && in20[0].addedBy === "prashant" &&
      in20[0].lines?.[0]?.qty === 2 &&
      (in20[0].lines?.[0]?.rate === 0 || in20[0].lines?.[0]?.rate === undefined),
    JSON.stringify(in20[0] ?? null));

  // ---------- 10. Staff oversell blocked (qty hidden) ----------
  await gotoForm("/entry/new?type=store_out", /Stock Out/);
  await pickerAdd("Bamerica", 999);
  t = await body();
  check("staff form: no inline available-qty warning",
    !/Only \d+/.test(t) && !/Available stock/i.test(t));
  await page.getByRole("button", { name: /^Save .* Entry$/ }).click();
  await waitBody(/Not enough stock of Bamerica/);
  t = await body();
  const staffErr = (t.match(/Not enough stock[^\n]*/) || [""])[0];
  check("staff oversell blocked, error hides available qty (15)",
    page.url().includes("/entry/new") && !!staffErr &&
      !/\b15\b/.test(staffErr) && !/Only \d+/.test(t),
    `error="${staffErr}"`);
  await screenshot(page, "newentry-oversell-staff");

  // ---------- 11. Staff API attacks + forced rate ----------
  const purchaseAttack = await apiFetch(page, "/api/entries", {
    method: "POST",
    body: {
      businessId: "biz-gd", type: "purchase", partyId: null,
      lines: [{ itemId: "item-bamerica", qty: 1, rate: 220 }],
    },
  });
  check("staff apiFetch POST purchase -> 403",
    purchaseAttack.status === 403,
    `status=${purchaseAttack.status} error=${purchaseAttack.body?.error ?? ""}`);
  const otherBizAttack = await apiFetch(page, "/api/entries", {
    method: "POST",
    body: {
      businessId: "biz-glow", type: "store_in", partyId: null,
      lines: [{ itemId: "item-glow-star", qty: 1, rate: 1 }],
    },
  });
  check("staff apiFetch POST store_in other business (Glow) -> 403",
    otherBizAttack.status === 403,
    `status=${otherBizAttack.status} error=${otherBizAttack.body?.error ?? ""}`);
  const forcedRate = await apiFetch(page, "/api/entries", {
    method: "POST",
    body: {
      businessId: "biz-gd", type: "store_in", partyId: null,
      addedBy: "Owner",
      lines: [{ itemId: "item-dnsh-teddy", qty: 1, rate: 9999 }],
    },
  });
  check("staff apiFetch store_in with bogus rate 9999 accepted as IN21",
    forcedRate.status === 201 &&
      (forcedRate.body?.value?.number ?? forcedRate.body?.entry?.number) === "IN21",
    `status=${forcedRate.status} number=${forcedRate.body?.value?.number ?? forcedRate.body?.entry?.number ?? "?"}`);

  // ---------- 12. Owner verifies staff entries + final stock ----------
  await loginAs(page, "owner");
  boot = await bootstrap();
  const in20Owner = entryOf(boot, "store_in", "IN20")[0];
  const in21Owner = entryOf(boot, "store_in", "IN21")[0];
  check("owner bootstrap: staff IN20 rate forced to purchase price 120, addedBy prashant",
    in20Owner?.lines?.[0]?.rate === 120 && in20Owner?.addedBy === "prashant",
    JSON.stringify(in20Owner ?? null));
  check("owner bootstrap: staff IN21 rate forced 9999 -> 120, addedBy forced prashant",
    in21Owner?.lines?.[0]?.rate === 120 && in21Owner?.addedBy === "prashant",
    JSON.stringify(in21Owner ?? null));
  check("owner bootstrap final stock: dnsh 24->27, Bamerica 15, tmetal 19, bk 11",
    stockOf(boot, "dnsh teddy small") === 27 &&
      stockOf(boot, "Bamerica") === 15 &&
      stockOf(boot, "tmetal car 350") === 19 &&
      stockOf(boot, "bk wall clock") === 11,
    `dnsh=${stockOf(boot, "dnsh teddy small")} Bamerica=${stockOf(boot, "Bamerica")} tmetal=${stockOf(boot, "tmetal car 350")} bk=${stockOf(boot, "bk wall clock")}`);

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
