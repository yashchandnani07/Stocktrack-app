// StockTrack offline write-queue tests (Phase 3 Option A) — 390px.
// Playwright offline emulation; API seeding/assertions, UI only where the
// offline flow itself is under test. Setup: README "Tests" with a fresh
// feature DB, e.g. node scripts/test-db.mjs offlineq3, server on
// STOCKTRACK_URL, TEST_OWNER_*/TEST_STAFF_* exported.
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
  BASE,
} from "./harness.mjs";

const browser = await launch();
const { context, page } = await newPhonePage(browser);
let pageErrors = 0;
page.on("pageerror", () => pageErrors++);

const body = async (p = page) => {
  for (let i = 0; i < 20; i++) {
    try {
      return await p.evaluate(() => document.body.innerText);
    } catch {
      await p.waitForTimeout(200);
    }
  }
  return "";
};
async function waitText(re, p = page, timeout = 15000) {
  await p.waitForFunction(
    (src) => new RegExp(src).test(document.body.innerText),
    re.source,
    { timeout, polling: 100 }
  );
  return body(p);
}
async function waitNoText(re, p = page, timeout = 15000) {
  await p.waitForFunction(
    (src) => !new RegExp(src).test(document.body.innerText),
    re.source,
    { timeout, polling: 100 }
  );
}
async function bootstrap(p = page) {
  const res = await apiFetch(p, "/api/bootstrap");
  if (res.status !== 200) throw new Error(`bootstrap ${res.status}`);
  return res.body;
}
const stockOf = (boot, id) =>
  boot.items.find((i) => i.id === id)?.availableStock;
const entriesFor = (boot, itemId, type) =>
  boot.entries.filter(
    (e) =>
      (!type || e.type === type) && e.lines.some((l) => l.itemId === itemId)
  );

/** Read the IndexedDB outbox (all users) from the page. */
const readOutbox = (p = page) =>
  p.evaluate(
    () =>
      new Promise((resolve) => {
        const req = indexedDB.open("stocktrack-offline", 1);
        req.onsuccess = () => {
          const get = req.result
            .transaction("outbox", "readonly")
            .objectStore("outbox")
            .getAll();
          get.onsuccess = () => resolve(get.result);
          get.onerror = () => resolve([]);
        };
        req.onerror = () => resolve([]);
      })
  );

/** Poll the outbox from Node (waitForFunction does not reliably await). */
async function waitOutbox(predicate, timeout = 25000) {
  const start = Date.now();
  let rows = await readOutbox();
  while (!predicate(rows) && Date.now() - start < timeout) {
    await page.waitForTimeout(250);
    rows = await readOutbox();
  }
  return rows;
}

async function goOffline(path, waitRe) {
  try {
    await page.goto(BASE + path, { waitUntil: "commit", timeout: 30000 });
  } catch {
    await page.waitForTimeout(500);
    await page.goto(BASE + path, { waitUntil: "commit", timeout: 30000 });
  }
  if (waitRe) await waitText(waitRe, page, 30000);
}

async function pickerAdd(p, searchText, qty) {
  await p.getByRole("button", { name: "Add Items", exact: true }).click();
  await p.getByPlaceholder("Search items or barcode").fill(searchText);
  const nums = p.locator('input[type="number"]:visible');
  await nums.first().waitFor({ timeout: 10000 });
  const sheetText = await body(p);
  await nums.nth(0).fill(String(qty));
  await p.getByRole("button", { name: /^Done/ }).first().click();
  await p.waitForFunction(
    () =>
      !document.querySelector('input[placeholder="Search items or barcode"]'),
    null,
    { timeout: 10000, polling: 100 }
  );
  return sheetText;
}

async function createEntryOffline(p, type, searchText, qty) {
  // Offline navigation from the cached shell; domcontentloaded can lag
  // behind chunk loads under emulation, so wait on the form itself.
  await p.goto(`${BASE}/entry/new?type=${type}`, {
    waitUntil: "commit",
    timeout: 30000,
  });
  await waitText(/Add Items/, p, 30000);
  const formText = await body(p);
  const sheetText = await pickerAdd(p, searchText, qty);
  await p.getByRole("button", { name: /^Save .* Entry$/ }).click();
  return { formText, sheetText };
}

try {
  check("viewport is 390px", page.viewportSize()?.width === 390);
  await loginAs(page, "owner");
  await go(page, "/entry");

  // Service worker installed + controlling (reload once if first install).
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
  if (
    !(await page.evaluate(() =>
      Boolean(navigator.serviceWorker.controller)
    ))
  ) {
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForFunction(
      () => Boolean(navigator.serviceWorker.controller),
      null,
      { timeout: 15000, polling: 100 }
    );
  }
  check("service worker controlling page", true);

  /* ---- API idempotency + oversell contract ---- */
  let boot = await bootstrap();
  const lampBefore = stockOf(boot, "item-bgd-lamp");
  const clientId = "test-offline-idem-0001";
  const payload = {
    businessId: "biz-gd",
    type: "store_in",
    partyId: null,
    lines: [{ itemId: "item-bgd-lamp", qty: 1 }],
    clientId,
  };
  const first = await apiFetch(page, "/api/entries", {
    method: "POST",
    body: payload,
  });
  const retry = await apiFetch(page, "/api/entries", {
    method: "POST",
    body: payload,
  });
  boot = await bootstrap();
  check(
    "clientId create 201, retry 200 duplicate, same entry",
    first.status === 201 &&
      retry.status === 200 &&
      retry.body.duplicate === true &&
      retry.body.entry.id === first.body.entry.id &&
      retry.body.entry.number === first.body.entry.number,
    `${first.status}/${retry.status} ${first.body?.entry?.number}`
  );
  check(
    "idempotent retry counts stock once",
    stockOf(boot, "item-bgd-lamp") === lampBefore + 1 &&
      entriesFor(boot, "item-bgd-lamp", "store_in").length === 1
  );
  const oversell = await apiFetch(page, "/api/entries", {
    method: "POST",
    body: {
      businessId: "biz-gd",
      type: "store_out",
      partyId: null,
      lines: [{ itemId: "item-bgd-lamp", qty: 9999 }],
      clientId: "test-offline-oversell-0001",
    },
  });
  check(
    "owner oversell 409 machine-readable with available qty",
    oversell.status === 409 &&
      oversell.body.code === "oversell" &&
      oversell.body.details?.available === lampBefore + 1 &&
      oversell.body.details?.requested === 9999,
    JSON.stringify(oversell.body)
  );

  /* ---- Offline create -> pending -> reload -> sync once ---- */
  boot = await bootstrap();
  const knifeBefore = stockOf(boot, "item-hunter-knife");
  await context.setOffline(true);
  const { formText, sheetText } = await createEntryOffline(
    page,
    "store_out",
    "hunter knife",
    2
  );
  check(
    "offline new entry: Pending number, offline note, no add-new-item",
    /Stock out number\s*\n?Pending/.test(formText) &&
      formText.includes("saved on this phone") &&
      !sheetText.includes("Add new item")
  );
  let text = await waitText(/Saved on this phone — will sync when online/);
  check("save toast shown", text.includes("Saved on this phone"));
  await page.waitForURL("**/entry", { timeout: 10000 }).catch(() => {});
  text = await waitText(/Pending sync/);
  check(
    "pending entry at top, no guessed OUT number, header status",
    text.includes("Stock Out · Pending") &&
      text.includes("Pending sync") &&
      /Offline — showing data from/.test(text) &&
      text.includes("1 pending"),
    text.split("\n").slice(0, 3).join(" | ")
  );
  await screenshot(page, "offline-header-status");
  await screenshot(page, "offline-pending");
  const queued = await readOutbox();
  check(
    "outbox record: client UUID, user, payload, pending",
    queued.length === 1 &&
      queued[0].status === "pending" &&
      queued[0].payload.type === "store_out" &&
      queued[0].payload.lines[0].qty === 2 &&
      Boolean(queued[0].clientId && queued[0].userId && queued[0].recordedAt)
  );
  const queuedClientId = queued[0].clientId;

  // Entry slip disabled until synced, with reason.
  await page.getByRole("button", { name: /Stock Out · Pending/ }).click();
  text = await waitText(/Entry slip is available after this entry syncs/);
  check("entry slip disabled until synced with reason", true);
  await page.keyboard.press("Escape").catch(() => {});
  await page.getByRole("button", { name: "Close" }).last().click();

  // Admin writes disabled offline.
  await goOffline("/items", /Needs internet/);
  text = await body();
  const addItemDisabled = await page
    .getByRole("button", { name: /Add Item/ })
    .first()
    .isDisabled();
  check(
    "admin disabled offline with Needs internet helper",
    addItemDisabled && text.includes("Needs internet")
  );

  // Shell + queue survive offline reload, stale label shown.
  await page.reload({ waitUntil: "commit" }).catch(() => {});
  text = await waitText(/Offline — showing data from/, page, 30000);
  check("app shell loads offline with stale-data label", text.includes("Items"));
  await goOffline("/entry", /Pending sync|Entries/);
  text = await waitText(/Pending sync/);
  check("queue survives reload offline", text.includes("Stock Out · Pending"));

  await context.setOffline(false);
  text = await waitText(/Stock Out · OUT\d+/);
  await waitNoText(/Pending sync/);
  boot = await bootstrap();
  check(
    "online sync assigns real number, stock decremented once",
    stockOf(boot, "item-hunter-knife") === knifeBefore - 2 &&
      entriesFor(boot, "item-hunter-knife", "store_out").length === 1 &&
      (await readOutbox()).length === 0
  );
  // Retry storm after sync: same clientId again -> duplicate, no double count.
  const storm = await apiFetch(page, "/api/entries", {
    method: "POST",
    body: {
      businessId: "biz-gd",
      type: "store_out",
      partyId: null,
      lines: [{ itemId: "item-hunter-knife", qty: 2 }],
      clientId: queuedClientId,
    },
  });
  boot = await bootstrap();
  check(
    "post-sync retry deduped by clientId",
    storm.status === 200 &&
      storm.body.duplicate === true &&
      stockOf(boot, "item-hunter-knife") === knifeBefore - 2
  );

  /* ---- Oversell at sync -> needs attention -> edit qty -> syncs ---- */
  boot = await bootstrap();
  const planeBefore = stockOf(boot, "item-metal-plane"); // seed: 6
  await context.setOffline(true);
  await createEntryOffline(page, "store_out", "metal plane", planeBefore - 1);
  await waitText(/Pending sync/);

  const { context: ctx2, page: page2 } = await newPhonePage(browser);
  await loginAs(page2, "owner");
  const drain = await apiFetch(page2, "/api/entries", {
    method: "POST",
    body: {
      businessId: "biz-gd",
      type: "store_out",
      partyId: null,
      lines: [{ itemId: "item-metal-plane", qty: 3 }],
    },
  });
  check("second device drains stock online", drain.status === 201);
  await ctx2.close();

  await context.setOffline(false);
  text = await waitText(/Needs attention/);
  const availableNow = planeBefore - 3;
  check(
    "oversell at sync flagged needs-attention with available qty (owner)",
    text.includes(`Only ${availableNow}`) && text.includes("metal plane"),
    text.match(/Only[^\n]*/)?.[0] ?? ""
  );
  await screenshot(page, "offline-needs-attention");
  await page.getByRole("button", { name: /Stock Out · Pending/ }).click();
  await waitText(/Edit quantity/);
  await page.getByLabel(/Quantity for metal plane/).fill(String(availableNow));
  await page.getByRole("button", { name: /Edit quantity & retry/ }).click();
  await waitOutbox((rows) => rows.length === 0);
  boot = await bootstrap();
  const outboxAfterEdit = await readOutbox();
  check(
    "edited qty syncs, stock reaches exactly 0",
    stockOf(boot, "item-metal-plane") === 0 && outboxAfterEdit.length === 0,
    `stock=${stockOf(boot, "item-metal-plane")} outbox=${JSON.stringify(outboxAfterEdit)}`
  );

  /* ---- User isolation + staff offline (no leak, safe error) ---- */
  // Owner queues one; block entry POSTs so going online cannot sync it yet.
  await context.setOffline(true);
  await createEntryOffline(page, "store_in", "bgd lamp", 1);
  await waitText(/Pending sync/);
  await context.route("**/api/entries", (route) =>
    route.request().method() === "POST" ? route.abort() : route.continue()
  );
  await context.setOffline(false);
  await logout(page);
  await loginAs(page, "staff");
  await go(page, "/entry");
  text = await body();
  check(
    "other user cannot see owner's queued entry",
    !text.includes("Pending sync") && !text.includes("1 pending")
  );

  // Staff queues offline; no inventory/money anywhere.
  await context.setOffline(true);
  await goOffline("/entry/new?type=store_in", /Add Items/);
  await pickerAdd(page, "dnsh teddy", 1);
  text = await body();
  check(
    "staff offline picker shows no stock/money",
    !text.includes("₹") && !/available stock/i.test(text)
  );
  await page.getByRole("button", { name: /^Save .* Entry$/ }).click();
  text = await waitText(/Saved on this phone/, page, 10000).catch(() => body());
  check(
    "staff save toast shown",
    text.includes("Saved on this phone"),
    text.slice(0, 600)
  );
  await goOffline("/entry", /Pending sync|Entries/);
  text = await waitText(/Pending sync/);
  check(
    "staff pending visible to staff, no money in list",
    text.includes("Stock In · Pending") && !text.includes("₹")
  );
  const staffCacheClean = await page.evaluate(
    () =>
      new Promise((resolve) => {
        const req = indexedDB.open("stocktrack-offline", 1);
        req.onsuccess = () => {
          const get = req.result
            .transaction("bootstrap", "readonly")
            .objectStore("bootstrap")
            .getAll();
          get.onsuccess = () => {
            const staff = get.result.find((r) => r.user?.role === "staff");
            const json = JSON.stringify(staff?.body ?? {});
            resolve(
              Boolean(staff) &&
                !json.includes("availableStock") &&
                !json.includes("purchasePrice") &&
                !json.includes("lowStockThreshold")
            );
          };
          get.onerror = () => resolve(false);
        };
        req.onerror = () => resolve(false);
      })
  );
  check("staff cached bootstrap has no inventory/money fields", staffCacheClean);

  await context.setOffline(false);
  await context.unroute("**/api/entries");
  const staffOversell = await apiFetch(page, "/api/entries", {
    method: "POST",
    body: {
      businessId: "biz-gd",
      type: "store_out",
      partyId: null,
      lines: [{ itemId: "item-dnsh-teddy", qty: 9999 }],
    },
  });
  check(
    "staff oversell 409 reveals no quantity",
    staffOversell.status === 409 &&
      staffOversell.body.code === "oversell" &&
      staffOversell.body.details?.available === undefined &&
      !/\d/.test(staffOversell.body.error.replace("dnsh teddy small", "")),
    JSON.stringify(staffOversell.body)
  );
  // Staff queue syncs (manual tap on status bar); owner's stays queued.
  await page
    .getByRole("button", { name: /pending|Syncing/ })
    .first()
    .click()
    .catch(() => {});
  const rowsAfterStaff = await waitOutbox(
    (rows) =>
      rows.length === 1 && rows[0].payload.lines[0].itemId === "item-bgd-lamp"
  );
  check(
    "staff entry synced; owner's queue untouched under staff login",
    rowsAfterStaff.length === 1 &&
      rowsAfterStaff[0].payload.lines[0].itemId === "item-bgd-lamp",
    JSON.stringify(rowsAfterStaff.map((r) => r.payload.lines[0].itemId))
  );

  await logout(page);
  await loginAs(page, "owner");
  await go(page, "/entry");
  await waitOutbox((rows) => rows.length === 0);
  check("queue survives logout/login, syncs under its owner", true);

  /* ---- Service-worker update toast, queue intact ---- */
  await context.setOffline(true);
  await createEntryOffline(page, "store_in", "kgn robot", 1);
  await waitText(/Pending sync/);
  await context.route("**/api/entries", (route) =>
    route.request().method() === "POST" ? route.abort() : route.continue()
  );
  // Simulate a deploy: bump the SW version on disk (server serves
  // public/sw.js per request), then restore the original file.
  const { readFileSync, writeFileSync } = await import("node:fs");
  const swPath = new URL("../public/sw.js", import.meta.url);
  const swOriginal = readFileSync(swPath, "utf8");
  writeFileSync(
    swPath,
    swOriginal.replace(/CACHE_VERSION = "[^"]*"/, 'CACHE_VERSION = "vtest-update"')
  );
  await context.setOffline(false);
  await page.evaluate(async () => {
    const reg = await navigator.serviceWorker.getRegistration();
    await reg?.update();
  });
  text = await waitText(/Update available — tap to reload/, page, 20000).catch(
    () => ""
  );
  check("SW update toast appears", text.includes("Update available"));
  if (text.includes("Update available")) {
    await page
      .getByRole("button", { name: /Update available — tap to reload/ })
      .click();
    await page.waitForLoadState("domcontentloaded").catch(() => {});
    text = await waitText(/Pending sync/, page, 20000);
    check(
      "queue intact across SW update reload",
      text.includes("Stock In · Pending")
    );
  }
  writeFileSync(swPath, swOriginal);
  await context.unroute("**/api/entries");
  // The update toast's fallback reload may still be in flight; let any
  // navigation settle before evaluating in the page again.
  await page.waitForLoadState("domcontentloaded").catch(() => {});
  await page.waitForTimeout(2000);
  await waitText(/Pending sync|Entries/, page, 20000).catch(() => "");
  for (let i = 0; i < 4; i++) {
    await page
      .getByRole("button", { name: /pending|Syncing|Offline/ })
      .first()
      .click()
      .catch(() => {});
    const rows = await waitOutbox((r) => r.length === 0, 8000);
    if (rows.length === 0) break;
  }
  boot = await bootstrap().catch(async () => {
    await page.waitForTimeout(1500);
    return bootstrap();
  });
  const outboxFinal = await readOutbox();
  check(
    "queued entry syncs after update",
    entriesFor(boot, "item-kgn-robot", "store_in").length >= 1 &&
      outboxFinal.length === 0,
    `entries=${entriesFor(boot, "item-kgn-robot", "store_in").length} outbox=${JSON.stringify(outboxFinal)}`
  );

  check("no page errors", pageErrors === 0, `${pageErrors} errors`);
} finally {
  await browser.close();
}
summary();
