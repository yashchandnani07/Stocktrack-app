// Stock home + Reports suite (Phase 4 pure inventory, DB-backed). Quantity-only:
// no money terms in rendered pages, no money fields in payloads.
//
// Covers: owner home summary vs seed math, Daily/Weekly/Monthly toggle,
// category filter, item + barcode search, item-card available stock,
// Stock In/Out routing, GD/Glow switch, Reports totals + item/category
// tables fitting 390px, staff home restrictions, /reports blocked for
// staff, and staff bootstrap field-leak attacks via apiFetch.
//
// Run per README "Tests": seed stocktrack_test_stock_home, start the
// server against it (PORT=3601), then
//   STOCKTRACK_URL=http://localhost:3601 node tests/test-stock-home.mjs
// with TEST_OWNER_*/TEST_STAFF_* env set. Screenshots: stock-*.
import { mkdirSync } from "node:fs";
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
  waitForDomStable,
} from "./harness.mjs";

const SHOT_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "screenshots", "phase4");
async function shot(page, name) {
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

const browser = await launch();
const { page } = await newPhonePage(browser);
const pageErrors = [];
const consoleErrors = [];
page.on("pageerror", (e) => pageErrors.push(e.message));
page.on("console", (m) => {
  if (m.type() === "error") consoleErrors.push(m.text());
});

const body = async () =>
  (await page.locator("body").innerText()).replace(/\s+/g, " ").trim();
const settle = async () => {
  await page.waitForLoadState("networkidle").catch(() => {});
  await waitForDomStable(page);
};
const overflow = () =>
  page.evaluate(() => ({
    sw: document.documentElement.scrollWidth,
    bw: document.body.scrollWidth,
    iw: window.innerWidth,
  }));

/** Smallest element containing the item name + availability marker (its card). */
async function cardText(name) {
  return page.evaluate((n) => {
    const cands = [...document.querySelectorAll("body *")].filter(
      (e) =>
        e.innerText &&
        e.innerText.includes(n) &&
        (e.innerText.includes("Available") || e.innerText.includes("Out of stock"))
    );
    cands.sort((a, b) => a.innerText.length - b.innerText.length);
    return cands[0] ? cands[0].innerText.replace(/\s+/g, " | ") : "";
  }, name);
}

/** Parse qty cards from home: NET QTY MOVEMENT / STOCK IN QTY / STOCK OUT QTY. */
function homeSummary(t) {
  const grab = (label) => {
    const m = t.match(new RegExp(`${label} ([+-]?[\\d,]+(?:\\.\\d+)?)`));
    return m ? m[1] : null;
  };
  return { net: grab("NET QTY MOVEMENT"), qtyIn: grab("STOCK IN QTY"), qtyOut: grab("STOCK OUT QTY") };
}

/** Parse Reports qty totals + entry counts. */
function reportTotals(t) {
  const grab = (label) => {
    const m = t.match(new RegExp(`${label} ([+-]?[\\d,]+(?:\\.\\d+)?)`));
    return m ? m[1] : null;
  };
  const counts = t.match(/STOCK IN (\d+) entr(?:y|ies) STOCK OUT (\d+) entr(?:y|ies)/);
  return {
    qtyIn: grab("STOCK IN QTY"), qtyOut: grab("STOCK OUT QTY"), net: grab("NET QTY"),
    inEntries: counts ? counts[1] : null, outEntries: counts ? counts[2] : null,
  };
}

const fmtQty = (n) => `${n > 0 ? "+" : ""}${Number.isInteger(n) ? n : n.toFixed(1)}`;
const fmtPlain = (n) => `${Number.isInteger(n) ? n : n.toFixed(1)}`;

// Replicate the app's period + summary math over owner bootstrap data, so
// Weekly/Monthly/This-month expectations hold on any run date (seed dates
// are relative to seed day, but week/month boundaries are not).
function periodBounds(mode, anchor = new Date()) {
  const sod = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const eod = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59, 59, 999);
  if (mode === "daily") return { from: sod(anchor), to: eod(anchor) };
  if (mode === "weekly") {
    const monday = sod(anchor);
    monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
    const sunday = new Date(monday);
    sunday.setDate(sunday.getDate() + 6);
    return { from: monday, to: eod(sunday) };
  }
  if (mode === "monthly") {
    return {
      from: new Date(anchor.getFullYear(), anchor.getMonth(), 1),
      to: eod(new Date(anchor.getFullYear(), anchor.getMonth() + 1, 0)),
    };
  }
  if (mode === "last7") {
    const from = sod(anchor);
    from.setDate(from.getDate() - 6);
    return { from, to: eod(anchor) };
  }
  if (mode === "lastMonth") {
    return periodBounds("monthly", new Date(anchor.getFullYear(), anchor.getMonth() - 1, 1));
  }
  throw new Error(`unknown mode ${mode}`);
}

function expectedSummary(boot, businessId, mode) {
  const { from, to } = periodBounds(mode);
  let qtyIn = 0, qtyOut = 0, inEntries = 0, outEntries = 0;
  for (const e of boot.entries) {
    if (e.businessId !== businessId) continue;
    const d = new Date(e.date);
    if (d < from || d > to) continue;
    const qty = e.lines.reduce((sum, l) => sum + l.qty, 0);
    if (e.type === "store_in") { qtyIn += qty; inEntries++; }
    else if (e.type === "store_out") { qtyOut += qty; outEntries++; }
  }
  return {
    qtyIn: fmtPlain(qtyIn), qtyOut: fmtPlain(qtyOut),
    net: fmtQty(qtyIn - qtyOut), netPlain: fmtPlain(qtyIn - qtyOut),
    inEntries: String(inEntries), outEntries: String(outEntries),
  };
}

async function navLabels() {
  return page.locator("nav a").evaluateAll((els) =>
    els.map((e) => [e.innerText.trim(), e.getAttribute("href")])
  );
}

try {
  /* ================= Owner home ================= */
  await loginAs(page, "owner");
  await go(page, "/");
  await settle();

  let t = await body();
  check("owner: brand StockTrack", t.includes("StockTrack"));
  check(
    "owner: GD/Glow switcher visible",
    (await page.getByRole("button", { name: "GD", exact: true }).isVisible()) &&
      (await page.getByRole("button", { name: "Glow", exact: true }).isVisible())
  );
  const nav = await navLabels();
  check(
    "owner: bottom nav 6 tabs (incl. Activities)",
    nav.length === 6 &&
      ["Party", "Entries", "Stock", "Items", "Activities", "Settings"].every((x) =>
        nav.some(([label]) => label === x)
      ),
    JSON.stringify(nav)
  );
  let ov = await overflow();
  check("owner home: no horizontal overflow @390", ov.sw <= 391 && ov.bw <= 391, JSON.stringify(ov));
  await shot(page, "stock");

  // Seed math (GD): today only S42 Stock Out qty 2.
  let s = homeSummary(t);
  check(
    "owner daily qty summary = seed math (net -2 / in 0 / out 2), no money terms",
    s.net === "-2" && s.qtyIn === "0" && s.qtyOut === "2" && noMoney(t),
    JSON.stringify(s)
  );

  // Owner bootstrap carries computed stock (used for period expectations).
  const bootRes = await apiFetch(page, "/api/bootstrap");
  check("owner bootstrap 200", bootRes.status === 200, `got ${bootRes.status}`);
  const boot = bootRes.body;
  const tmetal = boot.items?.find((i) => i.name === "tmetal car 350");
  check(
    "owner bootstrap: no money fields anywhere (deep scan), no permissions key",
    moneyKeys(boot).length === 0 && !("permissions" in boot) && boot.user?.role === "owner",
    moneyKeys(boot).join(",")
  );
  check(
    "owner bootstrap: tmetal car 350 availableStock 21 (14 opening +10 in -3 out)",
    tmetal?.availableStock === 21 && tmetal?.totalIn === 10 && tmetal?.totalOut === 3,
    JSON.stringify(tmetal && { a: tmetal.availableStock, i: tmetal.totalIn, o: tmetal.totalOut })
  );

  check(
    "owner home: item cards view-only, no per-item +In/-Out entry links",
    (await page.locator('a[href*="/entry/new"][href*="item="]').count()) === 0 &&
      (await page.getByRole("link", { name: "In", exact: true }).count()) === 0 &&
      (await page.getByRole("link", { name: "Out", exact: true }).count()) === 0
  );

  /* ---- Item cards ---- */
  check("owner: Items (15) in GD", /Items \(15\)/.test(t));
  const c1 = await cardText("tmetal car 350");
  check("card tmetal car 350 Available 21", /\b21\b/.test(c1) && /Available/.test(c1), c1);
  const c2 = await cardText("12panda gks242");
  check("card 12panda gks242 0 / Out of stock", /\b0\b/.test(c2) && /Out \| of \| stock/i.test(c2), c2);
  const c3 = await cardText("Bamerica");
  check("card Bamerica Available 11 (5 opening +6 stock in)", /\b11\b/.test(c3) && /Available/.test(c3), c3);
  const c4 = await cardText("metal bike 220");
  check("card metal bike 220 Available 41 (31 +12 -2)", /\b41\b/.test(c4) && /Available/.test(c4), c4);

  /* ---- Search: name, clear, barcode ---- */
  const search = page.getByPlaceholder(/Search item name or barcode/i);
  check("search input present", await search.isVisible());
  await search.fill("bamerica");
  await settle();
  t = await body();
  check(
    "search 'bamerica' filters to it only",
    /Items \(1\)/.test(t) && /Bamerica/.test(t) && !t.includes("tmetal car 350")
  );
  await search.fill("");
  await settle();
  t = await body();
  check("clear search restores list", /Items \(15\)/.test(t) && t.includes("tmetal car 350"));
  await search.fill("8901001004");
  await settle();
  t = await body();
  check(
    "barcode 8901001004 finds tmetal car 350 only",
    /Items \(1\)/.test(t) && t.includes("tmetal car 350") && !/Bamerica/.test(t)
  );
  await search.fill("zzz-no-such-item");
  await settle();
  t = await body();
  check("search no-match shows empty state", /Items \(0\)/.test(t) && /No items found/.test(t));
  await search.fill("");
  await settle();

  /* ---- Category filter ---- */
  await page.getByRole("button", { name: "Metal", exact: true }).click();
  await settle();
  t = await body();
  check(
    "Metal chip: 3 metal items",
    /Items \(3\)/.test(t) &&
      t.includes("tmetal car 350") &&
      t.includes("metal bike 220") &&
      t.includes("metal plane silver")
  );
  check(
    "Metal chip hides non-metal",
    !t.includes("Bamerica") && !t.includes("12panda") && !t.includes("hunter gun")
  );
  await shot(page, "stock-owner-metal-filter");
  await page.getByRole("button", { name: "All Items", exact: true }).click();
  await settle();
  t = await body();
  check("All Items restores 15", /Items \(15\)/.test(t) && t.includes("Bamerica"));

  /* ---- Daily / Weekly / Monthly toggle ---- */
  const periodLabel = async () => {
    const raw = await page.locator("body").innerText();
    const m = raw.match(/Monthly\s*\n+([^\n]+)/);
    return m ? m[1].trim() : "(none)";
  };
  const labels = {};
  for (const mode of ["Daily", "Weekly", "Monthly"]) {
    await page.getByRole("button", { name: mode, exact: true }).click();
    await settle();
    labels[mode] = await periodLabel();
    const got = homeSummary(await body());
    const want = expectedSummary(boot, "biz-gd", mode.toLowerCase());
    check(
      `${mode} qty summary matches seed math (net ${want.netPlain}/in ${want.qtyIn}/out ${want.qtyOut})`,
      got.net === want.net && got.qtyIn === want.qtyIn && got.qtyOut === want.qtyOut,
      `got ${JSON.stringify(got)} label=${labels[mode]}`
    );
  }
  check(
    "Daily/Weekly/Monthly period labels differ",
    new Set(Object.values(labels)).size === 3,
    JSON.stringify(labels)
  );
  await shot(page, "stock-owner-monthly");

  // Prev/next period (Daily): yesterday IN18 qty 8 in, OUT3296 qty 1 out.
  await page.getByRole("button", { name: "Daily", exact: true }).click();
  await settle();
  const todayLabel = await periodLabel();
  check(
    "next period disabled at today",
    await page.getByRole("button", { name: "Next period" }).isDisabled()
  );
  await page.getByRole("button", { name: "Previous period" }).click();
  await settle();
  s = homeSummary(await body());
  check(
    "previous day qty summary net +7 / in 8 / out 1",
    s.net === "+7" && s.qtyIn === "8" && s.qtyOut === "1" &&
      (await periodLabel()) !== todayLabel,
    JSON.stringify(s)
  );
  await page.getByRole("button", { name: "Next period" }).click();
  await settle();
  s = homeSummary(await body());
  check(
    "next period returns to today (net -2 / in 0 / out 2)",
    s.net === "-2" && s.qtyIn === "0" && s.qtyOut === "2" && (await periodLabel()) === todayLabel,
    JSON.stringify(s)
  );

  /* ---- Stock In / Out routing ---- */
  const inHref = await page
    .getByRole("link", { name: "Stock In", exact: true })
    .getAttribute("href");
  const outHref = await page
    .getByRole("link", { name: "Stock Out", exact: true })
    .getAttribute("href");
  check(
    "Stock In/Out hrefs",
    inHref === "/entry/new?type=store_in" && outHref === "/entry/new?type=store_out",
    `${inHref} ${outHref}`
  );
  await page.getByRole("link", { name: "Stock In", exact: true }).click();
  await page.waitForURL(/\/entry\/new\?type=store_(?:in|out)/, { timeout: 20000 }).catch(() => {});
  await settle();
  check("Stock In routes to new store_in entry", page.url().includes("/entry/new?type=store_in"), page.url());
  await go(page, "/");
  await settle();
  await page.getByRole("link", { name: "Stock Out", exact: true }).click();
  await page.waitForURL(/\/entry\/new\?type=store_(?:in|out)/, { timeout: 20000 }).catch(() => {});
  await settle();
  check("Stock Out routes to new store_out entry", page.url().includes("/entry/new?type=store_out"), page.url());
  await go(page, "/");
  await settle();

  /* ---- GD / Glow switch ---- */
  await page.getByRole("button", { name: "Glow", exact: true }).first().click();
  await settle();
  t = await body();
  check(
    "Glow: 2 glow items, GD items hidden",
    /Items \(2\)/.test(t) &&
      t.includes("glow star figure") &&
      t.includes("glow metal car") &&
      !t.includes("tmetal car 350") &&
      !t.includes("Bamerica")
  );
  s = homeSummary(t);
  check(
    "Glow daily qty summary 0/0/0 (only a 5-days-ago Stock In)",
    s.net === "0" && s.qtyIn === "0" && s.qtyOut === "0" && noMoney(t),
    JSON.stringify(s)
  );
  const glowCard = await cardText("glow star figure");
  check("Glow card glow star figure Available 30 (20 +10)", /\b30\b/.test(glowCard), glowCard);
  await shot(page, "stock-owner-glow");
  await page.getByRole("button", { name: "GD", exact: true }).first().click();
  await settle();
  t = await body();
  s = homeSummary(t);
  check(
    "switch back to GD restores items + summary",
    /Items \(15\)/.test(t) && t.includes("tmetal car 350") && s.qtyOut === "2",
    JSON.stringify(s)
  );

  /* ================= Reports (owner) ================= */
  await go(page, "/reports");
  await settle();
  t = await body();
  check("reports: heading + GD subtitle", /Reports/.test(t) && /Detailed summary · GD/.test(t));

  let totals = reportTotals(t);
  check(
    "reports Today qty totals in 0 / out 2 / net -2, counts 0 in / 1 out, no money",
    totals.qtyIn === "0" && totals.qtyOut === "2" && totals.net === "-2" &&
      totals.inEntries === "0" && totals.outEntries === "1" && noMoney(t),
    JSON.stringify(totals)
  );
  for (const [preset, mode] of [["This week", "weekly"], ["This month", "monthly"], ["Last month", "lastMonth"]]) {
    await page.getByRole("button", { name: preset, exact: true }).click();
    await settle();
    const rt = await body();
    totals = reportTotals(rt);
    const want = expectedSummary(boot, "biz-gd", mode);
    check(
      `reports ${preset} qty totals match seed math (in ${want.qtyIn}/out ${want.qtyOut}/net ${want.net})`,
      totals.qtyIn === want.qtyIn && totals.qtyOut === want.qtyOut &&
        totals.net === want.net && totals.inEntries === want.inEntries &&
        totals.outEntries === want.outEntries && noMoney(rt),
      `got ${JSON.stringify(totals)}`
    );
  }
  await page.getByRole("button", { name: "Today", exact: true }).click();
  await settle();
  t = await body();

  // Item-wise table: tmetal row In 10 / Out 3 / Avail 21 (quantity only).
  const itemRow = await page.evaluate(() => {
    const rows = [...document.querySelectorAll("table tbody tr")];
    const row = rows.find((r) => r.innerText.includes("tmetal car 350"));
    return row ? [...row.querySelectorAll("td")].map((c) => c.innerText.replace(/\s+/g, " ").trim()) : null;
  });
  check(
    "reports item table: tmetal In 10 Out 3 Avail 21, 4 qty columns only",
    !!itemRow && itemRow.length === 4 && itemRow[1] === "10" && itemRow[2] === "3" && itemRow[3] === "21",
    JSON.stringify(itemRow)
  );
  check(
    "reports item total: 15 items, avail qty 326.9, no money terms",
    /Total \(15 items\)/.test(t) && t.includes("326.9") && noMoney(t),
    (t.match(/Total \(15 items\)[^S]*/) || [""])[0].slice(0, 100)
  );
  // Category table: Metal 3 items, avail 68 (21+41+6).
  const catRow = await page.evaluate(() => {
    const rows = [...document.querySelectorAll("table tbody tr")];
    const row = rows.find((r) => r.querySelector("td")?.innerText.trim() === "Metal");
    return row ? [...row.querySelectorAll("td")].map((c) => c.innerText.trim()) : null;
  });
  check(
    "reports category table: Metal 3 items avail 68, 3 qty columns only",
    !!catRow && catRow.length === 3 && catRow[1] === "3" && catRow[2] === "68",
    JSON.stringify(catRow)
  );
  check(
    "reports movement-by-category section present (qty in/out/net)",
    /Movement by category/.test(t) && /IN QTY/.test(t) && /OUT QTY/.test(t)
  );
  check("reports: Stock by item + Stock by category sections", /Stock by item/.test(t) && /Stock by category/.test(t));

  // Tables fit 390px: no page overflow, every table + key columns in viewport.
  ov = await overflow();
  check("reports: no horizontal overflow @390", ov.sw <= 391 && ov.bw <= 391, JSON.stringify(ov));
  const tableFit = await page.evaluate(() => {
    const tables = [...document.querySelectorAll("table")].map((tb) => {
      const r = tb.getBoundingClientRect();
      return { left: Math.round(r.left), right: Math.round(r.right), width: Math.round(r.width) };
    });
    const heads = [...document.querySelectorAll("th")].map((th) => {
      const r = th.getBoundingClientRect();
      return { text: th.innerText.trim(), right: Math.round(r.right) };
    });
    return { tables, heads };
  });
  check(
    "reports: all qty tables fit within 390px",
    tableFit.tables.length === 3 && tableFit.tables.every((tb) => tb.left >= 0 && tb.right <= 390),
    JSON.stringify(tableFit.tables)
  );
  check(
    "reports: Avail. columns visible without h-scroll, no Value column",
    tableFit.heads.filter((h) => h.text === "AVAIL.").length === 2 &&
      !tableFit.heads.some((h) => /VALUE|PRICE|AMOUNT/.test(h.text)) &&
      tableFit.heads.every((h) => h.right <= 390),
    JSON.stringify(tableFit.heads)
  );
  await shot(page, "reports");
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await waitForDomStable(page);
  await shot(page, "stock-reports-tables");

  await logout(page);

  /* ================= Staff home ================= */
  await loginAs(page, "staff");
  await go(page, "/");
  await settle();
  t = await body();
  check("staff: greeting + GD warehouse", /Hello, prashant/.test(t) && /GD warehouse/.test(t), t.slice(0, 200));
  check(
    "staff: no Glow switcher (locked to assigned warehouse)",
    (await page.getByRole("button", { name: "Glow", exact: true }).count()) === 0 &&
      (await page.getByRole("button", { name: "GD", exact: true }).count()) === 0
  );
  check(
    "staff home: NO money terms / qty summary cards",
    noMoney(t) && !/NET QTY MOVEMENT|STOCK IN QTY/.test(t)
  );
  check(
    "staff home: NO inventory list/quantities",
    !/Items \(\d+\)/.test(t) && !/Available/.test(t) && !/Out of stock/.test(t) && !/Reports/.test(t)
  );
  check(
    "staff: big Stock In/Out present",
    (await page.getByRole("link", { name: "Stock In", exact: true }).isVisible()) &&
      (await page.getByRole("link", { name: "Stock Out", exact: true }).isVisible())
  );
  check(
    "staff: own recent entries only (OUT3294/OUT3295/OUT3296/IN18)",
    /Your recent entries/.test(t) &&
      ["OUT3294", "OUT3295", "OUT3296", "IN18"].every((n) => t.includes(n)),
    t.slice(t.indexOf("Your recent"), t.indexOf("Your recent") + 300)
  );
  check(
    "staff: owner entries not shown (S42/P7/S41/P6)",
    !["S42", "P7", "S41", "P6"].some((n) => new RegExp(`\\b${n}\\b`).test(t))
  );
  const staffNav = await navLabels();
  check(
    "staff nav: no Party/Items (Entries, Stock, Settings only)",
    staffNav.length === 3 &&
      !staffNav.some(([x]) => x === "Party" || x === "Items"),
    JSON.stringify(staffNav)
  );
  ov = await overflow();
  check("staff home: no horizontal overflow @390", ov.sw <= 391 && ov.bw <= 391, JSON.stringify(ov));
  await shot(page, "staff-view");

  await page.getByRole("link", { name: "Stock In", exact: true }).click();
  await page.waitForURL(/\/entry\/new\?type=store_(?:in|out)/, { timeout: 20000 }).catch(() => {});
  await settle();
  check("staff Stock In routes to new store_in entry", page.url().includes("/entry/new?type=store_in"), page.url());
  await go(page, "/");
  await settle();
  await page.getByRole("link", { name: "Stock Out", exact: true }).click();
  await page.waitForURL(/\/entry\/new\?type=store_(?:in|out)/, { timeout: 20000 }).catch(() => {});
  await settle();
  check("staff Stock Out routes to new store_out entry", page.url().includes("/entry/new?type=store_out"), page.url());

  /* ---- Staff /reports blocked ---- */
  await go(page, "/reports");
  await settle();
  t = await body();
  check(
    "staff /reports: blocked message",
    t.includes("Reports are available to the owner only."),
    t.slice(0, 300)
  );
  check(
    "staff /reports: no money/tables/quantities",
    noMoney(t) && !/Stock by item/.test(t) && !/326\.9/.test(t) && !/Summary for this period/.test(t)
  );
  await shot(page, "stock-staff-reports-blocked");

  /* ---- Staff bootstrap attacks (apiFetch with staff session) ---- */
  const sRes = await apiFetch(page, "/api/bootstrap");
  check("staff bootstrap 200", sRes.status === 200, `got ${sRes.status}`);
  const sb = sRes.body ?? {};
  check(
    "staff bootstrap: only assigned business (biz-gd)",
    Array.isArray(sb.businesses) && sb.businesses.length === 1 && sb.businesses[0].id === "biz-gd",
    JSON.stringify(sb.businesses)
  );
  const leakedItemFields = ["openingStock", "availableStock", "totalIn", "totalOut", "createdAt"];
  check(
    "staff bootstrap: items have NO stock fields (quantity hidden)",
    Array.isArray(sb.items) &&
      sb.items.length > 0 &&
      sb.items.every((i) => leakedItemFields.every((f) => !(f in i))),
    JSON.stringify(sb.items?.[0] && Object.keys(sb.items[0]))
  );
  check(
    "staff bootstrap: items only from GD (no Glow items)",
    sb.items.every((i) => i.businessId === "biz-gd") &&
      !sb.items.some((i) => /glow/i.test(i.name))
  );
  const raw = JSON.stringify(sb);
  check(
    "staff bootstrap: no stock/money field names anywhere in payload",
    !/openingStock|availableStock|totalIn|totalOut/.test(raw) &&
      moneyKeys(sb).length === 0 && !("permissions" in sb) && sb.user?.role === "staff",
    moneyKeys(sb).join(",")
  );
  check(
    "staff bootstrap: parties id+name only (no phone)",
    Array.isArray(sb.parties) && sb.parties.every((p) => !("phone" in p)),
    JSON.stringify(sb.parties?.[0] && Object.keys(sb.parties[0]))
  );
  check(
    "staff bootstrap: staff list is only self",
    Array.isArray(sb.staff) && sb.staff.length === 1 && sb.staff[0].name === "prashant",
    JSON.stringify(sb.staff)
  );
  check(
    "staff bootstrap: entries are own + others' Stock Out (checker), no others' Stock In",
    Array.isArray(sb.entries) &&
      sb.entries.length === 6 &&
      sb.entries.every(
        (e) => e.addedBy === "prashant" || e.type === "store_out"
      ) &&
      ["OUT3294", "OUT3295", "OUT3296", "IN18", "S41", "S42"].every((n) =>
        sb.entries.some((e) => e.number === n)
      ) &&
      !sb.entries.some((e) => ["P6", "P7"].includes(e.number)),
    JSON.stringify(sb.entries?.map((e) => `${e.number}:${e.addedBy}`))
  );
  check(
    "staff bootstrap: entry lines are {itemId,qty} only",
    sb.entries.every((e) => e.lines.every((l) =>
      JSON.stringify(Object.keys(l).sort()) === '["itemId","qty"]')),
    JSON.stringify(sb.entries?.[0]?.lines)
  );
  check(
    "staff bootstrap: counters only store_in/store_out for GD",
    !!sb.counters &&
      Object.keys(sb.counters).every((k) => /^biz-gd:(store_in|store_out)$/.test(k)),
    JSON.stringify(sb.counters && Object.keys(sb.counters))
  );

  await logout(page);

  /* ---- Errors ---- */
  check("no pageerrors", pageErrors.length === 0, pageErrors.join(" ; "));
  // The logged-out auth probe (GET /api/auth/me -> 401 before login) is
  // expected app behaviour and logs a resource error; anything else fails.
  const realConsoleErrors = consoleErrors.filter(
    (m) => !/Failed to load resource:.*401 \(Unauthorized\)/.test(m)
  );
  check(
    "no console.errors (excluding expected logged-out 401 auth probe)",
    realConsoleErrors.length === 0,
    realConsoleErrors.join(" ; ").slice(0, 500)
  );
} catch (e) {
  check(`exception: ${e.message}`, false);
  await shot(page, "stock-error").catch(() => {});
} finally {
  await browser.close();
}
summary();
