// Shared Playwright harness for StockTrack Phase 2 browser tests.
//
// The app is Neon-DB-backed with real API login (docs/API_CONTRACT.md).
// There is no localStorage seed and no "View as" switcher anymore: data
// reset happens out-of-band via `node scripts/test-db.mjs <feature>`
// (creates + reseeds stocktrack_test_<feature>), and the server under test
// must be started with DATABASE_URL pointing at that database. See the
// "Tests" section of README.md for the full end-to-end recipe.
//
// Usage:
//   import {
//     launch, newPhonePage, loginAs, logout, apiFetch,
//     check, summary, screenshot, go, BASE,
//   } from "./harness.mjs";
//
//   const browser = await launch();
//   const { page } = await newPhonePage(browser);
//   try {
//     await loginAs(page, "owner");            // or "staff"
//     const res = await apiFetch(page, "/api/bootstrap");
//     check("bootstrap 200", res.status === 200, `got ${res.status}`);
//     await screenshot(page, "owner-home");    // screenshots/phase2/owner-home.png
//     await logout(page);
//   } finally {
//     await browser.close();
//   }
//   summary();  // prints PASS/FAIL totals, sets process.exitCode
//
// Env:
//   STOCKTRACK_URL       base URL of the server under test
//                        (default http://localhost:3600)
//   TEST_OWNER_ID / TEST_OWNER_PASSWORD   owner login for loginAs(page,"owner")
//   TEST_STAFF_ID / TEST_STAFF_PASSWORD   staff login for loginAs(page,"staff")
// Credential values are read from env only and are never printed.
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const BASE = (process.env.STOCKTRACK_URL || "http://localhost:3600").replace(/\/+$/, "");
export const CHROME =
  process.env.STOCKTRACK_CHROME ||
  "/home/hatch/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome";
// Default action timeout. Kept at 15s: on this shared VM (parallel
// agents, load average 35-66 measured) even body innerText/screenshot
// timed out at 10s, and cascade failures cost more than failure burn.
// On a quiet box, STOCKTRACK_TIMEOUT_MS=8000 cuts stale-locator burn.
export const DEFAULT_TIMEOUT_MS = Number(process.env.STOCKTRACK_TIMEOUT_MS || 15000);
export const SCREENSHOT_DIR = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "screenshots",
  "phase2"
);

const LOGIN_INPUT = 'input[autocomplete="username"]';
const PASSWORD_INPUT = 'input[autocomplete="current-password"]';

export async function launch() {
  // playwright-core public API via createRequire to avoid deep imports
  const { createRequire } = await import("node:module");
  const require = createRequire(import.meta.url);
  const pw = require("/home/hatch/workspace/career-ops/node_modules/playwright-core");
  return pw.chromium.launch({
    executablePath: CHROME,
    args: [
      "--no-sandbox",
      "--disable-dev-shm-usage",
      "--disable-gpu",
      "--no-first-run",
      "--disable-extensions",
      "--mute-audio",
    ],
  });
}

/** Fresh phone-sized page (390x844) in its own context (own cookies). */
export async function newPhonePage(browser) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    // DSF 1 (was 2): layout/CSS pixels identical, screenshots encode 4x
    // fewer pixels. Set STOCKTRACK_DSF=2 for retina proof shots.
    deviceScaleFactor: Number(process.env.STOCKTRACK_DSF || 1),
    isMobile: true,
    hasTouch: true,
    userAgent:
      "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36",
  });
  const page = await context.newPage();
  page.setDefaultTimeout(DEFAULT_TIMEOUT_MS);
  page.on("pageerror", (err) => console.log("  [pageerror]", err.message));
  page.on("console", (msg) => {
    if (msg.type() === "error") console.log("  [console.error]", msg.text());
  });
  return { context, page };
}

/** Navigate to a path on BASE (or a full URL) and let the app settle. */
export async function go(page, path = "/") {
  const url = /^https?:\/\//.test(path) ? path : BASE + (path.startsWith("/") ? path : "/" + path);
  await page.goto(url, { waitUntil: "domcontentloaded" });
  await waitForAuthUi(page);
  return page;
}

/**
 * Wait until the auth gate has resolved: either the login screen is showing
 * or the logged-in shell (bottom nav) is. Avoids asserting on "Loading…".
 */
async function waitForAuthUi(page) {
  await page.waitForFunction(
    () =>
      document.querySelector('input[autocomplete="username"]') ||
      document.querySelector('nav a[href="/settings"]'),
    null,
    { timeout: DEFAULT_TIMEOUT_MS }
  );
}

async function onLoginScreen(page) {
  return (await page.locator(LOGIN_INPUT).count()) > 0;
}

function credentialsFor(role) {
  if (role !== "owner" && role !== "staff") {
    throw new Error(`loginAs: role must be "owner" or "staff", got ${JSON.stringify(role)}`);
  }
  const idVar = role === "owner" ? "TEST_OWNER_ID" : "TEST_STAFF_ID";
  const passwordVar = role === "owner" ? "TEST_OWNER_PASSWORD" : "TEST_STAFF_PASSWORD";
  const id = process.env[idVar];
  const password = process.env[passwordVar];
  const missing = [!id && idVar, !password && passwordVar].filter(Boolean);
  if (missing.length) {
    throw new Error(
      `loginAs(page, "${role}"): ${missing.join(" and ")} not set. ` +
        `Export the test login env vars before running the suite ` +
        `(same values used as SEED_* when seeding the test DB; see README "Tests").`
    );
  }
  return { id, password };
}

/**
 * Log in through the real login UI as "owner" or "staff", using the
 * TEST_* env vars. If already logged in as that role, this is a no-op;
 * if logged in as the other role, it logs out first. Throws (without
 * printing credential values) if the env vars are unset or login fails.
 * Resolves once the logged-in shell is showing and /api/auth/me confirms
 * the expected role.
 */
export async function loginAs(page, role) {
  const { id, password } = credentialsFor(role);
  // Skip the navigation if the login screen is already up (common after
  // logout() or a previous loginAs in the same suite).
  if (!(page.url().startsWith(BASE) && (await onLoginScreen(page)))) {
    await go(page, "/");
  }

  if (!(await onLoginScreen(page))) {
    const me = await apiFetch(page, "/api/auth/me");
    if (me.status === 200 && me.body?.user?.role === role) return page;
    await logout(page); // wrong role (or stale session): start clean
  }

  await page.locator(LOGIN_INPUT).fill(id);
  await page.locator(PASSWORD_INPUT).fill(password);
  // Phase 4 login returns { ok, user, bootstrap } in one round trip.
  // Capture that response to verify the role instead of paying a second
  // /api/auth/me round trip (~0.3-0.6s from the VM) after every login.
  const loginResponse = page
    .waitForResponse(
      (res) => res.url().includes("/api/auth/login") && res.request().method() === "POST",
      { timeout: DEFAULT_TIMEOUT_MS }
    )
    .catch(() => null);
  await page.getByRole("button", { name: "Log in", exact: true }).click();

  // Success: login screen unmounts. Failure: error banner, screen stays.
  const outcome = await page
    .waitForFunction(
      () => {
        if (!document.querySelector('input[autocomplete="username"]')) return "in";
        const text = document.body.innerText;
        if (/incorrect id or password|too many|wait/i.test(text)) return "rejected";
        return null;
      },
      null,
      { timeout: 15000 }
    )
    .then((handle) => handle.jsonValue())
    .catch(() => "timeout");

  if (outcome !== "in") {
    throw new Error(
      `loginAs(page, "${role}") failed (${outcome}): the login screen did not clear. ` +
        `Check that the server is running against the seeded test database and that ` +
        `the TEST_* env vars match the SEED_* values used to seed it.`
    );
  }
  await waitForAuthUi(page);

  const res = await loginResponse;
  let loginRole = null;
  if (res) {
    try {
      loginRole = (await res.json())?.user?.role ?? null;
    } catch {
      loginRole = null;
    }
  }
  if (loginRole !== role) {
    // Fallback (older server shape / missed interception): confirm via /me.
    const me = await apiFetch(page, "/api/auth/me");
    if (me.status !== 200 || me.body?.user?.role !== role) {
      throw new Error(
        `loginAs(page, "${role}"): UI logged in but role check returned ` +
          `login=${JSON.stringify(loginRole)} /me=${me.status} ` +
          `role=${JSON.stringify(me.body?.user?.role ?? null)}.`
      );
    }
  }
  return page;
}

/**
 * Log out via Settings -> Account -> Log out. No-op if already logged out.
 * Resolves once the login screen is showing again.
 */
export async function logout(page) {
  if (!page.url().startsWith(BASE + "/settings")) await go(page, "/settings");
  if (await onLoginScreen(page)) return page;
  await page.getByRole("button", { name: "Log out", exact: true }).click();
  await page.waitForSelector(LOGIN_INPUT, { timeout: DEFAULT_TIMEOUT_MS });
  return page;
}

/**
 * Fetch an API path from inside the page, so the request carries the
 * page context's session cookie exactly as the app's own requests do.
 * This is the permission-attack tool: log in as staff, then try owner-only
 * mutations and assert 403.
 *
 *   const res = await apiFetch(page, "/api/items", {
 *     method: "POST",
 *     body: { businessId: "biz-gd", name: "x", ... },
 *   });
 *   // res = { status, ok, body, headers }
 *
 * `body` may be an object (sent as JSON) or a string (sent as-is).
 * Response `body` is parsed JSON when possible, otherwise raw text.
 * If the page is not on BASE yet, it navigates to BASE + "/" first.
 */
export async function apiFetch(page, path, options = {}) {
  const url = /^https?:\/\//.test(path) ? path : BASE + (path.startsWith("/") ? path : "/" + path);
  if (!page.url().startsWith(BASE)) {
    await page.goto(BASE + "/", { waitUntil: "domcontentloaded" });
  }
  const { method = "GET", body, headers = {} } = options;
  return page.evaluate(
    async ({ url, method, body, headers }) => {
      const init = { method, headers: { ...headers }, credentials: "same-origin" };
      if (body !== undefined) {
        if (typeof body === "string") {
          init.body = body;
        } else {
          init.body = JSON.stringify(body);
          if (!Object.keys(init.headers).some((h) => h.toLowerCase() === "content-type")) {
            init.headers["content-type"] = "application/json";
          }
        }
      }
      const res = await fetch(url, init);
      const text = await res.text();
      let parsed;
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = text;
      }
      const responseHeaders = {};
      res.headers.forEach((value, key) => {
        responseHeaders[key] = value;
      });
      return { status: res.status, ok: res.ok, body: parsed, headers: responseHeaders };
    },
    { url, method, body, headers }
  );
}

// --- Condition waits (use instead of fixed sleeps) ---------------------------
/**
 * Poll until body text contains `needle` (string or RegExp).
 * Returns true if seen within timeout, false otherwise — same shape as
 * the waitText helpers suites used to define locally.
 */
export async function waitForBodyText(page, needle, timeout = DEFAULT_TIMEOUT_MS) {
  try {
    await page.waitForFunction(
      (arg) => {
        const text = document.body.innerText;
        return arg.isRegex ? new RegExp(arg.source, arg.flags).test(text) : text.includes(arg.source);
      },
      needle instanceof RegExp
        ? { isRegex: true, source: needle.source, flags: needle.flags }
        : { isRegex: false, source: String(needle), flags: "" },
      { timeout }
    );
    return true;
  } catch {
    return false;
  }
}

/** Poll until body text no longer contains `needle`. Returns boolean. */
export async function waitForNoBodyText(page, needle, timeout = DEFAULT_TIMEOUT_MS) {
  try {
    await page.waitForFunction(
      (arg) => {
        const text = document.body.innerText;
        return arg.isRegex ? !new RegExp(arg.source, arg.flags).test(text) : !text.includes(arg.source);
      },
      needle instanceof RegExp
        ? { isRegex: true, source: needle.source, flags: needle.flags }
        : { isRegex: false, source: String(needle), flags: "" },
      { timeout }
    );
    return true;
  } catch {
    return false;
  }
}

/**
 * Resolve once body text has been unchanged for `quietMs` (sheet/filter
 * animations, optimistic updates) or `timeout` passes. Replaces fixed
 * 300-500ms "let it settle" sleeps: typically resolves in ~quietMs.
 * Do NOT use to wait for a server round trip whose result you assert on
 * — wait for that text with waitForBodyText instead.
 */
export async function waitForDomStable(page, { quietMs = 80, timeout = 3000 } = {}) {
  await page.evaluate(() => {
    window.__stStableText = undefined;
    window.__stStableSince = Date.now();
  }).catch(() => {});
  await page
    .waitForFunction(
      ({ quietMs }) => {
        const w = window;
        const text = document.body.innerText;
        if (w.__stStableText !== text) {
          w.__stStableText = text;
          w.__stStableSince = Date.now();
          return false;
        }
        return Date.now() - (w.__stStableSince || 0) >= quietMs;
      },
      { quietMs },
      { timeout, polling: 40 }
    )
    .catch(() => {});
}

// --- Assertions -------------------------------------------------------------
let passes = 0;
let fails = 0;

/** Record one assertion. Returns the boolean so suites can branch on it. */
export function check(name, condition, detail = "") {
  const ok = !!condition;
  if (ok) passes++;
  else fails++;
  console.log(`${ok ? "PASS" : "FAIL"}: ${name}${detail ? " — " + detail : ""}`);
  return ok;
}

/**
 * Print the suite totals and set process.exitCode (1 if any check failed
 * or no checks ran, else 0). Call once at the end of every suite.
 * Returns { passes, fails, total }.
 */
export function summary() {
  const total = passes + fails;
  console.log(`\nSUMMARY: ${passes} PASS, ${fails} FAIL (${total} checks)`);
  if (total === 0) console.log("WARNING: no checks ran — treating the suite as failed.");
  process.exitCode = fails > 0 || total === 0 ? 1 : 0;
  return { passes, fails, total };
}

/**
 * Save a phone-viewport screenshot to screenshots/phase2/<name>.png
 * (directory created if needed; ".png" appended if missing).
 * Returns the absolute path.
 */
export async function screenshot(page, name) {
  mkdirSync(SCREENSHOT_DIR, { recursive: true });
  const safe = String(name).replace(/[^\w.-]+/g, "-").replace(/^-+|-+$/g, "") || "shot";
  const file = safe.toLowerCase().endsWith(".png") ? safe : safe + ".png";
  const path = join(SCREENSHOT_DIR, file);
  await page.screenshot({ path, animations: "disabled" });
  console.log(`  screenshot: screenshots/phase2/${file}`);
  return path;
}
