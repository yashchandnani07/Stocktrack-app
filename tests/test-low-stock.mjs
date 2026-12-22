// Low-stock threshold suite (Phase 3, DB-backed).
//
// Covers: Low stock / Out of stock chips + counts on Stock home, amber/red
// card indicator with "· low" / "Out of stock" wording, threshold set/edit/
// clear via the item form, no-threshold item never low, stock-out crossing
// the threshold, single-select filter behaviour + search inside Low,
// Reports summary line linking to the filtered home, GD/Glow count
// independence, item-name uniqueness (409 friendly error), threshold
// validation, and staff leak checks (no chips, no threshold/stock fields
// in staff bootstrap, item mutations 403).
//
// Run per README "Tests": seed stocktrack_test_low_stock, start the server
// against it (PORT=3612), then
//   STOCKTRACK_URL=http://localhost:3612 node tests/test-low-stock.mjs
// with TEST_OWNER_*/TEST_STAFF_* env set. Screenshots: low-*.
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
async function waitText(t, timeout = 10000) {
  try {
    await page.waitForFunction((x) => document.body.innerText.includes(x), t, { timeout });
    return true;
  } catch { return false; }
}
async function chip(label) {
  const loc = page.getByRole("button", { name: label, exact: true }).first();
  await loc.scrollIntoViewIfNeeded();
  return loc;
}
async function clickChip(label) {
  const loc = await chip(label);
  await loc.click();
  await sleep(400);
}
/** Item cards on Stock home (view-only cards, no +In/-Out links):
 *  climb from each "Opening" stat label to its card. */
async function cards() {
  return page.evaluate(() => {
    const labels = [...document.querySelectorAll("p")].filter(
      (p) => p.innerText.trim().toLowerCase() === "opening"
    );
    const seen = new Set();
    const out = [];
    for (const label of labels) {
      // Stat div -> stats grid -> card
      const el = label.parentElement?.parentElement?.parentElement;
      if (!el || seen.has(el)) continue;
      seen.add(el);
      const name = el.querySelector("p")?.innerText.trim() ?? "";
      const fig = [...el.querySelectorAll("p")].find((x) =>
        /^-?[\d,]+(\.\d+)?$/.test(x.innerText.trim())
      );
      out.push({
        name,
        text: el.innerText.replace(/\s+/g, " | "),
        figureColor: fig ? getComputedStyle(fig).color : "",
      });
    }
    return out;
  });
}
async function cardNames() {
  return (await cards()).map((c) => c.name).filter(Boolean);
}
async function figureColor(name) {
  const card = (await cards()).find((c) => c.name === name);
  return card?.figureColor ?? "";
}
async function section(title, fn) {
  console.log(`\n== ${title} ==`);
  try { await fn(); }
  catch (e) {
    check(`${title} (no exception)`, false, e.message.split("\n")[0]);
    await screenshot(page, `low-error-${title.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}`).catch(() => {});
  }
}
// Amber/red tokens: light theme #B45309 / #B91C1C; dark theme uses
// brighter equivalents of the same hues for contrast.
const AMBER = ["rgb(180, 83, 9)", "rgb(251, 191, 36)"];
const RED = ["rgb(185, 28, 28)", "rgb(248, 113, 113)"];

try {
  await loginAs(page, "owner");
  await go(page, "/");
  await waitText("All Items");

  // Seed GD: 12panda gks242 (0) and Banya (0) are out; seeded thresholds
  // make metal plane (6<=10), hunter knife (9<=10), bk clock (11<=15) low.
  await section("1 initial chips", async () => {
    check("1 Low stock chip count 3 (seeded thresholds)", await (await chip("Low stock · 3")).isVisible());
    check("1 Out of stock chip with count 2", await (await chip("Out of stock · 2")).isVisible());
    await clickChip("Out of stock · 2");
    const names = await cardNames();
    check("1 out filter = panda + Banya only",
      names.length === 2 && names.includes("12panda gks242") && names.includes("Banya"),
      names.join(","));
    check("1 out figure is red", RED.includes(await figureColor("Banya")), await figureColor("Banya"));
    check("1 out wording shown", (await bodyText()).includes("Out of stock"));
    await screenshot(page, "low-out-filter");
    await clickChip("All Items");
    check("1 All Items clears filter", (await cardNames()).length === 15);
  });

  // Create threshold fixtures via API (owner).
  let lowId, crossId;
  await section("2 api create + validation", async () => {
    const mk = (body) => apiFetch(page, "/api/items", { method: "POST", body });
    let r = await mk({ businessId: "biz-gd", name: "lowtest widget", openingStock: 5, lowStockThreshold: 5 });
    check("2 create lowtest (stock 5, threshold 5) 201", r.status === 201, `got ${r.status}`);
    check("2 response carries threshold", r.body?.item?.lowStockThreshold === 5);
    lowId = r.body?.item?.id;
    r = await mk({ businessId: "biz-gd", name: "nothreshold widget", openingStock: 3 });
    check("2 create no-threshold item, threshold null",
      r.status === 201 && r.body?.item?.lowStockThreshold === null);
    r = await mk({ businessId: "biz-gd", name: "outtest widget", openingStock: 0, lowStockThreshold: 10 });
    check("2 create outtest (stock 0, threshold 10)", r.status === 201);
    r = await mk({ businessId: "biz-gd", name: "crosstest widget", openingStock: 10, lowStockThreshold: 5 });
    check("2 create crosstest (stock 10, threshold 5)", r.status === 201);
    crossId = r.body?.item?.id;
    r = await mk({ businessId: "biz-gd", name: "bad threshold widget", openingStock: 1, lowStockThreshold: -1 });
    check("2 negative threshold -> 400", r.status === 400, `got ${r.status}`);
    r = await mk({ businessId: "biz-gd", name: "LOWTEST WIDGET", openingStock: 1 });
    check("2 duplicate name (case-insensitive) -> 409 friendly",
      r.status === 409 && /already exists in this business/.test(r.body?.error ?? ""),
      `${r.status} ${r.body?.error ?? ""}`);
    r = await mk({ businessId: "biz-glow", name: "lowtest widget", openingStock: 10 });
    check("2 same name allowed in Glow", r.status === 201, `got ${r.status}`);
    const glowDupId = r.body?.item?.id;
    r = await apiFetch(page, `/api/items/${glowDupId}`, { method: "PATCH", body: { name: "glow star figure" } });
    check("2 rename to existing Glow name -> 409", r.status === 409, `got ${r.status}`);
    r = await apiFetch(page, `/api/items/${lowId}`, { method: "PATCH", body: { lowStockThreshold: "abc" } });
    check("2 non-numeric threshold PATCH -> 400", r.status === 400, `got ${r.status}`);
    const boot = await apiFetch(page, "/api/bootstrap");
    const low = boot.body.items.find((i) => i.id === lowId);
    check("2 owner bootstrap has threshold + stock",
      low?.lowStockThreshold === 5 && low?.availableStock === 5);
  });

  // Set threshold on an existing seed item through the item form UI:
  // metal plane silver has stock 6; threshold 6 -> low (at threshold).
  await section("3 item form threshold", async () => {
    await go(page, "/items");
    await waitText("Available stock");
    await page.getByPlaceholder("Search items or barcode").fill("metal plane silver");
    await sleep(400);
    // Row tap opens item detail; Edit there opens the form sheet.
    await page.locator('a[aria-label$="stock details"]')
      .filter({ hasText: "metal plane silver" }).first().click();
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    await page.getByRole("heading", { name: "Edit Item", exact: true }).waitFor();
    const field = page.getByPlaceholder("e.g. 5");
    check("3 'Low stock alert at' field present",
      (await bodyText()).includes("Low stock alert at") && await field.isVisible());
    check("3 helper text", (await bodyText()).includes("Leave blank for no alert"));
    await field.fill("6");
    await screenshot(page, "low-item-form");
    await page.getByRole("button", { name: "Save Changes", exact: true }).click();
    await page.getByRole("heading", { name: "Edit Item", exact: true })
      .waitFor({ state: "detached", timeout: 20000 });
    const boot = await apiFetch(page, "/api/bootstrap");
    const plane = boot.body.items.find((i) => i.name === "metal plane silver");
    check("3 threshold saved via form", plane?.lowStockThreshold === 6,
      `got ${plane?.lowStockThreshold}`);
  });

  await section("4 low filter + indicator", async () => {
    await go(page, "/");
    await waitText("All Items");
    // Low: lowtest (5<=5), metal plane (6<=6), hunter knife (9<=10),
    // bk clock (11<=15). Out: panda, Banya, outtest.
    check("4 Low chip count 4", await (await chip("Low stock · 4")).isVisible());
    check("4 Out chip count 3", await (await chip("Out of stock · 3")).isVisible());
    await clickChip("Low stock · 4");
    const names = await cardNames();
    check("4 low filter = lowtest + metal plane + seeded lows",
      names.length === 4 && names.includes("lowtest widget") && names.includes("metal plane silver") &&
        names.includes("hunter knife set") && names.includes("bk wall clock"),
      names.join(","));
    check("4 no-threshold stock-3 item not low", !names.includes("nothreshold widget"));
    check("4 out item not in low filter", !names.includes("outtest widget"));
    check("4 low figure amber",
      AMBER.includes(await figureColor("lowtest widget")), await figureColor("lowtest widget"));
    check("4 '· low' suffix", (await bodyText()).includes("· low"));
    await screenshot(page, "low-stock-filter");
    // Search inside Low filter.
    await page.getByPlaceholder("Search item name or barcode").fill("metal");
    await sleep(400);
    check("4 search within low", JSON.stringify(await cardNames()) === JSON.stringify(["metal plane silver"]));
    await page.getByPlaceholder("Search item name or barcode").fill("");
    await sleep(400);
    // Category filter replaces Low (single-select, no stacking).
    await clickChip("Metal");
    const metalNames = await cardNames();
    check("4 category replaces low filter",
      metalNames.includes("tmetal car 350") && metalNames.length === 3, metalNames.join(","));
    // Tap Low again to clear back to All.
    await clickChip("Low stock · 4");
    await clickChip("Low stock · 4");
    check("4 tapping Low again clears to All", (await cardNames()).length === 19,
      `got ${(await cardNames()).length}`);
  });

  await section("5 stock out crosses threshold", async () => {
    const r = await apiFetch(page, "/api/entries", {
      method: "POST",
      body: { businessId: "biz-gd", type: "store_out", partyId: null, lines: [{ itemId: crossId, qty: 5 }] },
    });
    check("5 stock out entry created", r.status === 200 || r.status === 201, `got ${r.status}`);
    await go(page, "/");
    await waitText("All Items");
    check("5 Low count now 5", await (await chip("Low stock · 5")).isVisible());
    await clickChip("Low stock · 5");
    check("5 crosstest now low at stock 5", (await cardNames()).includes("crosstest widget"));
    await clickChip("All Items");
  });

  await section("6 reports line", async () => {
    await go(page, "/reports");
    await waitText("Reports");
    const t = await bodyText();
    check("6 reports summary line", t.includes("5 items low on stock · 3 out of stock"),
      t.split("\n").slice(0, 8).join(" | "));
    await screenshot(page, "low-reports-line");
    await page.getByRole("link", { name: /low on stock/ }).click();
    await sleep(800);
    check("6 reports line opens Low filter",
      (await cardNames()).length === 5, (await cardNames()).join(","));
    await clickChip("All Items");
  });

  await section("7 glow counts independent", async () => {
    await page.getByRole("button", { name: "Glow", exact: true }).first().click();
    await sleep(600);
    check("7 Glow Low chip no count", await (await chip("Low stock")).isVisible());
    check("7 Glow Out chip no count", await (await chip("Out of stock")).isVisible());
    await page.getByRole("button", { name: "GD", exact: true }).first().click();
    await sleep(600);
    check("7 GD counts back", await (await chip("Low stock · 5")).isVisible());
  });

  await section("8 clear threshold via form", async () => {
    await go(page, "/items");
    await waitText("Available stock");
    await page.getByPlaceholder("Search items or barcode").fill("metal plane silver");
    await sleep(400);
    // Row tap opens item detail; Edit there opens the form sheet.
    await page.locator('a[aria-label$="stock details"]')
      .filter({ hasText: "metal plane silver" }).first().click();
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    await page.getByRole("heading", { name: "Edit Item", exact: true }).waitFor();
    const field = page.getByPlaceholder("e.g. 5");
    check("8 threshold prefilled 6", (await field.inputValue()) === "6");
    await field.fill("");
    await page.getByRole("button", { name: "Save Changes", exact: true }).click();
    await page.getByRole("heading", { name: "Edit Item", exact: true })
      .waitFor({ state: "detached", timeout: 20000 });
    await go(page, "/");
    await waitText("All Items");
    check("8 Low count drops to 4", await (await chip("Low stock · 4")).isVisible());
  });

  await section("9 staff leak checks", async () => {
    await logout(page);
    await loginAs(page, "staff");
    await go(page, "/");
    await sleep(600);
    const t = await bodyText();
    check("9 staff home: no Low/Out chips",
      (await page.getByRole("button", { name: /Low stock/ }).count()) === 0 &&
      (await page.getByRole("button", { name: /Out of stock/ }).count()) === 0);
    check("9 staff home: no low indicator", !t.includes("· low"));
    const boot = await apiFetch(page, "/api/bootstrap");
    const leaked = boot.body.items.filter((i) =>
      ["lowStockThreshold", "availableStock", "openingStock", "purchasePrice", "salePrice", "totalIn", "totalOut"]
        .some((k) => k in i));
    check("9 staff bootstrap items carry no threshold/stock/price fields",
      boot.status === 200 && leaked.length === 0, `leaked ${leaked.length}`);
    let r = await apiFetch(page, "/api/items", {
      method: "POST", body: { businessId: "biz-gd", name: "staff hack", lowStockThreshold: 1 },
    });
    check("9 staff POST /api/items -> 403", r.status === 403, `got ${r.status}`);
    r = await apiFetch(page, `/api/items/${lowId}`, {
      method: "PATCH", body: { lowStockThreshold: 99 },
    });
    check("9 staff PATCH item -> 403", r.status === 403, `got ${r.status}`);
    await screenshot(page, "low-staff-home");
  });

  check("no page errors", pageErrors.length === 0, pageErrors.join(" | "));
} finally {
  await browser.close();
}
summary();
