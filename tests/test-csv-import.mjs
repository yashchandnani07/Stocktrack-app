// CSV bulk import suite (Phase 3, DB-backed, pure inventory — no prices).
//
// Covers: 50-row valid import with 2 auto-created categories + thresholds,
// price columns in the file ignored silently, problem rows listed with row
// numbers while valid rows import, re-import update mode (0 created),
// opening_stock kept for items with entries, skip mode, in-file duplicates
// (last wins), Excel BOM/semicolon/quoted-thousand-separator file, header
// aliases, row cap + missing-name-column errors, sample CSV download +
// clean import, Glow import not touching GD, staff 403 + no button.
//
// Run per README "Tests": seed stocktrack_test_csv_import, start the
// server against it (PORT=3611), then
//   STOCKTRACK_URL=http://localhost:3611 node tests/test-csv-import.mjs
// with TEST_OWNER_*/TEST_STAFF_* env set. Screenshots: csv-*.
import {
  launch, newPhonePage, loginAs, logout, apiFetch, go,
  check, summary, screenshot,
} from "./harness.mjs";

const browser = await launch();
const { page } = await newPhonePage(browser);
const pageErrors = [];
page.on("pageerror", (e) => pageErrors.push(e.message));

const sleep = (ms) => page.waitForTimeout(ms);
const bodyText = () => page.evaluate(() => document.body.innerText);
async function waitText(t, timeout = 15000) {
  try {
    await page.waitForFunction((x) => document.body.innerText.includes(x), t, { timeout });
    return true;
  } catch { return false; }
}
async function bootItems() {
  const boot = await apiFetch(page, "/api/bootstrap");
  return boot.body;
}
// Tap (not click): mobile-emulation visual-viewport offset breaks
// Playwright's click hit-test inside sheet scrollers at larger font
// sizes; a centre tap is what a phone user does anyway.
async function tap(loc) {
  await loc.scrollIntoViewIfNeeded();
  const box = await loc.boundingBox();
  if (box) await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
  else await loc.click();
}
async function openImport() {
  await tap(page.getByRole("button", { name: "Import CSV", exact: true }));
  await page.getByRole("heading", { name: "Import CSV", exact: true }).waitFor();
  await sleep(300);
}
async function chooseFile(name, content) {
  await page.locator('input[type="file"]').setInputFiles({
    name,
    mimeType: "text/csv",
    buffer: Buffer.from(content, "utf8"),
  });
  // Condition wait (not a fixed sleep): preview or a file-level error.
  await page.waitForFunction(
    () => /item(s)? ready|more than 2,000 rows|no name column/.test(document.body.innerText),
    null,
    { timeout: 30000 }
  );
}
async function clickImportButton(label) {
  await tap(page.getByRole("button", { name: label, exact: true }));
  await waitText("View items", 30000);
  await sleep(300);
}
async function closeDone() {
  await tap(page.getByRole("button", { name: "View items", exact: true }));
  await sleep(500);
}
async function section(title, fn) {
  console.log(`\n== ${title} ==`);
  try { await fn(); }
  catch (e) {
    check(`${title} (no exception)`, false, e.message.split("\n")[0]);
    await screenshot(page, `csv-error-${title.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}`).catch(() => {});
  }
}

const HEADER = "name,category,unit,opening_stock,barcode,low_stock_threshold";
function fiftyRows() {
  const cats = ["Metal", "NewCatA", "NewCatB", "Figures"];
  const lines = [`${HEADER},purchase_price,sale_price`];
  for (let i = 1; i <= 50; i++) {
    const n = String(i).padStart(2, "0");
    lines.push(
      `Import Item ${n},${cats[i % 4]},Piece,${i},IMP${n},${i <= 5 ? 100 : ""},111,222`
    );
  }
  return lines.join("\n") + "\n";
}

try {
  await loginAs(page, "owner");
  await go(page, "/items");
  await waitText("Available stock");

  await section("1 choose step + sample download", async () => {
    check("1 Import CSV button next to Add Item",
      await page.getByRole("button", { name: "Import CSV", exact: true }).isVisible() &&
      await page.getByRole("button", { name: "Add Item", exact: true }).first().isVisible());
    await openImport();
    const t = await bodyText();
    check("1 choose step names target business", t.includes("Importing into GD"));
    check("1 help line", t.includes("One row per item. Name is required"));
    await screenshot(page, "csv-choose");
    const [download] = await Promise.all([
      page.waitForEvent("download", { timeout: 10000 }),
      tap(page.getByRole("link", { name: "Download sample CSV" })),
    ]);
    check("1 sample downloads as sample-items.csv",
      download.suggestedFilename() === "sample-items.csv", download.suggestedFilename());
    const path = await download.path();
    const { readFileSync } = await import("node:fs");
    const sample = readFileSync(path, "utf8");
    check("1 sample has threshold column, no price columns",
      sample.includes("low_stock_threshold") && !/price/i.test(sample), sample.split("\n")[0]);
    // Sample itself imports cleanly.
    await chooseFile("sample-items.csv", sample);
    check("1 sample preview 3 ready", await waitText("3 items ready"));
    await clickImportButton("Import 3 items");
    check("1 sample imported", (await bodyText()).includes("Imported 3 items into GD."));
    await closeDone();
  });

  await section("2 valid 50-row import", async () => {
    await openImport();
    await chooseFile("items.csv", fiftyRows());
    const t = await bodyText();
    check("2 preview summary", t.includes("50 items ready · 2 new categories"),
      t.split("\n").filter((l) => l.includes("ready")).join(" | "));
    check("2 preview names business", t.includes("Importing into GD"));
    check("2 new category chips", t.includes("NewCatA") && t.includes("NewCatB"));
    check("2 preview table + more", t.includes("Import Item 01") && t.includes("and 40 more"));
    check("2 duplicate default is Update",
      await page.getByRole("radio", { name: /Update existing items/ }).isChecked());
    await screenshot(page, "csv-preview");
    await clickImportButton("Import 50 items");
    const done = await bodyText();
    check("2 done headline", done.includes("Imported 50 items into GD."));
    check("2 done breakdown", done.includes("50 new · 0 updated · 0 rows skipped"));
    check("2 done categories created", done.includes("2 new categories created"));
    await screenshot(page, "csv-done");
    await closeDone();
    const boot = await bootItems();
    const imported = boot.items.filter((i) => i.name.startsWith("Import Item "));
    check("2 50 items in GD", imported.length === 50 && imported.every((i) => i.businessId === "biz-gd"));
    const item10 = imported.find((i) => i.name === "Import Item 10");
    check("2 stock = opening stock", item10?.availableStock === 10, `got ${item10?.availableStock}`);
    const item01 = imported.find((i) => i.name === "Import Item 01");
    check("2 threshold imported", item01?.lowStockThreshold === 100);
    check("2 price columns ignored (no price fields in payload)",
      item01 && !("purchasePrice" in item01) && !("salePrice" in item01),
      JSON.stringify(item01));
    const catNames = boot.categories.filter((c) => c.businessId === "biz-gd").map((c) => c.name);
    check("2 categories auto-created", catNames.includes("NewCatA") && catNames.includes("NewCatB"));
  });

  await section("3 problem rows", async () => {
    const csv = [
      HEADER,
      "Problem Valid One,Metal,Piece,4,PV1,",
      ",Metal,Piece,4,,",
      "Bad Qty,Metal,Piece,abc,,",
      "Negative Qty,Metal,Piece,-2,,",
      `${"x".repeat(121)},Metal,Piece,1,,`,
      "Decimal Qty,Metal,Piece,1.234,,",
      "Negative Threshold,Metal,Piece,1,,-3",
    ].join("\n");
    await openImport();
    await chooseFile("problems.csv", csv);
    const t = await bodyText();
    check("3 preview counts", t.includes("1 item ready") && t.includes("6 rows have problems"),
      t.split("\n").filter((l) => l.includes("ready")).join(" | "));
    for (const want of [
      "Row 3: name is missing",
      "Row 4: quantity is not a number",
      "Row 5: quantity cannot be negative",
      "Row 6: name is too long",
      "Row 7: quantity has more than 2 decimal places",
      "Row 8: low stock threshold cannot be negative",
    ]) check(`3 issue "${want}"`, t.includes(want));
    await screenshot(page, "csv-problems");
    await clickImportButton("Import 1 item");
    const done = await bodyText();
    check("3 valid row imported, 6 skipped",
      done.includes("1 new · 0 updated · 6 rows skipped"));
    check("3 skipped reasons stay on done screen", done.includes("Row 4: quantity is not a number"));
    await closeDone();
    const boot = await bootItems();
    check("3 only valid item exists",
      boot.items.some((i) => i.name === "Problem Valid One") &&
      !boot.items.some((i) => i.name === "Bad Qty"));
  });

  await section("4 re-import update mode", async () => {
    await openImport();
    await chooseFile("items.csv", fiftyRows());
    await waitText("50 items ready");
    await clickImportButton("Import 50 items");
    check("4 re-import 0 new 50 updated",
      (await bodyText()).includes("0 new · 50 updated · 0 rows skipped"));
    await closeDone();
    // Changed fields update (no entries yet, so opening stock updates too).
    await openImport();
    await chooseFile("one.csv",
      `${HEADER},sale_price\nImport Item 01,NewCatB,Box,999,IMP01,7,555\n`);
    await waitText("1 item ready");
    await clickImportButton("Import 1 item");
    await closeDone();
    const boot = await bootItems();
    const item01 = boot.items.find((i) => i.name === "Import Item 01");
    const catB = boot.categories.find((c) => c.name === "NewCatB" && c.businessId === "biz-gd");
    check("4 category/unit/threshold/stock updated",
      item01?.categoryId === catB?.id && item01?.unit === "Box" &&
      item01?.lowStockThreshold === 7 && item01?.availableStock === 999,
      JSON.stringify(item01));
    check("4 no duplicates created",
      boot.items.filter((i) => i.name === "Import Item 01").length === 1);
  });

  await section("5 opening stock kept with entries", async () => {
    // tmetal car 350: opening 14, entries exist, available 21.
    await openImport();
    await chooseFile("tmetal.csv",
      `${HEADER}\ntmetal car 350,Metal,Piece,500,8901001004,25\n`);
    await waitText("1 item ready");
    await clickImportButton("Import 1 item");
    const done = await bodyText();
    check("5 stock-kept line", done.includes("Opening stock was kept for 1 item"), done.split("\n").slice(0, 6).join(" | "));
    await closeDone();
    const boot = await bootItems();
    const tmetal = boot.items.find((i) => i.name === "tmetal car 350");
    check("5 opening/available unchanged, threshold updated",
      tmetal?.openingStock === 14 && tmetal?.availableStock === 21 &&
      tmetal?.lowStockThreshold === 25,
      JSON.stringify(tmetal));
  });

  await section("6 skip mode", async () => {
    await openImport();
    await chooseFile("skip.csv",
      `${HEADER}\nImport Item 02,Metal,Crate,222,IMP02,3\nSkipTest New Item,Metal,Piece,8,SK1,\n`);
    await waitText("2 items ready");
    await tap(page.getByRole("radio", { name: /Skip existing items/ }));
    await clickImportButton("Import 2 items");
    check("6 1 new 0 updated 1 skipped",
      (await bodyText()).includes("1 new · 0 updated · 1 row skipped"));
    await closeDone();
    const boot = await bootItems();
    const item02 = boot.items.find((i) => i.name === "Import Item 02");
    check("6 existing untouched in skip mode",
      item02?.unit === "Piece" && item02?.availableStock === 2);
    check("6 new item created", boot.items.some((i) => i.name === "SkipTest New Item"));
  });

  await section("7 in-file duplicates + excel + aliases", async () => {
    await openImport();
    await chooseFile("dup.csv",
      `${HEADER}\nDup Item,Metal,Piece,1,DUP1,\nOther Dup Row,Metal,Piece,2,ODR1,\nDup Item,Metal,Piece,9,DUP1,\n`);
    const t = await bodyText();
    check("7 duplicate reported, last wins preview",
      t.includes("2 items ready") && t.includes("Row 2: duplicates Row 4"));
    await clickImportButton("Import 2 items");
    await closeDone();

    await openImport();
    await chooseFile("excel.csv",
      "\uFEFFname;category;opening_stock;barcode\nExcel Item;Metal;\"1,250\";EX1\n");
    check("7 excel BOM/semicolon preview", await waitText("1 item ready"));
    await clickImportButton("Import 1 item");
    await closeDone();

    await openImport();
    await chooseFile("aliases.csv",
      "item_name,cat,qty,sku,reorder_level\nAlias Item,metal,6,AL1,2\n");
    check("7 aliases preview", await waitText("1 item ready"));
    await clickImportButton("Import 1 item");
    await closeDone();

    const boot = await bootItems();
    const dup = boot.items.filter((i) => i.name === "Dup Item");
    check("7 dup single item with last stock 9",
      dup.length === 1 && dup[0].availableStock === 9);
    check("7 excel quoted thousand separator stock 1250",
      boot.items.find((i) => i.name === "Excel Item")?.availableStock === 1250);
    const alias = boot.items.find((i) => i.name === "Alias Item");
    const metal = boot.categories.find((c) => c.name === "Metal" && c.businessId === "biz-gd");
    check("7 alias fields + case-insensitive category reuse",
      alias?.availableStock === 6 && alias?.barcode === "AL1" &&
      alias?.lowStockThreshold === 2 && alias?.categoryId === metal?.id);
  });

  await section("8 caps + bad file + api validation", async () => {
    await openImport();
    const many = [HEADER, ...Array.from({ length: 2001 }, (_, i) => `Bulk ${i},Metal,Piece,1,,`)].join("\n");
    await chooseFile("many.csv", many);
    check("8 over-2000-rows clear error", await waitText("more than 2,000 rows"));
    await chooseFile("noname.csv", "category,opening_stock\nMetal,5\n");
    check("8 no name column error", await waitText("no name column"));
    await tap(page.getByRole("button", { name: "Close", exact: true }).last());
    await sleep(400);
    let r = await apiFetch(page, "/api/items/import", {
      method: "POST",
      body: {
        businessId: "biz-gd", duplicateMode: "update",
        rows: Array.from({ length: 2001 }, (_, i) => ({ rowNumber: i + 2, name: `Bulk ${i}` })),
      },
    });
    check("8 api row cap -> 400", r.status === 400, `got ${r.status}`);
    r = await apiFetch(page, "/api/items/import", {
      method: "POST",
      body: {
        businessId: "biz-gd", duplicateMode: "update",
        rows: [
          { rowNumber: 2, name: "Api Valid", category: "ApiCat", openingStock: 3 },
          { rowNumber: 3, name: "", openingStock: 1 },
          { rowNumber: 4, name: "Api Bad", openingStock: -5 },
        ],
      },
    });
    check("8 api re-validates rows",
      r.status === 200 && r.body.created === 1 && r.body.skipped === 2 &&
      r.body.categoriesCreated === 1,
      JSON.stringify(r.body));
  });

  await section("9 glow isolation", async () => {
    await tap(page.getByRole("button", { name: "Glow", exact: true }).first());
    await sleep(600);
    await openImport();
    check("9 preview targets Glow", (await bodyText()).includes("Importing into Glow"));
    await chooseFile("glow.csv", `${HEADER}\nGlow Only Item,Metal,Piece,11,GL1,4\n`);
    await waitText("1 item ready");
    check("9 preview says Glow", (await bodyText()).includes("Importing into Glow"));
    await clickImportButton("Import 1 item");
    check("9 done says Glow", (await bodyText()).includes("Imported 1 item into Glow."));
    await closeDone();
    const boot = await bootItems();
    const glowItem = boot.items.find((i) => i.name === "Glow Only Item");
    check("9 item in Glow only",
      glowItem?.businessId === "biz-glow" &&
      !boot.items.some((i) => i.name === "Glow Only Item" && i.businessId === "biz-gd"));
    await tap(page.getByRole("button", { name: "GD", exact: true }).first());
    await sleep(600);
  });

  await section("10 staff blocked", async () => {
    await logout(page);
    await loginAs(page, "staff");
    await go(page, "/items");
    await sleep(600);
    check("10 staff sees no Import CSV button",
      (await page.getByRole("button", { name: "Import CSV", exact: true }).count()) === 0);
    const r = await apiFetch(page, "/api/items/import", {
      method: "POST",
      body: { businessId: "biz-gd", duplicateMode: "update", rows: [{ rowNumber: 2, name: "Staff Hack" }] },
    });
    check("10 staff POST import -> 403", r.status === 403, `got ${r.status}`);
    await screenshot(page, "csv-staff-items");
  });

  check("no page errors", pageErrors.length === 0, pageErrors.join(" | "));
} finally {
  await browser.close();
}
summary();
