// StockTrack Party tests — Phase 4 pure inventory, phone width (390px).
//
// Covers: owner party list with Stock In/Out qty stats matching the seed
// (scripts/seed.mjs), party detail + entries, add/edit/delete party as a
// plain name/phone reference (no type, no money), quick Stock In / Stock
// Out from a party, GD vs Glow party lists, and staff restrictions
// (owner-only Party tab, no names/phones leaked, party mutations 403,
// bootstrap parties id+name only, no money fields anywhere).
//
// Seed qty stats (GD): Alto in 22 (P6 10+12), out 0, 1 entry; Ecco in 11
// (P7 6+5), out 0, 1; Amanora in 0, out 6 (S41 2+4), 1; 4th setup in 0,
// out 5 (OUT3294 3 + S42 2), 2 entries; missing 0/0/0.
// Glow: Alto in 10 (P3), out 0, 1 entry.
//
// Run (see README "Tests"): seed the party test DB, start the server
// against it, then:
//   STOCKTRACK_URL=http://localhost:3605 node tests/test-party.mjs
// Logins come from TEST_OWNER_ID/PASSWORD + TEST_STAFF_ID/PASSWORD env.
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  launch,
  newPhonePage,
  loginAs,
  apiFetch,
  check,
  summary,
  go,
  waitForDomStable,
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
page.on("dialog", async (d) => {
  console.log("  [dialog]", d.message());
  await d.accept();
});

const body = async (p = page) =>
  (await p.locator("body").innerText()).replace(/ /g, " ");

/** Wait until body text contains `text` (data loads async from the API). */
async function waitText(text, p = page) {
  try {
    await p.waitForFunction(
      (t) => document.body.innerText.includes(t),
      text,
      { timeout: 30000 }
    );
  } catch (e) {
    const snippet = await p.evaluate(() => document.body.innerText.slice(0, 300).replace(/\n+/g, " | ")).catch(() => "?");
    throw new Error(`waitText ${JSON.stringify(text)} timed out at ${p.url()}: ${snippet}`);
  }
}

/** Party cards are links /party/<id> (nav link is exactly /party). */
async function cards(p = page) {
  const loc = p.locator('a[href^="/party/"]');
  const out = [];
  for (let i = 0; i < (await loc.count()); i++) {
    const href = await loc.nth(i).getAttribute("href");
    if (href === "/party") continue;
    const text = (await loc.nth(i).innerText()).trim();
    out.push({ href, text, name: text.split("\n")[0].trim() });
  }
  return out;
}
const names = async (p = page) => (await cards(p)).map((c) => c.name);

async function section(label, fn) {
  console.log(`\n--- ${label} ---`);
  try {
    await fn();
  } catch (e) {
    check(`${label} (no exception)`, false, e.message.split("\n")[0]);
  }
}

try {
  await loginAs(page, "owner");

  // 1. Owner list + seed totals
  await section("1. Party list + seed totals (GD)", async () => {
    await go(page, "/party");
    await waitText("5 parties · GD");
    const cs = await cards();
    const text = await body();
    check("1a header '5 parties · GD'", text.includes("5 parties · GD"));
    check(
      "1b exactly 5 party cards",
      cs.length === 5,
      `count=${cs.length} names=${cs.map((c) => c.name).join(",")}`
    );
    const byName = Object.fromEntries(cs.map((c) => [c.name, c.text]));
    // [stockInQty, stockOutQty, entries] — plain reference, no party type.
    const want = {
      "4th setup": ["0", "5", "2"],
      Alto: ["22", "0", "1"],
      Amanora: ["0", "6", "1"],
      Ecco: ["11", "0", "1"],
      missing: ["0", "0", "0"],
    };
    for (const [n, [qtyIn, qtyOut, entries]] of Object.entries(want)) {
      const t = byName[n] || "";
      check(
        `1c ${n}: Stock In qty ${qtyIn}, Stock Out qty ${qtyOut}, ${entries} entries, no type/money`,
        new RegExp(`STOCK IN QTY\\s*\\n${qtyIn}\\b`).test(t) &&
          new RegExp(`STOCK OUT QTY\\s*\\n${qtyOut}\\b`).test(t) &&
          new RegExp(`ENTRIES\\s*\\n${entries}\\b`).test(t) &&
          noMoney(t),
        t.replace(/\n+/g, " | ").slice(0, 200) || "CARD MISSING"
      );
    }
    check("1c2 party list page quantity-only (no money terms)", noMoney(text));
    const boot0 = await apiFetch(page, "/api/bootstrap");
    check("1c3 owner bootstrap parties plain {id,businessId,name,phone}, no money fields",
      boot0.status === 200 && moneyKeys(boot0.body).length === 0 &&
        (boot0.body?.parties ?? []).every((pt) =>
          JSON.stringify(Object.keys(pt).sort()) === '["businessId","id","name","phone"]'),
      moneyKeys(boot0.body).join(","));
    check(
      "1d owner sees party phone on card (Alto)",
      (byName["Alto"] || "").includes("9000000002"),
      (byName["Alto"] || "").replace(/\n+/g, " | ").slice(0, 160)
    );
    await screenshot(page, "party");
  });

  // 2. Search + empty state (no Supplier/Customer type chips anymore)
  await section("2. Search, no type chips", async () => {
    const search = page.getByPlaceholder(/Search by name or phone/);
    await search.fill("alto");
    await waitForDomStable(page);
    let ns = await names();
    check("2a search 'alto' → 1 result (Alto)", ns.length === 1 && ns[0] === "Alto", `names=${ns.join(",")}`);
    await search.fill("9000000003");
    await waitForDomStable(page);
    ns = await names();
    check("2b search by phone → Amanora", ns.length === 1 && ns[0] === "Amanora", `names=${ns.join(",")}`);
    await search.fill("");
    await waitForDomStable(page);
    check("2c no Supplier/Customer/All type chips (party has no type)",
      (await page.getByRole("button", { name: "Suppliers", exact: true }).count()) === 0 &&
      (await page.getByRole("button", { name: "Customers", exact: true }).count()) === 0 &&
      noMoney(await body()));
    ns = await names();
    check("2e clearing search back to 5", ns.length === 5, `names=${ns.join(",")}`);

    await search.fill("zzzznope123");
    await waitForDomStable(page);
    const text = await body();
    check("2f empty search message shown", /No matching parties/i.test(text));
    check("2g zero cards in empty state", (await cards()).length === 0);
    await screenshot(page, "party-empty-search");
    await search.fill("");
    await waitForDomStable(page);
  });

  // 3. GD vs Glow party lists
  await section("3. Glow vs GD party lists", async () => {
    await page.getByRole("button", { name: "Glow", exact: true }).click();
    await waitText("1 party · Glow");
    const cs = await cards();
    check(
      "3a Glow: only Glow's Alto shown",
      cs.length === 1 && cs[0].name === "Alto" && cs[0].href === "/party/party-glow-alto",
      cs.map((c) => `${c.name} ${c.href}`).join(",")
    );
    check(
      "3b Glow Alto Stock In qty 10 / Stock Out qty 0 / 1 entry",
      /STOCK IN QTY\s*\n10\b/.test(cs[0]?.text || "") &&
        /STOCK OUT QTY\s*\n0\b/.test(cs[0]?.text || "") &&
        /ENTRIES\s*\n1\b/.test(cs[0]?.text || "") && noMoney(cs[0]?.text || ""),
      (cs[0]?.text || "").replace(/\n+/g, " | ")
    );
    check(
      "3c no GD parties (Amanora/4th setup/missing/Ecco) in Glow",
      !/Amanora|4th setup|missing|Ecco/.test(cs.map((c) => c.text).join(" "))
    );
    await screenshot(page, "party-glow");
    await page.getByRole("button", { name: "GD", exact: true }).click();
    await waitText("5 parties · GD");
    const ns = await names();
    check("3d back to GD: 5 parties again", ns.length === 5, `names=${ns.join(",")}`);
  });

  // 4. Add party (persisted via API)
  await section("4. Add Party Sharma Traders", async () => {
    await page.getByRole("button", { name: "Add Party" }).first().click();
    await waitForDomStable(page);
    await page.getByPlaceholder("e.g. Alto").fill("Sharma Traders");
    await page.getByPlaceholder(/98765/).fill("9812345678");
    check("4a0 add-party form is name+phone only (no type/money)",
      (await page.locator('button:text-is("Supplier")').count()) === 0 &&
      (await page.locator('button:text-is("Customer")').count()) === 0 &&
      noMoney(await body()));
    await waitForDomStable(page);
    await screenshot(page, "party-add-form");
    await page.getByRole("button", { name: "Save Party" }).click();
    // Wait for the sheet to close (= mutation resolved), not just the
    // optimistic card, or the reload below can abort the in-flight POST.
    await page.waitForFunction(
      () => !document.querySelector('input[placeholder="e.g. Alto"]'),
      null, { timeout: 30000 }
    );
    await waitText("Sharma Traders");
    await waitForDomStable(page);
    const cs = await cards();
    const sharma = cs.find((c) => c.name === "Sharma Traders");
    check("4a Sharma Traders appears in list", !!sharma, `names=${cs.map((c) => c.name).join(",")}`);
    check(
      "4b Sharma card: phone + qty 0/0, no type/money",
      !!sharma &&
        sharma.text.includes("9812345678") &&
        /STOCK IN QTY\s*\n0\b/.test(sharma.text) &&
        /STOCK OUT QTY\s*\n0\b/.test(sharma.text) && noMoney(sharma.text),
      sharma ? sharma.text.replace(/\n+/g, " | ") : "missing"
    );
    check("4c list now 6 parties", cs.length === 6 && (await body()).includes("6 parties · GD"), `count=${cs.length}`);
    // DB-backed: survives a full reload and is in the owner bootstrap.
    await go(page, "/party");
    await waitText("Sharma Traders");
    check("4d Sharma still there after reload (API/DB persisted)", (await names()).includes("Sharma Traders"));
    const boot = await apiFetch(page, "/api/bootstrap");
    const inBoot = (boot.body?.parties || []).find((p) => p.name === "Sharma Traders");
    check(
      "4e owner bootstrap has Sharma plain reference (phone, no type key)",
      boot.status === 200 && inBoot?.phone === "9812345678" && !("type" in (inBoot ?? {})) &&
        moneyKeys(boot.body).length === 0,
      `status=${boot.status} party=${JSON.stringify(inBoot ?? null)}`
    );
  });

  // 5. Party detail + entries
  await section("5. Alto detail + entries", async () => {
    await page.locator('a[href="/party/party-alto"]').click();
    await page.waitForURL(/\/party\/party-alto$/, { timeout: 15000 });
    await waitText("Delete Party");
    const text = await body();
    check("5a URL is /party/party-alto", page.url().endsWith("/party/party-alto"), page.url());
    check(
      "5b summary Stock In qty 22 / Stock Out qty 0 / Entries 1, no money",
      /STOCK IN QTY\s*\n22\b/.test(text) &&
        /STOCK OUT QTY\s*\n0\b/.test(text) &&
        /ENTRIES\s*\n1\b/.test(text) && noMoney(text),
      text.replace(/\n+/g, " | ").slice(0, 300)
    );
    check(
      "5c entries list contains Stock In · P6, 22 qty",
      text.includes("Stock In") && text.includes("P6") && text.includes("22 qty")
    );
    check("5d detail shows phone, no type pill", text.includes("9000000002") && noMoney(text));
    await screenshot(page, "party-detail");
    await page.locator('a[href="/entry/entry-p6"]').click();
    await page.waitForFunction(
      () => location.pathname === "/entry/entry-p6",
      null,
      { timeout: 15000 }
    );
    await waitText("Stock In · P6");
    const t2 = await body();
    check("5e tap P6 → entry detail opens", page.url().endsWith("/entry/entry-p6"), page.url());
    check(
      "5f P6 detail: party Alto, Total qty 22, no money",
      t2.includes("Alto") && /Total qty\s*\n?22/.test(t2) && noMoney(t2),
      t2.replace(/\n+/g, " | ").slice(0, 260)
    );
  });

  // 6. Quick Stock In / Stock Out from party
  await section("6. Quick Stock In / Stock Out from party", async () => {
    await go(page, "/party/party-alto");
    await waitText("Stock In");
    await page.getByRole("link", { name: "Stock In", exact: true }).click();
    await waitText("ENTRY DETAILS");
    await page.locator("button", { hasText: "Entry details" }).first().click();
    await waitText("Clear party");
    let text = await body();
    check(
      "6a Stock In lands on store_in form for Alto",
      page.url().includes("/entry/new") &&
        page.url().includes("type=store_in") &&
        page.url().includes("party=party-alto"),
      page.url()
    );
    check(
      "6b Alto preselected (Alto + Clear party), quantity-only form",
      text.includes("Alto") && text.includes("Clear party") && noMoney(text),
      text.replace(/\n+/g, " | ").slice(0, 240)
    );
    await screenshot(page, "party-new-stock-in");

    await go(page, "/party/party-amanora");
    await waitText("Stock Out");
    await page.getByRole("link", { name: "Stock Out", exact: true }).click();
    await waitText("ENTRY DETAILS");
    await page.locator("button", { hasText: "Entry details" }).first().click();
    await waitText("Clear party");
    text = await body();
    check(
      "6c Stock Out lands on store_out form for Amanora",
      page.url().includes("/entry/new") &&
        page.url().includes("type=store_out") &&
        page.url().includes("party=party-amanora"),
      page.url()
    );
    check(
      "6d Amanora preselected (Amanora + Clear party), quantity-only form",
      text.includes("Amanora") && text.includes("Clear party") && noMoney(text),
      text.replace(/\n+/g, " | ").slice(0, 240)
    );
    await screenshot(page, "party-new-stock-out");
  });

  // 7. Edit party
  await section("7. Edit party", async () => {
    await go(page, "/party");
    await waitText("Sharma Traders");
    const sharma = (await cards()).find((c) => c.name === "Sharma Traders");
    check("7a Sharma card found to edit", !!sharma, sharma?.href || "");
    if (!sharma) return;
    await page.locator(`a[href="${sharma.href}"]`).click();
    await page.waitForURL(new RegExp(sharma.href.replace(/\//g, "\\/") + "$"), { timeout: 15000 });
    await waitText("Delete Party");
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    await waitForDomStable(page);
    const nameInput = page.getByPlaceholder("e.g. Alto");
    check(
      "7b edit form prefilled 'Sharma Traders' + phone",
      (await nameInput.inputValue()) === "Sharma Traders" &&
        (await page.getByPlaceholder(/98765/).inputValue()) === "9812345678",
      await nameInput.inputValue()
    );
    await nameInput.fill("Sharma Traders 2");
    check("7b2 edit form name+phone only (no type selector)",
      (await page.locator('button:text-is("Both")').count()) === 0 && noMoney(await body()));
    await waitForDomStable(page);
    await page.getByRole("button", { name: "Save Changes" }).click();
    await page.waitForFunction(
      () => !document.querySelector('input[placeholder="e.g. Alto"]'),
      null, { timeout: 30000 }
    );
    await waitText("Sharma Traders 2");
    await go(page, "/party");
    await waitText("Sharma Traders 2");
    const cs = await cards();
    const renamed = cs.find((c) => c.name === "Sharma Traders 2");
    check("7c list shows 'Sharma Traders 2' after reload", !!renamed, `names=${cs.map((c) => c.name).join(",")}`);
    check(
      "7d renamed card qty 0/0 no type/money, old name gone",
      !!renamed && noMoney(renamed.text) && !cs.some((c) => c.name === "Sharma Traders"),
      renamed ? renamed.text.replace(/\n+/g, " | ") : "missing"
    );
    await screenshot(page, "party-edited");
  });

  // 8. Delete party; seeded party delete keeps its entry
  await section("8. Delete parties", async () => {
    async function deletePartyByName(name) {
      await go(page, "/party");
      await waitText(name);
      const card = (await cards()).find((c) => c.name === name);
      if (!card) return false;
      await page.locator(`a[href="${card.href}"]`).click();
      await page.waitForURL(new RegExp(card.href.replace(/\//g, "\\/") + "$"), { timeout: 15000 });
      await waitText("Delete Party");
      await page.getByRole("button", { name: "Delete Party" }).click();
      await waitText(`Delete ${name}?`);
      await screenshot(page, `party-delete-${name.split(" ")[0].toLowerCase()}`);
      await page.getByRole("button", { name: "Delete", exact: true }).click();
      await page.waitForFunction(
        () => location.pathname === "/party",
        null,
        { timeout: 15000 }
      );
      await waitForDomStable(page);
      return true;
    }
    check("8a delete flow ran for Sharma Traders 2", await deletePartyByName("Sharma Traders 2"));
    await go(page, "/party");
    await waitText("5 parties · GD");
    let ns = await names();
    check("8b Sharma Traders 2 gone after reload, back to 5", !ns.includes("Sharma Traders 2") && ns.length === 5, `names=${ns.join(",")}`);

    check("8c delete flow ran for Ecco", await deletePartyByName("Ecco"));
    await go(page, "/party");
    await waitText("4 parties · GD");
    ns = await names();
    check("8d Ecco gone from list", !ns.includes("Ecco") && ns.length === 4, `names=${ns.join(",")}`);

    // P7 entry must survive without the party name, total kept.
    await go(page, "/entry/entry-p7");
    await waitText("Stock In · P7");
    const t = await body();
    check(
      "8e P7 detail opens after Ecco deleted, no Ecco, Total qty 11, no money",
      page.url().endsWith("/entry/entry-p7") && !t.includes("Ecco") &&
        /Total qty\s*\n?11/.test(t) && noMoney(t),
      t.replace(/\n+/g, " | ").slice(0, 300)
    );
    await screenshot(page, "party-p7-after-ecco-delete");
    const boot = await apiFetch(page, "/api/bootstrap");
    const p7 = (boot.body?.entries || []).find((e) => e.id === "entry-p7");
    check(
      "8f bootstrap: P7 partyId null, Ecco party removed",
      !!p7 && !p7.partyId && !(boot.body?.parties || []).some((p) => p.id === "party-ecco"),
      `p7.partyId=${JSON.stringify(p7?.partyId ?? null)}`
    );
  });

  // 9. Staff restrictions
  await section("9. Staff view + API attacks", async () => {
    const { context: staffContext, page: staff } = await newPhonePage(browser);
    staff.on("pageerror", (e) => pageErrors.push(`staff: ${e.message}`));
    try {
      await loginAs(staff, "staff");
      await go(staff, "/party");
      await waitText("managed by the owner", staff);
      const text = await body(staff);
      const cs = await cards(staff);
      check("9a owner-only message for staff", /Parties are managed by the owner\./.test(text), text.replace(/\n+/g, " | ").slice(0, 220));
      check("9b no party cards for staff", cs.length === 0, `count=${cs.length}`);
      check(
        "9c no party names/phones/money terms leaked in staff Party tab",
        !/Alto|Amanora|Ecco|4th setup|Sharma|900000000|9812345678/.test(text) && noMoney(text),
        text.replace(/\n+/g, " | ").slice(0, 220)
      );
      await screenshot(staff, "party-staff");

      // Direct party detail URL must also be blocked.
      await go(staff, "/party/party-alto");
      await waitText("managed by the owner", staff);
      const detailText = await body(staff);
      check(
        "9d staff direct /party/party-alto blocked, no leak",
        /managed by the owner/i.test(detailText) && !/Alto|900000000/.test(detailText) && noMoney(detailText),
        detailText.replace(/\n+/g, " | ").slice(0, 220)
      );

      // Permission attacks: party mutations must 403 for staff.
      const post = await apiFetch(staff, "/api/parties", {
        method: "POST",
        body: { businessId: "biz-gd", name: "Staff Hack Party", phone: "9000000099" },
      });
      check("9e staff POST /api/parties → 403", post.status === 403, `got ${post.status} ${JSON.stringify(post.body).slice(0, 120)}`);
      const patch = await apiFetch(staff, "/api/parties/party-alto", {
        method: "PATCH",
        body: { name: "Hacked Alto" },
      });
      check("9f staff PATCH /api/parties/party-alto → 403", patch.status === 403, `got ${patch.status} ${JSON.stringify(patch.body).slice(0, 120)}`);
      const del = await apiFetch(staff, "/api/parties/party-alto", { method: "DELETE" });
      check("9g staff DELETE /api/parties/party-alto → 403", del.status === 403, `got ${del.status} ${JSON.stringify(del.body).slice(0, 120)}`);

      // Staff bootstrap: parties id+name only, no phone/type/businessId.
      const boot = await apiFetch(staff, "/api/bootstrap");
      const parties = boot.body?.parties || [];
      check(
        "9h staff bootstrap 200 with parties present (for entry picker)",
        boot.status === 200 && parties.length > 0,
        `status=${boot.status} count=${parties.length}`
      );
      check(
        "9i staff bootstrap parties are id+name only (no phone)",
        parties.length > 0 &&
          parties.every(
            (p) =>
              JSON.stringify(Object.keys(p).sort()) === JSON.stringify(["id", "name"])
          ),
        `keys=${JSON.stringify(parties.map((p) => Object.keys(p)))}`
      );
      check(
        "9j staff bootstrap leaks no party phone/type/money fields",
        !JSON.stringify(parties).includes("900000000") &&
          parties.every((p) => !("phone" in p) && !("type" in p)) &&
          moneyKeys(boot.body).length === 0,
        JSON.stringify(parties).slice(0, 200)
      );
    } finally {
      await staffContext.close();
    }

    // Owner data untouched by the staff attacks.
    await go(page, "/party");
    await waitText("4 parties · GD");
    const ns = await names();
    check(
      "9k owner list intact after staff attacks (Alto not renamed/deleted, no hack party)",
      ns.includes("Alto") && !ns.some((n) => /Hack/.test(n)) && ns.length === 4,
      `names=${ns.join(",")}`
    );
  });

  // 10. Page errors
  await section("10. Page errors", async () => {
    check("10a no pageerrors during whole run", pageErrors.length === 0, pageErrors.join(" ;; ") || "none");
  });
} finally {
  await browser.close();
}
summary();
