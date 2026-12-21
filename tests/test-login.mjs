// StockTrack login tests — DB-backed auth (Phase 2): wrong credentials,
// owner/staff login + restrictions, session persistence, staff API attacks,
// logout. Real browser at 390px via tests/harness.mjs.
//
// Run (see README "Tests" for the full recipe):
//   node scripts/test-db.mjs login
//   # start server on PORT=3607 against stocktrack_test_login
//   STOCKTRACK_URL=http://localhost:3607 node tests/test-login.mjs
// Requires TEST_OWNER_ID/PASSWORD + TEST_STAFF_ID/PASSWORD in env
// (same values used to seed the test DB). Values are never printed.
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

const LOGIN_INPUT = 'input[autocomplete="username"]';
const PASSWORD_INPUT = 'input[autocomplete="current-password"]';
const GENERIC_ERROR = "Incorrect id or password.";

const ownerId = process.env.TEST_OWNER_ID;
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
    !/total profit/i.test(t) && !t.includes("₹") && !t.includes("Entry & Bill"));
  check("1c no View-as/reset text on login screen", hasNoViewAsOrReset(t));
  await screenshot(page, "login-screen");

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
  await screenshot(page, "login-wrong-password");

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

  /* ---------- 3. Owner login: stock home, GD/Glow, money ---------- */
  await loginAs(page, "owner");
  check("3a owner login lands on stock home",
    new URL(page.url()).pathname === "/", page.url());
  t = await body();
  check("3b owner sees GD and Glow switcher", t.includes("GD") && t.includes("Glow"));
  check("3c owner sees money (Total Profit + ₹)",
    /total profit/i.test(t) && t.includes("₹"));
  check("3d owner sees Stock In / Stock Out",
    t.includes("Stock In") && t.includes("Stock Out"));
  check("3e no View-as/reset text on owner home", hasNoViewAsOrReset(t));
  const ownerMe = await apiFetch(page, "/api/auth/me");
  check("3f /api/auth/me confirms owner role",
    ownerMe.status === 200 && ownerMe.body?.user?.role === "owner",
    `got ${ownerMe.status} role=${JSON.stringify(ownerMe.body?.user?.role ?? null)}`);
  await screenshot(page, "login-owner-home");

  /* ---------- 4. Session persists across reload ---------- */
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForFunction(
    () => /total profit/i.test(document.body.innerText),
    null,
    { timeout: 15000 }
  );
  t = await body();
  check("4 owner session persists across reload",
    !(await onLoginScreen()) && /total profit/i.test(t) && t.includes("₹"));

  /* ---------- 5. Owner settings: account, no View-as/reset ---------- */
  await go(page, "/settings");
  t = await body();
  check("5a settings shows logged-in account + Log out",
    t.includes("Logged in as") &&
      (await page.getByRole("button", { name: "Log out", exact: true }).count()) > 0);
  check("5b no View-as/reset text in owner settings", hasNoViewAsOrReset(t));
  await screenshot(page, "login-owner-settings");

  /* ---------- 6. Logout: login screen + session dead ---------- */
  await logout(page);
  check("6a logout returns to login screen", await onLoginScreen());
  const meAfterLogout = await apiFetch(page, "/api/auth/me");
  check("6b /api/auth/me is 401 after logout",
    meAfterLogout.status === 401, `got ${meAfterLogout.status}`);
  const bootstrapAfterLogout = await apiFetch(page, "/api/bootstrap");
  check("6c /api/bootstrap is 401 after logout",
    bootstrapAfterLogout.status === 401, `got ${bootstrapAfterLogout.status}`);

  /* ---------- 7. Staff login: restricted home ---------- */
  await loginAs(page, "staff");
  check("7a staff login lands on stock home",
    new URL(page.url()).pathname === "/", page.url());
  t = await body();
  check("7b staff sees Stock In / Stock Out",
    t.includes("Stock In") && t.includes("Stock Out"));
  check("7c staff home has NO money (no ₹, no Total Profit)",
    !t.includes("₹") && !/total profit/i.test(t));
  check("7d staff home has no GD/Glow pair (single locked warehouse)",
    !(t.includes("GD") && t.includes("Glow")) && t.includes("your warehouse"));
  check("7e staff home has no inventory list / Add Item",
    !/Items \(\d+\)/.test(t) && !t.includes("Add Item"));
  check("7f no View-as/reset text on staff home", hasNoViewAsOrReset(t));
  const staffMe = await apiFetch(page, "/api/auth/me");
  check("7g /api/auth/me confirms staff role",
    staffMe.status === 200 && staffMe.body?.user?.role === "staff",
    `got ${staffMe.status} role=${JSON.stringify(staffMe.body?.user?.role ?? null)}`);
  await screenshot(page, "login-staff-home");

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
  check("8 staff session persists across reload, still no ₹",
    !(await onLoginScreen()) && !t.includes("₹"));

  /* ---------- 9. Staff direct API attacks must 403 ---------- */
  const staffBootstrap = await apiFetch(page, "/api/bootstrap");
  check("9a staff /api/bootstrap is 200 (own restricted state)",
    staffBootstrap.status === 200, `got ${staffBootstrap.status}`);
  const biz = staffBootstrap.body?.businesses?.[0];
  const item = staffBootstrap.body?.items?.[0];
  const ownEntry = staffBootstrap.body?.entries?.[0];
  check("9b staff bootstrap has exactly one business, items carry no prices",
    staffBootstrap.body?.businesses?.length === 1 &&
      !!item &&
      !("purchasePrice" in item) &&
      !("salePrice" in item) &&
      !("availableStock" in item),
    `businesses=${staffBootstrap.body?.businesses?.length}`);

  const createItem = await apiFetch(page, "/api/items", {
    method: "POST",
    body: {
      businessId: biz?.id,
      categoryId: staffBootstrap.body?.categories?.[0]?.id ?? null,
      name: "Attack Item Should Not Exist",
      barcode: "",
      unit: "pcs",
      purchasePrice: 1,
      salePrice: 2,
      openingStock: 0,
    },
  });
  check("9c staff POST /api/items is 403",
    createItem.status === 403, `got ${createItem.status}`);

  const purchaseEntry = await apiFetch(page, "/api/entries", {
    method: "POST",
    body: {
      businessId: biz?.id,
      type: "purchase",
      partyId: null,
      lines: [{ itemId: item?.id, qty: 1, rate: 1 }],
    },
  });
  check("9d staff POST purchase entry is 403",
    purchaseEntry.status === 403, `got ${purchaseEntry.status}`);

  const patchEntry = await apiFetch(
    page,
    `/api/entries/${ownEntry?.id ?? "nonexistent-entry"}`,
    { method: "PATCH", body: { note: "staff attack edit" } }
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
  await screenshot(page, "login-staff-settings");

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
