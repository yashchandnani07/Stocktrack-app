import { query } from "./db";
import { fail } from "./http";

export async function validateCategory(
  categoryId: string | null,
  businessId: string
): Promise<void> {
  if (!categoryId) return;
  const rows = await query<{ business_id: string }>(
    "select business_id from categories where id = $1",
    [categoryId]
  );
  if (!rows.length || rows[0].business_id !== businessId) {
    fail(400, "Category does not belong to this business.");
  }
}

/** Returns the warehouse name (activity-log snapshot) or fails 400. */
export async function requireBusiness(businessId: string): Promise<string> {
  const rows = await query<{ name: string }>(
    "select name from businesses where id = $1",
    [businessId]
  );
  if (!rows.length) fail(400, "Business not found.");
  return rows[0].name;
}

/**
 * Parse an optional low-stock threshold from a request body value.
 * undefined -> fallback (create: null, patch: existing value);
 * null / "" -> null (no alert); otherwise a number >= 0.
 */
export function parseLowStockThreshold(
  value: unknown,
  fallback: number | null
): number | null {
  if (value === undefined) return fallback;
  if (value === null || value === "") return null;
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n) || n < 0) {
    fail(400, "Low stock alert must be 0 or more.");
  }
  return n;
}
