// StockTrack Phase 4 tester: Staff & Settings (/settings) + staff API guards.
// Role name is "Stock Operator"; quantity-only UI/payloads (no money).
// DB-backed app, real login, phone viewport 390x844 via shared harness.
// Run per README "Tests": seed stocktrack_test_staff_settings, start server
// against it, then: STOCKTRACK_URL=http://localhost:3606 node tests/test-staff-settings.mjs
// Screenshots: screenshots/phase4/settings-*.png
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  launch, newPhonePage, loginAs, logout, apiFetch, go,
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
page.on("pageerror", (err) => pageErrors.push(err.message));

// Condition settle instead of fixed sleeps (harness waitForDomStable).
const wait = () => waitForDomStable(page);
const bodyText = async () =>
  (await page.locator("body").innerText()).replace(/ /g, " ");
const has = async (s) => (await bodyText()).includes(s);
async function waitText(s, timeout = 10000) {
  await page.waitForFunction(
    (needle) => document.body.innerText.includes(needle),
    s,
    { timeout }
  );
}
async function buttonTexts() {
  return page.evaluate(() =>
    [...document.querySelectorAll("button")].map((b) =>
      (b.innerText || "").replace(/\s+/g, " ").trim()
    )
  );
}
// Order of group headings (h3) and staff rows (identified by phone) in DOM.
async function staffLayout() {
  return page.evaluate(() => {
    const out = [];
    document.querySelectorAll("h3, button").forEach((el) => {
      const t = (el.innerText || "").replace(/\s+/g, " ").trim();
      if (el.tagName === "H3") out.push("H3:" + t);
      else if (/9000000\d{3}/.test(t)) out.push("ROW:" + t);
      else if (t === "Add Role") out.push("ADDROLE");
    });
    return out;
  });
}
const idxOf = (layout, pred) => layout.findIndex(pred);
const rowOf = (layout, phone) =>
  layout.find((x) => x.startsWith("ROW:") && x.includes(phone)) || "";
async function clickAddRoleFor(phone) {
  const ok = await page.evaluate((ph) => {
    const rows = [...document.querySelectorAll("button")].filter((b) =>
      (b.innerText || "").includes(ph)
    );
    for (const r of rows) {
      const btn = [...r.parentElement.querySelectorAll("button")].find(
        (b) => (b.innerText || "").trim() === "Add Role"
      );
      if (btn) {
        btn.scrollIntoView({ block: "center" });
        btn.click();
        return true;
      }
    }
    return false;
  }, phone);
  await wait(600);
  return ok;
}
async function openManage(name) {
  const btn = page.getByRole("button", { name: `Manage ${name}`, exact: true });
  await btn.scrollIntoViewIfNeeded();
  await btn.click();
  await wait(600);
}
async function addStaff(name, phone) {
  const addBtn = page.getByRole("button", { name: "Add Staff", exact: true }).first();
  await addBtn.scrollIntoViewIfNeeded();
  await addBtn.click();
  await wait(500);
  await page.getByPlaceholder("e.g. prashant").fill(name);
  await page.getByPlaceholder("e.g. 98765 43210").fill(phone);
  await page.getByRole("button", { name: "Add Staff", exact: true }).last().click();
  await waitText(`${name} added with no role`);
}
// Save + wait for the notice banner: mutation refetches bootstrap from
// Neon, which can take well over a second — fixed sleeps race it.
async function saveSheet(notice) {
  await page.getByRole("button", { name: "Save", exact: true }).click();
  if (notice) {
    // Sheet closes only after mutation + refetch resolve; notice text alone
    // can be stale from an earlier save of the same person.
    await page.waitForFunction(
      () =>
        ![...document.querySelectorAll("button")].some(
          (b) => (b.innerText || "").trim() === "Save"
        ),
      null,
      { timeout: 20000 }
    );
    await waitText(notice, 20000);
  } else {
    // Deliberate fixed wait: no notice to poll for; give the mutation
    // round trip a window to land before the caller snapshots.
    await page.waitForTimeout(800);
  }
}
async function step(name, fn) {
  console.log(`\n=== ${name} ===`);
  try {
    await fn();
  } catch (err) {
    check(`${name} (completed without exception)`, false, err.message.split("\n")[0]);
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 40);
    await screenshot(page, `settings-error-${slug}`).catch(() => {});
  }
}

try {
  /* ------------------------------------------------ 1. Owner view */
  await step("1. Owner /settings grouped by role", async () => {
    await loginAs(page, "owner");
    await go(page, "/settings");
    await waitText("Staff Setting");
    const t = await bodyText();
    const btns = await buttonTexts();

    check("1a no View-as UI", !t.includes("View as"));
    check("1a no reset UI", !t.includes("Reset demo data") && !btns.some((b) => /reset/i.test(b)));
    check("1b Staff Setting card + subtitle", t.includes("Staff Setting") &&
      t.includes("Assign each staff member to one warehouse"));
    check("1b GD/Glow warehouse tabs", btns.includes("GD") && btns.includes("Glow"));
    check("1b Viewing GD initially", t.includes("Viewing GD"));

    const layout = await staffLayout();
    console.log("  layout:", JSON.stringify(layout));
    const iOwnerH = idxOf(layout, (x) => x.startsWith("H3:Owner"));
    const iOwnerRow = idxOf(layout, (x) => x.startsWith("ROW:") && x.includes("9000000010"));
    const iOpH = idxOf(layout, (x) => x.startsWith("H3:Stock Operator"));
    const iPrashant = idxOf(layout, (x) => x.startsWith("ROW:") && x.includes("9000000011"));
    const iNoRoleH = idxOf(layout, (x) => x.startsWith("H3:No Role Assigned"));
    const iUttara = idxOf(layout, (x) => x.startsWith("ROW:") && x.includes("9000000012"));
    check("1c groups in order Owner / Stock Operator / No Role",
      iOwnerH > -1 && iOwnerH < iOpH && iOpH < iNoRoleH,
      `idx ${iOwnerH}/${iOpH}/${iNoRoleH}`);
    check("1c group counts shown (1 each)",
      /^H3:Owner\s*1$/.test(layout[iOwnerH]) &&
      /^H3:Stock Operator\s*1$/.test(layout[iOpH]) &&
      /^H3:No Role Assigned\s*1$/.test(layout[iNoRoleH]),
      [layout[iOwnerH], layout[iOpH], layout[iNoRoleH]].join(" | "));
    check("1c Owner row under Owner group", iOwnerRow > iOwnerH && iOwnerRow < iOpH);
    check("1c prashant under Stock Operator with GD chip",
      iPrashant > iOpH && iPrashant < iNoRoleH &&
      (layout[iPrashant] || "").includes("GD warehouse"), layout[iPrashant] || "missing");
    check("1c uttara under No Role Assigned", iUttara > iNoRoleH, layout[iUttara] || "missing");
    const addRoleCount = await page.getByRole("button", { name: "Add Role", exact: true }).count();
    check("1c exactly one Add Role button (uttara)", addRoleCount === 1, `count=${addRoleCount}`);
    check("1d Add Staff button", btns.includes("Add Staff"));

    check("1e permissions explainer lists", t.includes("What staff can do") &&
      t.includes("Staff can") && t.includes("Staff cannot") &&
      t.includes("Do Stock In and Stock Out in their assigned warehouse only") &&
      t.includes("See the entries they added") &&
      t.includes("View inventory, stock quantities or reports") &&
      t.includes("Delete items") &&
      t.includes("Edit or delete previous entries") &&
      t.includes("Change items, categories or parties"));
    check("1f businesses card GD+Glow with staff assigned counts",
      t.includes("Businesses") && t.includes("staff assigned") && t.includes("Current"));
    check("1g account card + Log out", t.includes("Account") &&
      t.includes("Logged in as") && btns.includes("Log out"));
    check("1g2 owner settings quantity-only (no money terms, Stock Operator named)",
      noMoney(t) && t.includes("Stock Operator"));

    const boot = await apiFetch(page, "/api/bootstrap");
    check("1h owner bootstrap: 3 staff, user owner, no permissions key, no money fields",
      boot.status === 200 && boot.body.staff.length === 3 &&
      boot.body.user?.role === "owner" && !("permissions" in boot.body) &&
      moneyKeys(boot.body).length === 0 &&
      Object.keys(boot.body.counters ?? {}).every((k) => /:(store_in|store_out)$/.test(k)),
      `status=${boot.status} staff=${boot.body?.staff?.length} money=${moneyKeys(boot.body).join(",")}`);

    await page.evaluate(() => window.scrollTo(0, 0));
    await wait(300);
    await screenshot(page, "settings-owner");
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await wait(300);
    await screenshot(page, "settings-owner-account");
  });

  /* ------------------------------------------------ 2. GD/Glow staff views */
  await step("2. GD/Glow switching in staff settings", async () => {
    await go(page, "/settings");
    await waitText("Viewing GD");
    await page.getByRole("button", { name: "Glow", exact: true }).first().click();
    await waitText("Viewing Glow");
    check("2a Glow tab switches viewing business", await has("Viewing Glow"));
    let layout = await staffLayout();
    check("2b all staff still listed while viewing Glow (chips unchanged)",
      rowOf(layout, "9000000011").includes("GD warehouse") &&
      !!rowOf(layout, "9000000010") && !!rowOf(layout, "9000000012"));
    await screenshot(page, "settings-owner-glow");
    await page.getByRole("button", { name: "GD", exact: true }).first().click();
    await waitText("Viewing GD");
    check("2c GD tab switches back", await has("Viewing GD"));
  });

  /* ------------------------------------------------ 3. Add staff */
  await step("3. Add staff rohit", async () => {
    await addStaff("rohit", "9000000099");
    const t = await bodyText();
    check("3a rohit appears with phone + added notice",
      t.includes("rohit") && t.includes("9000000099") &&
      t.includes("rohit added with no role"));
    const layout = await staffLayout();
    const iNoRoleH = idxOf(layout, (x) => x.startsWith("H3:No Role Assigned"));
    const iRohit = idxOf(layout, (x) => x.startsWith("ROW:") && x.includes("9000000099"));
    check("3b rohit under No Role Assigned (count 2)",
      iRohit > iNoRoleH && /^H3:No Role Assigned\s*2$/.test(layout[iNoRoleH]),
      layout[iRohit] || "missing");
    const addRoleCount = await page.getByRole("button", { name: "Add Role", exact: true }).count();
    check("3c two Add Role buttons now", addRoleCount === 2, `count=${addRoleCount}`);
    await screenshot(page, "settings-add-staff");
  });

  /* ------------------------------------------------ 4. Assign role + warehouse */
  await step("4. Assign role + warehouse (rohit Glow, uttara GD)", async () => {
    check("4a Add Role clickable for rohit", await clickAddRoleFor("9000000099"));
    check("4a Manage rohit sheet open", await has("Manage rohit"));
    const selects = page.locator("select");
    check("4a role+warehouse selects present", (await selects.count()) === 2);
    check("4a Stock Operator pre-selected from Add Role",
      (await selects.nth(0).inputValue()) === "operator" &&
      (await bodyText()).includes("Stock Operator") && noMoney(await bodyText()));
    await selects.nth(1).selectOption("biz-glow");
    await saveSheet("rohit saved");
    check("4b rohit saved notice", await has("rohit saved"));
    let layout = await staffLayout();
    const iOpH = idxOf(layout, (x) => x.startsWith("H3:Stock Operator"));
    const iNoRoleH = idxOf(layout, (x) => x.startsWith("H3:No Role Assigned"));
    const iRohit = idxOf(layout, (x) => x.startsWith("ROW:") && x.includes("9000000099"));
    check("4b rohit moved to Stock Operator with Glow chip",
      iRohit > iOpH && iRohit < iNoRoleH &&
      (layout[iRohit] || "").includes("Glow warehouse"), layout[iRohit] || "missing");

    // uttara -> operator WITHOUT warehouse must be blocked, then GD succeeds.
    check("4c Add Role clickable for uttara", await clickAddRoleFor("9000000012"));
    check("4c Manage uttara sheet open", await has("Manage uttara"));
    const s2 = page.locator("select");
    await s2.nth(0).selectOption("operator");
    await s2.nth(1).selectOption("");
    await saveSheet();
    const tErr = await bodyText();
    check("4d Stock Operator without warehouse blocked with error, sheet stays open",
      tErr.includes("Choose a warehouse") && tErr.includes("Manage uttara"));
    await screenshot(page, "settings-warehouse-required");
    await page.locator("select").nth(1).selectOption("biz-gd");
    await saveSheet("uttara saved");
    check("4e uttara saved notice", await has("uttara saved"));
    layout = await staffLayout();
    const iUttara = idxOf(layout, (x) => x.startsWith("ROW:") && x.includes("9000000012"));
    const iNoRole2 = idxOf(layout, (x) => x.startsWith("H3:No Role Assigned"));
    check("4e uttara Stock Operator GD, No Role group empty",
      iUttara > -1 && iUttara < iNoRole2 &&
      (layout[iUttara] || "").includes("GD warehouse") &&
      /^H3:No Role Assigned\s*0$/.test(layout[iNoRole2]) &&
      (await has("Everyone has a role.")),
      layout[iUttara] || "missing");
    await page.evaluate(() => window.scrollTo(0, 0));
    await wait(300);
    await screenshot(page, "settings-roles-assigned");
  });

  /* ------------------------------------------------ 5. Persistence */
  await step("5. Assignments persist after reload (DB-backed)", async () => {
    await page.reload({ waitUntil: "domcontentloaded" });
    await waitText("Staff Setting");
    const layout = await staffLayout();
    check("5a rohit Glow survives reload", rowOf(layout, "9000000099").includes("Glow warehouse"),
      rowOf(layout, "9000000099"));
    check("5b uttara GD survives reload", rowOf(layout, "9000000012").includes("GD warehouse"),
      rowOf(layout, "9000000012"));
  });

  /* ------------------------------------------------ 6. Remove role, delete staff */
  await step("6. Remove role then delete staff (rohit)", async () => {
    await openManage("rohit");
    check("6a Manage rohit sheet, Stock Operator+Glow preselected",
      (await has("Manage rohit")) &&
      (await page.locator("select").nth(0).inputValue()) === "operator" &&
      (await page.locator("select").nth(1).inputValue()) === "biz-glow");
    await page.locator("select").nth(0).selectOption("");
    check("6b no-role warning in sheet", await has("cannot make any"));
    await saveSheet("rohit saved");
    check("6c rohit saved notice after role removal", await has("rohit saved"));
    let layout = await staffLayout();
    const iNoRoleH = idxOf(layout, (x) => x.startsWith("H3:No Role Assigned"));
    const iRohit = idxOf(layout, (x) => x.startsWith("ROW:") && x.includes("9000000099"));
    check("6c rohit back under No Role, chip gone, Add Role back",
      iRohit > iNoRoleH && !(layout[iRohit] || "").includes("warehouse") &&
      (await page.getByRole("button", { name: "Add Role", exact: true }).count()) === 1,
      layout[iRohit] || "missing");

    // Delete: row click opens Manage (no-role rows have Add Role, not ⋮).
    await page.evaluate(() => {
      const row = [...document.querySelectorAll("button")].find((b) =>
        (b.innerText || "").includes("9000000099"));
      row.scrollIntoView({ block: "center" });
      row.click();
    });
    await wait(600);
    check("6d Manage rohit sheet for delete", await has("Manage rohit"));
    await page.getByRole("button", { name: "Remove staff", exact: true }).click();
    await waitText("Remove rohit?");
    check("6d remove confirmation shown", await has("Remove rohit?"));
    await screenshot(page, "settings-remove-staff-confirm");
    await page.getByRole("button", { name: "Remove staff", exact: true }).click();
    await waitText("rohit removed", 20000);
    const t = await bodyText();
    check("6e rohit gone after delete + removed notice",
      !t.includes("9000000099") && t.includes("rohit removed"));
    const boot = await apiFetch(page, "/api/bootstrap");
    check("6f bootstrap confirms rohit deleted, 3 staff remain",
      boot.status === 200 && boot.body.staff.length === 3 &&
      !boot.body.staff.some((s) => s.phone === "9000000099"));
  });

  /* ------------------------------------------------ 7. Owner row protections */
  await step("7. Owner row cannot be deleted / role guards (UI + API)", async () => {
    await openManage("Owner");
    const t = await bodyText();
    const btns = await buttonTexts();
    check("7a owner sheet: Role Owner, no remove, no selects",
      t.includes("Role: Owner") && !btns.includes("Remove staff") &&
      (await page.locator("select").count()) === 0, btns.join("|"));
    await screenshot(page, "settings-owner-manage");
    await page.locator('button[aria-label="Close"]').last().click();
    await wait(500);
    check("7a owner still present after closing sheet", await has("9000000010"));

    const del = await apiFetch(page, "/api/staff/staff-owner", { method: "DELETE" });
    check("7b DELETE owner row blocked (409)", del.status === 409,
      `status=${del.status} ${JSON.stringify(del.body)}`);
    const promote = await apiFetch(page, "/api/staff/staff-uttara", {
      method: "PATCH", body: { role: "owner" },
    });
    check("7c set non-owner role='owner' rejected (400)", promote.status === 400,
      `status=${promote.status} ${JSON.stringify(promote.body)}`);
    const demote = await apiFetch(page, "/api/staff/staff-owner", {
      method: "PATCH", body: { role: null },
    });
    check("7d owner role cannot be changed (409)", demote.status === 409,
      `status=${demote.status} ${JSON.stringify(demote.body)}`);
    const boot = await apiFetch(page, "/api/bootstrap");
    const uttara = boot.body.staff.find((s) => s.id === "staff-uttara");
    const owner = boot.body.staff.find((s) => s.id === "staff-owner");
    check("7e guards left data unchanged (uttara operator GD, owner owner)",
      uttara?.role === "operator" && uttara?.businessId === "biz-gd" &&
      owner?.role === "owner");
  });

  /* ------------------------------------------------ 8. Staff settings restricted */
  await step("8. Staff (prashant) settings restricted", async () => {
    await logout(page);
    check("8a owner logout returns to login screen",
      (await page.locator('input[autocomplete="username"]').count()) > 0);
    await loginAs(page, "staff");
    await go(page, "/settings");
    await waitText("Assigned warehouse");
    const t = await bodyText();
    const btns = await buttonTexts();
    check("8b staff profile: prashant, Stock Operator, GD warehouse (phone omitted for staff)",
      t.includes("prashant") && t.includes("No phone number") &&
      t.includes("Stock Operator") && t.includes("Assigned warehouse") &&
      /\bGD\b/.test(t));
    check("8c what-you-can-do lists",
      t.includes("What you can do") && t.includes("You can") && t.includes("You cannot") &&
      t.includes("Do Stock In and Stock Out in the GD warehouse only") &&
      t.includes("See the entries you added") &&
      t.includes("View inventory, stock quantities or reports") &&
      t.includes("Delete items") &&
      t.includes("Edit or delete previous entries") &&
      t.includes("Change items, categories or parties"));
    check("8d no staff management for staff",
      !t.includes("Staff Setting") && !btns.includes("Add Staff") &&
      !btns.includes("Add Role") &&
      (await page.locator('button[aria-label^="Manage "]').count()) === 0);
    check("8e no View-as / reset / businesses card for staff",
      !t.includes("View as") && !t.includes("Reset demo data") &&
      !t.includes("Businesses") && !btns.some((b) => /reset/i.test(b)));
    check("8f account card + Log out only",
      t.includes("Account") && t.includes("Logged in as") && btns.includes("Log out"));
    check("8g no money terms on staff settings", noMoney(t));
    const boot = await apiFetch(page, "/api/bootstrap");
    check("8h staff bootstrap: only self (Stock Operator, GD), no permissions/money",
      boot.status === 200 && boot.body.staff.length === 1 &&
      boot.body.staff[0].id === "staff-prashant" &&
      boot.body.staff[0].role === "operator" &&
      boot.body.staff[0].businessId === "biz-gd" &&
      boot.body.user?.role === "staff" && !("permissions" in boot.body) &&
      moneyKeys(boot.body).length === 0 &&
      Object.keys(boot.body.counters ?? {}).every((k) => /^biz-gd:(store_in|store_out)$/.test(k)),
      `status=${boot.status} staff=${boot.body?.staff?.length}`);
    await page.evaluate(() => window.scrollTo(0, 0));
    await wait(300);
    await screenshot(page, "settings-staff");
  });

  /* ------------------------------------------------ 9. Staff API attacks */
  await step("9. Staff apiFetch staff mutations -> 403", async () => {
    const post = await apiFetch(page, "/api/staff", {
      method: "POST", body: { name: "hacker", phone: "9000000000" },
    });
    check("9a staff POST /api/staff 403", post.status === 403, `status=${post.status}`);
    const patch = await apiFetch(page, "/api/staff/staff-uttara", {
      method: "PATCH", body: { role: null, businessId: null },
    });
    check("9b staff PATCH /api/staff/[id] 403", patch.status === 403, `status=${patch.status}`);
    const del = await apiFetch(page, "/api/staff/staff-uttara", { method: "DELETE" });
    check("9c staff DELETE /api/staff/[id] 403", del.status === 403, `status=${del.status}`);
    const promoteSelf = await apiFetch(page, "/api/staff/staff-prashant", {
      method: "PATCH", body: { role: "owner" },
    });
    check("9d staff self-promote PATCH 403", promoteSelf.status === 403,
      `status=${promoteSelf.status}`);
  });

  /* ------------------------------------------------ 10. No-role staff: no entry access */
  await step("10. No-role staff has no entry access", async () => {
    await logout(page);
    await loginAs(page, "owner");
    await go(page, "/settings");
    await waitText("Staff Setting");
    const boot = await apiFetch(page, "/api/bootstrap");
    check("10a staff attacks changed nothing (uttara still operator GD, no hacker)",
      boot.body.staff.length === 3 &&
      boot.body.staff.find((s) => s.id === "staff-uttara")?.role === "operator" &&
      !boot.body.staff.some((s) => s.name === "hacker"));

    // Owner removes prashant's role.
    await openManage("prashant");
    await page.locator("select").nth(0).selectOption("");
    await saveSheet("prashant saved");
    check("10b prashant role removed by owner", await has("prashant saved"));
    await logout(page);

    await loginAs(page, "staff");
    await go(page, "/settings");
    await waitText("No warehouse assigned yet");
    const t = await bodyText();
    const btns = await buttonTexts();
    check("10c no-role profile: No role assigned + Not assigned + banner",
      t.includes("prashant") && t.includes("No role assigned") &&
      t.includes("Not assigned") && t.includes("No warehouse assigned yet"));
    check("10d no-role settings still account + logout only, no management",
      t.includes("Account") && btns.includes("Log out") &&
      !t.includes("Staff Setting") && !btns.includes("Add Staff") &&
      !t.includes("View as") && !t.includes("Reset demo data"));
    const sboot = await apiFetch(page, "/api/bootstrap");
    check("10e no-role bootstrap: self role null, no warehouse, no permissions/money",
      sboot.status === 200 &&
      sboot.body.staff.length === 1 &&
      sboot.body.staff[0].role === null &&
      sboot.body.staff[0].businessId === null &&
      !("permissions" in sboot.body) && moneyKeys(sboot.body).length === 0 &&
      Object.keys(sboot.body.counters ?? {}).length === 0,
      `status=${sboot.status} counters=${JSON.stringify(Object.keys(sboot.body?.counters ?? {}))}`);
    const entry = await apiFetch(page, "/api/entries", {
      method: "POST",
      body: {
        businessId: "biz-gd", type: "store_in", partyId: null,
        lines: [{ itemId: "item-dnsh-teddy", qty: 1 }],
      },
    });
    check("10f no-role staff store_in POST 403", entry.status === 403,
      `status=${entry.status} ${JSON.stringify(entry.body)}`);
    const entryOut = await apiFetch(page, "/api/entries", {
      method: "POST",
      body: {
        businessId: "biz-gd", type: "store_out", partyId: null,
        lines: [{ itemId: "item-dnsh-teddy", qty: 1 }],
      },
    });
    check("10g no-role staff store_out POST 403", entryOut.status === 403,
      `status=${entryOut.status}`);
    await page.evaluate(() => window.scrollTo(0, 0));
    await wait(300);
    await screenshot(page, "settings-staff-no-role");
  });

  /* ------------------------------------------------ 11. Restore + final state */
  await step("11. Restore prashant Stock Operator GD, final logout", async () => {
    await logout(page);
    await loginAs(page, "owner");
    await go(page, "/settings");
    await waitText("Staff Setting");
    check("11a Add Role clickable for prashant", await clickAddRoleFor("9000000011"));
    await page.locator("select").nth(1).selectOption("biz-gd");
    await saveSheet("prashant saved");
    check("11b prashant restored notice", await has("prashant saved"));
    const layout = await staffLayout();
    check("11c final groups: prashant+uttara Stock Operators GD, No Role empty",
      rowOf(layout, "9000000011").includes("GD warehouse") &&
      rowOf(layout, "9000000012").includes("GD warehouse") &&
      layout.some((x) => /^H3:No Role Assigned\s*0$/.test(x)));
    await page.evaluate(() => window.scrollTo(0, 0));
    await wait(300);
    await screenshot(page, "settings-owner-final");
    await logout(page);
    check("11d final logout to login screen",
      (await page.locator('input[autocomplete="username"]').count()) > 0);
  });

  await step("12. No pageerrors", async () => {
    check("12a zero pageerrors", pageErrors.length === 0,
      pageErrors.join(" | ") || "none");
  });
} finally {
  await browser.close();
}
summary();
