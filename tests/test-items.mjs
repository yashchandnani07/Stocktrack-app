// Items & Categories suite (Phase 4 pure inventory, DB-backed). Quantity-only
// forms/pages/payloads; optimistic category add + rollback + no-refetch checks.
// Recipe: README "Tests" — seed stocktrack_test_items via
// `node scripts/test-db.mjs items`, serve on PORT=3604 with DATABASE_URL
// derived for that DB, then:
//   STOCKTRACK_URL=http://localhost:3604 node tests/test-items.mjs
// Logins come from TEST_OWNER_*/TEST_STAFF_* env (harness loginAs).
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  launch, newPhonePage, loginAs, apiFetch, go,
  check, summary, waitForDomStable,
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

const browser = await launch();
const { page } = await newPhonePage(browser);
const pageErrors = [];
page.on("pageerror", (e) => pageErrors.push(e.message));

// Condition settle instead of fixed sleeps (harness waitForDomStable).
const sleep = () => waitForDomStable(page);
async function bodyText() { return page.evaluate(() => document.body.innerText); }
async function waitText(t, timeout = 20000) {
  try {
    await page.waitForFunction((x) => document.body.innerText.includes(x), t, { timeout });
    return true;
  } catch { return false; }
}
async function waitNoText(t, timeout = 20000) {
  try {
    await page.waitForFunction((x) => !document.body.innerText.includes(x), t, { timeout });
    return true;
  } catch { return false; }
}
async function visibleItems() {
  return page.evaluate(() => {
    // Item rows are links to the item detail screen.
    const rows = [...document.querySelectorAll('a[aria-label$="stock details"]')]
      .filter((b) => b.innerText.includes("Available stock"));
    return rows.map((b) => ({
      name: b.querySelector("p")?.innerText.trim() ?? "",
      text: b.innerText.replace(/\n/g, " | "),
    }));
  });
}
async function chipTexts() {
  return page.evaluate(() =>
    [...document.querySelectorAll("button")].map((b) => b.innerText.trim())
      .filter((t) => /^.+ \(\d+\)$/.test(t)));
}
async function waitChips(pred, timeout = 10000) {
  const start = Date.now();
  let chips = await chipTexts();
  while (!pred(chips) && Date.now() - start < timeout) {
    await page.waitForTimeout(100);
    chips = await chipTexts();
  }
  return chips;
}
async function clickButton(name) {
  const loc = page.getByRole("button", { name, exact: true }).first();
  await loc.scrollIntoViewIfNeeded();
  // Tap (not click): with mobile emulation the visual viewport is
  // offset from the layout viewport, and Playwright's click hit-test
  // misfires inside the sheet's nested scroller at larger font sizes.
  // A tap at the button's centre is what a phone user does anyway.
  const box = await loc.boundingBox();
  if (box) {
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
  } else {
    await loc.click();
  }
  await sleep(350);
}
async function search(q) {
  const input = page.getByPlaceholder("Search items or barcode");
  await input.scrollIntoViewIfNeeded();
  await input.fill(q);
  await sleep(350);
}
async function openItem(name) {
  // Row tap opens the item detail screen; Edit there opens the sheet.
  await search(name);
  const row = page.locator('a[aria-label$="stock details"]')
    .filter({ hasText: name }).first();
  await row.scrollIntoViewIfNeeded();
  await row.click();
  await page.getByRole("button", { name: "Edit", exact: true })
    .waitFor({ timeout: 10000 });
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByRole("heading", { name: "Edit Item", exact: true })
    .waitFor({ timeout: 10000 });
  await sleep(300);
}
async function closeSheet() {
  await page.getByRole("button", { name: "Close", exact: true }).last().click();
  await sleep(350);
  // If the sheet was opened from the item detail screen, go back to Items.
  if (/\/items\/[^/?]+/.test(page.url())) {
    await page.getByRole("link", { name: "Back", exact: true }).click();
    await page.getByPlaceholder("Search items or barcode")
      .waitFor({ timeout: 10000 });
    await sleep(350);
  }
}
async function summaryText() {
  return page.evaluate(() => {
    const h = [...document.querySelectorAll("h3")]
      .find((e) => e.innerText === "Stock summary");
    return h?.parentElement?.innerText.replace(/\n/g, " | ") ?? "";
  });
}
async function section(title, fn) {
  console.log(`\n== ${title} ==`);
  try { await fn(); }
  catch (e) {
    check(`${title} (no exception)`, false, e.message.split("\n")[0]);
    await screenshot(page, `items-error-${title.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}`)
      .catch(() => {});
  }
}

try {
  await loginAs(page, "owner");
  await go(page, "/items");
  await waitText("Available stock");

  // ---------- 1. Owner list + category chips with counts ----------
  await section("1 render", async () => {
    const t = await bodyText();
    check("1 header 'Items'",
      await page.getByRole("heading", { name: "Items", exact: true }).isVisible());
    check("1 subtitle 15 items / 10 categories",
      t.includes("15 items") && t.includes("10 categories"),
      t.split("\n").slice(0, 4).join(" | "));
    check("1 business switcher GD+Glow",
      await page.getByRole("button", { name: "GD", exact: true }).isVisible() &&
      await page.getByRole("button", { name: "Glow", exact: true }).isVisible());
    check("1 search box",
      await page.getByPlaceholder("Search items or barcode").isVisible());
    check("1 Items tab present for owner",
      (await page.locator('nav a[href="/items"]').count()) === 1);
    const chips = await chipTexts();
    console.log("  chips:", chips.join(", "));
    for (const want of ["All Items (15)", "Metal (3)", "Figures (3)", "GW (0)",
      "BB (1)", "BGD (1)", "BK (1)", "Bh (2)", "Dnsh toys (1)", "Hunter (2)", "KGN (1)"])
      check(`1 chip ${want}`, chips.includes(want));
    const items = await visibleItems();
    console.log("  items:", items.map((i) => i.name).join(", "));
    check("1 list has 15 items", items.length === 15, `got ${items.length}`);
    const names = items.map((i) => i.name);
    const sorted = [...names].sort((a, b) => a.localeCompare(b));
    check("1 sorted by name", JSON.stringify(names) === JSON.stringify(sorted));
    const tmetal = items.find((i) => i.name === "tmetal car 350");
    check("1 tmetal car 350 available 21",
      !!tmetal && /21\s*Piece/.test(tmetal.text), tmetal?.text);
    check("1 tmetal barcode shown", !!tmetal && tmetal.text.includes("8901001004"));
    const panda = items.find((i) => i.name === "12panda gks242");
    check("1 12panda available 0", !!panda && /0\s*Piece/.test(panda.text), panda?.text);
    check("1 items page quantity-only (no money terms)", noMoney(t));
    const boot = await apiFetch(page, "/api/bootstrap");
    check("1 owner bootstrap no money fields (deep scan)",
      boot.status === 200 && moneyKeys(boot.body).length === 0,
      moneyKeys(boot.body).join(","));
    await screenshot(page, "items");
  });

  // ---------- 2. Search name / barcode ----------
  await section("2 search", async () => {
    await search("bhatman");
    let items = await visibleItems();
    check("2 search name bhatman -> Bhatman only",
      items.length === 1 && items[0].name === "Bhatman",
      items.map((i) => i.name).join(","));
    await search("8901001004");
    items = await visibleItems();
    check("2 search barcode 8901001004 -> tmetal car 350",
      items.length === 1 && items[0].name === "tmetal car 350",
      items.map((i) => i.name).join(","));
    await search("zzzznope");
    check("2 search no-match empty state",
      (await bodyText()).includes('No items found for "zzzznope"'));
    await search("");
    check("2 clearing search restores 15", (await visibleItems()).length === 15);
  });

  // ---------- 3. Category filter ----------
  await section("3 category filter", async () => {
    await clickButton("Figures (3)");
    let items = await visibleItems();
    const names = items.map((i) => i.name).sort();
    check("3 Figures filter -> 3 correct items",
      items.length === 3 &&
      JSON.stringify(names) ===
        JSON.stringify(["12panda gks242", "Bhatman", "figure hero 12 inch"]),
      names.join(","));
    check("3 Figures count label", (await bodyText()).includes("3 items in Figures"));
    await clickButton("GW (0)");
    items = await visibleItems();
    check("3 GW chip -> empty state",
      items.length === 0 && (await bodyText()).includes("No items in GW"));
    await screenshot(page, "items-gw-empty");
    await clickButton("All Items (15)");
    check("3 back to All Items 15", (await visibleItems()).length === 15);
  });

  // ---------- 4. Add item (stock = opening) ----------
  await section("4 add item", async () => {
    await clickButton("Add Item");
    check("4 Add Item sheet opens",
      await page.getByRole("heading", { name: "Add Item", exact: true }).isVisible());
    await page.getByPlaceholder("e.g. Metal Figure Small").fill("test item xyz");
    await page.locator("select").first().selectOption({ label: "Metal" });
    await page.getByPlaceholder("Barcode number").fill("999000111");
    const nums = page.locator('input[type="number"]');
    const formText = await bodyText();
    check("4 form quantity-only: opening stock + low-stock threshold inputs, no money fields",
      (await nums.count()) === 2 && formText.includes("Opening stock") &&
        formText.includes("Low stock alert at") &&
        formText.includes("Unit") && noMoney(formText),
      `count=${await nums.count()}`);
    await nums.nth(0).fill("7");
    await screenshot(page, "items-add");
    await page.getByRole("button", { name: "Add Item", exact: true }).last().click();
    check("4 sheet closed, item appears", await waitText("test item xyz") &&
      await waitNoText("e.g. Metal Figure Small"));
    await search("test item xyz");
    const items = await visibleItems();
    check("4 available = opening stock 7",
      items.length === 1 && /7\s*Piece/.test(items[0].text), items[0]?.text);
    check("4 shows Metal/barcode, quantity only (no money terms)",
      !!items[0] && items[0].text.includes("Metal") &&
      items[0].text.includes("999000111") && noMoney(items[0].text), items[0]?.text);
    const chips = await chipTexts();
    check("4 Metal count becomes 4", chips.includes("Metal (4)"), chips.join(", "));
    check("4 All Items count 16", chips.includes("All Items (16)"));
    await screenshot(page, "items-add-result");
    await search("");
  });

  // ---------- 5. Edit item ----------
  await section("5 edit item", async () => {
    await openItem("test item xyz");
    const s = await summaryText();
    console.log("  summary before:", s);
    check("5 summary opening 7 / in 0 / out 0 / available 7",
      /7[\s|]*Opening/.test(s) && /0[\s|]*Total In/.test(s) &&
      /0[\s|]*Total Out/.test(s) && /7[\s|]*Available/.test(s), s);
    const nums = page.locator('input[type="number"]');
    check("5 opening prefilled 7, qty+threshold inputs, no money terms in sheet",
      (await nums.count()) === 2 &&
      (await nums.nth(0).inputValue()) === "7" && noMoney(await bodyText()));
    await nums.nth(0).fill("10");
    await screenshot(page, "items-edit");
    await clickButton("Save Changes");
    await waitNoText("Stock summary");
    // Saving from the detail screen's Edit sheet stays on detail; go back.
    await page.getByRole("link", { name: "Back", exact: true }).click();
    await page.getByPlaceholder("Search items or barcode")
      .waitFor({ timeout: 10000 });
    await search("test item xyz");
    const items = await visibleItems();
    check("5 available becomes 10 after edit",
      items.length === 1 && /10\s*Piece/.test(items[0].text), items[0]?.text);
    check("5 edited item quantity-only (no money terms)",
      !!items[0] && noMoney(items[0].text), items[0]?.text);
    await search("");
  });

  // ---------- 6. Delete unused item ----------
  await section("6 delete unused", async () => {
    await openItem("test item xyz");
    await clickButton("Delete Item");
    const t = await bodyText();
    check("6 delete confirm shown",
      t.includes("test item xyz") && t.includes("cannot be undone"));
    await clickButton("Delete Item"); // confirm
    await waitNoText("Stock summary");
    await search("test item xyz");
    check("6 test item xyz gone", (await visibleItems()).length === 0);
    await search("");
    const chips = await chipTexts();
    check("6 Metal count back to 3", chips.includes("Metal (3)"), chips.join(", "));
    check("6 All Items back to 15", chips.includes("All Items (15)"));
  });

  // ---------- 7. Delete used item blocked (409 surfaced) ----------
  await section("7 delete used blocked", async () => {
    await openItem("tmetal car 350");
    const s = await summaryText();
    console.log("  tmetal summary:", s);
    check("7 tmetal summary opening14 in10 out3 avail21",
      /14[\s|]*Opening/.test(s) && /10[\s|]*Total In/.test(s) &&
      /3[\s|]*Total Out/.test(s) && /21[\s|]*Available/.test(s), s);
    await page.getByRole("button", { name: "Delete Item", exact: true })
      .scrollIntoViewIfNeeded();
    await clickButton("Delete Item");
    await clickButton("Delete Item"); // confirm -> blocked by API 409
    const surfaced = await waitText("used in past entries");
    const t = await bodyText();
    check("7 delete blocked, 409 error surfaced in sheet",
      surfaced && /cannot be deleted/i.test(t) &&
      await page.getByRole("heading", { name: "Edit Item", exact: true }).isVisible(),
      t.split("\n").filter((l) => /delet|entr/i.test(l)).join(" | "));
    await screenshot(page, "items-delete-blocked");
    await closeSheet();
    const res = await apiFetch(page, "/api/items/item-tmetal-car", { method: "DELETE" });
    check("7 API DELETE used item -> 409", res.status === 409,
      `got ${res.status}: ${JSON.stringify(res.body)}`);
    await search("tmetal car 350");
    const items = await visibleItems();
    check("7 tmetal still in list avail 21",
      items.length === 1 && /21\s*Piece/.test(items[0].text), items[0]?.text);
    await search("");
  });

  // ---------- 8. Opening-stock reduction driving negative blocked ----------
  // Bhatman: opening 24, out 4, in 0, available 20. Opening -> 2 would
  // make available -2, so the API must 409 and the UI must surface it.
  await section("8 opening reduction negative blocked", async () => {
    await openItem("Bhatman");
    const s = await summaryText();
    console.log("  Bhatman summary:", s);
    check("8 Bhatman summary opening24 in0 out4 avail20",
      /24[\s|]*Opening/.test(s) && /0[\s|]*Total In/.test(s) &&
      /4[\s|]*Total Out/.test(s) && /20[\s|]*Available/.test(s), s);
    const nums = page.locator('input[type="number"]');
    await nums.nth(0).fill("2");
    await clickButton("Save Changes");
    const surfaced = await waitText("below zero");
    check("8 reduction blocked, error surfaced, sheet stays open",
      surfaced &&
      await page.getByRole("heading", { name: "Edit Item", exact: true }).isVisible(),
      (await bodyText()).split("\n").filter((l) => /below zero/i.test(l)).join(" | "));
    await screenshot(page, "items-opening-negative-blocked");
    await closeSheet();
    const res = await apiFetch(page, "/api/items/item-bhatman", {
      method: "PATCH", body: { openingStock: 2 },
    });
    check("8 API PATCH openingStock 2 -> 409", res.status === 409,
      `got ${res.status}: ${JSON.stringify(res.body)}`);
    await search("Bhatman");
    const items = await visibleItems();
    check("8 Bhatman stock unchanged at 20",
      items.length === 1 && /20\s*Piece/.test(items[0].text), items[0]?.text);
    await search("");
  });

  // ---------- 9. Categories: add / duplicate / rename / delete ----------
  await section("9 categories", async () => {
    await clickButton("Categories");
    check("9 Categories sheet opens",
      await page.getByRole("heading", { name: "Categories", exact: true }).isVisible());
    // Optimistic mutation: gate the POST, the category must paint instantly,
    // and no bootstrap refetch may follow the mutation (speed contract).
    let releasePost;
    const gate = new Promise((r) => { releasePost = r; });
    let gatedPosts = 0;
    await page.route("**/api/categories", async (route) => {
      if (route.request().method() === "POST") {
        gatedPosts++;
        await gate;
      }
      await route.continue().catch(() => {});
    });
    const apiLog = [];
    const onReq = (r) => {
      if (r.url().includes("/api/")) apiLog.push(`${r.method()} ${new URL(r.url()).pathname}`);
    };
    page.on("request", onReq);
    await page.getByPlaceholder("New category name").fill("TestCat");
    await page.getByRole("button", { name: "Add", exact: true }).first().click();
    const optimisticShown = await waitText("TestCat", 5000);
    check("9 optimistic add paints instantly while POST is gated",
      optimisticShown && gatedPosts >= 1, `gatedPosts=${gatedPosts}`);
    releasePost();
    // Deliberate fixed wait: let the gated POST reconcile, then assert
    // no bootstrap refetch happened during that window.
    await page.waitForTimeout(800);
    await page.unroute("**/api/categories");
    page.off("request", onReq);
    check("9 mutation reconciles without bootstrap refetch",
      apiLog.includes("POST /api/categories") &&
        !apiLog.some((x) => x.includes("/api/bootstrap")),
      apiLog.join(", "));
    check("9 TestCat appears in sheet", await waitText("TestCat"));
    await screenshot(page, "items-categories");

    // Duplicate, case-insensitive: "metal" vs existing "Metal".
    await page.getByPlaceholder("New category name").fill("metal");
    await clickButton("Add");
    check("9 duplicate 'metal' blocked in UI",
      await waitText("already exists"),
      (await bodyText()).split("\n").filter((l) => /already/i.test(l)).join(" | "));
    await screenshot(page, "items-category-duplicate");
    const dup = await apiFetch(page, "/api/categories", {
      method: "POST", body: { businessId: "biz-gd", name: "METAL" },
    });
    check("9 API duplicate 'METAL' -> 409", dup.status === 409,
      `got ${dup.status}: ${JSON.stringify(dup.body)}`);
    await closeSheet();
    let chips = await chipTexts();
    check("9 TestCat (0) chip appears, Metal still (3)",
      chips.includes("TestCat (0)") && chips.includes("Metal (3)"), chips.join(", "));

    // Rename.
    await clickButton("Categories");
    await page.getByRole("button", { name: "Rename TestCat", exact: true })
      .scrollIntoViewIfNeeded();
    await page.getByRole("button", { name: "Rename TestCat", exact: true }).click();
    await sleep(300);
    await page.getByLabel("Rename TestCat").fill("TestCat2");
    await clickButton("Save");
    check("9 renamed to TestCat2 in sheet", await waitText("TestCat2"));
    await closeSheet();
    chips = await chipTexts();
    check("9 TestCat2 (0) chip, old gone",
      chips.includes("TestCat2 (0)") && !chips.some((c) => c.startsWith("TestCat (")),
      chips.join(", "));

    // Delete empty category.
    await clickButton("Categories");
    await page.getByRole("button", { name: "Delete TestCat2", exact: true })
      .scrollIntoViewIfNeeded();
    await page.getByRole("button", { name: "Delete TestCat2", exact: true }).click();
    await sleep(300);
    await clickButton("Delete Category");
    check("9 TestCat2 gone from sheet", await waitNoText("TestCat2"));
    await closeSheet();
    chips = await chipTexts();
    check("9 TestCat2 chip gone", !chips.some((c) => c.includes("TestCat")));

    // Rollback: forced POST failure removes the optimistic category + errors.
    await clickButton("Categories");
    await page.route("**/api/categories", async (route) => {
      if (route.request().method() === "POST")
        await route.fulfill({ status: 500, contentType: "application/json",
          body: JSON.stringify({ error: "Forced failure for rollback test." }) }).catch(() => {});
      else await route.continue().catch(() => {});
    });
    await page.getByPlaceholder("New category name").fill("RollbackCat");
    await page.getByRole("button", { name: "Add", exact: true }).first().click();
    const rollbackError = await waitText("Forced failure for rollback test.", 8000);
    await sleep(500);
    const sheetText = await bodyText();
    check("9 optimistic rollback on forced failure (category gone, error shown)",
      rollbackError && !/(^|\n)RollbackCat(\n|$)/.test(sheetText),
      sheetText.split("\n").filter((l) => /Rollback|Forced/i.test(l)).join(" | "));
    await page.unroute("**/api/categories");
    await page.getByPlaceholder("New category name").fill("");
    await closeSheet();

    // Delete category with items: Dnsh toys (1 item) -> uncategorized.
    await clickButton("Categories");
    await page.getByRole("button", { name: "Delete Dnsh toys", exact: true })
      .scrollIntoViewIfNeeded();
    await page.getByRole("button", { name: "Delete Dnsh toys", exact: true }).click();
    await sleep(300);
    const t = await bodyText();
    check("9 Dnsh delete confirm warns uncategorized",
      /Dnsh toys/.test(t) && /uncategorized/i.test(t));
    await clickButton("Delete Category");
    await sleep(500);
    await closeSheet();
    chips = await waitChips((c) => c.includes("No category (1)"));
    console.log("  chips after Dnsh delete:", chips.join(", "));
    check("9 Dnsh toys chip gone", !chips.some((c) => c.startsWith("Dnsh toys")));
    check("9 No category (1) chip appears", chips.includes("No category (1)"),
      chips.join(", "));
    check("9 All Items still 15", chips.includes("All Items (15)"));
    await clickButton("No category (1)");
    const items = await visibleItems();
    check("9 dnsh teddy small under No category",
      items.length === 1 && items[0].name === "dnsh teddy small" &&
      items[0].text.includes("No category"), items[0]?.text);
    await screenshot(page, "items-no-category");
    await clickButton("All Items (15)");
  });

  // ---------- 10. GD / Glow item sets differ ----------
  await section("10 glow differs", async () => {
    await clickButton("Glow");
    await waitText("glow star figure");
    const items = await visibleItems();
    const names = items.map((i) => i.name);
    console.log("  glow items:", names.join(", "));
    check("10 Glow has its own 2 items",
      names.includes("glow star figure") && names.includes("glow metal car") &&
      items.length === 2, names.join(","));
    check("10 no GD items in Glow",
      !names.includes("tmetal car 350") && !names.includes("Bhatman"));
    const chips = await chipTexts();
    console.log("  glow chips:", chips.join(", "));
    check("10 Glow categories differ",
      chips.includes("All Items (2)") && chips.includes("Figures (1)") &&
      chips.includes("Metal (1)") && !chips.some((c) => c.startsWith("GW")),
      chips.join(", "));
    check("10 Glow subtitle 2 items", (await bodyText()).includes("2 items"));
    await screenshot(page, "items-glow");
    await clickButton("GD");
    await waitText("tmetal car 350");
    check("10 switch back GD restores 15", (await visibleItems()).length === 15);
  });

  // ---------- 11. Staff: tab absent, page blocked, API 403, bootstrap clean ----------
  await section("11 staff", async () => {
    const { page: staff } = await newPhonePage(browser);
    try {
      await loginAs(staff, "staff");
      check("11 staff nav has no Items tab",
        (await staff.locator('nav a[href="/items"]').count()) === 0);
      check("11 staff nav still has Stock/Settings",
        (await staff.locator('nav a[href="/"]').count()) >= 1 &&
        (await staff.locator('nav a[href="/settings"]').count()) === 1);
      await go(staff, "/items");
      await waitForDomStable(staff, { quietMs: 250, timeout: 5000 });
      const t = await staff.evaluate(() => document.body.innerText);
      console.log("  staff /items:", t.replace(/\n/g, " | ").slice(0, 300));
      check("11 staff /items owner-only message",
        /managed by the owner/i.test(t));
      check("11 staff sees NO inventory data",
        !t.includes("tmetal") && !t.includes("Bhatman") &&
        !t.includes("8901001004") && !t.includes("Available stock"));
      check("11 staff /items quantity-only (no money terms)", noMoney(t));
      check("11 staff no search / Add Item / chips",
        (await staff.getByPlaceholder("Search items or barcode").count()) === 0 &&
        (await staff.getByRole("button", { name: "Add Item", exact: true }).count()) === 0);
      await screenshot(staff, "items-staff-blocked");

      const attacks = [
        ["POST item", "/api/items", "POST",
          { businessId: "biz-gd", name: "staff hack item", categoryId: null,
            barcode: "", unit: "Piece", openingStock: 1 }],
        ["PATCH item", "/api/items/item-tmetal-car", "PATCH", { name: "hacked" }],
        ["DELETE item", "/api/items/item-tmetal-car", "DELETE", undefined],
        ["POST category", "/api/categories", "POST",
          { businessId: "biz-gd", name: "StaffCat" }],
        ["PATCH category", "/api/categories/cat-metal", "PATCH", { name: "Hacked" }],
        ["DELETE category", "/api/categories/cat-metal", "DELETE", undefined],
      ];
      for (const [label, path, method, body] of attacks) {
        const res = await apiFetch(staff, path, { method, body });
        check(`11 staff ${label} -> 403`, res.status === 403,
          `got ${res.status}: ${JSON.stringify(res.body)}`);
      }

      const boot = await apiFetch(staff, "/api/bootstrap");
      check("11 staff bootstrap 200", boot.status === 200, `got ${boot.status}`);
      const sItems = boot.body?.items ?? [];
      check("11 staff bootstrap items present (assigned business)",
        sItems.length === 15 && sItems.every((i) => i.businessId === "biz-gd"),
        `count=${sItems.length}`);
      const forbidden = ["openingStock", "availableStock", "totalIn", "totalOut", "createdAt"];
      const leaked = sItems.flatMap((i) =>
        forbidden.filter((k) => k in i).map((k) => `${i.id}:${k}`));
      check("11 staff bootstrap items have no stock keys; payload money-free",
        leaked.length === 0 && moneyKeys(boot.body).length === 0,
        [...leaked, ...moneyKeys(boot.body)].join(", "));
      check("11 staff bootstrap item keys are id/business/category/name/barcode/unit only",
        sItems.every((i) => Object.keys(i).every((k) =>
          ["id", "businessId", "categoryId", "name", "barcode", "unit"].includes(k))),
        sItems[0] ? Object.keys(sItems[0]).join(",") : "no items");
    } finally {
      await staff.context().close().catch(() => {});
    }
    // Owner data untouched by staff attacks.
    await go(page, "/items");
    await waitText("Available stock");
    const chips = await chipTexts();
    check("11 owner data intact after staff attacks (15 items, Metal (3))",
      chips.includes("All Items (15)") && chips.includes("Metal (3)"),
      chips.join(", "));
  });

  console.log("\n== 12 pageerrors ==");
  check("12 no pageerrors", pageErrors.length === 0, pageErrors.join("; "));
} finally {
  await browser.close();
}
summary();
