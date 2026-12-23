import { NextResponse } from "next/server";
import { withTransaction } from "@/lib/server/db";
import { requireOwner } from "@/lib/server/auth";
import { requireBusiness } from "@/lib/server/catalog";
import { fail, handle, num, readBody, reqString, uid } from "@/lib/server/http";
import {
  MAX_IMPORT_ROWS,
  validateImportRows,
  type CsvIssue,
  type ImportSummary,
} from "@/lib/csv";
import { actorName, logActivity } from "@/lib/server/activity";

export const runtime = "nodejs";

/**
 * POST /api/items/import — CSV bulk import (owner only; staff -> 403).
 *
 * Body: { businessId, duplicateMode: "update" | "skip", rows: [...] }
 * Rows are parsed+validated client-side for preview, then re-validated
 * here with the same rules (src/lib/csv.ts). One transaction:
 * auto-create unknown categories, then create/update items.
 * All-or-nothing — a mid-import failure imports nothing.
 *
 * Duplicate match within the business: barcode if it matches an existing
 * item, else case-insensitive name. "update" (default) overwrites
 * category/unit/barcode/low-stock threshold from the file, but
 * opening_stock is only updated when the item has no entries yet
 * (otherwise stock history would be rewritten; counted as stockKept).
 * Pure inventory: no price fields are read or written.
 */
export const POST = handle(async (req) => {
  const user = await requireOwner(req);
  const body = await readBody(req);
  const businessId = reqString(body, "businessId", "Business is required.");
  const duplicateMode = body.duplicateMode === "skip" ? "skip" : "update";
  if (!Array.isArray(body.rows)) fail(400, "No rows to import.");
  if ((body.rows as unknown[]).length > MAX_IMPORT_ROWS) {
    fail(
      400,
      `Too many rows. Import at most ${MAX_IMPORT_ROWS.toLocaleString("en-IN")} rows at a time.`
    );
  }
  const businessName = await requireBusiness(businessId);

  const { rows, issues } = validateImportRows(body.rows);
  const summary: ImportSummary = {
    created: 0,
    updated: 0,
    skipped: issues.length,
    stockKept: 0,
    categoriesCreated: 0,
    categoryNames: [],
    issues: [...issues],
  };
  if (!rows.length) {
    return NextResponse.json({ ok: true, ...summary });
  }

  await withTransaction(async (client) => {
    await client.query("select pg_advisory_xact_lock(hashtext($1))", [
      businessId,
    ]);

    const { rows: categoryRows } = await client.query(
      "select id, name from categories where business_id = $1",
      [businessId]
    );
    const categoryIdByLowerName = new Map<string, string>(
      categoryRows.map((c: { id: string; name: string }) => [
        c.name.toLowerCase(),
        c.id,
      ])
    );

    const { rows: itemRows } = await client.query(
      `select i.id, i.name, i.barcode, i.opening_stock,
              exists (select 1 from entry_lines l where l.item_id = i.id)
                as has_entries
         from items i where i.business_id = $1`,
      [businessId]
    );
    interface ExistingItem {
      id: string;
      name: string;
      barcode: string;
      openingStock: number;
      hasEntries: boolean;
    }
    const byName = new Map<string, ExistingItem>();
    const byBarcode = new Map<string, ExistingItem>();
    for (const r of itemRows) {
      const item: ExistingItem = {
        id: r.id,
        name: r.name,
        barcode: r.barcode,
        openingStock: num(r.opening_stock),
        hasEntries: !!r.has_entries,
      };
      byName.set(item.name.toLowerCase(), item);
      if (item.barcode && !byBarcode.has(item.barcode)) {
        byBarcode.set(item.barcode, item);
      }
    }

    for (const row of rows) {
      // Category auto-create (case-insensitive reuse).
      let categoryId: string | null = null;
      if (row.category) {
        const key = row.category.toLowerCase();
        categoryId = categoryIdByLowerName.get(key) ?? null;
        if (!categoryId) {
          categoryId = uid("cat");
          await client.query(
            "insert into categories (id, business_id, name) values ($1, $2, $3)",
            [categoryId, businessId, row.category]
          );
          categoryIdByLowerName.set(key, categoryId);
          summary.categoriesCreated += 1;
          summary.categoryNames.push(row.category);
        }
      }

      const existing =
        (row.barcode ? byBarcode.get(row.barcode) : undefined) ??
        byName.get(row.name.toLowerCase());

      if (!existing) {
        const id = uid("item");
        await client.query(
          `insert into items
             (id, business_id, category_id, name, barcode, unit,
              opening_stock, low_stock_threshold)
           values ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [
            id,
            businessId,
            categoryId,
            row.name,
            row.barcode,
            row.unit,
            row.openingStock,
            row.lowStockThreshold,
          ]
        );
        const created: ExistingItem = {
          id,
          name: row.name,
          barcode: row.barcode,
          openingStock: row.openingStock,
          hasEntries: false,
        };
        byName.set(row.name.toLowerCase(), created);
        if (row.barcode) byBarcode.set(row.barcode, created);
        summary.created += 1;
        continue;
      }

      if (duplicateMode === "skip") {
        summary.skipped += 1;
        continue;
      }

      // Renaming onto another item's name would break name uniqueness.
      const nameOwner = byName.get(row.name.toLowerCase());
      if (nameOwner && nameOwner.id !== existing.id) {
        summary.skipped += 1;
        summary.issues.push({
          rowNumber: row.rowNumber,
          reason: `name "${row.name}" is already used by another item`,
        } satisfies CsvIssue);
        continue;
      }

      const keepStock =
        existing.hasEntries && row.openingStock !== existing.openingStock;
      if (keepStock) summary.stockKept += 1;
      await client.query(
        `update items set name = $1, category_id = $2, barcode = $3,
                unit = $4, opening_stock = $5, low_stock_threshold = $6
          where id = $7`,
        [
          row.name,
          categoryId,
          row.barcode,
          row.unit,
          keepStock ? existing.openingStock : row.openingStock,
          row.lowStockThreshold,
          existing.id,
        ]
      );
      // Keep match maps current for later rows.
      byName.delete(existing.name.toLowerCase());
      if (existing.barcode && byBarcode.get(existing.barcode)?.id === existing.id) {
        byBarcode.delete(existing.barcode);
      }
      existing.name = row.name;
      existing.barcode = row.barcode;
      if (!keepStock) existing.openingStock = row.openingStock;
      byName.set(row.name.toLowerCase(), existing);
      if (row.barcode) byBarcode.set(row.barcode, existing);
      summary.updated += 1;
    }

    // One activity row for the whole import, same transaction: the
    // per-item/category creates and updates inside are covered by
    // this row's counts (not logged one by one). An import with no
    // valid rows returns earlier and writes nothing, so it is not
    // logged.
    await logActivity(client, user, {
      action: "import.csv",
      entityType: "import",
      entityId: businessId,
      entityLabel: businessName,
      businessId,
      businessName,
      summary:
        `${actorName(user)} imported items from CSV · ${businessName} · ` +
        `${summary.created + summary.updated} items ` +
        `(${summary.created} new, ${summary.updated} updated)`,
      detail: [
        summary.skipped ? `${summary.skipped} rows skipped` : null,
        summary.categoriesCreated
          ? `${summary.categoriesCreated} ${summary.categoriesCreated === 1 ? "category" : "categories"} created: ${summary.categoryNames.join(", ")}`
          : null,
        summary.stockKept
          ? `${summary.stockKept} opening stocks kept (items already in use)`
          : null,
        duplicateMode === "skip" ? "Duplicates skipped" : null,
      ]
        .filter(Boolean)
        .join(" · "),
      metadata: {
        created: summary.created,
        updated: summary.updated,
        skipped: summary.skipped,
        stockKept: summary.stockKept,
        categoriesCreated: summary.categoriesCreated,
        duplicateMode,
      },
    });
  });

  summary.issues.sort((a, b) => a.rowNumber - b.rowNumber);
  return NextResponse.json({ ok: true, ...summary });
});
