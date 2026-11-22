import { db } from "@/lib/db";
import { likeTerm, newId, normalizeRow, normalizeRows, toDb } from "@/lib/db/rows";
import { sanitizeForPostgrest } from "@/lib/search";

export type AdminCoupon = {
  id: string;
  code: string;
  discount_type: string;
  discount_value: number;
  min_order_amount: number | null;
  max_uses: number | null;
  used_count: number;
  expires_at: string | null;
  is_active: boolean;
  created_at: string;
};

export type CouponInput = {
  code: string;
  discount_type: "percentage" | "fixed";
  discount_value: number;
  min_order_amount: number | null;
  max_uses: number | null;
  expires_at: string | null;
  is_active: boolean;
};

export function validateCoupon(input: CouponInput): string | null {
  if (!input.code.trim()) return "Coupon code is required.";
  if (!Number.isFinite(input.discount_value) || input.discount_value <= 0) return "Discount value must be greater than 0.";
  if (input.discount_type === "percentage" && input.discount_value > 100) return "Percentage discount cannot exceed 100.";
  if (input.min_order_amount !== null && input.min_order_amount < 0) return "Minimum order amount must be 0 or greater.";
  if (input.max_uses !== null && (!Number.isInteger(input.max_uses) || input.max_uses < 1)) return "Max uses must be a whole number of 1 or more.";
  return null;
}

const COUPON_FIELDS = "id, code, discount_type, discount_value, min_order_amount, max_uses, used_count, expires_at, is_active, created_at";
const money = (value: number | null) => (value === null ? null : Number(value).toFixed(2));
const msg = (error: unknown) => (error instanceof Error ? error.message : "DB_ERROR");

export async function getAdminCoupons(search?: string): Promise<{ coupons: AdminCoupon[]; error: string | null }> {
  try {
    const term = search?.trim() ? sanitizeForPostgrest(search) : "";
    const rows = term
      ? await db.query<Record<string, unknown>>(`SELECT ${COUPON_FIELDS} FROM coupons WHERE code LIKE ? ORDER BY created_at DESC`, [likeTerm(term)])
      : await db.query<Record<string, unknown>>(`SELECT ${COUPON_FIELDS} FROM coupons ORDER BY created_at DESC`);
    return { coupons: normalizeRows<AdminCoupon>(rows), error: null };
  } catch (error) {
    return { coupons: [], error: msg(error) };
  }
}

export async function getAdminCouponById(id: string): Promise<AdminCoupon | null> {
  try {
    const row = await db.queryOne<Record<string, unknown>>(`SELECT ${COUPON_FIELDS} FROM coupons WHERE id = ?`, [id]);
    return row ? normalizeRow<AdminCoupon>(row) : null;
  } catch {
    return null;
  }
}

export async function createCoupon(input: CouponInput): Promise<{ id: string | null; error: string | null }> {
  const validationError = validateCoupon(input);
  if (validationError) return { id: null, error: validationError };
  try {
    const id = newId();
    await db.execute(
      "INSERT INTO coupons (id, code, discount_type, discount_value, min_order_amount, max_uses, expires_at, is_active) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      [id, input.code.trim().toUpperCase(), input.discount_type, money(input.discount_value), money(input.min_order_amount), input.max_uses,
        input.expires_at ? toDb(input.expires_at) : null, input.is_active ? 1 : 0]);
    return { id, error: null };
  } catch (error) {
    return { id: null, error: msg(error) };
  }
}

export async function updateCoupon(id: string, input: CouponInput): Promise<{ error: string | null }> {
  const validationError = validateCoupon(input);
  if (validationError) return { error: validationError };
  try {
    await db.execute(
      "UPDATE coupons SET code = ?, discount_type = ?, discount_value = ?, min_order_amount = ?, max_uses = ?, expires_at = ?, is_active = ? WHERE id = ?",
      [input.code.trim().toUpperCase(), input.discount_type, money(input.discount_value), money(input.min_order_amount), input.max_uses,
        input.expires_at ? toDb(input.expires_at) : null, input.is_active ? 1 : 0, id]);
    return { error: null };
  } catch (error) {
    return { error: msg(error) };
  }
}

export async function deleteCoupon(id: string): Promise<{ error: string | null }> {
  try {
    await db.execute("DELETE FROM coupons WHERE id = ?", [id]);
    return { error: null };
  } catch (error) {
    return { error: msg(error) };
  }
}
