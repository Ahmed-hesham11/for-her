import { db, withTransaction } from "@/lib/db";
import { likeTerm, newId, normalizeRow, normalizeRows } from "@/lib/db/rows";
import { sanitizeForPostgrest } from "@/lib/search";

export type AdminSupplier = {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
  address: string | null;
  notes: string | null;
  is_active: boolean;
  created_at: string;
};

export type SupplierInput = {
  name: string;
  phone: string;
  email: string;
  address: string;
  notes: string;
  is_active: boolean;
};

const SUPPLIER_FIELDS = "id, name, phone, email, address, notes, is_active, created_at";

export async function getAdminSuppliers(search?: string): Promise<{ suppliers: AdminSupplier[]; error: string | null }> {
  try {
    const term = search?.trim() ? sanitizeForPostgrest(search) : "";
    const rows = term
      ? await db.query<Record<string, unknown>>(`SELECT ${SUPPLIER_FIELDS} FROM suppliers WHERE name LIKE ? ORDER BY name ASC`, [likeTerm(term)])
      : await db.query<Record<string, unknown>>(`SELECT ${SUPPLIER_FIELDS} FROM suppliers ORDER BY name ASC`);
    return { suppliers: normalizeRows<AdminSupplier>(rows), error: null };
  } catch (error) {
    return { suppliers: [], error: error instanceof Error ? error.message : "DB_ERROR" };
  }
}

export async function getAdminSupplierById(id: string): Promise<AdminSupplier | null> {
  try {
    const row = await db.queryOne<Record<string, unknown>>(`SELECT ${SUPPLIER_FIELDS} FROM suppliers WHERE id = ?`, [id]);
    return row ? normalizeRow<AdminSupplier>(row) : null;
  } catch {
    return null;
  }
}

export async function createSupplier(input: SupplierInput): Promise<{ id: string | null; error: string | null }> {
  try {
    const id = newId();
    await db.execute(
      "INSERT INTO suppliers (id, name, phone, email, address, notes, is_active) VALUES (?, ?, ?, ?, ?, ?, ?)",
      [id, input.name, input.phone || null, input.email || null, input.address || null, input.notes || null, input.is_active ? 1 : 0]);
    return { id, error: null };
  } catch (error) {
    return { id: null, error: error instanceof Error ? error.message : "DB_ERROR" };
  }
}

export async function updateSupplier(id: string, input: SupplierInput): Promise<{ error: string | null }> {
  try {
    await db.execute(
      "UPDATE suppliers SET name = ?, phone = ?, email = ?, address = ?, notes = ?, is_active = ? WHERE id = ?",
      [input.name, input.phone || null, input.email || null, input.address || null, input.notes || null, input.is_active ? 1 : 0, id]);
    return { error: null };
  } catch (error) {
    return { error: error instanceof Error ? error.message : "DB_ERROR" };
  }
}

// Products switched off by a termination are remembered in store_settings
// (one row per terminated supplier, a JSON array of product ids) so that
// restoring the supplier re-enables exactly those — never a product the admin
// had hidden for some other reason. No schema change needed.
const TERMINATION_PREFIX = "supplier_term:";
const MAX_SETTING_LENGTH = 60000;
type Tx = Parameters<Parameters<typeof withTransaction>[0]>[0];

const inList = (ids: string[]) => ids.map(() => "?").join(",");

const NOT_FOUND = "SUPPLIER_NOT_FOUND";
const TOO_MANY = "TOO_MANY_PRODUCTS";

async function saveTerminationRecord(tx: Tx, name: string, ids: string[]) {
  if (ids.length === 0) {
    await tx.execute("DELETE FROM store_settings WHERE name = ?", [name]);
    return;
  }
  const value = JSON.stringify(ids);
  await tx.execute("INSERT INTO store_settings (name, value) VALUES (?, ?) ON DUPLICATE KEY UPDATE value = VALUES(value)", [name, value]);
}

function parseIds(value: string): string[] {
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

// Ends the contract with a supplier: the supplier goes inactive and so does
// every product it supplies, EXCEPT products that another still-active
// supplier also supplies (those keep selling). Runs in one transaction.
export async function terminateSupplier(id: string): Promise<{ deactivated: number; kept: number; error: string | null }> {
  try {
    return await withTransaction(async (tx) => {
      const supplier = await tx.queryOne<{ is_active: number }>("SELECT is_active FROM suppliers WHERE id = ?", [id]);
      const wasActive = supplier?.is_active ?? 1;
      if (!supplier) return { deactivated: 0, kept: 0, error: NOT_FOUND };
      await tx.execute("UPDATE suppliers SET is_active = 0 WHERE id = ?", [id]);

      // Products of this supplier with no OTHER active supplier.
      const exclusive = await tx.query<{ product_id: string; is_active: number }>(
        `SELECT sp.product_id, p.is_active FROM supplier_products sp JOIN products p ON p.id = sp.product_id
          WHERE sp.supplier_id = ?
            AND NOT EXISTS (
              SELECT 1 FROM supplier_products o JOIN suppliers s ON s.id = o.supplier_id
               WHERE o.product_id = sp.product_id AND o.supplier_id <> sp.supplier_id AND s.is_active = 1)`,
        [id]);
      const total = (await tx.queryOne<{ n: number }>("SELECT COUNT(*) AS n FROM supplier_products WHERE supplier_id = ?", [id]))?.n ?? 0;

      if (exclusive.length > 0) {
        // Remember only the ones that were live until now.
        const name = TERMINATION_PREFIX + id;
        const previous = await tx.queryOne<{ value: string }>("SELECT value FROM store_settings WHERE name = ?", [name]);
        const remembered = new Set(previous ? parseIds(previous.value) : []);
        for (const row of exclusive) if (Number(row.is_active) === 1) remembered.add(row.product_id);
        // Too long to store -> refuse BEFORE changing anything (the supplier flip above is rolled back too).
        if (JSON.stringify([...remembered]).length > MAX_SETTING_LENGTH) {
          await tx.execute("UPDATE suppliers SET is_active = ? WHERE id = ?", [wasActive, id]);
          return { deactivated: 0, kept: 0, error: TOO_MANY };
        }
        const ids = exclusive.map((row) => row.product_id);
        await tx.execute(`UPDATE products SET is_active = 0, updated_at = CURRENT_TIMESTAMP(3) WHERE id IN (${inList(ids)})`, ids);
        await saveTerminationRecord(tx, name, [...remembered]);
      }
      return { deactivated: exclusive.length, kept: Number(total) - exclusive.length, error: null };
    });
  } catch (error) {
    return { deactivated: 0, kept: 0, error: error instanceof Error ? error.message : "DB_ERROR" };
  }
}

// Reverses terminateSupplier: the supplier is active again and so are the
// products that the termination switched off (including ones that were kept
// alive by this supplier when ANOTHER supplier's contract ended).
export async function restoreSupplier(id: string): Promise<{ reactivated: number; error: string | null }> {
  try {
    return await withTransaction(async (tx) => {
      const supplier = await tx.queryOne("SELECT id FROM suppliers WHERE id = ?", [id]);
      if (!supplier) return { reactivated: 0, error: NOT_FOUND };
      await tx.execute("UPDATE suppliers SET is_active = 1 WHERE id = ?", [id]);

      const records = await tx.query<{ name: string; value: string }>("SELECT name, value FROM store_settings WHERE name LIKE ?", [TERMINATION_PREFIX + "%"]);
      const linked = new Set((await tx.query<{ product_id: string }>("SELECT product_id FROM supplier_products WHERE supplier_id = ?", [id])).map((row) => row.product_id));
      const own = TERMINATION_PREFIX + id;

      const toActivate = new Set<string>();
      for (const record of records) {
        for (const productId of parseIds(record.value)) {
          if (record.name === own || linked.has(productId)) toActivate.add(productId);
        }
      }

      if (toActivate.size > 0) {
        const ids = [...toActivate];
        await tx.execute(`UPDATE products SET is_active = 1, updated_at = CURRENT_TIMESTAMP(3) WHERE id IN (${inList(ids)})`, ids);
        for (const record of records) {
          const left = parseIds(record.value).filter((productId) => !toActivate.has(productId));
          await saveTerminationRecord(tx, record.name, left);
        }
      }
      return { reactivated: toActivate.size, error: null };
    });
  } catch (error) {
    return { reactivated: 0, error: error instanceof Error ? error.message : "DB_ERROR" };
  }
}
