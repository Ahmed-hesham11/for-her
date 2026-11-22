import { db } from "@/lib/db";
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
