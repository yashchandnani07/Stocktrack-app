// StockTrack Transfer Checker tests — 390px, DB-backed.
//
// Real flow: Stock Out from GD is mostly a transfer (e.g. to Manora).
// Prashant (staff) makes the Out entry; the receiver verifies what
// arrived. Covers: CHECK button + status badge on every Stock Out
// card, checker screen (Sent / Received, tap-to-fill, All received,
// Not received, add extra item by search), MATCHED and MISMATCH
// (short / not received / extra item) results, re-check with history
// (latest wins), draft autosave + resume + clear on submit/logout,
// offline submit blocked with draft kept, staff checking other
// people's Stock Out in their warehouse, staff API leak checks (no
// stock totals, others' Stock In and other-warehouse entries are
// 404), extra item from another warehouse rejected, idempotent
// resubmit, owner full detail + owner check, check never creates a
// Stock In or changes stock, entry-changed-since-check warning, and
// all 5 themes + Extra Large font with no horizontal overflow.
//
// Seed (scripts/seed.mjs): S41 = Owner Stock Out to Amanora
// (figure hero 12 inch x2, Bhatman x4), S42 = Owner Stock Out
// (tmetal car 350 x2), OUT3294/3295/3296 = prashant Stock Out,
// IN18 = prashant Stock In, P6/P7 = Owner Stock In (hidden from
// staff), Glow P3 = Owner Stock In in the other warehouse.
//
// Setup (README "Tests"): node tests/run-all.mjs transfer-checker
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
  waitForBodyText,
  waitForDomStable,
} from "./harness.mjs";

const SHOT_DIR = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "screenshots",
  "transfer-checker"
);
async function shot(page, name) {
  mkdirSync(SHOT_DIR, { recursive: true });
  await page.screenshot({ path: join(SHOT_DIR, name + ".png") });
  console.log(`  screenshot: screenshots/transfer-checker/${name}.png`);
}

const MONEY_RE =
  /₹|\b(price|prices|sale|sales|purchase|purchases|profit|amount|bill|rate|supplier|customer|balance)\b/i;
const STOCK_LEAK_RE =
  /openingStock|availableStock|totalIn|totalOut|lowStockThreshold|opening stock|available stock/i;
function deepKeys(value, re, path = "", found = []) {
  if (Array.isArray(value))
    value.forEach((v, i) => deepKeys(v, re, `${path}[${i}]`, found));
  else if (value && typeof value === "object")
    for (const [k, v] of Object.entries(value)) {
      if (re.test(k)) found.push(`${path}.${k}`);
      deepKeys(v, re, `${path}.${k}`, found);
    }
  return found;
}

const browser = await launch();
const { page: staff } = await newPhonePage(browser);
const { page: owner } = await newPhonePage(browser);
let pageErrors = 0;
for (const p of [staff, owner]) p.on("pageerror", () => pageErrors++);

const body = async (p) =>
  (await p.evaluate(() => document.body.innerText)).replace(/\s+/g, " ");
const settle = (p) => waitForDomStable(p, { quietMs: 200, timeout: 6000 });
const bootstrap = async (p) => (await apiFetch(p, "/api/bootstrap")).body;
const checkBtn = (p, number) =>
  p.getByRole("link", { name: `Check received goods for ${number}` });
const receivedBox = (p, name) =>
  p.getByLabel(`Received quantity for ${name}`, { exact: true });

try {
  /* ---------- A0. Staff home: Check button + tap opens entry ---------- */
  await loginAs(staff, "staff");
  await go(staff, "/");
  await settle(staff);
  let t = await body(staff);
  check(
    "A0a staff home recent entries: Check button on each unchecked Stock Out",
    t.includes("Your recent entries") &&
      (await staff.getByRole("link", { name: /Check received goods for OUT329/ }).count()) === 3,
    `checkLinks=${await staff.getByRole("link", { name: /Check received goods for OUT329/ }).count()}`
  );
  await shot(staff, "staff-home-check");
  await staff.getByRole("link", { name: "Open Stock Out OUT3296" }).click();
  await staff.waitForURL(/\/entry\/entry-out3296$/, { timeout: 15000 });
  check("A0b tapping recent entry opens that entry (not entries list)", true);
  await go(staff, "/");
  await settle(staff);
  await staff.getByRole("link", { name: "Check received goods for OUT3296" }).click();
  await staff.waitForURL(/\/entry\/entry-out3296\/check$/, { timeout: 15000 });
  check("A0c home Check button goes straight to checker", true);

  // Offline banner must not appear while online, even while the
  // snapshot revalidates (bootstrap artificially delayed).
  await staff.route("**/api/bootstrap", async (route) => {
    await new Promise((r) => setTimeout(r, 1500));
    await route.continue().catch(() => {});
  });
  await staff.reload({ waitUntil: "domcontentloaded" });
  await staff.waitForTimeout(600);
  t = await body(staff);
  check(
    "A0d no Offline banner while online during snapshot revalidation",
    !t.includes("Offline —") && !t.includes("Can't reach server"),
    t.slice(0, 200)
  );
  await staff.unroute("**/api/bootstrap");
  await settle(staff);
  t = await body(staff);
  check(
    "A0e still no Offline banner after fresh fetch lands",
    !t.includes("Offline —") && !t.includes("Can't reach server")
  );

  /* ---------- A. Staff list: others' Stock Out + badges ---------- */
  await go(staff, "/entry");
  // First "All" chip is the date range; second is the type tab.
  await staff.getByRole("button", { name: "All", exact: true }).first().click();
  await settle(staff);
  t = await body(staff);
  check(
    "A1 staff list shows others' Stock Out S41/S42 + own entries",
    ["S41", "S42", "OUT3294", "OUT3295", "OUT3296", "IN18"].every((n) =>
      t.includes(n)
    ),
    t.slice(0, 200).replace(/\n/g, " | ")
  );
  check(
    "A2 staff list hides others' Stock In P6/P7",
    !/\bP6\b/.test(t) && !/\bP7\b/.test(t)
  );
  check(
    "A3 every Stock Out card has a Check button (5) + Not checked badge",
    (await staff.getByRole("link", { name: /Check received goods for/ }).count()) ===
      5 && (t.match(/Not checked/g) || []).length >= 5,
    `checkLinks=${await staff.getByRole("link", { name: /Check received goods for/ }).count()}`
  );
  check(
    "A4 staff list: 'Stock out by <name>' shown, no money/stock-total terms",
    t.includes("Stock out by Owner") &&
      t.includes("Stock out by prashant") &&
      !MONEY_RE.test(t) &&
      !STOCK_LEAK_RE.test(t)
  );
  await shot(staff, "badge-list-staff");
  check(
    "A5 Not checked chip shows pending count (5, all dates)",
    (await staff.getByRole("button", { name: "Not checked · 5" }).count()) === 1
  );
  await staff.getByRole("button", { name: "Not checked · 5" }).click();
  await settle(staff);
  t = await body(staff);
  check(
    "A5b Not checked filter: only unchecked Stock Out (IN18 hidden, 9-day-old OUT3294 shown)",
    t.includes("OUT3294") && t.includes("S41") && !t.includes("IN18") &&
      (await staff.getByRole("link", { name: /Check received goods for/ }).count()) === 5,
    t.slice(0, 250)
  );
  await shot(staff, "entries-not-checked");
  await staff.getByRole("button", { name: "Not checked · 5" }).click();
  await settle(staff);

  /* ---------- B. Staff checks owner's S41: matched ---------- */
  await checkBtn(staff, "S41").click();
  await staff.waitForURL(/\/entry\/entry-s41\/check$/, { timeout: 15000 });
  await waitForBodyText(staff, "Check received goods");
  await settle(staff);
  t = await body(staff);
  check(
    "B1 checker shows sent items/qtys (figure hero 2, Bhatman 4), Sent by Owner, Amanora",
    t.includes("figure hero 12 inch") &&
      t.includes("Bhatman") &&
      /Sent 2 Piece/.test(t) &&
      /Sent 4 Piece/.test(t) &&
      t.includes("Sent by Owner") &&
      t.includes("Amanora")
  );
  check(
    "B2 checker shows no stock totals / money (staff leak check)",
    !STOCK_LEAK_RE.test(t) && !MONEY_RE.test(t)
  );
  check(
    "B3 received boxes start empty, 0 of 2 counted",
    (await receivedBox(staff, "figure hero 12 inch").inputValue()) === "" &&
      t.includes("0 of 2 items counted")
  );
  check(
    "B3b empty box placeholder is a dash (not pre-filled 0); Not received is neutral, not red",
    (await receivedBox(staff, "figure hero 12 inch").getAttribute("placeholder")) === "—" &&
      !((await staff
        .getByRole("button", { name: "Mark Bhatman as not received" })
        .getAttribute("class")) || "").includes("text-danger")
  );
  await shot(staff, "checker");

  // Tap-to-fill one row, then All received for the fast path.
  await staff
    .getByRole("button", { name: /Fill received quantity for Bhatman/ })
    .click();
  check(
    "B4 tap Sent chip fills received qty",
    (await receivedBox(staff, "Bhatman").inputValue()) === "4"
  );
  await staff.getByRole("button", { name: "All received as sent" }).click();
  await settle(staff);
  t = await body(staff);
  check(
    "B5 All received fills every row, preview All matched",
    (await receivedBox(staff, "figure hero 12 inch").inputValue()) === "2" &&
      t.includes("All matched")
  );
  await staff.getByRole("button", { name: "Submit check" }).click();
  await waitForBodyText(staff, "does not add stock");
  await settle(staff);
  t = await body(staff);
  check(
    "B6 matched result: 'Checked by prashant' + matched, no Not matching section",
    /Checked by prashant/.test(t) &&
      t.includes("All matched") &&
      !t.includes("Not matching") &&
      t.includes("does not add stock"),
    t.slice(0, 250)
  );
  await shot(staff, "matched");

  await staff.getByRole("link", { name: "Done" }).click();
  await staff.waitForURL(/\/entry\/entry-s41$/, { timeout: 15000 });
  await waitForBodyText(staff, /Sent 2\s+·\s+Received 2 Piece/);
  await settle(staff);
  t = await body(staff);
  check(
    "B7 entry detail: Stock out by Owner · Checked by prashant, Sent/Received lines, Checked-by replaces Check button",
    t.includes("Stock out by Owner") &&
      /Checked by prashant/.test(t) &&
      /Last checked by prashant/.test(t) &&
      /Sent 2 · Received 2 Piece/.test(t) &&
      (await staff.getByRole("link", { name: /Checked by prashant, matched/ }).count()) >= 1 &&
      (await staff.getByRole("link", { name: "Check received goods for S41" }).count()) === 0,
    JSON.stringify({
      stockOutBy: t.includes("Stock out by Owner"),
      checkedBy: /Checked by prashant/.test(t),
      last: /Last checked by prashant/.test(t),
      lines: /Sent 2 · Received 2 Piece/.test(t),
      checkedLink: await staff
        .getByRole("link", { name: /Checked by prashant, matched/ })
        .count(),
      checkLink: await staff
        .getByRole("link", { name: "Check received goods for S41" })
        .count(),
      tail: t.slice(t.indexOf("Goods received check")),
    })
  );
  check(
    "B8 staff detail of other's entry: no Edit/Delete",
    (await staff.getByRole("button", { name: "Edit entry" }).count()) === 0 &&
      (await staff.getByRole("button", { name: "Delete entry" }).count()) === 0
  );

  /* ---------- C. Re-check S41: short + not received + extra ---------- */
  await staff
    .getByRole("link", { name: /Checked by prashant, matched/ })
    .first()
    .click();
  await staff.waitForURL(/\/check$/, { timeout: 15000 });
  await waitForBodyText(staff, "Filled from the last check");
  check(
    "C1 re-check prefills from last check",
    (await receivedBox(staff, "figure hero 12 inch").inputValue()) === "2" &&
      (await receivedBox(staff, "Bhatman").inputValue()) === "4"
  );
  await receivedBox(staff, "figure hero 12 inch").fill("1");
  await staff
    .getByRole("button", { name: "Mark Bhatman as not received" })
    .click();
  check(
    "C2 Not received sets 0",
    (await receivedBox(staff, "Bhatman").inputValue()) === "0"
  );
  await staff.getByRole("button", { name: "Add extra item" }).click();
  await staff.getByPlaceholder("Search items or barcode").fill("kgn");
  await settle(staff);
  await staff
    .getByRole("button", { name: "Add extra item kgn robot dance" })
    .click();
  await staff
    .getByLabel("Received quantity for extra item kgn robot dance")
    .fill("3");
  await settle(staff);
  t = await body(staff);
  check(
    "C3 live preview: Mismatch, Short by 5, Extra 3; per-item labels",
    /Mismatch · Short by 5 · Extra 3/.test(t) &&
      t.includes("Short by 1") &&
      t.includes("Not received") &&
      t.includes("Extra item · not on this entry"),
    t.slice(0, 300).replace(/\n/g, " | ")
  );
  check(
    "C3b red Not matching section live: each mismatched product sent vs received",
    t.includes("Not matching (3)") &&
      t.includes(
        "figure hero 12 inch — Sent 2 Piece, Received 1 Piece, Short by 1"
      ) &&
      t.includes("Bhatman — Sent 4 Piece, Received 0 Piece, Not received") &&
      t.includes("kgn robot dance — Sent 0 Piece, Received 3 Piece, Extra item · 3 Piece"),
    t.slice(t.indexOf("Not matching"), t.indexOf("Not matching") + 300)
  );
  await shot(staff, "checker-not-matching-live");
  // Fixing quantities removes rows; fixing all removes the section.
  await receivedBox(staff, "figure hero 12 inch").fill("2");
  await settle(staff);
  t = await body(staff);
  check(
    "C3c fixing one qty removes its Not matching row (3 -> 2)",
    t.includes("Not matching (2)") &&
      !t.includes("figure hero 12 inch — Sent")
  );
  await receivedBox(staff, "Bhatman").fill("4");
  await staff
    .getByRole("button", { name: "Remove extra item kgn robot dance" })
    .click();
  await settle(staff);
  t = await body(staff);
  check(
    "C3d fixing all qtys removes Not matching section entirely",
    !t.includes("Not matching") && t.includes("All matched")
  );
  // Put the mismatch back for the submitted-result checks.
  await receivedBox(staff, "figure hero 12 inch").fill("1");
  await staff
    .getByRole("button", { name: "Mark Bhatman as not received" })
    .click();
  await staff.getByRole("button", { name: "Add extra item" }).click();
  await staff.getByPlaceholder("Search items or barcode").fill("kgn");
  await settle(staff);
  await staff
    .getByRole("button", { name: "Add extra item kgn robot dance" })
    .click();
  await staff
    .getByLabel("Received quantity for extra item kgn robot dance")
    .fill("3");
  await settle(staff);
  await staff.getByRole("button", { name: "Submit check" }).click();
  await waitForBodyText(staff, "Mismatch found");
  await settle(staff);
  t = await body(staff);
  check(
    "C4 mismatch result: Checked by prashant + short/extra + red Not matching section",
    /Checked by prashant · Short by 5 · Extra 3/.test(t) &&
      t.includes("Not matching (3)") &&
      t.includes(
        "Bhatman — Sent 4 Piece, Received 0 Piece, Not received"
      ) &&
      /figure hero 12 inch short by 1/.test(t) &&
      /Bhatman not received/.test(t) &&
      /kgn robot dance extra 3/.test(t) &&
      /Extra item · 3 Piece/.test(t)
  );
  await shot(staff, "mismatch");

  await staff.getByRole("link", { name: "Done" }).click();
  await staff.waitForURL(/\/entry\/entry-s41$/, { timeout: 15000 });
  await waitForBodyText(staff, "Earlier checks (1)");
  await settle(staff);
  t = await body(staff);
  check(
    "C5 latest wins on detail + history kept (earlier matched check)",
    /Checked by prashant · Short by 5/.test(t) &&
      t.includes("Not matching (3)") &&
      t.includes("Earlier checks (1)")
  );
  await staff.locator("summary").click();
  await settle(staff);
  t = await body(staff);
  check(
    "C6 earlier check expands with its own matched result",
    /Checked by prashant/.test(t) && /Sent 4 · Received 4 Piece/.test(t)
  );

  /* ---------- D. Draft autosave / resume / clear ---------- */
  await go(staff, "/entry/entry-out3296/check");
  await waitForBodyText(staff, "Check received goods");
  await receivedBox(staff, "tmetal car 350").fill("0");
  await settle(staff);
  await go(staff, "/entry");
  await settle(staff);
  await go(staff, "/entry/entry-out3296/check");
  await waitForBodyText(staff, "counted quantities from before");
  check(
    "D1 draft resumes after leaving and returning",
    (await receivedBox(staff, "tmetal car 350").inputValue()) === "0"
  );
  await staff.reload({ waitUntil: "domcontentloaded" });
  await waitForBodyText(staff, "counted quantities from before");
  check(
    "D2 draft resumes after reload",
    (await receivedBox(staff, "tmetal car 350").inputValue()) === "0"
  );
  // Counted 0 differs from sent 1: All received must confirm first.
  await staff.getByRole("button", { name: "All received as sent" }).click();
  await settle(staff);
  t = await body(staff);
  check(
    "D2b All received asks before overwriting a differing count",
    t.includes("already counted 1 item differently") &&
      (await receivedBox(staff, "tmetal car 350").inputValue()) === "0"
  );
  await staff.getByRole("button", { name: "Keep my counts" }).click();
  await settle(staff);
  check(
    "D2c Keep my counts leaves counted qty untouched",
    (await receivedBox(staff, "tmetal car 350").inputValue()) === "0"
  );
  await staff.getByRole("button", { name: "All received as sent" }).click();
  await staff.getByRole("button", { name: "Replace counted quantities" }).click();
  await settle(staff);
  check(
    "D2d Replace counted quantities fills sent qty",
    (await receivedBox(staff, "tmetal car 350").inputValue()) === "1"
  );
  await staff.getByRole("button", { name: "Submit check" }).click();
  await waitForBodyText(staff, "does not add stock");
  await go(staff, "/entry/entry-out3296/check");
  await waitForBodyText(staff, "Filled from the last check");
  t = await body(staff);
  check(
    "D3 draft cleared on submit (prefill is from last check, no draft note)",
    !t.includes("counted quantities from before") &&
      (await receivedBox(staff, "tmetal car 350").inputValue()) === "1",
    t.slice(0, 250)
  );

  // Draft must not survive logout.
  await go(staff, "/entry/entry-out3295/check");
  await waitForBodyText(staff, "Check received goods");
  await receivedBox(staff, "metal bike 220").fill("1");
  await settle(staff);
  await logout(staff);
  await loginAs(staff, "staff");
  await go(staff, "/entry/entry-out3295/check");
  await waitForBodyText(staff, "Check received goods");
  await settle(staff);
  t = await body(staff);
  check(
    "D4 draft cleared on logout (box empty, no draft note)",
    (await receivedBox(staff, "metal bike 220").inputValue()) === "" &&
      !t.includes("counted quantities from before")
  );

  /* ---------- E. Offline submit blocked, draft kept ---------- */
  await staff.context().setOffline(true);
  await receivedBox(staff, "metal bike 220").fill("2");
  await settle(staff);
  await staff.getByRole("button", { name: "Submit check" }).click();
  await settle(staff);
  t = await body(staff);
  check(
    "E1 offline submit blocked with plain message, quantities kept",
    /No internet|Could not reach/.test(t) &&
      t.includes("saved on this phone") &&
      (await receivedBox(staff, "metal bike 220").inputValue()) === "2",
    t.slice(0, 200).replace(/\n/g, " | ")
  );
  await staff.context().setOffline(false);
  await staff.getByRole("button", { name: "Submit check" }).click();
  await waitForBodyText(staff, "does not add stock");
  check("E2 back online, same counted qty submits matched", true);

  /* ---------- F. Staff API permissions + leak checks ---------- */
  await loginAs(owner, "owner");
  const glowOut = await apiFetch(owner, "/api/entries", {
    method: "POST",
    body: {
      businessId: "biz-glow",
      type: "store_out",
      partyId: null,
      lines: [{ itemId: "item-glow-car", qty: 1 }],
    },
  });
  check("F0 owner creates Glow Stock Out for scope test", glowOut.status === 201, `got ${glowOut.status}`);
  const glowOutId = glowOut.body?.entry?.id;

  const staffCheckS41 = await apiFetch(staff, "/api/entries/entry-s41/check");
  check(
    "F1 staff GET check (other's Out): 200, sent lines only, no stock/money keys",
    staffCheckS41.status === 200 &&
      staffCheckS41.body.latest?.status === "mismatch" &&
      staffCheckS41.body.history?.length === 2 &&
      deepKeys(staffCheckS41.body, /price|rate|amount|profit|opening|available|totalIn|totalOut|threshold/i).length === 0,
    `status=${staffCheckS41.status}`
  );
  const staffP7 = await apiFetch(staff, "/api/entries/entry-p7/check");
  check("F2 staff GET check on other's Stock In -> 404 (no leak)", staffP7.status === 404, `got ${staffP7.status}`);
  const staffOwnIn = await apiFetch(staff, "/api/entries/entry-in18/check");
  check("F3 staff GET check on own Stock In -> 400 plain message", staffOwnIn.status === 400, `got ${staffOwnIn.status}`);
  const staffGlow = await apiFetch(staff, `/api/entries/${glowOutId}/check`);
  check(
    "F4 any logged-in user: staff GET check on other-warehouse Out -> 200, sent qty only",
    staffGlow.status === 200 &&
      staffGlow.body.entry?.lines?.[0]?.sentQty === 1 &&
      deepKeys(staffGlow.body, /opening|available|totalIn|totalOut|threshold/i).length === 0,
    `got ${staffGlow.status}`
  );
  const staffGlowPost = await apiFetch(staff, `/api/entries/${glowOutId}/check`, {
    method: "POST",
    body: { lines: [{ itemId: "item-glow-car", receivedQty: 1 }], extras: [] },
  });
  check(
    "F5 staff checks other-warehouse Out: matched, checked by prashant",
    staffGlowPost.status === 201 &&
      staffGlowPost.body.check?.status === "matched" &&
      staffGlowPost.body.check?.checkedBy === "prashant",
    `got ${staffGlowPost.status}`
  );
  // Discovery list: Glow Out is not in staff bootstrap, so it shows
  // under "Stock Out to check" with Checked by replacing Check.
  await go(staff, "/entry");
  await waitForBodyText(staff, "Stock Out to check");
  await settle(staff);
  t = await body(staff);
  check(
    "F5b entries page: Stock Out to check lists Glow entry, Checked by prashant, no Check button for it",
    t.includes("Stock Out to check") &&
      t.includes("Glow") &&
      /Stock out by Owner · Checked by prashant/.test(t),
    t.slice(t.indexOf("Stock Out to check"), t.indexOf("Stock Out to check") + 300)
  );
  await shot(staff, "badge-to-check-list");
  const extraGlow = await apiFetch(staff, "/api/entries/entry-s42/check", {
    method: "POST",
    body: {
      lines: [{ itemId: "item-tmetal-car", receivedQty: 2 }],
      extras: [{ itemId: "item-glow-star", receivedQty: 1 }],
    },
  });
  check("F6 extra item from another warehouse -> 400", extraGlow.status === 400, `got ${extraGlow.status}`);
  const missingLine = await apiFetch(staff, "/api/entries/entry-s41/check", {
    method: "POST",
    body: { lines: [{ itemId: "item-figure-hero", receivedQty: 2 }], extras: [] },
  });
  check("F7 missing a sent item -> 400", missingLine.status === 400, `got ${missingLine.status}`);
  const negative = await apiFetch(staff, "/api/entries/entry-s42/check", {
    method: "POST",
    body: { lines: [{ itemId: "item-tmetal-car", receivedQty: -1 }], extras: [] },
  });
  check("F8 negative received qty -> 400", negative.status === 400, `got ${negative.status}`);

  const clientId = `test-${Date.now()}`;
  const first = await apiFetch(staff, "/api/entries/entry-out3294/check", {
    method: "POST",
    body: {
      lines: [{ itemId: "item-kgn-robot", receivedQty: 3 }],
      extras: [],
      clientId,
    },
  });
  const retry = await apiFetch(staff, "/api/entries/entry-out3294/check", {
    method: "POST",
    body: {
      lines: [{ itemId: "item-kgn-robot", receivedQty: 3 }],
      extras: [],
      clientId,
    },
  });
  const out3294 = await apiFetch(staff, "/api/entries/entry-out3294/check");
  check(
    "F9 idempotent resubmit: same check, history has 1 record",
    first.status === 201 &&
      retry.status === 200 &&
      retry.body.duplicate === true &&
      retry.body.check?.id === first.body.check?.id &&
      out3294.body.history?.length === 1,
    `first=${first.status} retry=${retry.status} history=${out3294.body.history?.length}`
  );

  const staffBoot = await bootstrap(staff);
  const s41Boot = staffBoot.entries.find((e) => e.number === "S41");
  check(
    "F10 staff bootstrap: check summary on S41, no stock/money keys anywhere",
    s41Boot?.check?.status === "mismatch" &&
      s41Boot.check.shortQty === 5 &&
      s41Boot.check.extraQty === 3 &&
      deepKeys(staffBoot, /price|rate|amount|profit|openingStock|availableStock|totalIn|totalOut|lowStockThreshold/i).length === 0 &&
      staffBoot.entries.every(
        (e) => e.addedBy === "prashant" || e.type === "store_out"
      )
  );

  const { page: anon } = await newPhonePage(browser);
  const anonRes = await apiFetch(anon, "/api/entries/entry-s41/check");
  check("F11 unauthenticated check API -> 401", anonRes.status === 401, `got ${anonRes.status}`);
  await anon.context().close();

  /* ---------- G. Owner view + owner check + no stock change ---------- */
  const ownerBootBefore = await bootstrap(owner);
  const tmetalBefore = ownerBootBefore.items.find((i) => i.id === "item-tmetal-car");
  const entryCountBefore = ownerBootBefore.entries.length;

  await go(owner, "/entry");
  await owner.getByRole("button", { name: "All", exact: true }).first().click();
  await settle(owner);
  t = await body(owner);
  check(
    "G1 owner list: Stock out by Owner · Checked by prashant (mismatch+matched), S42 Check button",
    /Stock out by Owner · Checked by prashant/.test(t) &&
      /Bhatman not received/.test(t) &&
      /Not checked/.test(t) &&
      (await owner.getByRole("link", { name: "Check received goods for S42" }).count()) === 1 &&
      (await owner.getByRole("link", { name: /Checked by prashant, mismatch/ }).count()) >= 1,
    t.slice(0, 400)
  );
  await shot(owner, "badge-list-owner");

  await owner.route("**/api/entries/entry-s41/check", async (route) => {
    await new Promise((r) => setTimeout(r, 1500));
    await route.continue().catch(() => {});
  });
  await go(owner, "/entry/entry-s41");
  await owner.waitForTimeout(500);
  t = await body(owner);
  check(
    "G1b detail check section: loading skeleton, no half-painted mismatch lines",
    t.includes("Loading check details…") && !t.includes("Not matching (3)"),
    t.slice(t.indexOf("Goods received check"), t.indexOf("Goods received check") + 250)
  );
  await owner.unroute("**/api/entries/entry-s41/check");
  await waitForBodyText(owner, "Not matching (3)");
  await settle(owner);
  t = await body(owner);
  check(
    "G2 owner detail: Stock out by/Checked by + full detail + red Not matching + history",
    t.includes("Stock out by Owner") &&
      /Checked by prashant/.test(t) &&
      /Last checked by prashant/.test(t) &&
      /Sent 2 · Received 1 Piece/.test(t) &&
      /Sent 0 · Received 3 Piece/.test(t) &&
      t.includes("Not matching (3)") &&
      t.includes("Earlier checks (1)"),
    JSON.stringify({
      lines1: /Sent 2 · Received 1 Piece/.test(t),
      lines2: /Sent 0 · Received 3 Piece/.test(t),
      notMatching: t.includes("Not matching (3)"),
      earlier: t.includes("Earlier checks (1)"),
      tail: t.slice(t.indexOf("Goods received check")),
    })
  );
  check(
    "G2b detail: single Checked-by re-check pill (no duplicate badge pill)",
    (await owner.getByRole("link", { name: /Checked by prashant, mismatch/ }).count()) === 1,
    `pills=${await owner.getByRole("link", { name: /Checked by prashant, mismatch/ }).count()}`
  );
  await shot(owner, "detail-owner-mismatch");

  await go(owner, "/entry/entry-s42/check");
  await waitForBodyText(owner, "Check received goods");
  await owner.getByRole("button", { name: "All received as sent" }).click();
  await owner.getByRole("button", { name: "Submit check" }).click();
  await waitForBodyText(owner, "does not add stock");
  t = await body(owner);
  check(
    "G3 owner-as-receiver checks: matched, Checked by owner's display name",
    /Checked by (Akash \(Owner\)|Owner)/.test(t) && t.includes("All matched"),
    t.slice(0, 250)
  );

  const ownerBootAfter = await bootstrap(owner);
  const tmetalAfter = ownerBootAfter.items.find((i) => i.id === "item-tmetal-car");
  check(
    "G4 check creates no Stock In and changes no stock",
    ownerBootAfter.entries.length === entryCountBefore &&
      tmetalAfter.availableStock === tmetalBefore.availableStock &&
      ownerBootAfter.entries.find((e) => e.number === "S42")?.check?.status ===
        "matched",
    `entries ${entryCountBefore}->${ownerBootAfter.entries.length} stock ${tmetalBefore.availableStock}->${tmetalAfter.availableStock}`
  );

  /* ---------- H. Entry changed after check ---------- */
  const patch = await apiFetch(owner, "/api/entries/entry-s42", {
    method: "PATCH",
    body: { lines: [{ itemId: "item-tmetal-car", qty: 3 }] },
  });
  check("H0 owner edits S42 qty 2 -> 3", patch.status === 200, `got ${patch.status}`);
  const changed = await apiFetch(owner, "/api/entries/entry-s42/check");
  check(
    "H1 API flags entryChangedSinceCheck, snapshot kept (sent 2)",
    changed.body.entryChangedSinceCheck === true &&
      changed.body.latest?.lines?.[0]?.sentQty === 2 &&
      changed.body.entry?.lines?.[0]?.sentQty === 3
  );
  await go(owner, "/entry/entry-s42");
  await waitForBodyText(owner, "changed after the last check");
  check("H2 detail warns entry changed after last check", true);
  await go(owner, "/entry/entry-s42/check");
  await waitForBodyText(owner, "Sent 3 Piece");
  await waitForBodyText(owner, "Filled from the last check");
  await owner.getByRole("button", { name: "All received as sent" }).click();
  await owner.getByRole("button", { name: "Replace counted quantities" }).click();
  await owner.getByRole("button", { name: "Submit check" }).click();
  await waitForBodyText(owner, "does not add stock");
  const rechecked = await apiFetch(owner, "/api/entries/entry-s42/check");
  check(
    "H3 re-check against new sent qty clears the warning, history grows",
    rechecked.body.entryChangedSinceCheck === false &&
      rechecked.body.history?.length === 2 &&
      rechecked.body.latest?.lines?.[0]?.sentQty === 3
  );

  /* ---------- J. No-role staff can still check (anyone) ---------- */
  const freshOut = await apiFetch(owner, "/api/entries", {
    method: "POST",
    body: {
      businessId: "biz-gd",
      type: "store_out",
      partyId: null,
      lines: [{ itemId: "item-tmetal-car", qty: 1 }],
    },
  });
  const freshNumber = freshOut.body?.entry?.number;
  const removeRole = await apiFetch(owner, "/api/staff/staff-prashant", {
    method: "PATCH",
    body: { role: null, businessId: null },
  });
  check(
    "J0 owner creates fresh Out + removes prashant role/warehouse",
    freshOut.status === 201 && removeRole.status === 200,
    `entry=${freshOut.status} patch=${removeRole.status}`
  );
  await go(staff, "/entry");
  await waitForBodyText(staff, "Stock Out to check");
  await settle(staff);
  t = await body(staff);
  check(
    "J1 no-role staff finds Stock Out to check list incl. fresh entry",
    t.includes("Stock Out to check") && t.includes(freshNumber),
    t.slice(0, 300)
  );
  await staff
    .getByRole("link", { name: `Check received goods for ${freshNumber}` })
    .click();
  await waitForBodyText(staff, "Check received goods");
  await settle(staff);
  await staff.getByRole("button", { name: "All received as sent" }).click();
  await staff.getByRole("button", { name: "Submit check" }).click();
  await waitForBodyText(staff, "does not add stock");
  t = await body(staff);
  check(
    "J2 no-role staff-as-receiver checks matched, Checked by prashant",
    /Checked by prashant/.test(t) && t.includes("All matched"),
    t.slice(0, 250)
  );
  const restoreRole = await apiFetch(owner, "/api/staff/staff-prashant", {
    method: "PATCH",
    body: { role: "operator", businessId: "biz-gd" },
  });
  check("J3 prashant role restored operator GD", restoreRole.status === 200, `got ${restoreRole.status}`);
  await go(staff, "/entry");
  await settle(staff);

  /* ---------- K. Stock Out party up front ---------- */
  await go(owner, "/entry/new?type=store_out");
  await waitForBodyText(owner, "Party / destination (optional)");
  await settle(owner);
  t = await body(owner);
  check(
    "K1 Stock Out: party/destination selector visible without expanding details",
    t.includes("Party / destination (optional)") &&
      (await owner.getByRole("button", { name: "Select party" }).count()) === 1 &&
      (await owner.locator('button[aria-expanded="true"]').count()) === 0
  );
  await shot(owner, "stock-out-party-visible");

  /* ---------- I. Themes + font sizes ---------- */
  await go(staff, "/entry/entry-s41/check");
  await waitForBodyText(staff, "Check received goods");
  await settle(staff);
  const staffId = (process.env.TEST_STAFF_ID || "").trim().toLowerCase();
  await staff.evaluate((uid) => {
    localStorage.setItem(`stocktrack:theme:v1:${uid}`, "cream");
    localStorage.setItem(`stocktrack:font-size:v1:${uid}`, "xlarge");
  }, staffId);
  await staff.reload({ waitUntil: "domcontentloaded" });
  await waitForBodyText(staff, "Check received goods");
  await settle(staff);
  const applied = await staff.evaluate(() => ({
    theme: document.documentElement.dataset.theme,
    scale: getComputedStyle(document.documentElement)
      .getPropertyValue("--st-font-scale")
      .trim(),
    overflow:
      document.documentElement.scrollWidth >
      document.documentElement.clientWidth + 1,
  }));
  check(
    "I1 saved cream theme + Extra Large font apply on checker, no overflow",
    applied.theme === "cream" && applied.scale === "1.32" && !applied.overflow,
    JSON.stringify(applied)
  );
  await shot(staff, "checker-cream-xlarge");

  for (const theme of ["dark", "light", "cream", "forest", "slate"]) {
    const res = await staff.evaluate((th) => {
      document.documentElement.dataset.theme = th;
      const bg = getComputedStyle(document.body).backgroundColor;
      const overflow =
        document.documentElement.scrollWidth >
        document.documentElement.clientWidth + 1;
      const box = document.querySelector(
        'input[aria-label^="Received quantity for"]'
      );
      const rect = box?.getBoundingClientRect();
      return { bg, overflow, boxW: rect?.width ?? 0, boxH: rect?.height ?? 0 };
    }, theme);
    check(
      `I2 theme ${theme}: checker renders, no overflow, qty box big target`,
      !res.overflow && res.boxW >= 80 && res.boxH >= 48,
      JSON.stringify(res)
    );
    if (theme === "slate") await shot(staff, "checker-slate-xlarge");
  }
  // Extra Large detail: re-check pill wraps inside 390px, no overflow.
  await go(staff, "/entry/entry-s41");
  await waitForBodyText(staff, "Not matching (3)");
  await settle(staff);
  const xlDetail = await staff.evaluate(() => {
    const pill = [...document.querySelectorAll("a")].find((a) =>
      /Checked by prashant, mismatch/.test(a.getAttribute("aria-label") || "")
    );
    const rect = pill?.getBoundingClientRect();
    return {
      overflow:
        document.documentElement.scrollWidth >
        document.documentElement.clientWidth + 1,
      pillW: rect?.width ?? 0,
      pillRight: rect?.right ?? 0,
    };
  });
  check(
    "I3 Extra Large detail: pill wraps within 390px, no overflow",
    !xlDetail.overflow && xlDetail.pillW > 0 && xlDetail.pillRight <= 391,
    JSON.stringify(xlDetail)
  );
  await shot(staff, "detail-xlarge-pill");
  // Restore staff appearance prefs for other suites sharing the profile.
  await staff.evaluate((uid) => {
    localStorage.removeItem(`stocktrack:theme:v1:${uid}`);
    localStorage.removeItem(`stocktrack:font-size:v1:${uid}`);
  }, staffId);

  check("Z1 no page errors", pageErrors === 0, `pageErrors=${pageErrors}`);
} finally {
  await browser.close();
}
summary();
