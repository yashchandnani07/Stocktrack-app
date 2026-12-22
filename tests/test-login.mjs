// StockTrack login tests — DB-backed auth (Phase 4 pure inventory + speed):
// wrong credentials, owner/staff login + restrictions, single-round-trip
// login payload, SWR snapshot cache (paint/revalidate/logout-clear/staff
// isolation), session persistence, staff API attacks, logout. Quantity-only
// UI and payloads: no money terms/fields anywhere. Real browser at 390px.
//
// Run (see README "Tests" for the full recipe):
//   node scripts/test-db.mjs login
//   # start server on PORT=3607 against stocktrack_test_login
//   STOCKTRACK_URL=http://localhost:3607 node tests/test-login.mjs
// Requires TEST_OWNER_ID/PASSWORD + TEST_STAFF_ID/PASSWORD in env
// (same values used to seed the test DB). Values are never printed.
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
} from "./harness.mjs";

const SHOT_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "screenshots", "phase4");
async function shot(page, name) {
  mkdirSync(SHOT_DIR, { recursive: true });
  await page.screenshot({ path: join(SHOT_DIR, name + ".png") });
  console.log(`  screenshot: screenshots/phase4/${name}.png`);
}
// User-facing money terms must never render (pure inventory).
const MONEY_RE = /₹|\b(price|prices|sale|sales|purchase|purchases|profit|amount|bill|rate|supplier|customer|balance)\b|to receive/i;
const noMoney = (t) => !MONEY_RE.test(t);
// Deep-scan a payload for money-shaped keys (price/rate/amount/...).
function moneyKeys(value, path = "", found = []) {
  if (Array.isArray(value)) value.forEach((v, i) => moneyKeys(v, `${path}[${i}]`, found));
  else if (value && typeof value === "object")
    for (const [k, v] of Object.entries(value)) {
      if (/price|rate|amount|profit|sale|purchase|bill|balance/i.test(k)) found.push(`${path}.${k}`);
      moneyKeys(v, `${path}.${k}`, found);
    }
  return found;
}
const snapshotKeys = (page) =>
  page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("stocktrack:snapshot:")));

const LOGIN_INPUT = 'input[autocomplete="username"]';
const PASSWORD_INPUT = 'input[autocomplete="current-password"]';
const GENERIC_ERROR = "Incorrect id or password.";

const ownerId = process.env.TEST_OWNER_ID;
const staffId = process.env.TEST_STAFF_ID;
if (!ownerId || !process.env.TEST_OWNER_PASSWORD || !process.env.TEST_STAFF_ID || !process.env.TEST_STAFF_PASSWORD) {
  console.error(
    "TEST_OWNER_ID/PASSWORD and TEST_STAFF_ID/PASSWORD must be set (see README \"Tests\")."
  );
  process.exit(1);
}

const browser = await launch();
const { page } = await newPhonePage(browser);
const pageErrors = [];
page.on("pageerror", (e) => pageErrors.push(e.message));

const body = async () =>
  (await page.locator("body").innerText()).replace(/ /g, " ");
const onLoginScreen = async () => (await page.locator(LOGIN_INPUT).count()) > 0;
const hasNoViewAsOrReset = (t) => !/view as/i.test(t) && !/reset/i.test(t);

/** Submit the login form with the given values; wait for the error banner. */
async function submitLoginExpectingError(id, password) {
  await page.locator(LOGIN_INPUT).fill(id);
  await page.locator(PASSWORD_INPUT).fill(password);
  await page.getByRole("button", { name: "Log in", exact: true }).click();
  await page.waitForFunction(
    (msg) => document.body.innerText.includes(msg),
    GENERIC_ERROR,
    { timeout: 15000 }
  );
}

try {
  /* ---------- 1. Unauthenticated: login screen + API 401s ---------- */
  await go(page, "/");
  let t = await body();
  check("1a login screen shows StockTrack + id/password fields",
    t.includes("StockTrack") && (await onLoginScreen()));
  check("1b no inventory/money/nav before login",
    noMoney(t) && !t.includes("Items (") &&
      (await page.locator("nav a").count()) === 0);
  check("1c no View-as/reset text on login screen", hasNoViewAsOrReset(t));
  await shot(page, "login-screen");

  const unauthBootstrap = await apiFetch(page, "/api/bootstrap");
  check("1d unauthenticated /api/bootstrap is 401",
    unauthBootstrap.status === 401, `got ${unauthBootstrap.status}`);
  const unauthMe = await apiFetch(page, "/api/auth/me");
  check("1e unauthenticated /api/auth/me is 401",
    unauthMe.status === 401, `got ${unauthMe.status}`);

  /* ---------- 2. Wrong password / wrong id: same generic error ---------- */
  await submitLoginExpectingError(ownerId, "definitely-wrong-password");
  t = await body();
  check("2a wrong password: UI error shown", t.includes(GENERIC_ERROR));
  check("2b wrong password: stays on login screen", await onLoginScreen());
  await shot(page, "login-wrong-password");

  const wrongPwApi = await apiFetch(page, "/api/auth/login", {
    method: "POST",
    body: { id: ownerId, password: "definitely-wrong-password" },
  });
  check("2c wrong password API is 401 with generic error",
    wrongPwApi.status === 401 && wrongPwApi.body?.error === GENERIC_ERROR,
    `got ${wrongPwApi.status} ${JSON.stringify(wrongPwApi.body?.error ?? null)}`);

  await submitLoginExpectingError("no-such-user-xyz", "whatever-password");
  t = await body();
  check("2d wrong id: same UI error message", t.includes(GENERIC_ERROR));
  check("2e wrong id: stays on login screen", await onLoginScreen());

  const wrongIdApi = await apiFetch(page, "/api/auth/login", {
    method: "POST",
    body: { id: "no-such-user-xyz", password: "whatever-password" },
  });
  check("2f wrong id API is 401 with same error as wrong password",
    wrongIdApi.status === 401 && wrongIdApi.body?.error === wrongPwApi.body?.error,
    `got ${wrongIdApi.status} ${JSON.stringify(wrongIdApi.body?.error ?? null)}`);

  /* ---------- 3. Owner login: one round trip, quantity-only home ---------- */
  // Speed contract: POST /api/auth/login returns {ok,user,bootstrap}; the
  // client must not chain /api/auth/me or /api/bootstrap after it.
  const apiLog = [];
  let recording = false;
  page.on("request", (r) => {
    if (recording && r.url().includes("/api/"))
      apiLog.push(`${r.method()} ${new URL(r.url()).pathname}`);
  });
  await page.locator(LOGIN_INPUT).fill(ownerId);
  await page.locator(PASSWORD_INPUT).fill(process.env.TEST_OWNER_PASSWORD);
  recording = true;
  const loginRespP = page.waitForResponse(
    (r) => r.url().includes("/api/auth/login") && r.request().method() === "POST",
    { timeout: 15000 }
  );
  await page.getByRole("button", { name: "Log in", exact: true }).click();
  const loginResp = await loginRespP;
  const loginBody = await loginResp.json().catch(() => ({}));
  await page.waitForFunction(
    () => document.body.innerText.includes("Items (15)"),
    null,
    { timeout: 15000 }
  );
  // Deliberate observation window: any chained /me or bootstrap call
  // would land here and be caught by the apiLog assertion below.
  await page.waitForTimeout(500);
  recording = false;
  check("3a owner login lands on stock home",
    new URL(page.url()).pathname === "/", page.url());
  check("3a2 login is a single API round trip (no /me, no bootstrap chain)",
    JSON.stringify(apiLog) === JSON.stringify(["POST /api/auth/login"]),
    apiLog.join(", "));
  check("3a3 login returns {ok,user,bootstrap} with bootstrap.user, no permissions",
    loginResp.status() === 200 && loginBody.ok === true &&
      loginBody.user?.role === "owner" &&
      loginBody.bootstrap?.user?.role === "owner" &&
      !("permissions" in (loginBody.bootstrap ?? {})),
    `status=${loginResp.status()} keys=${Object.keys(loginBody).join(",")}`);
  check("3a4 login payload has NO money fields (deep scan)",
    moneyKeys(loginBody).length === 0, moneyKeys(loginBody).join(","));
  check("3a5 login response Cache-Control private, no-store",
    /private/.test(loginResp.headers()["cache-control"] ?? "") &&
      /no-store/.test(loginResp.headers()["cache-control"] ?? ""),
    loginResp.headers()["cache-control"] ?? "missing");
  t = await body();
  check("3b owner sees GD and Glow switcher", t.includes("GD") && t.includes("Glow"));
  check("3c owner home quantity-only (qty movement cards, no money terms)",
    /NET QTY MOVEMENT/i.test(t) && /STOCK IN QTY/i.test(t) &&
      /STOCK OUT QTY/i.test(t) && noMoney(t));
  check("3d owner sees Stock In / Stock Out",
    t.includes("Stock In") && t.includes("Stock Out"));
  check("3e no View-as/reset text on owner home", hasNoViewAsOrReset(t));
  const ownerMe = await apiFetch(page, "/api/auth/me");
  check("3f /api/auth/me confirms owner role",
    ownerMe.status === 200 && ownerMe.body?.user?.role === "owner",
    `got ${ownerMe.status} role=${JSON.stringify(ownerMe.body?.user?.role ?? null)}`);
  const ownerBoot = await apiFetch(page, "/api/bootstrap");
  const ob = ownerBoot.body ?? {};
  check("3g owner bootstrap: user present, no permissions, no money fields",
    ownerBoot.status === 200 && ob.user?.role === "owner" &&
      !("permissions" in ob) && moneyKeys(ob).length === 0,
    `status=${ownerBoot.status} moneyKeys=${moneyKeys(ob).join(",")}`);
  check("3h owner bootstrap lean: items omit createdAt, lines {itemId,qty} only",
    (ob.items ?? []).every((i) => !("createdAt" in i)) &&
      (ob.entries ?? []).every((e) =>
        e.lines.every((l) => JSON.stringify(Object.keys(l).sort()) === '["itemId","qty"]')) &&
      (ob.parties ?? []).every((pt) =>
        JSON.stringify(Object.keys(pt).sort()) === '["businessId","id","name","phone"]'),
    `items=${ob.items?.length} entries=${ob.entries?.length}`);
  check("3i owner counters only store_in/store_out; bootstrap no-store",
    Object.keys(ob.counters ?? {}).every((k) => /:(store_in|store_out)$/.test(k)) &&
      /no-store/.test(ownerBoot.headers["cache-control"] ?? ""),
    Object.keys(ob.counters ?? {}).join(","));
  check("3j owner snapshot cached per-user in localStorage",
    (await snapshotKeys(page)).includes(`stocktrack:snapshot:v1:${ownerId.toLowerCase()}`),
    (await snapshotKeys(page)).join(","));
  await shot(page, "stock-owner-home");

  /* ---------- 4. Cache: reload paints snapshot, then revalidates ---------- */
  let bootstrapHits = 0;
  await page.route("**/api/bootstrap", async (route) => {
    bootstrapHits++;
    await route.abort("failed").catch(() => {});
  });
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForFunction(
    () => document.body.innerText.includes("Items (15)"),
    null,
    { timeout: 15000 }
  );
  t = await body();
  check("4a reload paints cached owner data while bootstrap is blocked",
    bootstrapHits >= 1 && !(await onLoginScreen()) && t.includes("tmetal car 350") && noMoney(t),
    `bootstrapHits=${bootstrapHits}`);
  await page.unroute("**/api/bootstrap");
  const revalP = page.waitForResponse(
    (r) => r.url().includes("/api/bootstrap") && r.status() === 200,
    { timeout: 15000 }
  );
  await page.reload({ waitUntil: "domcontentloaded" });
  await revalP;
  await page.waitForFunction(
    () => document.body.innerText.includes("Items (15)"),
    null,
    { timeout: 15000 }
  );
  check("4b reload revalidates via bootstrap and keeps owner home",
    !(await onLoginScreen()) && (await body()).includes("Glow"));

  /* ---------- 5. Owner settings: account, no View-as/reset ---------- */
  await go(page, "/settings");
  t = await body();
  check("5a settings shows logged-in account + Log out",
    t.includes("Logged in as") &&
      (await page.getByRole("button", { name: "Log out", exact: true }).count()) > 0);
  check("5b no View-as/reset text in owner settings", hasNoViewAsOrReset(t));
  await shot(page, "login-owner-settings");

  /* ---------- 6. Logout: login screen + session dead ---------- */
  await logout(page);
  check("6a logout returns to login screen", await onLoginScreen());
  const meAfterLogout = await apiFetch(page, "/api/auth/me");
  check("6b /api/auth/me is 401 after logout",
    meAfterLogout.status === 401, `got ${meAfterLogout.status}`);
  const bootstrapAfterLogout = await apiFetch(page, "/api/bootstrap");
  check("6c /api/bootstrap is 401 after logout",
    bootstrapAfterLogout.status === 401, `got ${bootstrapAfterLogout.status}`);
  check("6d logout clears the localStorage snapshot",
    (await snapshotKeys(page)).length === 0,
    (await snapshotKeys(page)).join(","));

  /* ---------- 7. Staff login: restricted home ---------- */
  await loginAs(page, "staff");
  check("7a staff login lands on stock home",
    new URL(page.url()).pathname === "/", page.url());
  t = await body();
  check("7b staff sees Stock In / Stock Out",
    t.includes("Stock In") && t.includes("Stock Out"));
  check("7c staff home has NO money terms; no owner data after owner logout",
    noMoney(t) && !t.includes("Glow") && !/akash/i.test(t));
  check("7d staff home has no GD/Glow pair (single locked warehouse)",
    !(t.includes("GD") && t.includes("Glow")) && t.includes("your warehouse"));
  check("7e staff home has no inventory list / Add Item",
    !/Items \(\d+\)/.test(t) && !t.includes("Add Item"));
  check("7f no View-as/reset text on staff home", hasNoViewAsOrReset(t));
  const staffMe = await apiFetch(page, "/api/auth/me");
  check("7g /api/auth/me confirms staff role",
    staffMe.status === 200 && staffMe.body?.user?.role === "staff",
    `got ${staffMe.status} role=${JSON.stringify(staffMe.body?.user?.role ?? null)}`);
  check("7h cache isolation: only the staff snapshot exists, no owner snapshot",
    JSON.stringify((await snapshotKeys(page)).filter((k) => k.includes(":v1:"))) ===
      JSON.stringify([`stocktrack:snapshot:v1:${staffId.toLowerCase()}`]),
    (await snapshotKeys(page)).join(","));
  await shot(page, "staff-home");

  /* ---------- 8. Staff session persists across reload ---------- */
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForFunction(
    () =>
      document.querySelector('nav a[href="/settings"]') &&
      document.body.innerText.includes("Stock In"),
    null,
    { timeout: 15000 }
  );
  t = await body();
  check("8 staff session persists across reload, still quantity-only",
    !(await onLoginScreen()) && noMoney(t) && !t.includes("Glow"));

  /* ---------- 9. Staff direct API attacks must 403 ---------- */
  const staffBootstrap = await apiFetch(page, "/api/bootstrap");
  check("9a staff /api/bootstrap is 200 (own restricted state)",
    staffBootstrap.status === 200, `got ${staffBootstrap.status}`);
  const biz = staffBootstrap.body?.businesses?.[0];
  const item = staffBootstrap.body?.items?.[0];
  const ownEntry = staffBootstrap.body?.entries?.[0];
  const sb = staffBootstrap.body ?? {};
  check("9b staff bootstrap: one business, user present, no permissions/money fields",
    sb.businesses?.length === 1 && sb.user?.role === "staff" &&
      !("permissions" in sb) && moneyKeys(sb).length === 0,
    `businesses=${sb.businesses?.length} moneyKeys=${moneyKeys(sb).join(",")}`);
  check("9b2 staff items exact keys (no stock/price), parties id+name only",
    !!item &&
      JSON.stringify(Object.keys(item).sort()) ===
        '["barcode","businessId","categoryId","id","name","unit"]' &&
      (sb.parties ?? []).every((pt) =>
        JSON.stringify(Object.keys(pt).sort()) === '["id","name"]') &&
      (sb.entries ?? []).every((e) =>
        e.lines.every((l) => JSON.stringify(Object.keys(l).sort()) === '["itemId","qty"]')),
    `itemKeys=${item ? Object.keys(item).join(",") : "none"}`);
  check("9b3 staff counters only own-warehouse store_in/store_out, no-store",
    Object.keys(sb.counters ?? {}).every((k) => /^biz-gd:(store_in|store_out)$/.test(k)) &&
      /no-store/.test(staffBootstrap.headers["cache-control"] ?? ""),
    Object.keys(sb.counters ?? {}).join(","));

  const createItem = await apiFetch(page, "/api/items", {
    method: "POST",
    body: {
      businessId: biz?.id,
      categoryId: staffBootstrap.body?.categories?.[0]?.id ?? null,
      name: "Attack Item Should Not Exist",
      barcode: "",
      unit: "Piece",
      openingStock: 0,
    },
  });
  check("9c staff POST /api/items is 403",
    createItem.status === 403, `got ${createItem.status}`);

  for (const legacyType of ["purchase", "sale"]) {
    const legacy = await apiFetch(page, "/api/entries", {
      method: "POST",
      body: {
        businessId: biz?.id,
        type: legacyType,
        partyId: null,
        lines: [{ itemId: item?.id, qty: 1 }],
      },
    });
    check(`9d staff POST legacy type=${legacyType} rejected 400 (pure inventory)`,
      legacy.status === 400, `got ${legacy.status}`);
  }
  const otherWarehouse = await apiFetch(page, "/api/entries", {
    method: "POST",
    body: {
      businessId: "biz-glow",
      type: "store_in",
      partyId: null,
      lines: [{ itemId: "item-glow-star", qty: 1 }],
    },
  });
  check("9d2 staff POST store_in in other warehouse is 403",
    otherWarehouse.status === 403, `got ${otherWarehouse.status}`);
  const deleteItem = await apiFetch(page, `/api/items/${item?.id}`, { method: "DELETE" });
  check("9d3 staff DELETE item is 403", deleteItem.status === 403, `got ${deleteItem.status}`);

  const patchEntry = await apiFetch(
    page,
    `/api/entries/${ownEntry?.id ?? "nonexistent-entry"}`,
    { method: "PATCH", body: { partyId: null, lines: [{ itemId: item?.id, qty: 99 }], date: new Date().toISOString(), note: "staff attack edit" } }
  );
  check("9e staff PATCH entry is 403",
    patchEntry.status === 403,
    `got ${patchEntry.status} (entry id ${ownEntry ? "own entry" : "fallback"})`);

  const deleteEntry = await apiFetch(
    page,
    `/api/entries/${ownEntry?.id ?? "nonexistent-entry"}`,
    { method: "DELETE" }
  );
  check("9f staff DELETE entry is 403",
    deleteEntry.status === 403, `got ${deleteEntry.status}`);

  const afterAttacks = await apiFetch(page, "/api/bootstrap");
  check("9g attacks created nothing (no attack item in bootstrap)",
    afterAttacks.status === 200 &&
      !afterAttacks.body?.items?.some((i) => i.name === "Attack Item Should Not Exist"));

  /* ---------- 10. Staff settings + logout ---------- */
  await go(page, "/settings");
  t = await body();
  check("10a staff settings shows logged-in account + Log out",
    t.includes("Logged in as") &&
      (await page.getByRole("button", { name: "Log out", exact: true }).count()) > 0);
  check("10b no View-as/reset text in staff settings", hasNoViewAsOrReset(t));
  await shot(page, "login-staff-settings");

  await logout(page);
  check("10c staff logout returns to login screen", await onLoginScreen());
  const staffMeAfterLogout = await apiFetch(page, "/api/auth/me");
  check("10d /api/auth/me is 401 after staff logout",
    staffMeAfterLogout.status === 401, `got ${staffMeAfterLogout.status}`);

  check("11 no pageerrors", pageErrors.length === 0,
    pageErrors.join(" ;; ") || "none");
} finally {
  await browser.close();
}
summary();
