// Item detail screen + Filter & Sort sheet suite (owner-only detail,
// running balance, period/warehouse filters, PDF report, prefilled
// Stock In/Out, staff blocked in UI + API, filter/sort apply/cancel/
// combine/persist). Quantity-only: no money terms anywhere.
//
// Seed math relied on (scripts/seed.mjs, GD):
//   tmetal car 350: opening 14, P6 +10 (16d ago), OUT3296 -1 (1d ago),
//     S42 -2 (today) => available 21, running 24 -> 23 -> 21.
//   GD 15 items; zero: 12panda gks242, Banya; low (threshold): metal
//     plane silver 6, bk wall clock 11, hunter knife set 9.
// This suite adds: a Glow twin of tmetal (opening 4, +6 today; §4b
// edits its opening to 9) and a GD "detail empty widget" (opening 7,
// no entries), so GD becomes 16.
//
// Run via tests/run-all.mjs item-detail (see tests/README.md).
// Screenshots: screenshots/item-detail/.
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  launch,
  newPhonePage,
  loginAs,
  logout,
  apiFetch,
  check,
  summary,
  go,
  waitForBodyText,
  waitForDomStable,
} from "./harness.mjs";

const SHOT_DIR = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "screenshots",
  "item-detail"
);
async function shot(page, name) {
  mkdirSync(SHOT_DIR, { recursive: true });
  await page.screenshot({ path: join(SHOT_DIR, name + ".png") });
  console.log(`  screenshot: screenshots/item-detail/${name}.png`);
}

const MONEY_RE =
  /₹|\b(price|prices|sale|sales|purchase|purchases|profit|amount|bill|rate|balance)\b/i;
const noMoney = (t) => !MONEY_RE.test(t);

const browser = await launch();
const { page } = await newPhonePage(browser);
const pageErrors = [];
page.on("pageerror", (e) => pageErrors.push(e.message));

const body = async () =>
  (await page.locator("body").innerText()).replace(/\s+/g, " ").trim();
const settle = async () => {
  await page.waitForLoadState("networkidle").catch(() => {});
  await waitForDomStable(page);
};
/** Item names currently listed (Stock cards / Items rows link to detail). */
const listedItems = () =>
  page.evaluate(() =>
    [...document.querySelectorAll('a[aria-label$="stock details"]')].map((a) =>
      a.getAttribute("aria-label").replace(/ stock details$/, "")
    )
  );
async function waitListed(count) {
  await page
    .waitForFunction(
      (n) =>
        document.querySelectorAll('a[aria-label$="stock details"]').length ===
        n,
      count,
      { timeout: 10000 }
    )
    .catch(() => {});
  return listedItems();
}
/** Summary numbers from the detail screen, by label. */
const summaryNumbers = () =>
  page.evaluate(() => {
    const out = {};
    for (const p of document.querySelectorAll("p")) {
      const label = p.innerText.trim().toUpperCase();
      if (
        ["OPENING STOCK", "REMAINING STOCK", "TOTAL STOCK IN", "TOTAL STOCK OUT"].includes(label)
      ) {
        out[label] = p.nextElementSibling?.innerText.replace(/\s+/g, " ").trim();
      }
    }
    return out;
  });

try {
  await loginAs(page, "owner");
  await go(page, "/");
  await settle();

  /* ---------- 1. Tap Stock card -> detail, summary + running balance --- */
  await page
    .getByRole("link", { name: "tmetal car 350 stock details" })
    .scrollIntoViewIfNeeded();
  await page.getByRole("link", { name: "tmetal car 350 stock details" }).click();
  await waitForBodyText(page, "tmetal car 350 stock");
  await settle();
  let t = await body();
  check("1 detail route /items/item-tmetal-car",
    page.url().includes("/items/item-tmetal-car"), page.url());
  check("1 header '<Item> stock' + Stock Summary + All Entries",
    t.includes("tmetal car 350 stock") && t.includes("Stock Summary") &&
      t.includes("All Entries (3)"));
  let s = await summaryNumbers();
  check("1 summary opening14 in10 out3 remaining21",
    s["OPENING STOCK"]?.startsWith("14") && s["TOTAL STOCK IN"]?.startsWith("10") &&
      s["TOTAL STOCK OUT"]?.startsWith("3") && s["REMAINING STOCK"]?.startsWith("21"),
    JSON.stringify(s));
  const cards = await page.evaluate(() =>
    [...document.querySelectorAll('a[href^="/entry/entry-"]')].map((a) =>
      a.innerText.replace(/\s+/g, " ").trim()
    )
  );
  check("1 entry cards newest first S42, OUT3296, P6",
    cards.length === 3 && cards[0].includes("Store Out S42") &&
      cards[1].includes("Store Out OUT3296") && cards[2].includes("Store In P6"),
    cards.join(" | "));
  check("1 running Available Stock 21 / 23 / 24",
    cards[0].includes("Available Stock 21") &&
      cards[1].includes("Available Stock 23") &&
      cards[2].includes("Available Stock 24"));
  check("1 cards show warehouse, Added by, signed qty",
    cards[0].includes("GD") && cards[0].includes("Added by Owner") &&
      cards[0].includes("−2") && cards[2].includes("+10") &&
      cards[1].includes("Added by prashant"));
  check("1 no money terms on detail", noMoney(t));
  await shot(page, "detail-tmetal-all");

  /* ---------- 2. Period filters ---------------------------------------- */
  await page.getByRole("button", { name: "Today", exact: true }).click();
  await settle();
  s = await summaryNumbers();
  t = await body();
  check("2 Today: opening23 in0 out2 remaining21, 1 entry",
    s["OPENING STOCK"]?.startsWith("23") && s["TOTAL STOCK IN"]?.startsWith("0") &&
      s["TOTAL STOCK OUT"]?.startsWith("2") && s["REMAINING STOCK"]?.startsWith("21") &&
      t.includes("All Entries (1)") && t.includes("Store Out S42") &&
      !t.includes("OUT3296"),
    JSON.stringify(s));

  // Week/month expectations depend on the run date: verify the invariant
  // opening + in - out = remaining and that API and UI agree exactly.
  for (const label of ["This week", "This month"]) {
    await page.getByRole("button", { name: label, exact: true }).click();
    await settle();
    s = await summaryNumbers();
    const num = (v) => Number(String(v).replace(/[^0-9.]/g, ""));
    check(`2 ${label}: opening + in - out = remaining`,
      num(s["OPENING STOCK"]) + num(s["TOTAL STOCK IN"]) -
        num(s["TOTAL STOCK OUT"]) === num(s["REMAINING STOCK"]),
      JSON.stringify(s));
  }
  await page.getByRole("button", { name: "All", exact: true }).click();
  await settle();

  /* ---------- 3. API agrees with UI ------------------------------------- */
  let res = await apiFetch(page, "/api/items/item-tmetal-car/detail");
  check("3 API default (own warehouse) 14/10/3/21, 3 entries",
    res.status === 200 && res.body.opening === 14 && res.body.totalIn === 10 &&
      res.body.totalOut === 3 && res.body.remaining === 21 &&
      res.body.entries.length === 3 &&
      res.body.entries[0].availableAfter === 21,
    `got ${res.status} ${JSON.stringify(res.body).slice(0, 200)}`);
  const todayStart = new Date(); todayStart.setHours(0, 0, 0, 0);
  const todayEnd = new Date(); todayEnd.setHours(23, 59, 59, 999);
  res = await apiFetch(
    page,
    `/api/items/item-tmetal-car/detail?warehouse=biz-gd&from=${todayStart.toISOString()}&to=${todayEnd.toISOString()}`
  );
  check("3 API today range opening23 out2 remaining21",
    res.status === 200 && res.body.opening === 23 && res.body.totalOut === 2 &&
      res.body.remaining === 21 && res.body.entries.length === 1);
  res = await apiFetch(page, "/api/items/item-nope/detail");
  check("3 API unknown item 404", res.status === 404, `got ${res.status}`);
  res = await apiFetch(page, "/api/items/item-tmetal-car/detail?warehouse=biz-nope");
  check("3 API unknown warehouse 400", res.status === 400, `got ${res.status}`);

  /* ---------- 4. Warehouse filter with a Glow twin ---------------------- */
  res = await apiFetch(page, "/api/items", {
    method: "POST",
    body: { businessId: "biz-glow", name: "tmetal car 350", openingStock: 4 },
  });
  const twinId = res.body?.item?.id;
  check("4 Glow twin created", res.status === 201 && !!twinId, `got ${res.status}`);
  res = await apiFetch(page, "/api/entries", {
    method: "POST",
    body: { businessId: "biz-glow", type: "store_in", partyId: null,
      lines: [{ itemId: twinId, qty: 6 }] },
  });
  check("4 Glow stock-in entry created",
    res.status === 200 || res.status === 201, `got ${res.status}`);

  await go(page, "/items/item-tmetal-car?from=stock");
  await settle();
  await page.getByRole("button", { name: "Glow", exact: true }).click();
  await settle();
  s = await summaryNumbers();
  t = await body();
  check("4 Glow only: opening4 in6 out0 remaining10, 1 entry",
    s["OPENING STOCK"]?.startsWith("4") && s["TOTAL STOCK IN"]?.startsWith("6") &&
      s["TOTAL STOCK OUT"]?.startsWith("0") && s["REMAINING STOCK"]?.startsWith("10") &&
      t.includes("All Entries (1)"),
    JSON.stringify(s));
  await page.getByRole("button", { name: "All warehouses", exact: true }).click();
  await settle();
  s = await summaryNumbers();
  t = await body();
  check("4 All warehouses: opening18 in16 out3 remaining31, 4 entries",
    s["OPENING STOCK"]?.startsWith("18") && s["TOTAL STOCK IN"]?.startsWith("16") &&
      s["TOTAL STOCK OUT"]?.startsWith("3") && s["REMAINING STOCK"]?.startsWith("31") &&
      t.includes("All Entries (4)") && t.includes("Glow") && t.includes("GD"),
    JSON.stringify(s));
  res = await apiFetch(page, "/api/items/item-tmetal-car/detail?warehouse=all");
  check("4 API warehouse=all matches UI 18/16/3/31",
    res.status === 200 && res.body.opening === 18 && res.body.totalIn === 16 &&
      res.body.totalOut === 3 && res.body.remaining === 31 &&
      res.body.entries.length === 4 &&
      res.body.entries[0].availableAfter === 31);
  await shot(page, "detail-tmetal-all-warehouses");

  /* ---------- 4b. Regression: twin/unit edits never show stale data ---- */
  // Audit blocker: the server copy was keyed only by selection, and the
  // mutation signature ignored the other warehouse's twin + unit, so
  // editing the twin (or renaming the unit) left summary/PDF stale
  // until a filter toggle. Abort the detail API after the server copy
  // loads: the fresh store-computed view must show immediately, with
  // no toggling, even though the refetch fails.
  const detailRoute = /\/api\/items\/[^/]+\/detail/;
  const abortDetail = (route) => route.abort();
  const waitSummary = (opening, remaining) =>
    page
      .waitForFunction(
        ([o, r]) => {
          const out = {};
          for (const p of document.querySelectorAll("p")) {
            const label = p.innerText.trim().toUpperCase();
            if (label === "OPENING STOCK" || label === "REMAINING STOCK")
              out[label] = p.nextElementSibling?.innerText ?? "";
          }
          return (
            out["OPENING STOCK"]?.startsWith(o) &&
            out["REMAINING STOCK"]?.startsWith(r)
          );
        },
        [opening, remaining],
        { timeout: 10000 }
      )
      .then(() => true)
      .catch(() => false);
  const editFromDetail = async (label, value) => {
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    await page.getByRole("heading", { name: "Edit Item", exact: true })
      .waitFor({ timeout: 10000 });
    await page.getByLabel(label, { exact: true }).fill(value);
    await page.getByRole("button", { name: "Save Changes", exact: true }).click();
    await page.getByRole("heading", { name: "Edit Item", exact: true })
      .waitFor({ state: "detached", timeout: 10000 });
  };

  await page.getByRole("button", { name: "Glow", exact: true }).click();
  await settle(); // Glow server copy loaded (opening 4, remaining 10)
  await page.route(detailRoute, abortDetail);
  await editFromDetail("Opening stock", "9"); // edits the Glow twin
  check("4b twin opening edit updates Glow summary 9/15, no toggle, refetch failing",
    await waitSummary("9", "15"), JSON.stringify(await summaryNumbers()));
  await page.unroute(detailRoute, abortDetail);

  await page.getByRole("button", { name: "GD", exact: true }).click();
  await settle(); // GD server copy loaded (unit Piece)
  await page.route(detailRoute, abortDetail);
  await editFromDetail("Unit", "Box"); // edits the base item's unit
  s = await summaryNumbers();
  check("4b unit rename updates summary labels to Box, no toggle, refetch failing",
    s["OPENING STOCK"]?.includes("Box") && s["REMAINING STOCK"]?.includes("Box") &&
      !(await body()).includes("Piece"),
    JSON.stringify(s));
  await page.unroute(detailRoute, abortDetail);

  // Restore the unit; the twin opening edit (9) persists server-side:
  // All warehouses is now opening 23 (14+9), in 16, out 3, remaining 36.
  res = await apiFetch(page, "/api/items/item-tmetal-car", {
    method: "PATCH",
    body: { unit: "Piece" },
  });
  check("4b unit restored via API", res.status === 200, `got ${res.status}`);
  await go(page, "/items/item-tmetal-car?from=stock");
  await settle();
  await page.getByRole("button", { name: "All warehouses", exact: true }).click();
  await settle();
  s = await summaryNumbers();
  check("4b after reload All warehouses 23/16/3/36 Piece (twin edit persisted)",
    s["OPENING STOCK"]?.startsWith("23") && s["TOTAL STOCK IN"]?.startsWith("16") &&
      s["TOTAL STOCK OUT"]?.startsWith("3") && s["REMAINING STOCK"]?.startsWith("36") &&
      s["REMAINING STOCK"]?.includes("Piece"),
    JSON.stringify(s));

  /* ---------- 5. PDF report download ------------------------------------ */
  const [download] = await Promise.all([
    page.waitForEvent("download", { timeout: 10000 }),
    page.getByRole("button", { name: /PDF Report/i }).click(),
  ]);
  const pdfPath = join(SHOT_DIR, "tmetal-stock-report.pdf");
  await download.saveAs(pdfPath);
  const pdf = readFileSync(pdfPath, "latin1");
  check("5 PDF downloads with %PDF header + report filename",
    pdf.startsWith("%PDF") && download.suggestedFilename().endsWith("-stock-report.pdf"),
    download.suggestedFilename());
  check("5 PDF has summary + entries, no money",
    pdf.includes("tmetal car 350 stock") && pdf.includes("Remaining Stock") &&
      pdf.includes("Store Out S42") && pdf.includes("Available") &&
      !/₹|Amount|Purchase|Sales/.test(pdf));

  /* ---------- 6. Bottom buttons prefill --------------------------------- */
  await page.getByRole("link", { name: "Stock Out", exact: true }).last().click();
  await waitForBodyText(page, "tmetal car 350");
  await settle();
  check("6 Stock Out prefilled with GD tmetal",
    page.url().includes("/entry/new") &&
      (await page.locator("#qty-item-tmetal-car").count()) === 1 &&
      (await body()).includes("Stock Out"));
  await go(page, "/items/item-tmetal-car?from=stock");
  await settle();
  await page.getByRole("button", { name: "Glow", exact: true }).click();
  await settle();
  await page.getByRole("link", { name: "Stock In", exact: true }).last().click();
  await waitForBodyText(page, "tmetal car 350");
  await settle();
  t = await body();
  check("6 Stock In prefilled with Glow twin in Glow warehouse",
    (await page.locator(`#qty-${twinId}`).count()) === 1 && t.includes("Glow"),
    t.slice(0, 200));

  /* ---------- 7. Empty state -------------------------------------------- */
  res = await apiFetch(page, "/api/items", {
    method: "POST",
    body: { businessId: "biz-gd", name: "detail empty widget", openingStock: 7 },
  });
  const emptyId = res.body?.item?.id;
  check("7 empty item created", res.status === 201 && !!emptyId);
  await go(page, `/items/${emptyId}?from=items`);
  await settle();
  s = await summaryNumbers();
  t = await body();
  check("7 empty state: opening7 remaining7, No entries yet",
    s["OPENING STOCK"]?.startsWith("7") && s["REMAINING STOCK"]?.startsWith("7") &&
      t.includes("All Entries (0)") && t.includes("No entries yet"),
    JSON.stringify(s));
  await shot(page, "detail-empty");
  await page.getByRole("button", { name: "Glow", exact: true }).click();
  await settle();
  t = await body();
  const inHref = await page
    .getByRole("link", { name: "Stock In", exact: true })
    .last()
    .getAttribute("href");
  check("7 warehouse without the item: empty + Stock In targets Glow, no item prefill",
    t.includes("not in Glow yet") &&
      inHref.includes("business=biz-glow") && !inHref.includes("item="),
    inHref);

  /* ---------- 8. Items row -> detail, back, Edit ------------------------ */
  // Section 6 switched the working warehouse to Glow (by design);
  // switch back to GD for the list sections.
  await go(page, "/");
  await settle();
  await page.getByRole("button", { name: "GD", exact: true }).first().click();
  await settle();
  await go(page, "/items");
  await settle();
  await page.getByPlaceholder("Search items or barcode").fill("tmetal car 350");
  await settle();
  await page.getByRole("link", { name: "tmetal car 350 stock details" }).click();
  await waitForBodyText(page, "tmetal car 350 stock");
  await settle();
  check("8 Items row opens detail", page.url().includes("/items/item-tmetal-car"));
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByRole("heading", { name: "Edit Item", exact: true })
    .waitFor({ timeout: 10000 });
  check("8 Edit on detail opens Edit Item sheet", true);
  await page.getByRole("button", { name: "Close", exact: true }).last().click();
  await settle();
  await page.getByRole("link", { name: "Back", exact: true }).click();
  await waitForBodyText(page, "All Items");
  check("8 back returns to Items", page.url().endsWith("/items"), page.url());

  /* ---------- 9. Filter & Sort ------------------------------------------ */
  await go(page, "/");
  await settle();
  let names = await waitListed(16);
  check("9 Stock lists 16 GD items by default", names.length === 16, names.join(","));

  const openSheet = async () => {
    await page.getByRole("button", { name: /Filter/ }).first().click();
    await page.getByRole("heading", { name: "Filter & Sort" })
      .waitFor({ timeout: 10000 });
    await settle();
  };
  const applySheet = async () => {
    await page.getByRole("button", { name: /Show Results/i }).click();
    await settle();
  };

  // Cancel: pick only-zero, close with X, nothing changes.
  await openSheet();
  await page.waitForTimeout(350); // sheet-up animation finished
  await shot(page, "filter-sort-sheet");
  await page.getByRole("radio", { name: "Display only zero quantity" }).click();
  await page.getByRole("button", { name: "Close", exact: true }).last().click();
  await settle();
  names = await listedItems();
  check("9 cancel (X) does not apply", names.length === 16, `${names.length} items`);

  // Apply only-zero.
  await openSheet();
  await page.getByRole("radio", { name: "Display only zero quantity" }).click();
  await applySheet();
  names = await waitListed(2);
  t = await body();
  check("9 only-zero shows panda + Banya, active label + Reset",
    names.length === 2 && names.includes("12panda gks242") &&
      names.includes("Banya") && t.includes("Display only zero quantity") &&
      (await page.getByRole("button", { name: "Reset", exact: true }).isVisible()),
    names.join(","));
  await shot(page, "stock-only-zero");

  // Persists across navigation to Items and back (session).
  await go(page, "/items");
  await settle();
  names = await waitListed(2);
  check("9 filter persists on Items page", names.length === 2, names.join(","));
  await go(page, "/");
  await settle();
  names = await waitListed(2);
  check("9 filter persists back on Stock", names.length === 2);
  await page.getByRole("button", { name: "Reset", exact: true }).click();
  names = await waitListed(16);
  check("9 Reset restores All + Name (16 items)", names.length === 16);

  // Low stock filter + search combination.
  await openSheet();
  await page.getByRole("radio", { name: "Low Stock items" }).click();
  await applySheet();
  names = await waitListed(3);
  check("9 low-stock filter shows the 3 threshold-low items",
    names.length === 3 && names.includes("metal plane silver") &&
      names.includes("bk wall clock") && names.includes("hunter knife set"),
    names.join(","));
  await page.getByPlaceholder("Search item name or barcode").fill("bk");
  names = await waitListed(1);
  check("9 low filter combines with search", names[0] === "bk wall clock");
  await page.getByPlaceholder("Search item name or barcode").fill("");
  await settle();

  // Category chip combination: Metal + low = metal plane silver only.
  await page.getByRole("button", { name: "Metal", exact: true }).click();
  names = await waitListed(1);
  check("9 low filter combines with category chip",
    names.length === 1 && names[0] === "metal plane silver", names.join(","));
  await page.getByRole("button", { name: "All Items", exact: true }).click();
  await settle();
  await page.getByRole("button", { name: "Reset", exact: true }).click();
  await waitListed(16);

  // Hide zero.
  await openSheet();
  await page.getByRole("radio", { name: "Hide zero quantity items" }).click();
  await applySheet();
  names = await waitListed(14);
  check("9 hide-zero shows 14, no panda/Banya",
    names.length === 14 && !names.includes("12panda gks242") &&
      !names.includes("Banya"),
    `${names.length} items`);
  await page.getByRole("button", { name: "Reset", exact: true }).click();
  await waitListed(16);

  // Sorts.
  await openSheet();
  await page.getByRole("radio", { name: "Least Quantity" }).click();
  await applySheet();
  await settle();
  names = await listedItems();
  check("9 least-quantity order starts 0,0,6,7",
    names[0] === "12panda gks242" && names[1] === "Banya" &&
      names[2] === "metal plane silver" && names[3] === "bgd lamp table",
    names.slice(0, 4).join(","));
  await openSheet();
  await page.getByRole("radio", { name: "Highest Quantity" }).click();
  await applySheet();
  await settle();
  names = await listedItems();
  check("9 highest-quantity order starts A, metal bike, kgn",
    names[0] === "A" && names[1] === "metal bike 220" &&
      names[2] === "kgn robot dance",
    names.slice(0, 3).join(","));
  await openSheet();
  await page.getByRole("radio", { name: "By Name (A-Z)" }).click();
  await applySheet();
  await settle();
  names = await listedItems();
  check("9 name sort restored, button back to Filter / Sort",
    names[0] === "12panda gks242" &&
      (await page.getByRole("button", { name: "Filter and sort" }).isVisible()),
    names.slice(0, 3).join(","));

  /* ---------- 9b. Filter does not leak across logout/login -------------- */
  await openSheet();
  await page.getByRole("radio", { name: "Display only zero quantity" }).click();
  await applySheet();
  names = await waitListed(2);
  check("9b only-zero applied before logout", names.length === 2);
  await logout(page);
  check("9b logout clears persisted filter (sessionStorage key gone)",
    (await page.evaluate(() =>
      sessionStorage.getItem("stocktrack:item-filter-sort:v1"))) === null);
  await loginAs(page, "owner");
  await go(page, "/");
  await settle();
  names = await waitListed(16);
  check("9b next login starts unfiltered (16 items, no inherited filter)",
    names.length === 16, `${names.length} items`);

  /* ---------- 10. Staff blocked ----------------------------------------- */
  await logout(page);
  await loginAs(page, "staff");
  await go(page, "/");
  await settle();
  t = await body();
  check("10 staff home: no Filter/Sort UI, no item cards",
    !t.includes("Filter / Sort") && (await listedItems()).length === 0);
  await go(page, "/items/item-tmetal-car");
  await settle();
  t = await body();
  check("10 staff detail URL blocked, no summary/entries data",
    t.includes("This screen is for the owner") &&
      !t.includes("Stock Summary") && !t.includes("All Entries") &&
      !t.includes("Available Stock"));
  await shot(page, "detail-staff-blocked");
  res = await apiFetch(page, "/api/items/item-tmetal-car/detail");
  check("10 staff API detail -> 403, no data",
    res.status === 403 && !JSON.stringify(res.body).includes("remaining"),
    `got ${res.status}`);
  res = await apiFetch(page, "/api/items/item-tmetal-car/detail?warehouse=all");
  check("10 staff API detail warehouse=all -> 403", res.status === 403);
  res = await apiFetch(page, "/api/bootstrap");
  const staffItemsJson = JSON.stringify(res.body?.items ?? []);
  check("10 staff bootstrap unchanged: no stock fields",
    res.status === 200 && !staffItemsJson.includes("availableStock") &&
      !staffItemsJson.includes("openingStock") &&
      !staffItemsJson.includes("lowStockThreshold"));

  check("no page errors", pageErrors.length === 0, pageErrors.join("; "));
} finally {
  await browser.close();
}
summary();
