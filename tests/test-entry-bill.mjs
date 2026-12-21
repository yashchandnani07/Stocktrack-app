// StockTrack Entry & Bill tests (Phase 2, DB-backed) — phone viewport 390px.
//
// Covers: entry list + type tabs (All/Sale/Purchase/Store In/Store Out/
// To Receive), date ranges, search, month Sales/Profit cards, entry detail,
// Stock Issue Voucher, owner edit qty -> stock recalculates (bootstrap API),
// owner delete -> stock restored, edit/delete driving stock negative blocked
// with an error, and staff restrictions (own entries only, no ₹ amounts, no
// Purchase/Sales buttons, no edit/delete in detail, PATCH/DELETE -> 403).
//
// Setup (README "Tests"): seed the per-feature test DB, start the server
// against it, export TEST_OWNER_*/TEST_STAFF_*, then:
//   STOCKTRACK_URL=http://localhost:3602 node tests/test-entry-bill.mjs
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
let pageErrors = 0;
page.on("pageerror", () => pageErrors++);
page.on("dialog", async (d) => {
  await d.accept();
});

const body = async () => page.evaluate(() => document.body.innerText);
const wait = (ms = 500) => page.waitForTimeout(ms);
const sorted = (a) => [...a].sort();
const sameSet = (a, b) => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));

/** Entry numbers currently listed (card headings like "Sale · S42"). */
async function listedNumbers() {
  const t = await body();
  return [...t.matchAll(/·\s((?:OUT|IN|S|P)\d+)\b/g)].map((m) => m[1]);
}

/** Poll until the listed entry numbers match the expected set (any order). */
async function waitForNumbers(expected, timeout = 8000) {
  const start = Date.now();
  let nums = await listedNumbers();
  while (!sameSet(nums, expected) && Date.now() - start < timeout) {
    await wait(250);
    nums = await listedNumbers();
  }
  return nums;
}

async function waitForText(re, timeout = 8000) {
  const start = Date.now();
  let t = await body();
  while (!re.test(t) && Date.now() - start < timeout) {
    await wait(250);
    t = await body();
  }
  return t;
}

/** Owner bootstrap state via the API (session cookie from the page). */
async function bootstrap(p = page) {
  const res = await apiFetch(p, "/api/bootstrap");
  if (res.status !== 200) throw new Error(`bootstrap ${res.status}`);
  return res.body;
}
const tmetalStock = (state) =>
  state.items.find((i) => i.id === "item-tmetal-car")?.availableStock;
const entryQty = (state, id) =>
  state.entries.find((e) => e.id === id)?.lines?.[0]?.qty;

const formatINR = (n) => {
  const sign = n < 0 ? "-" : "";
  const abs = Math.abs(n);
  return `${sign}₹${abs.toLocaleString("en-IN", {
    minimumFractionDigits: abs % 1 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  })}`;
};

/** Click a range chip ("Last 7 Days" | "Last 30 Days" | "This Month" | "All"). */
async function setRange(label) {
  // "All" exists twice (range row first, tab row second); others are unique.
  const loc =
    label === "All"
      ? page.getByRole("button", { name: "All", exact: true }).first()
      : page.getByRole("button", { name: label, exact: true });
  await loc.click();
  await wait(400);
}

/** Click a type tab. */
async function setTab(label) {
  const loc =
    label === "All"
      ? page.getByRole("button", { name: "All", exact: true }).nth(1)
      : page.getByRole("button", { name: label, exact: true });
  await loc.click();
  await wait(400);
}

/** Owner: open an entry detail, edit its first line qty, save. */
async function editQty(entryId, qty) {
  await go(page, `/entry/${entryId}`);
  await page.getByRole("button", { name: "Edit entry", exact: true }).click();
  await wait(400);
  const qtyInput = page.locator('input[type="number"]').first();
  const before = await qtyInput.inputValue();
  await qtyInput.fill(String(qty));
  await wait(200);
  await page.getByRole("button", { name: "Save changes", exact: true }).click();
  // Done when back on the detail view (Edit entry button) or an error shows.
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
  await wait(300);
  return before;
}

/** Owner: open an entry detail and confirm deletion in the sheet. */
async function deleteEntry(entryId) {
  await go(page, `/entry/${entryId}`);
  await page.getByRole("button", { name: "Delete entry", exact: true }).click();
  await wait(500);
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  // Done when routed back to the list or a blocked-delete error shows.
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
    "0a bootstrap: 8 GD seed entries, tmetal stock 21",
    gdEntries.length === 8 && tmetalStock(state) === 21,
    `entries=${gdEntries.length} stock=${tmetalStock(state)}`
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

  // Month Sales / Profit expected from bootstrap, same math as the UI.
  let monthSales = 0;
  let monthProfit = 0;
  for (const e of gdEntries) {
    const d = new Date(e.date);
    if (d < monthFrom || d > monthTo || e.type !== "sale") continue;
    for (const l of e.lines) {
      monthSales += l.qty * l.rate;
      const cost =
        state.items.find((i) => i.id === l.itemId)?.purchasePrice ?? 0;
      monthProfit += (l.rate - cost) * l.qty;
    }
  }
  const monthLabel = now.toLocaleDateString("en-IN", { month: "long" });

  // ---- 1. Entry list renders (default Last 7 Days) ----
  await go(page, "/entry");
  let t = await waitForText(new RegExp(`${monthLabel} Sales`));
  check(
    "1a month Sales card",
    t.includes(`${monthLabel} Sales`) && t.includes(formatINR(monthSales)),
    `expected ${formatINR(monthSales)}`
  );
  check(
    "1b month Profit card",
    t.includes(`${monthLabel} Profit`) && t.includes(formatINR(monthProfit)),
    `expected ${formatINR(monthProfit)}`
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
  for (const tab of ["All", "Sale", "Purchase", "Store In", "Store Out", "To Receive"])
    check(
      `1e tab "${tab}" present`,
      (await page.getByRole("button", { name: tab, exact: true }).count()) >= 1
    );
  check(
    "1f owner Purchase + Sales/Bill buttons",
    (await page.locator('a[href="/entry/new?type=purchase"]').count()) === 1 &&
      (await page.locator('a[href="/entry/new?type=sale"]').count()) === 1
  );
  await screenshot(page, "entry-list-owner");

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
  await setTab("Purchase");
  nums = await waitForNumbers(["P6", "P7"]);
  check("3a Purchase tab only P6/P7", sameSet(nums, ["P6", "P7"]), nums.join(","));
  await setTab("Sale");
  nums = await waitForNumbers(["S41", "S42"]);
  check("3b Sale tab only S41/S42", sameSet(nums, ["S41", "S42"]), nums.join(","));
  await setTab("Store In");
  nums = await waitForNumbers(["IN18"]);
  check("3c Store In tab only IN18", sameSet(nums, ["IN18"]), nums.join(","));
  await setTab("Store Out");
  nums = await waitForNumbers(["OUT3294", "OUT3295", "OUT3296"]);
  check(
    "3d Store Out tab only OUT entries",
    sameSet(nums, ["OUT3294", "OUT3295", "OUT3296"]),
    nums.join(",")
  );
  await setTab("To Receive");
  nums = await waitForNumbers(["S41", "S42"]);
  t = await body();
  check(
    "3e To Receive = sales with party (S41 Amanora / S42 4th setup)",
    sameSet(nums, ["S41", "S42"]) && t.includes("Amanora") && t.includes("4th setup"),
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
  t = await waitForText(/Added by/);
  check("5a detail URL", page.url().includes("/entry/entry-out3296"), page.url());
  check("5b detail added by prashant", /Added by\s*\nprashant/.test(t));
  check(
    "5c detail item line qty 1, rate + total ₹350",
    t.includes("tmetal car 350") && /1 Piece/.test(t) && t.includes("₹350")
  );
  check(
    "5d owner detail has Edit + Delete buttons",
    (await page.getByRole("button", { name: "Edit entry", exact: true }).count()) === 1 &&
      (await page.getByRole("button", { name: "Delete entry", exact: true }).count()) === 1
  );
  await screenshot(page, "entry-detail-owner");

  // ---- 6. Stock Issue Voucher ----
  await page
    .getByRole("button", { name: /View stock issue voucher/i })
    .click();
  t = await waitForText(/Stock Issue Voucher/);
  check("6a voucher business GD + title", /\nGD\n/.test(t) && /Stock Issue Voucher/.test(t));
  check("6b voucher number OUT3296", /Number\s*\nOUT3296/.test(t));
  check(
    "6c voucher item table + total ₹350",
    t.includes("tmetal car 350") && /1 Piece/.test(t) && t.includes("₹350")
  );
  check("6d voucher added by prashant", /Added by prashant/.test(t.replace(/\s+/g, " ")));
  await screenshot(page, "entry-voucher-owner");
  await page.getByRole("button", { name: "Back to entry", exact: true }).click();
  await waitForText(/Edit entry/);

  // ---- 7. Owner edit qty -> stock recalculates ----
  let beforeQty = await editQty("entry-out3296", 3);
  check("7a edit form qty was 1", beforeQty === "1", `before=${beforeQty}`);
  t = await waitForText(/3 Piece/);
  check("7b detail after edit qty 3 / total ₹1,050", /3 Piece/.test(t) && t.includes("₹1,050"));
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

  // ---- 9. Delete driving stock negative is blocked ----
  // Raise OUT3296 to 20 (stock 21 -> 2), then deleting purchase P6 (+10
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

  // ---- 10. Owner delete entry -> stock restored ----
  const created = await apiFetch(page, "/api/entries", {
    method: "POST",
    body: {
      businessId: "biz-gd",
      type: "store_out",
      partyId: null,
      lines: [{ itemId: "item-tmetal-car", qty: 1, rate: 350 }],
    },
  });
  const throwaway = created.body?.entry ?? created.body?.value;
  check(
    "10a throwaway store_out created via API",
    created.status === 201 && !!throwaway?.id && !!throwaway?.number,
    `status=${created.status} number=${throwaway?.number}`
  );
  state = await bootstrap();
  check("10b stock 21 -> 20 after throwaway", tmetalStock(state) === 20, `stock=${tmetalStock(state)}`);
  await go(page, "/entry");
  await setRange("All");
  const search2 = page.locator('input[placeholder*="Search number" i]').first();
  await search2.fill(throwaway.number);
  nums = await waitForNumbers([throwaway.number]);
  check("10c throwaway appears in list", sameSet(nums, [throwaway.number]), nums.join(","));
  await page.locator(`a[href="/entry/${throwaway.id}"]`).first().click();
  await page.waitForURL(new RegExp(`/entry/${throwaway.id}$`), { timeout: 10000 });
  t = await waitForText(/Added by/);
  check("10d throwaway detail opened", t.includes(throwaway.number), page.url());
  await page.getByRole("button", { name: "Delete entry", exact: true }).click();
  await wait(500);
  t = await body();
  check(
    "10e delete confirm sheet shown",
    /Delete this entry\?/.test(t) && t.includes(throwaway.number)
  );
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await page.waitForURL(/\/entry$/, { timeout: 15000 }).catch(() => {});
  await wait(600);
  check("10f delete returns to entry list", /\/entry$/.test(page.url()), page.url());
  state = await bootstrap();
  check(
    "10g bootstrap: throwaway gone, stock restored to 21",
    !state.entries.some((e) => e.id === throwaway.id) && tmetalStock(state) === 21,
    `stock=${tmetalStock(state)}`
  );

  // ---------- Staff ----------
  const { page: staffPage } = await newPhonePage(browser);
  staffPage.on("pageerror", () => pageErrors++);
  await loginAs(staffPage, "staff");
  const staffState = await bootstrap(staffPage);
  check(
    "11a staff bootstrap entries = own 4 only",
    sameSet(
      staffState.entries.map((e) => e.number),
      ["IN18", "OUT3294", "OUT3295", "OUT3296"]
    ),
    staffState.entries.map((e) => e.number).join(",")
  );

  await go(staffPage, "/entry");
  await staffPage
    .getByRole("button", { name: "All", exact: true })
    .first()
    .click();
  await staffPage.waitForTimeout(600);
  let st = await staffPage.evaluate(() => document.body.innerText);
  const staffNums = [...st.matchAll(/·\s((?:OUT|IN|S|P)\d+)\b/g)].map((m) => m[1]);
  check(
    "11b staff list = own entries only (OUT3294/3295/3296, IN18)",
    sameSet(staffNums, ["IN18", "OUT3294", "OUT3295", "OUT3296"]),
    staffNums.join(",")
  );
  check("11c staff list NO money amounts (no ₹)", !st.includes("₹"));
  check(
    "11d staff NO Purchase/Sales buttons",
    (await staffPage.locator('a[href="/entry/new?type=purchase"]').count()) === 0 &&
      (await staffPage.locator('a[href="/entry/new?type=sale"]').count()) === 0 &&
      !st.includes("Sales / Bill")
  );
  check(
    "11e staff has Stock In / Stock Out buttons",
    (await staffPage.locator('a[href="/entry/new?type=store_in"]').count()) >= 1 &&
      (await staffPage.locator('a[href="/entry/new?type=store_out"]').count()) >= 1
  );
  check(
    "11f staff NO month Sales/Profit cards",
    !new RegExp(`${monthLabel} (Sales|Profit)`).test(st)
  );
  check(
    "11g staff tabs exclude Sale/Purchase/To Receive",
    (await staffPage.getByRole("button", { name: "Sale", exact: true }).count()) === 0 &&
      (await staffPage.getByRole("button", { name: "Purchase", exact: true }).count()) === 0 &&
      (await staffPage.getByRole("button", { name: "To Receive", exact: true }).count()) === 0 &&
      (await staffPage.getByRole("button", { name: "Store In", exact: true }).count()) === 1 &&
      (await staffPage.getByRole("button", { name: "Store Out", exact: true }).count()) === 1
  );
  await screenshot(staffPage, "entry-list-staff");

  // Staff detail of own entry: no edit/delete, no money.
  await staffPage.locator('a[href="/entry/entry-out3296"]').first().click();
  await staffPage.waitForURL(/\/entry\/entry-out3296$/, { timeout: 10000 });
  await staffPage.waitForTimeout(500);
  st = await staffPage.evaluate(() => document.body.innerText);
  check(
    "12a staff detail opened OUT3296 with qty",
    /Store Out · OUT3296/.test(st) && /1 Piece/.test(st),
    staffPage.url()
  );
  check(
    "12b staff detail NO edit/delete buttons",
    (await staffPage.getByRole("button", { name: "Edit entry", exact: true }).count()) === 0 &&
      (await staffPage.getByRole("button", { name: "Delete entry", exact: true }).count()) === 0
  );
  check("12c staff detail NO amounts (no ₹)", !st.includes("₹"));
  await screenshot(staffPage, "entry-detail-staff");

  // Staff voucher: quantities only.
  await staffPage
    .getByRole("button", { name: /View stock issue voucher/i })
    .click();
  await staffPage.waitForTimeout(800);
  st = await staffPage.evaluate(() => document.body.innerText);
  check(
    "12d staff voucher shows item/qty, no ₹",
    /Stock Issue Voucher/.test(st) && st.includes("tmetal car 350") && !st.includes("₹")
  );

  // Staff API attacks: PATCH / DELETE an entry must be 403 (own and owner's).
  const patchOwn = await apiFetch(staffPage, "/api/entries/entry-out3296", {
    method: "PATCH",
    body: { lines: [{ itemId: "item-tmetal-car", qty: 5, rate: 350 }] },
  });
  check("13a staff PATCH own entry -> 403", patchOwn.status === 403, `got ${patchOwn.status}`);
  const deleteOwn = await apiFetch(staffPage, "/api/entries/entry-out3296", {
    method: "DELETE",
  });
  check("13b staff DELETE own entry -> 403", deleteOwn.status === 403, `got ${deleteOwn.status}`);
  const patchOwner = await apiFetch(staffPage, "/api/entries/entry-s42", {
    method: "PATCH",
    body: { lines: [{ itemId: "item-tmetal-car", qty: 5, rate: 350 }] },
  });
  check("13c staff PATCH owner entry -> 403", patchOwner.status === 403, `got ${patchOwner.status}`);
  const deleteOwner = await apiFetch(staffPage, "/api/entries/entry-s42", {
    method: "DELETE",
  });
  check("13d staff DELETE owner entry -> 403", deleteOwner.status === 403, `got ${deleteOwner.status}`);

  state = await bootstrap();
  check(
    "13e entries + stock unchanged after staff attacks",
    entryQty(state, "entry-out3296") === 1 &&
      state.entries.some((e) => e.id === "entry-s42") &&
      tmetalStock(state) === 21,
    `stock=${tmetalStock(state)}`
  );

  check("14 no pageerrors", pageErrors === 0, `pageErrors=${pageErrors}`);
} catch (e) {
  check(`exception: ${e.message}`, false);
  try {
    await screenshot(page, "entry-error");
  } catch {}
} finally {
  await browser.close();
}
summary();
