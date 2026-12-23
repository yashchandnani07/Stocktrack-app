// StockTrack fixes round — draft entry, full-page search, font size,
// themes. 390px, seeded test DB (see tests/README.md).
//
// Covers: entry search is the page (owner rows name + available
// qty/unit, qty box right, no category; staff rows unit-only), search
// priority (added item not pinned,
// qty shown in place), draft autosave/restore across Back + reload +
// type toggle, discard with confirm, draft cleared on logout (no leak
// to staff), font size options persisted per user + Extra Large
// overflow checks, 5 themes applied/persisted/per-user isolated.
// Screenshots -> screenshots/fixes-round/.
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  launch,
  newPhonePage,
  loginAs,
  logout,
  check,
  summary,
  go,
  waitForDomStable,
} from "./harness.mjs";

const SHOT_DIR = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "screenshots",
  "fixes-round"
);
async function screenshot(page, name) {
  mkdirSync(SHOT_DIR, { recursive: true });
  await page.screenshot({ path: join(SHOT_DIR, name + ".png") });
  console.log(`  screenshot: screenshots/fixes-round/${name}.png`);
}

const browser = await launch();
const { page } = await newPhonePage(browser);
const pageErrors = [];
page.on("pageerror", (e) => pageErrors.push(e.message));

const body = async () =>
  (await page.locator("body").innerText()).replace(/ /g, " ");
const btn = (name) => page.getByRole("button", { name, exact: true });
const qtyBox = (name) => page.getByLabel(`Quantity for ${name}`, { exact: true });
const searchBox = () => page.getByPlaceholder("Search items or barcode");

async function openDetails() {
  if ((await page.locator('button[aria-expanded="true"]').count()) === 0) {
    await page.locator("button", { hasText: "Entry details" }).first().click();
    await waitForDomStable(page);
  }
}
async function setQtyViaSearch(name, qty) {
  await searchBox().fill(name);
  await waitForDomStable(page);
  await qtyBox(name).fill(String(qty));
  await waitForDomStable(page);
  await searchBox().fill("");
  await waitForDomStable(page);
}
const themeOf = () =>
  page.evaluate(() => document.documentElement.dataset.theme || "dark");
const fontScaleOf = () =>
  page.evaluate(() =>
    getComputedStyle(document.documentElement).getPropertyValue(
      "--st-font-scale"
    ).trim()
  );
const bodyBg = () =>
  page.evaluate(() => getComputedStyle(document.body).backgroundColor);
async function noOverflow(label) {
  const m = await page.evaluate(() => ({
    doc: document.documentElement.scrollWidth,
    body: document.body.scrollWidth,
    nav: [...document.querySelectorAll("nav a")].map((a) => {
      const r = a.getBoundingClientRect();
      return { text: a.textContent.trim(), left: r.left, right: r.right };
    }),
  }));
  check(
    `no horizontal overflow at 390px (${label})`,
    m.doc <= 391 && m.body <= 391 &&
      m.nav.every((n) => n.left >= 0 && n.right <= 391),
    `doc=${m.doc} body=${m.body} nav=${m.nav.map((n) => n.text).join("/")}`
  );
}

const THEME_BG = {
  dark: "rgb(10, 10, 12)",
  light: "rgb(250, 250, 249)",
  cream: "rgb(247, 242, 233)",
  forest: "rgb(12, 21, 18)",
  slate: "rgb(16, 24, 38)",
};

try {
  check("viewport is 390px", page.viewportSize()?.width === 390);

  // ---------- 1. Full-page entry search (dark default) ----------
  await loginAs(page, "owner");
  await go(page, "/entry/new?type=store_in");
  await page.waitForFunction(
    () => document.body.innerText.includes("Bamerica"),
    null,
    { timeout: 15000 }
  );
  await waitForDomStable(page);
  let t = await body();
  check(
    "entry page: search list is the page, owner rows show available qty + unit, no category",
    /Bamerica\s*\n11 Piece/.test(t) &&
      /tmetal car 350\s*\n21 Piece/.test(t) &&
      !/Available stock/i.test(t) && !/All Items/.test(t) &&
      !t.includes("Add category") && /entry details/i.test(t)
  );
  const rowMetrics = await page.evaluate(() => {
    const boxes = [...document.querySelectorAll('input[id^="qty-"]')];
    const visible = boxes.filter((b) => {
      const r = b.getBoundingClientRect();
      return r.top >= 0 && r.bottom <= window.innerHeight;
    });
    const first = boxes[0]?.getBoundingClientRect();
    return { total: boxes.length, visible: visible.length, qtyX: first?.left ?? 0 };
  });
  check(
    "many item rows visible, qty box on the right",
    rowMetrics.visible >= 5 && rowMetrics.qtyX > 240,
    `visible=${rowMetrics.visible}/${rowMetrics.total} qtyX=${Math.round(rowMetrics.qtyX)}`
  );
  await screenshot(page, "entry-search");

  // ---------- 2. Search priority: added item not pinned ----------
  await setQtyViaSearch("tmetal car 350", 2);
  await searchBox().fill("metal");
  await waitForDomStable(page);
  const order = await page.evaluate(() =>
    [...document.querySelectorAll('input[id^="qty-"]')].map((b) =>
      b.getAttribute("aria-label").replace("Quantity for ", "")
    )
  );
  check(
    "search 'metal': relevance order, added tmetal in place (not pinned)",
    JSON.stringify(order) ===
      JSON.stringify(["metal bike 220", "metal plane silver", "tmetal car 350"]),
    order.join(" | ")
  );
  check(
    "added item qty box shows entered qty in results",
    (await qtyBox("tmetal car 350").inputValue()) === "2"
  );
  await searchBox().fill("");
  await waitForDomStable(page);
  t = await body();
  check("clearing search: summary intact (1 item, Total qty 2)",
    /1 item · Total qty\s*\n2\b/.test(t));

  // ---------- 3. Draft survives Back + reload + toggle ----------
  await setQtyViaSearch("Bamerica", 3);
  await openDetails();
  await btn("Select party").click();
  await waitForDomStable(page);
  await page.locator("div.fixed button", { hasText: "Alto" }).first().click();
  await waitForDomStable(page);
  const draftKeys = await page.evaluate(() =>
    Object.keys(localStorage).filter((k) => k.includes("entry-draft"))
  );
  check(
    "draft autosaved to localStorage keyed by user+type+warehouse",
    draftKeys.length === 1 &&
      /^stocktrack:entry-draft:v1:.+:store_in:biz-gd$/.test(draftKeys[0]),
    draftKeys.join(",")
  );

  await btn("Back").click();
  await page.waitForFunction(() => window.location.pathname === "/", null, {
    timeout: 10000,
  });
  await go(page, "/entry/new?type=store_in");
  await waitForDomStable(page);
  t = await body();
  check(
    "Back then return: draft restored exactly (qtys + party)",
    t.includes("Draft restored") &&
      (await qtyBox("tmetal car 350").inputValue()) === "2" &&
      (await qtyBox("Bamerica").inputValue()) === "3" &&
      t.includes("Alto") && /2 items · Total qty\s*\n5\b/.test(t)
  );
  await screenshot(page, "draft-restored");

  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForFunction(
    () => document.body.innerText.includes("Draft restored"),
    null,
    { timeout: 15000 }
  );
  check(
    "reload: draft still restored",
    (await qtyBox("Bamerica").inputValue()) === "3"
  );

  await btn("Stock Out").click();
  await waitForDomStable(page);
  check(
    "Stock Out has its own empty draft",
    (await qtyBox("Bamerica").inputValue()) === ""
  );
  await btn("Stock In").click();
  await waitForDomStable(page);
  check(
    "Stock In draft back on toggle",
    (await qtyBox("Bamerica").inputValue()) === "3"
  );

  // Discard with confirm, then recreate a draft for the logout test.
  await btn("Discard draft").click();
  await waitForDomStable(page);
  t = await body();
  check("discard asks to confirm", t.includes("Discard this draft?"));
  await btn("Yes, discard").click();
  await waitForDomStable(page);
  check(
    "discard clears draft",
    (await qtyBox("Bamerica").inputValue()) === "" &&
      (await qtyBox("tmetal car 350").inputValue()) === ""
  );
  await setQtyViaSearch("Bamerica", 1);

  // ---------- 4. Logout clears draft; staff sees nothing ----------
  await logout(page);
  await loginAs(page, "staff");
  await go(page, "/entry/new?type=store_in");
  await waitForDomStable(page);
  t = await body();
  check(
    "staff after owner logout: no draft leak, rows unit-only (no available qty)",
    !t.includes("Draft restored") &&
      (await qtyBox("Bamerica").inputValue()) === "" &&
      /Bamerica\s*\nPiece\b/.test(t) &&
      !/\d[\d,]* Piece/.test(t) &&
      !/Available stock/i.test(t)
  );

  // ---------- 5. Staff appearance: slate theme + Large font ----------
  await go(page, "/settings");
  await waitForDomStable(page);
  t = await body();
  check(
    "staff settings: Appearance with 5 themes + font size",
    t.includes("Appearance") && t.includes("Theme") &&
      t.includes("Font size") &&
      (await page.getByRole("radio", { name: /theme$/ }).count()) === 5
  );
  await page.getByRole("radio", { name: "Slate theme" }).click();
  await page.getByRole("radio", { name: /Large/ }).first().click();
  await waitForDomStable(page);
  check(
    "staff slate + Large applied instantly",
    (await themeOf()) === "slate" && (await bodyBg()) === THEME_BG.slate &&
      (await fontScaleOf()) === "1.18",
    `theme=${await themeOf()} scale=${await fontScaleOf()}`
  );

  // ---------- 6. Owner: defaults, then every theme ----------
  await logout(page);
  await loginAs(page, "owner");
  check(
    "owner isolated from staff appearance (dark + Default)",
    (await themeOf()) === "dark" && (await fontScaleOf()) === "1.06",
    `theme=${await themeOf()} scale=${await fontScaleOf()}`
  );
  await go(page, "/settings");
  await waitForDomStable(page);
  await page
    .locator("h2", { hasText: "Appearance" })
    .scrollIntoViewIfNeeded();
  await waitForDomStable(page);
  await screenshot(page, "settings-font");

  for (const [id, label] of [
    ["light", "Light"],
    ["cream", "Cream"],
    ["forest", "Forest"],
    ["slate", "Slate"],
    ["dark", "Dark"],
  ]) {
    await page.getByRole("radio", { name: `${label} theme` }).click();
    await waitForDomStable(page);
    check(
      `theme ${label} applies app-wide`,
      (await themeOf()) === id && (await bodyBg()) === THEME_BG[id],
      `bg=${await bodyBg()}`
    );
    await go(page, "/");
    await waitForDomStable(page);
    await screenshot(page, `theme-${id}-home`);
    await go(page, "/settings");
    await waitForDomStable(page);
    await page
      .locator("h2", { hasText: "Appearance" })
      .scrollIntoViewIfNeeded();
  }

  // Entry search in light + cream.
  for (const [id, label] of [
    ["light", "Light"],
    ["cream", "Cream"],
  ]) {
    await page.getByRole("radio", { name: `${label} theme` }).click();
    await go(page, "/entry/new?type=store_in");
    await waitForDomStable(page);
    await screenshot(page, `entry-search-${id}`);
    await go(page, "/settings");
    await waitForDomStable(page);
    await page
      .locator("h2", { hasText: "Appearance" })
      .scrollIntoViewIfNeeded();
  }

  // ---------- 7. Owner cream + Extra Large persist across reload ----------
  await page.getByRole("radio", { name: "Cream theme" }).click();
  await page.getByRole("radio", { name: /Extra Large/ }).click();
  await waitForDomStable(page);
  check(
    "owner cream + Extra Large applied",
    (await themeOf()) === "cream" && (await fontScaleOf()) === "1.32"
  );
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForFunction(
    () => document.documentElement.dataset.theme === "cream",
    null,
    { timeout: 15000 }
  );
  await waitForDomStable(page);
  check(
    "cream + Extra Large survive reload",
    (await themeOf()) === "cream" && (await fontScaleOf()) === "1.32" &&
      (await bodyBg()) === THEME_BG.cream
  );

  // Largest font layout checks (dark for the screenshot).
  await page
    .locator("h2", { hasText: "Appearance" })
    .scrollIntoViewIfNeeded();
  await page.getByRole("radio", { name: "Dark theme" }).click();
  await go(page, "/entry/new?type=store_in");
  await waitForDomStable(page);
  await noOverflow("entry, Extra Large");
  await screenshot(page, "font-largest");
  await go(page, "/");
  await waitForDomStable(page);
  await noOverflow("home, Extra Large");
  await go(page, "/settings");
  await waitForDomStable(page);
  await noOverflow("settings, Extra Large");

  // ---------- 8. Per-user isolation across logout/login ----------
  await logout(page);
  await loginAs(page, "staff");
  check(
    "staff slate + Large restored after owner dark + Extra Large",
    (await themeOf()) === "slate" && (await fontScaleOf()) === "1.18",
    `theme=${await themeOf()} scale=${await fontScaleOf()}`
  );
  await logout(page);
  await loginAs(page, "owner");
  check(
    "owner dark + Extra Large restored after staff",
    (await themeOf()) === "dark" && (await fontScaleOf()) === "1.32",
    `theme=${await themeOf()} scale=${await fontScaleOf()}`
  );

  check("no pageerrors", pageErrors.length === 0,
    pageErrors.join(" | ") || "none");
} catch (err) {
  check("script completed without exception", false, err.message);
  await screenshot(page, "fixes-exception").catch(() => {});
  console.log("URL at exception:", page.url());
  console.log((await body().catch(() => "")).slice(0, 1500));
} finally {
  await browser.close();
}
summary();
