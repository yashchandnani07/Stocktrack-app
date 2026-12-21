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

export async function requireBusiness(businessId: string): Promise<void> {
  const rows = await query("select id from businesses where id = $1", [businessId]);
  if (!rows.length) fail(400, "Business not found.");
}
