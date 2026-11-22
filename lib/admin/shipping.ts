import { db, withTransaction } from "@/lib/db";
import { normalizeRows } from "@/lib/db/rows";

export type AdminShippingRate = {
  id: string;
  governorate: string;
  shipping_fee: number;
  is_active: boolean;
};

export async function getAdminShippingRates(): Promise<{ rates: AdminShippingRate[]; error: string | null }> {
  try {
    const rows = await db.query<Record<string, unknown>>("SELECT id, governorate, shipping_fee, is_active FROM shipping_rates ORDER BY governorate ASC");
    return { rates: normalizeRows<AdminShippingRate>(rows), error: null };
  } catch (error) {
    return { rates: [], error: error instanceof Error ? error.message : "DB_ERROR" };
  }
}

// One bulk save from the admin form — each row keeps its own id/governorate,
// only shipping_fee and is_active can change. Applied atomically (all or nothing).
export async function updateShippingRates(
  updates: { id: string; shipping_fee: number; is_active: boolean }[],
): Promise<{ error: string | null }> {
  try {
    await withTransaction(async (tx) => {
      for (const update of updates) {
        await tx.execute("UPDATE shipping_rates SET shipping_fee = ?, is_active = ? WHERE id = ?", [Number(update.shipping_fee).toFixed(2), update.is_active ? 1 : 0, update.id]);
      }
    });
    return { error: null };
  } catch (error) {
    return { error: error instanceof Error ? error.message : "DB_ERROR" };
  }
}
