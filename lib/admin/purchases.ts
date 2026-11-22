import { BusinessError, db, withTransaction } from "@/lib/db";
import { fromCents, likeTerm, marks, newId, normalizeRow, normalizeRows, toCents } from "@/lib/db/rows";
import { sanitizeForPostgrest } from "@/lib/search";

export const PURCHASE_STATUSES = ["pending", "received", "cancelled"] as const;

export type AdminPurchaseListItem = {
  id: string;
  purchase_number: number | null;
  purchase_date: string;
  supplier_name: string;
  total_amount: number;
  status: string;
  created_at: string;
};

export type AdminPurchaseDetail = AdminPurchaseListItem & {
  supplier_id: string;
  notes: string | null;
};

export type AdminPurchaseItem = {
  id: string;
  product_id: string;
  product_name: string;
  quantity: number;
  unit_cost: number;
  total_cost: number;
};

type PurchaseRow = {
  id: string;
  supplier_id: string;
  purchase_number: number | null;
  purchase_date: string;
  total_amount: number;
  status: string;
  notes: string | null;
  created_at: string;
  supplier_name: string | null;
};

const PURCHASE_SELECT = `SELECT p.id, p.supplier_id, p.purchase_number, p.purchase_date, p.total_amount, p.status, p.notes, p.created_at, s.name AS supplier_name
  FROM purchases p LEFT JOIN suppliers s ON s.id = p.supplier_id`;

export async function getAdminPurchases(
  params: { status?: string; search?: string; page?: number; pageSize?: number } = {},
): Promise<{ purchases: AdminPurchaseListItem[]; total: number; page: number; pageSize: number; error: string | null }> {
  const page = Math.max(1, params.page ?? 1);
  const pageSize = params.pageSize ?? 20;

  try {
    const where: string[] = [];
    const values: unknown[] = [];
    if (params.status) { where.push("p.status = ?"); values.push(params.status); }

    // Search by supplier name or purchase number.
    const term = sanitizeForPostgrest(params.search ?? "");
    if (term) {
      const matched = await db.query<{ id: string }>("SELECT id FROM suppliers WHERE name LIKE ? LIMIT 200", [likeTerm(term)]);
      const conditions: string[] = [];
      if (matched.length > 0) { conditions.push(`p.supplier_id IN (${marks(matched.length)})`); values.push(...matched.map((m) => m.id)); }
      const numeric = Number(term);
      if (Number.isInteger(numeric)) { conditions.push("p.purchase_number = ?"); values.push(numeric); }
      if (conditions.length === 0) return { purchases: [], total: 0, page, pageSize, error: null };
      where.push(`(${conditions.join(" OR ")})`);
    }
    const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";

    const [rows, total] = await Promise.all([
      db.query<Record<string, unknown>>(`${PURCHASE_SELECT} ${clause} ORDER BY p.created_at DESC, p.id LIMIT ? OFFSET ?`, [...values, pageSize, (page - 1) * pageSize]),
      db.queryOne<{ n: string | number }>(`SELECT COUNT(*) AS n FROM purchases p ${clause}`, values),
    ]);

    const purchases = normalizeRows<PurchaseRow>(rows).map((row) => ({
      id: row.id,
      purchase_number: row.purchase_number,
      purchase_date: row.purchase_date,
      supplier_name: row.supplier_name ?? "Unknown supplier",
      total_amount: Number(row.total_amount),
      status: row.status,
      created_at: row.created_at,
    }));
    return { purchases, total: Number(total?.n ?? 0), page, pageSize, error: null };
  } catch (error) {
    return { purchases: [], total: 0, page, pageSize, error: error instanceof Error ? error.message : "DB_ERROR" };
  }
}

export async function getAdminPurchaseById(id: string): Promise<{ purchase: AdminPurchaseDetail; items: AdminPurchaseItem[] } | null> {
  try {
    const data = await db.queryOne<Record<string, unknown>>(`${PURCHASE_SELECT} WHERE p.id = ?`, [id]);
    if (!data) return null;

    const row = normalizeRow<PurchaseRow>(data);
    const purchase: AdminPurchaseDetail = {
      id: row.id,
      supplier_id: row.supplier_id,
      purchase_number: row.purchase_number,
      purchase_date: row.purchase_date,
      supplier_name: row.supplier_name ?? "Unknown supplier",
      total_amount: Number(row.total_amount),
      status: row.status,
      notes: row.notes,
      created_at: row.created_at,
    };

    const items = await db.query<{ id: string; product_id: string; quantity: number; unit_cost: string; total_cost: string; product_name: string | null }>(
      `SELECT i.id, i.product_id, i.quantity, i.unit_cost, i.total_cost, p.name AS product_name
         FROM purchase_items i LEFT JOIN products p ON p.id = i.product_id WHERE i.purchase_id = ?`, [id]);

    return {
      purchase,
      items: items.map((item) => ({
        id: item.id,
        product_id: item.product_id,
        product_name: item.product_name ?? "Unknown product",
        quantity: Number(item.quantity),
        unit_cost: Number(item.unit_cost),
        total_cost: Number(item.total_cost),
      })),
    };
  } catch {
    return null;
  }
}

export type SuppliedProduct = {
  product_id: string;
  product_name: string;
  is_active: boolean;
  total_quantity: number;
  purchase_count: number;
  last_purchase_date: string;
  // The supplier's current agreed price for this product (supplier_products);
  // null when the product is only known from past purchases.
  purchase_price: number | null;
};

// A supplier's product list is the union of products linked to it
// (supplier_products) and products derived from purchase history (distinct
// products across every purchase placed with that supplier).
export async function getProductsSuppliedBySupplier(supplierId: string): Promise<{ products: SuppliedProduct[]; error: string | null }> {
  try {
    const purchases = await db.query<{ id: string; purchase_date: string }>("SELECT id, purchase_date FROM purchases WHERE supplier_id = ?", [supplierId]);
    const purchaseDateById = new Map(purchases.map((row) => [row.id, String(row.purchase_date)]));
    const purchaseIds = Array.from(purchaseDateById.keys());

    const items = purchaseIds.length === 0
      ? []
      : await db.query<{ purchase_id: string; product_id: string; quantity: number; name: string | null; is_active: number | null }>(
          `SELECT i.purchase_id, i.product_id, i.quantity, p.name, p.is_active FROM purchase_items i
             LEFT JOIN products p ON p.id = i.product_id WHERE i.purchase_id IN (${marks(purchaseIds.length)})`, purchaseIds);

    const byProduct = new Map<string, SuppliedProduct>();
    const purchaseIdsByProduct = new Map<string, Set<string>>();

    for (const row of items) {
      if (row.name === null) continue;
      const purchaseDate = purchaseDateById.get(row.purchase_id) ?? "";
      const existing = byProduct.get(row.product_id);
      if (existing) {
        existing.total_quantity += Number(row.quantity);
        if (purchaseDate > existing.last_purchase_date) existing.last_purchase_date = purchaseDate;
      } else {
        byProduct.set(row.product_id, {
          product_id: row.product_id,
          product_name: row.name,
          is_active: Boolean(row.is_active),
          total_quantity: Number(row.quantity),
          purchase_count: 0,
          last_purchase_date: purchaseDate,
          purchase_price: null,
        });
      }
      const purchaseSet = purchaseIdsByProduct.get(row.product_id) ?? new Set<string>();
      purchaseSet.add(row.purchase_id);
      purchaseIdsByProduct.set(row.product_id, purchaseSet);
    }

    const linked = await db.query<{ product_id: string; purchase_price: string; name: string | null; is_active: number | null }>(
      `SELECT sp.product_id, sp.purchase_price, p.name, p.is_active FROM supplier_products sp
         LEFT JOIN products p ON p.id = sp.product_id WHERE sp.supplier_id = ?`, [supplierId]);
    for (const row of linked) {
      const price = Number(row.purchase_price);
      const existing = byProduct.get(row.product_id);
      if (existing) {
        existing.purchase_price = price;
        continue;
      }
      if (row.name === null) continue;
      byProduct.set(row.product_id, {
        product_id: row.product_id,
        product_name: row.name,
        is_active: Boolean(row.is_active),
        total_quantity: 0,
        purchase_count: 0,
        last_purchase_date: "",
        purchase_price: price,
      });
    }

    const products = Array.from(byProduct.values()).map((product) => ({
      ...product,
      purchase_count: purchaseIdsByProduct.get(product.product_id)?.size ?? 0,
    }));
    products.sort((a, b) => b.last_purchase_date.localeCompare(a.last_purchase_date));

    return { products, error: null };
  } catch (error) {
    return { products: [], error: error instanceof Error ? error.message : "DB_ERROR" };
  }
}

export type NewPurchaseItem = { product_id: string; quantity: number; unit_cost: number };

// Which products each supplier is linked to, and at what current price. Used
// by the purchase form to flag linked products and pre-fill the unit cost.
export type SupplierProductLink = { supplier_id: string; product_id: string; purchase_price: number };

export async function getSupplierProductLinks(): Promise<SupplierProductLink[]> {
  try {
    const rows = await db.query<SupplierProductLink>("SELECT supplier_id, product_id, purchase_price FROM supplier_products");
    return rows.map((row) => ({ ...row, purchase_price: Number(row.purchase_price) }));
  } catch {
    return [];
  }
}

export async function createPurchase(
  input: { supplier_id: string; purchase_date: string; notes: string; items: NewPurchaseItem[] },
): Promise<{ id: string | null; error: string | null }> {
  if (!input.supplier_id) return { id: null, error: "Supplier is required." };
  if (input.items.length === 0) return { id: null, error: "Add at least one product line." };
  if (input.items.some((item) => !item.product_id || !Number.isInteger(item.quantity) || item.quantity < 1 || !Number.isFinite(item.unit_cost) || item.unit_cost < 0)) {
    return { id: null, error: "Each line needs a product, a whole quantity of at least 1, and a non-negative unit cost." };
  }
  // Unit costs are stored with two decimals; round here so a float like 10.100000000000001 never reaches the database.
  const items = input.items.map((item) => ({ ...item, unit_cost: Math.round(item.unit_cost * 100) / 100 }));

  try {
    const id = await withTransaction(async (tx) => {
      // Port of admin_create_purchase: validate every line first, then insert as 'received' and add stock.
      if (items.length === 0) throw new BusinessError("EMPTY_ITEMS");
      // Lock every product row FIRST, in id order. Without this, inserting purchase_items (a foreign key to products takes a
      // shared lock) followed by UPDATE products (exclusive lock) is a lock upgrade that deadlocks under concurrency.
      const productIds = [...new Set(items.map((item) => item.product_id))].filter((id) => /^[0-9a-f-]{36}$/i.test(id)).sort();
      const found = new Set<string>();
      if (productIds.length) {
        for (const row of await tx.query<{ id: string }>(`SELECT id FROM products WHERE id IN (${marks(productIds.length)}) ORDER BY id FOR UPDATE`, productIds)) found.add(row.id.toLowerCase());
      }

      let totalC = 0n;
      for (const item of items) {
        if (!Number.isInteger(item.quantity) || item.quantity < 1) throw new BusinessError("INVALID_QUANTITY");
        if (!Number.isFinite(item.unit_cost) || item.unit_cost < 0) throw new BusinessError("INVALID_UNIT_COST");
        if (!found.has(item.product_id.toLowerCase())) throw new BusinessError("INVALID_PRODUCT");
        totalC += toCents(item.unit_cost) * BigInt(item.quantity);
      }

      const purchaseId = newId();
      await tx.execute(
        "INSERT INTO purchases (id, supplier_id, purchase_date, total_amount, status, notes) VALUES (?, ?, ?, ?, 'received', ?)",
        [purchaseId, input.supplier_id, input.purchase_date, fromCents(totalC), input.notes.trim() || null]);

      // Stock rows are locked in product-id order (no deadlocks between concurrent purchases).
      const ordered = [...items].sort((x, y) => x.product_id.localeCompare(y.product_id));
      for (const item of ordered) {
        const unitCost = fromCents(toCents(item.unit_cost));
        await tx.execute(
          "INSERT INTO purchase_items (id, purchase_id, product_id, quantity, unit_cost, total_cost) VALUES (?, ?, ?, ?, ?, ?)",
          [newId(), purchaseId, item.product_id, item.quantity, unitCost, fromCents(toCents(item.unit_cost) * BigInt(item.quantity))]);
        await tx.execute("UPDATE products SET stock_quantity = stock_quantity + ?, purchase_price = ? WHERE id = ?", [item.quantity, unitCost, item.product_id]);
      }
      return purchaseId;
    });
    return { id, error: null };
  } catch (error) {
    return { id: null, error: error instanceof Error ? error.message : "DB_ERROR" };
  }
}
