// Stock home + Reports suite (Phase 2, DB-backed).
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
import {
  launch,
  newPhonePage,
  loginAs,
  logout,
  apiFetch,
  check,
  summary,
  screenshot,
  go,
} from "./harness.mjs";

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
  await page.waitForTimeout(400);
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

/** Parse "TOTAL PROFIT ₹x … TOTAL PURCHASE ₹y TOTAL SALES ₹z" from home. */
function homeSummary(t) {
  const grab = (label) => {
    const m = t.match(new RegExp(`${label} (-?₹[\\d,]+(?:\\.\\d+)?)`));
    return m ? m[1] : null;
  };
  return {
    profit: grab("TOTAL PROFIT"),
    purchase: grab("TOTAL PURCHASE"),
    sales: grab("TOTAL SALES"),
  };
}

/** Parse "SALES ₹x PURCHASE ₹y PROFIT ₹z" from the Reports totals card. */
function reportTotals(t) {
  const grab = (label) => {
    const m = t.match(new RegExp(`\\b${label} (-?₹[\\d,]+(?:\\.\\d+)?)`));
    return m ? m[1] : null;
  };
  return { sales: grab("SALES"), purchase: grab("PURCHASE"), profit: grab("PROFIT") };
}

const inr = (n) =>
  `${n < 0 ? "-" : ""}₹${Math.abs(n).toLocaleString("en-IN", {
    minimumFractionDigits: Math.abs(n) % 1 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  })}`;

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
  const price = new Map(boot.items.map((i) => [i.id, i.purchasePrice ?? 0]));
  let sales = 0, purchase = 0, profit = 0;
  for (const e of boot.entries) {
    if (e.businessId !== businessId) continue;
    const d = new Date(e.date);
    if (d < from || d > to) continue;
    const total = e.lines.reduce((s, l) => s + l.qty * l.rate, 0);
    if (e.type === "sale") {
      sales += total;
      for (const l of e.lines) profit += (l.rate - (price.get(l.itemId) ?? 0)) * l.qty;
    } else if (e.type === "purchase") {
      purchase += total;
    }
  }
  return { sales: inr(sales), purchase: inr(purchase), profit: inr(profit) };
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
    "owner: bottom nav 5 tabs",
    nav.length === 5 &&
      ["Party", "Entry & Bill", "Stock", "Items", "Settings"].every((x) =>
        nav.some(([label]) => label === x)
      ),
    JSON.stringify(nav)
  );
  let ov = await overflow();
  check("owner home: no horizontal overflow @390", ov.sw <= 391 && ov.bw <= 391, JSON.stringify(ov));
  await screenshot(page, "stock-owner-home");

  // Seed math (GD): today only S42 sale 2 x ₹350, cost ₹210 ->
  // sales ₹700, purchase ₹0, profit ₹280. Date-invariant (seed-relative).
  let s = homeSummary(t);
  check(
    "owner daily summary = seed math (profit ₹280 / purchase ₹0 / sales ₹700)",
    s.profit === "₹280" && s.purchase === "₹0" && s.sales === "₹700",
    JSON.stringify(s)
  );

  // Owner bootstrap carries computed stock (used for period expectations).
  const bootRes = await apiFetch(page, "/api/bootstrap");
  check("owner bootstrap 200", bootRes.status === 200, `got ${bootRes.status}`);
  const boot = bootRes.body;
  const tmetal = boot.items?.find((i) => i.name === "tmetal car 350");
  check(
    "owner bootstrap: tmetal car 350 availableStock 21 (14 opening +10 in -3 out)",
    tmetal?.availableStock === 21 && tmetal?.totalIn === 10 && tmetal?.totalOut === 3,
    JSON.stringify(tmetal && { a: tmetal.availableStock, i: tmetal.totalIn, o: tmetal.totalOut })
  );

  /* ---- Item cards ---- */
  check("owner: Items (15) in GD", /Items \(15\)/.test(t));
  const c1 = await cardText("tmetal car 350");
  check("card tmetal car 350 Available 21", /\b21\b/.test(c1) && /Available/.test(c1), c1);
  const c2 = await cardText("12panda gks242");
  check("card 12panda gks242 0 / Out of stock", /\b0\b/.test(c2) && /Out \| of \| stock/i.test(c2), c2);
  const c3 = await cardText("Bamerica");
  check("card Bamerica Available 11 (5 opening +6 purchase)", /\b11\b/.test(c3) && /Available/.test(c3), c3);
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
  await screenshot(page, "stock-owner-metal-filter");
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
      `${mode} summary matches seed math (${want.profit}/${want.purchase}/${want.sales})`,
      got.profit === want.profit && got.purchase === want.purchase && got.sales === want.sales,
      `got ${JSON.stringify(got)} label=${labels[mode]}`
    );
  }
  check(
    "Daily/Weekly/Monthly period labels differ",
    new Set(Object.values(labels)).size === 3,
    JSON.stringify(labels)
  );
  await screenshot(page, "stock-owner-monthly");

  // Prev/next period (Daily): yesterday has only store in/out -> all ₹0.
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
    "previous day summary ₹0/₹0/₹0 (only store in/out yesterday)",
    s.profit === "₹0" && s.purchase === "₹0" && s.sales === "₹0" &&
      (await periodLabel()) !== todayLabel,
    JSON.stringify(s)
  );
  await page.getByRole("button", { name: "Next period" }).click();
  await settle();
  s = homeSummary(await body());
  check(
    "next period returns to today (₹280/₹0/₹700)",
    s.profit === "₹280" && s.sales === "₹700" && (await periodLabel()) === todayLabel,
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
  await settle();
  check("Stock In routes to new store_in entry", page.url().includes("/entry/new?type=store_in"), page.url());
  await go(page, "/");
  await settle();
  await page.getByRole("link", { name: "Stock Out", exact: true }).click();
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
    "Glow daily summary ₹0/₹0/₹0 (only a 5-days-ago purchase)",
    s.profit === "₹0" && s.purchase === "₹0" && s.sales === "₹0",
    JSON.stringify(s)
  );
  const glowCard = await cardText("glow star figure");
  check("Glow card glow star figure Available 30 (20 +10)", /\b30\b/.test(glowCard), glowCard);
  await screenshot(page, "stock-owner-glow");
  await page.getByRole("button", { name: "GD", exact: true }).first().click();
  await settle();
  t = await body();
  s = homeSummary(t);
  check(
    "switch back to GD restores items + summary",
    /Items \(15\)/.test(t) && t.includes("tmetal car 350") && s.sales === "₹700",
    JSON.stringify(s)
  );

  /* ================= Reports (owner) ================= */
  await go(page, "/reports");
  await settle();
  t = await body();
  check("reports: heading + GD subtitle", /Reports/.test(t) && /Detailed summary · GD/.test(t));

  let totals = reportTotals(t);
  check(
    "reports Today totals sales ₹700 / purchase ₹0 / profit ₹280",
    totals.sales === "₹700" && totals.purchase === "₹0" && totals.profit === "₹280",
    JSON.stringify(totals)
  );
  // Last 7 days is seed-relative: S41 (6d) ₹3,494 + S42 ₹700 sales;
  // P7 (4d) ₹2,920 purchase; profit ₹1,674 + ₹280.
  await page.getByRole("button", { name: "Last 7 days", exact: true }).click();
  await settle();
  totals = reportTotals(await body());
  check(
    "reports Last 7 days totals ₹4,194 / ₹2,920 / ₹1,954",
    totals.sales === "₹4,194" && totals.purchase === "₹2,920" && totals.profit === "₹1,954",
    JSON.stringify(totals)
  );
  for (const [preset, mode] of [["This month", "monthly"], ["Last month", "lastMonth"]]) {
    await page.getByRole("button", { name: preset, exact: true }).click();
    await settle();
    totals = reportTotals(await body());
    const want = expectedSummary(boot, "biz-gd", mode);
    check(
      `reports ${preset} totals match seed math (${want.sales}/${want.purchase}/${want.profit})`,
      totals.sales === want.sales && totals.purchase === want.purchase && totals.profit === want.profit,
      `got ${JSON.stringify(totals)}`
    );
  }
  await page.getByRole("button", { name: "Today", exact: true }).click();
  await settle();
  t = await body();

  // Item-wise table: tmetal row In 10 / Out 3 / Avail 21 / Value ₹4,410.
  const itemRow = await page.evaluate(() => {
    const rows = [...document.querySelectorAll("table tbody tr")];
    const row = rows.find((r) => r.innerText.includes("tmetal car 350"));
    return row ? [...row.querySelectorAll("td")].map((c) => c.innerText.replace(/\s+/g, " ").trim()) : null;
  });
  check(
    "reports item table: tmetal In 10 Out 3 Avail 21 Value ₹4,410",
    !!itemRow && itemRow[1] === "10" && itemRow[2] === "3" && itemRow[3] === "21" && itemRow[4] === "₹4,410",
    JSON.stringify(itemRow)
  );
  check(
    "reports item total: 15 items, avail 326.9, value ₹62,786",
    /Total \(15 items\)/.test(t) && t.includes("326.9") && t.includes("₹62,786"),
    (t.match(/Total \(15 items\)[^S]*/) || [""])[0].slice(0, 100)
  );
  // Category table: Metal 3 items, avail 68 (21+41+6), value ₹13,270.
  const catRow = await page.evaluate(() => {
    const rows = [...document.querySelectorAll("table tbody tr")];
    const row = rows.find((r) => r.querySelector("td")?.innerText.trim() === "Metal");
    return row ? [...row.querySelectorAll("td")].map((c) => c.innerText.trim()) : null;
  });
  check(
    "reports category table: Metal 3 items avail 68 value ₹13,270",
    !!catRow && catRow[1] === "3" && catRow[2] === "68" && catRow[3] === "₹13,270",
    JSON.stringify(catRow)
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
    "reports: both tables fit within 390px",
    tableFit.tables.length === 2 && tableFit.tables.every((tb) => tb.left >= 0 && tb.right <= 390),
    JSON.stringify(tableFit.tables)
  );
  check(
    "reports: Avail./Value columns visible without h-scroll",
    tableFit.heads.filter((h) => h.text === "AVAIL." || h.text === "VALUE").length === 4 &&
      tableFit.heads.every((h) => h.right <= 390),
    JSON.stringify(tableFit.heads)
  );
  await screenshot(page, "stock-reports");
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await page.waitForTimeout(300);
  await screenshot(page, "stock-reports-tables");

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
    "staff home: NO money/summary",
    !/TOTAL PROFIT|TOTAL PURCHASE|TOTAL SALES/.test(t) && !t.includes("₹")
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
    "staff nav: no Party/Items (Entry & Bill, Stock, Settings only)",
    staffNav.length === 3 &&
      !staffNav.some(([x]) => x === "Party" || x === "Items"),
    JSON.stringify(staffNav)
  );
  ov = await overflow();
  check("staff home: no horizontal overflow @390", ov.sw <= 391 && ov.bw <= 391, JSON.stringify(ov));
  await screenshot(page, "stock-staff-home");

  await page.getByRole("link", { name: "Stock In", exact: true }).click();
  await settle();
  check("staff Stock In routes to new store_in entry", page.url().includes("/entry/new?type=store_in"), page.url());
  await go(page, "/");
  await settle();
  await page.getByRole("link", { name: "Stock Out", exact: true }).click();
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
    "staff /reports: no money/tables/stock value",
    !t.includes("₹") && !/Stock by item/.test(t) && !/62,786/.test(t) && !/Summary for this period/.test(t)
  );
  await screenshot(page, "stock-staff-reports-blocked");

  /* ---- Staff bootstrap attacks (apiFetch with staff session) ---- */
  const sRes = await apiFetch(page, "/api/bootstrap");
  check("staff bootstrap 200", sRes.status === 200, `got ${sRes.status}`);
  const sb = sRes.body ?? {};
  check(
    "staff bootstrap: only assigned business (biz-gd)",
    Array.isArray(sb.businesses) && sb.businesses.length === 1 && sb.businesses[0].id === "biz-gd",
    JSON.stringify(sb.businesses)
  );
  const leakedItemFields = ["purchasePrice", "salePrice", "openingStock", "availableStock", "totalIn", "totalOut"];
  check(
    "staff bootstrap: items have NO price/stock fields",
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
    "staff bootstrap: no price/stock field names anywhere in payload",
    !/purchasePrice|salePrice|openingStock|availableStock|totalIn|totalOut/.test(raw)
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
    "staff bootstrap: entries are own only",
    Array.isArray(sb.entries) &&
      sb.entries.length === 4 &&
      sb.entries.every((e) => e.addedBy === "prashant") &&
      ["OUT3294", "OUT3295", "OUT3296", "IN18"].every((n) =>
        sb.entries.some((e) => e.number === n)
      ),
    JSON.stringify(sb.entries?.map((e) => `${e.number}:${e.addedBy}`))
  );
  check(
    "staff bootstrap: entry lines carry no rate (0 or omitted)",
    sb.entries.every((e) => e.lines.every((l) => !l.rate)),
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
  await screenshot(page, "stock-error").catch(() => {});
} finally {
  await browser.close();
}
summary();
