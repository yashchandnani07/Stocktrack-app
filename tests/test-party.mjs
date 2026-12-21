// StockTrack Party tests — DB-backed app, phone width (390px), real clicks.
//
// Covers: owner party list with purchased/sold totals matching the seed
// (scripts/seed.mjs), party detail + entries, add/edit/delete party
// (persisted via API), quick New Purchase / New Sale from a party,
// GD vs Glow party lists, and staff restrictions (owner-only Party tab,
// no names/money leaked, party mutations 403, bootstrap parties id+name
// only).
//
// Seed totals (GD): Alto purchased ₹3,780 (P6: 10×210 + 12×140), sold ₹0;
// Ecco purchased ₹2,920 (P7: 6×220 + 5×320), sold ₹0; Amanora sold ₹3,494
// (S41: 2×749 + 4×499), purchased ₹0; 4th setup sold ₹700 (S42: 2×350),
// purchased ₹0 (its store_out does not count), 2 entries; missing ₹0/₹0.
// Glow: Alto purchased ₹1,600 (P3: 10×160), sold ₹0.
//
// Run (see README "Tests"): seed the party test DB, start the server
// against it, then:
//   STOCKTRACK_URL=http://localhost:3605 node tests/test-party.mjs
// Logins come from TEST_OWNER_ID/PASSWORD + TEST_STAFF_ID/PASSWORD env.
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
  await p.waitForFunction(
    (t) => document.body.innerText.includes(t),
    text,
    { timeout: 15000 }
  );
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
    // [type, purchased, sold, entries]
    const want = {
      "4th setup": ["Customer", "₹0", "₹700", "2"],
      Alto: ["Supplier", "₹3,780", "₹0", "1"],
      Amanora: ["Customer", "₹0", "₹3,494", "1"],
      Ecco: ["Supplier", "₹2,920", "₹0", "1"],
      missing: ["Both", "₹0", "₹0", "0"],
    };
    for (const [n, [type, purchased, sold, entries]] of Object.entries(want)) {
      const t = byName[n] || "";
      check(
        `1c ${n}: ${type}, purchased ${purchased}, sold ${sold}, ${entries} entries`,
        t.includes(type) &&
          new RegExp(`PURCHASED\\s*\\n${purchased.replace("₹", "₹")}\\b`).test(t) &&
          new RegExp(`SOLD\\s*\\n${sold}\\b`).test(t) &&
          new RegExp(`ENTRIES\\s*\\n${entries}\\b`).test(t),
        t.replace(/\n+/g, " | ").slice(0, 200) || "CARD MISSING"
      );
    }
    check(
      "1d owner sees party phone on card (Alto)",
      (byName["Alto"] || "").includes("9000000002"),
      (byName["Alto"] || "").replace(/\n+/g, " | ").slice(0, 160)
    );
    await screenshot(page, "party-list");
  });

  // 2. Search + chips + empty state
  await section("2. Search + type chips", async () => {
    const search = page.getByPlaceholder(/Search by name or phone/);
    await search.fill("alto");
    await page.waitForTimeout(450);
    let ns = await names();
    check("2a search 'alto' → 1 result (Alto)", ns.length === 1 && ns[0] === "Alto", `names=${ns.join(",")}`);
    await search.fill("9000000003");
    await page.waitForTimeout(450);
    ns = await names();
    check("2b search by phone → Amanora", ns.length === 1 && ns[0] === "Amanora", `names=${ns.join(",")}`);
    await search.fill("");
    await page.waitForTimeout(350);
    await page.getByRole("button", { name: "Suppliers", exact: true }).click();
    await page.waitForTimeout(450);
    ns = await names();
    check(
      "2c Suppliers chip = Alto, Ecco, missing(both)",
      JSON.stringify([...ns].sort()) === JSON.stringify(["Alto", "Ecco", "missing"]),
      `names=${ns.join(",")}`
    );
    await page.getByRole("button", { name: "Customers", exact: true }).click();
    await page.waitForTimeout(450);
    ns = await names();
    check(
      "2d Customers chip = 4th setup, Amanora, missing(both)",
      JSON.stringify([...ns].sort()) === JSON.stringify(["4th setup", "Amanora", "missing"]),
      `names=${ns.join(",")}`
    );
    await page.getByRole("button", { name: "All", exact: true }).click();
    await page.waitForTimeout(450);
    ns = await names();
    check("2e All chip back to 5", ns.length === 5, `names=${ns.join(",")}`);

    await search.fill("zzzznope123");
    await page.waitForTimeout(500);
    const text = await body();
    check("2f empty search message shown", /No matching parties/i.test(text));
    check("2g zero cards in empty state", (await cards()).length === 0);
    await screenshot(page, "party-empty-search");
    await search.fill("");
    await page.waitForTimeout(400);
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
      "3b Glow Alto purchased ₹1,600 / sold ₹0",
      /PURCHASED\s*\n₹1,600\b/.test(cs[0]?.text || "") &&
        /SOLD\s*\n₹0\b/.test(cs[0]?.text || ""),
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
    await page.waitForTimeout(500);
    await page.getByPlaceholder("e.g. Alto").fill("Sharma Traders");
    await page.getByPlaceholder(/98765/).fill("9812345678");
    await page.locator('button:text-is("Supplier")').click();
    await page.waitForTimeout(250);
    await screenshot(page, "party-add-form");
    await page.getByRole("button", { name: "Save Party" }).click();
    await waitText("Sharma Traders");
    await page.waitForTimeout(400);
    const cs = await cards();
    const sharma = cs.find((c) => c.name === "Sharma Traders");
    check("4a Sharma Traders appears in list", !!sharma, `names=${cs.map((c) => c.name).join(",")}`);
    check(
      "4b Sharma card: phone + Supplier + ₹0/₹0",
      !!sharma &&
        sharma.text.includes("9812345678") &&
        sharma.text.includes("Supplier") &&
        /PURCHASED\s*\n₹0\b/.test(sharma.text) &&
        /SOLD\s*\n₹0\b/.test(sharma.text),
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
      "4e owner bootstrap has Sharma with phone+type",
      boot.status === 200 && inBoot?.phone === "9812345678" && inBoot?.type === "supplier",
      `status=${boot.status} party=${JSON.stringify(inBoot ?? null)}`
    );
  });

  // 5. Party detail + entries
  await section("5. Alto detail + entries", async () => {
    await page.locator('a[href="/party/party-alto"]').click();
    await waitText("TOTAL PURCHASE");
    const text = await body();
    check("5a URL is /party/party-alto", page.url().endsWith("/party/party-alto"), page.url());
    check(
      "5b summary TOTAL PURCHASE ₹3,780 / TOTAL SALE ₹0 / ENTRIES 1",
      /TOTAL PURCHASE\s*\n₹3,780/.test(text) &&
        /TOTAL SALE\s*\n₹0\b/.test(text) &&
        /ENTRIES\s*\n1\b/.test(text),
      text.replace(/\n+/g, " | ").slice(0, 300)
    );
    check(
      "5c entries list contains Purchase · P6 ₹3,780",
      text.includes("Purchase · P6") && text.includes("₹3,780")
    );
    check("5d detail shows phone + Supplier pill", text.includes("9000000002") && text.includes("Supplier"));
    await screenshot(page, "party-detail");
    await page.locator('a[href="/entry/entry-p6"]').click();
    await page.waitForFunction(
      () => location.pathname === "/entry/entry-p6",
      null,
      { timeout: 15000 }
    );
    await waitText("Purchase · P6");
    const t2 = await body();
    check("5e tap P6 → entry detail opens", page.url().endsWith("/entry/entry-p6"), page.url());
    check(
      "5f P6 detail: party Alto, total ₹3,780",
      t2.includes("Alto") && t2.includes("₹3,780"),
      t2.replace(/\n+/g, " | ").slice(0, 260)
    );
  });

  // 6. Quick New Purchase / New Sale from party
  await section("6. Quick New Purchase / New Sale from party", async () => {
    await go(page, "/party/party-alto");
    await waitText("New Purchase");
    await page.getByRole("link", { name: "New Purchase" }).click();
    await waitText("New Purchase Entry");
    let text = await body();
    check(
      "6a New Purchase lands on purchase form for Alto",
      page.url().includes("/entry/new") &&
        page.url().includes("type=purchase") &&
        page.url().includes("party=party-alto"),
      page.url()
    );
    check(
      "6b Alto preselected (Alto chip + Clear party)",
      (await page.locator('button:has-text("Alto")').count()) >= 1 &&
        text.includes("Clear party"),
      text.replace(/\n+/g, " | ").slice(0, 240)
    );
    await screenshot(page, "party-new-purchase");

    await go(page, "/party/party-amanora");
    await waitText("New Sale");
    await page.getByRole("link", { name: "New Sale" }).click();
    await waitText("New Sale / Bill");
    text = await body();
    check(
      "6c New Sale lands on sale form for Amanora",
      page.url().includes("/entry/new") &&
        page.url().includes("type=sale") &&
        page.url().includes("party=party-amanora"),
      page.url()
    );
    check(
      "6d Amanora preselected (Amanora chip + Clear party)",
      (await page.locator('button:has-text("Amanora")').count()) >= 1 &&
        text.includes("Clear party"),
      text.replace(/\n+/g, " | ").slice(0, 240)
    );
    await screenshot(page, "party-new-sale");
  });

  // 7. Edit party
  await section("7. Edit party", async () => {
    await go(page, "/party");
    await waitText("Sharma Traders");
    const sharma = (await cards()).find((c) => c.name === "Sharma Traders");
    check("7a Sharma card found to edit", !!sharma, sharma?.href || "");
    if (!sharma) return;
    await page.locator(`a[href="${sharma.href}"]`).click();
    await waitText("Sharma Traders");
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    await page.waitForTimeout(500);
    const nameInput = page.getByPlaceholder("e.g. Alto");
    check(
      "7b edit form prefilled 'Sharma Traders' + phone",
      (await nameInput.inputValue()) === "Sharma Traders" &&
        (await page.getByPlaceholder(/98765/).inputValue()) === "9812345678",
      await nameInput.inputValue()
    );
    await nameInput.fill("Sharma Traders 2");
    await page.locator('button:text-is("Both")').click();
    await page.waitForTimeout(250);
    await page.getByRole("button", { name: "Save Changes" }).click();
    await waitText("Sharma Traders 2");
    await go(page, "/party");
    await waitText("Sharma Traders 2");
    const cs = await cards();
    const renamed = cs.find((c) => c.name === "Sharma Traders 2");
    check("7c list shows 'Sharma Traders 2' after reload", !!renamed, `names=${cs.map((c) => c.name).join(",")}`);
    check(
      "7d renamed card type = Both, old name gone",
      !!renamed && renamed.text.includes("Both") && !cs.some((c) => c.name === "Sharma Traders"),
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
      await page.waitForTimeout(500);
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
    await waitText("Purchase · P7");
    const t = await body();
    check(
      "8e P7 detail opens after Ecco deleted, no Ecco, total ₹2,920",
      page.url().endsWith("/entry/entry-p7") && !t.includes("Ecco") && t.includes("₹2,920"),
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
        "9c no party names/money/phones leaked in staff Party tab",
        !/Alto|Amanora|Ecco|4th setup|Sharma|₹|900000000|9812345678/.test(text),
        text.replace(/\n+/g, " | ").slice(0, 220)
      );
      await screenshot(staff, "party-staff");

      // Direct party detail URL must also be blocked.
      await go(staff, "/party/party-alto");
      await waitText("managed by the owner", staff);
      const detailText = await body(staff);
      check(
        "9d staff direct /party/party-alto blocked, no leak",
        /managed by the owner/i.test(detailText) && !/Alto|₹|900000000/.test(detailText),
        detailText.replace(/\n+/g, " | ").slice(0, 220)
      );

      // Permission attacks: party mutations must 403 for staff.
      const post = await apiFetch(staff, "/api/parties", {
        method: "POST",
        body: { businessId: "biz-gd", name: "Staff Hack Party", phone: "9000000099", type: "supplier" },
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
        "9j staff bootstrap leaks no party phone/money fields",
        !JSON.stringify(parties).includes("900000000") &&
          parties.every((p) => !("phone" in p) && !("type" in p)),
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
