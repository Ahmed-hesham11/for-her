import { BusinessError, db, withTransaction } from "@/lib/db";
import { fromCents, likeTerm, marks, newId, normalizeRow, normalizeRows, toCents } from "@/lib/db/rows";
import { sanitizeForPostgrest } from "@/lib/search";

// Single global threshold for "low stock" everywhere in the admin — not a
// per-product setting. Keep in sync with the hardcoded value in the
// low-stock queries (lib/admin/data.ts and getAdminProducts below).
export const LOW_STOCK_THRESHOLD = 5;

export type AdminProduct = {
  id: string;
  name: string;
  description: string | null;
  category_id: string;
  category_name: string;
  has_sizes: boolean;
  purchase_price: number;
  selling_price: number;
  original_price: number | null;
  stock_quantity: number;
  image_url: string | null;
  images: string[];
  videos: string[];
  is_active: boolean;
  is_best_seller: boolean;
  best_seller_order: number | null;
  created_at: string;
};

export type ProductOption = { id: string; name: string };
export type CategoryTreeOption = { id: string; name: string; parent_id: string | null };

export type ActiveFilter = "all" | "active" | "inactive";
export type StockFilter = "all" | "in_stock" | "low" | "out";

export type ProductListParams = {
  search?: string;
  categoryId?: string;
  active?: ActiveFilter;
  stock?: StockFilter;
  sortBy?: "created_at" | "name" | "selling_price" | "stock_quantity";
  sortDir?: "asc" | "desc";
  page?: number;
  pageSize?: number;
};

export type ProductListResult = {
  products: AdminProduct[];
  total: number;
  page: number;
  pageSize: number;
  error: string | null;
};

type ProductRow = {
  id: string;
  name: string;
  description: string | null;
  category_id: string;
  has_sizes: boolean | null;
  purchase_price: number;
  selling_price: number;
  original_price: number | null;
  stock_quantity: number;
  image_url: string | null;
  images: string[] | null;
  videos: string[] | null;
  is_active: boolean;
  is_best_seller: boolean;
  best_seller_order: number | null;
  created_at: string;
  category_name: string | null;
};

const msg = (error: unknown) => (error instanceof Error ? error.message : "DB_ERROR");
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const money = (value: number | null) => (value === null ? null : Number(value).toFixed(2));

function mapProductRow(row: ProductRow): AdminProduct {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    category_id: row.category_id,
    has_sizes: Boolean(row.has_sizes),
    category_name: row.category_name ?? "Uncategorized",
    purchase_price: Number(row.purchase_price),
    selling_price: Number(row.selling_price),
    original_price: row.original_price === null ? null : Number(row.original_price),
    stock_quantity: Number(row.stock_quantity),
    image_url: row.image_url,
    images: row.images ?? [],
    videos: row.videos ?? [],
    is_active: row.is_active,
    is_best_seller: row.is_best_seller,
    best_seller_order: row.best_seller_order,
    created_at: row.created_at,
  };
}

const PRODUCT_SELECT = `SELECT p.id, p.name, p.description, p.category_id, p.has_sizes, p.purchase_price, p.selling_price, p.original_price, p.stock_quantity,
  p.image_url, p.images, p.videos, p.is_active, p.is_best_seller, p.best_seller_order, p.created_at, c.name AS category_name
  FROM products p LEFT JOIN categories c ON c.id = p.category_id`;

const SORT_COLUMNS = { created_at: "p.created_at", name: "p.name", selling_price: "p.selling_price", stock_quantity: "p.stock_quantity" } as const;

export async function getAdminProducts(params: ProductListParams = {}): Promise<ProductListResult> {
  const page = Math.max(1, params.page ?? 1);
  const pageSize = params.pageSize ?? 20;
  const sortColumn = SORT_COLUMNS[params.sortBy ?? "created_at"] ?? SORT_COLUMNS.created_at;
  const sortDir = (params.sortDir ?? "desc") === "asc" ? "ASC" : "DESC";

  try {
    const where: string[] = [];
    const values: unknown[] = [];
    if (params.search) {
      const term = sanitizeForPostgrest(params.search);
      if (term) { where.push("p.name LIKE ?"); values.push(likeTerm(term)); }
    }
    if (params.categoryId) { where.push("p.category_id = ?"); values.push(params.categoryId); }
    if (params.active === "active") where.push("p.is_active = 1");
    if (params.active === "inactive") where.push("p.is_active = 0");
    if (params.stock === "out") where.push("p.stock_quantity <= 0");
    if (params.stock === "in_stock") where.push("p.stock_quantity > 0");
    // "low" = in stock but at/below the global threshold (the old RPC path capped this list at 1000 rows; no cap here).
    if (params.stock === "low") where.push(`p.stock_quantity > 0 AND p.stock_quantity <= ${LOW_STOCK_THRESHOLD}`);
    const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";

    const [rows, total] = await Promise.all([
      db.query<Record<string, unknown>>(`${PRODUCT_SELECT} ${clause} ORDER BY ${sortColumn} ${sortDir}, p.id LIMIT ? OFFSET ?`, [...values, pageSize, (page - 1) * pageSize]),
      db.queryOne<{ n: string | number }>(`SELECT COUNT(*) AS n FROM products p ${clause}`, values),
    ]);

    return { products: normalizeRows<ProductRow>(rows).map(mapProductRow), total: Number(total?.n ?? 0), page, pageSize, error: null };
  } catch (error) {
    return { products: [], total: 0, page, pageSize, error: msg(error) };
  }
}

// Header counts for the products page: the storefront only lists active
// products, so the admin total (which includes inactive ones) can look larger.
export async function getAdminProductCounts(): Promise<{ active: number; inactive: number }> {
  try {
    const row = await db.queryOne<{ active: string | number | null; inactive: string | number | null }>(
      "SELECT SUM(is_active = 1) AS active, SUM(is_active = 0) AS inactive FROM products");
    return { active: Number(row?.active ?? 0), inactive: Number(row?.inactive ?? 0) };
  } catch {
    return { active: 0, inactive: 0 };
  }
}

export async function getAdminProductById(id: string): Promise<AdminProduct | null> {
  if (!UUID_RE.test(id)) return null;
  try {
    const row = await db.queryOne<Record<string, unknown>>(`${PRODUCT_SELECT} WHERE p.id = ?`, [id]);
    return row ? mapProductRow(normalizeRow<ProductRow>(row)) : null;
  } catch {
    return null;
  }
}

export async function getCategoryOptions(): Promise<CategoryTreeOption[]> {
  try {
    return await db.query<CategoryTreeOption>("SELECT id, name, parent_id FROM categories ORDER BY name ASC");
  } catch {
    return [];
  }
}

export async function getSupplierOptions(): Promise<ProductOption[]> {
  try {
    return await db.query<ProductOption>("SELECT id, name FROM suppliers ORDER BY name ASC");
  } catch {
    return [];
  }
}

export async function getProductOptions(): Promise<ProductOption[]> {
  try {
    return await db.query<ProductOption>("SELECT id, name FROM products ORDER BY name ASC, id ASC");
  } catch {
    return [];
  }
}

export type ProductImageOption = ProductOption & { image_url: string | null };

// Name + thumbnail for every product (active or not) — backs the orders page product filter.
export async function getProductImageOptions(): Promise<ProductImageOption[]> {
  try {
    return await db.query<ProductImageOption>("SELECT id, name, image_url FROM products ORDER BY name ASC, id ASC");
  } catch {
    return [];
  }
}

export type ProductPricedOption = { id: string; name: string; selling_price: number; stock_quantity: number; image_url: string | null; colors: { id: string; name: string; image_url: string | null }[] };

// Only active products — this backs the manual/social order form's product
// picker. Out-of-stock ones are deliberately still included: an order can be
// placed regardless, since the admin may know real stock exists even when the
// recorded count hasn't caught up yet.
export async function getActiveProductOptions(): Promise<ProductPricedOption[]> {
  try {
    const rows = await db.query<{ id: string; name: string; selling_price: string; stock_quantity: number; image_url: string | null }>(
      "SELECT id, name, selling_price, stock_quantity, image_url FROM products WHERE is_active = 1 ORDER BY name ASC, id ASC");
    const colors = rows.length ? await db.query<{ id: string; product_id: string; name: string; image_url: string | null }>(
      `SELECT id, product_id, name, image_url FROM product_colors WHERE product_id IN (${marks(rows.length)}) ORDER BY sort_order ASC, id ASC`, rows.map((row) => row.id)) : [];
    const colorsByProduct = new Map<string, typeof colors>();
    for (const color of colors) colorsByProduct.set(color.product_id, [...(colorsByProduct.get(color.product_id) ?? []), color]);
    return rows.map((row) => ({ ...row, selling_price: Number(row.selling_price), stock_quantity: Number(row.stock_quantity), colors: (colorsByProduct.get(row.id) ?? []).map(({ id, name, image_url }) => ({ id, name, image_url })) }));
  } catch {
    return [];
  }
}

// A color of one product. `id` is present for a color that already exists
// (so saving keeps its identity — carts and past orders reference it) and
// absent for a newly added one. image_url is the color's main image and
// images[] its additional ones, same convention as the product itself.
export type ProductColorInput = { id?: string; name: string; image_url: string; images: string[]; videos: string[] };
export type ProductSizeInput = { id?: string; label: string };
export type ProductSupplierInput = { supplier_id: string; purchase_price: number; supplier_sku?: string | null };

export type ProductInput = {
  name: string;
  description: string;
  category_id: string;
  purchase_price: number;
  selling_price: number;
  original_price: number | null;
  image_url: string;
  images: string[];
  videos: string[];
  is_active: boolean;
  is_best_seller: boolean;
  best_seller_order: number | null;
  has_sizes: boolean;
  colors: ProductColorInput[];
  sizes: ProductSizeInput[];
  suppliers: ProductSupplierInput[];
};

// Ids assigned to the colors / sizes after a save, in the order they were sent.
export type SavedOptionIds = { colorIds: string[]; sizeIds: string[] };

export { MAX_PURCHASE_PRICE, OPTION_ERROR_MESSAGES, optionErrorMessage, validateProductOptions } from "@/lib/admin/product-validation";
import { optionErrorMessage, validateProductOptions } from "@/lib/admin/product-validation";

// Replaces the product's colors, sizes and supplier links in one database
// transaction — port of the admin_save_product_options RPC (same validation, same codes, same ordering).
async function saveProductOptions(productId: string, input: ProductInput): Promise<{ ids: SavedOptionIds | null; error: string | null }> {
  try {
    if (!Array.isArray(input.colors)) throw new BusinessError("INVALID_COLORS");
    if (!Array.isArray(input.sizes)) throw new BusinessError("INVALID_SIZES");
    if (!Array.isArray(input.suppliers)) throw new BusinessError("INVALID_SUPPLIERS");
    const colors = input.colors.map((color) => ({
      id: color.id ?? null,
      name: color.name.trim(),
      image_url: color.image_url.trim(),
      images: color.images.map((url) => url.trim()).filter(Boolean),
      videos: color.videos.map((url) => url.trim()).filter(Boolean),
    }));
    const sizes = input.has_sizes ? input.sizes.map((size) => ({ id: size.id ?? null, label: size.label.trim() })) : [];
    // Two decimals, matching the DECIMAL columns — avoids float noise like 10.100000000000001.
    const suppliers = input.suppliers.map((supplier) => ({
      supplier_id: supplier.supplier_id,
      purchase_price: Math.round(supplier.purchase_price * 100) / 100,
      supplier_sku: supplier.supplier_sku?.trim() || null,
    }));

    const ids = await withTransaction(async (tx) => {
      const exists = await tx.queryOne("SELECT id FROM products WHERE id = ? FOR UPDATE", [productId]); // per-product mutex (was an advisory lock)
      if (!exists) throw new BusinessError("INVALID_PRODUCT");

      // Colors
      if (new Set(colors.map((c) => c.name.toLowerCase())).size !== colors.length) throw new BusinessError("DUPLICATE_COLOR_NAME");
      const colorIds: string[] = [];
      for (const [pos, color] of colors.entries()) {
        if (!color.name || [...color.name].length > 60) throw new BusinessError("INVALID_COLOR_NAME");
        const existing = color.id && UUID_RE.test(color.id)
          ? await tx.queryOne<{ id: string }>("SELECT id FROM product_colors WHERE id = ? AND product_id = ?", [color.id, productId])
          : null;
        const imageUrl = color.image_url || null;
        if (existing) {
          await tx.execute("UPDATE product_colors SET name = ?, image_url = ?, images = ?, videos = ?, sort_order = ? WHERE id = ?",
            [color.name, imageUrl, JSON.stringify(color.images), JSON.stringify(color.videos), pos, existing.id]);
          colorIds.push(existing.id);
        } else {
          const id = newId();
          await tx.execute("INSERT INTO product_colors (id, product_id, name, image_url, images, videos, sort_order) VALUES (?, ?, ?, ?, ?, ?, ?)",
            [id, productId, color.name, imageUrl, JSON.stringify(color.images), JSON.stringify(color.videos), pos]);
          colorIds.push(id);
        }
      }
      await tx.execute(colorIds.length ? `DELETE FROM product_colors WHERE product_id = ? AND id NOT IN (${marks(colorIds.length)})` : "DELETE FROM product_colors WHERE product_id = ?", [productId, ...colorIds]);

      // Sizes
      await tx.execute("UPDATE products SET has_sizes = ? WHERE id = ?", [input.has_sizes ? 1 : 0, productId]);
      if (input.has_sizes && sizes.length === 0) throw new BusinessError("SIZES_REQUIRED");
      if (new Set(sizes.map((x) => x.label.toLowerCase())).size !== sizes.length) throw new BusinessError("DUPLICATE_SIZE_LABEL");
      const sizeIds: string[] = [];
      for (const [pos, size] of sizes.entries()) {
        if (!size.label || [...size.label].length > 30) throw new BusinessError("INVALID_SIZE_LABEL");
        const existing = size.id && UUID_RE.test(size.id)
          ? await tx.queryOne<{ id: string }>("SELECT id FROM product_sizes WHERE id = ? AND product_id = ?", [size.id, productId])
          : null;
        if (existing) {
          await tx.execute("UPDATE product_sizes SET label = ?, sort_order = ? WHERE id = ?", [size.label, pos, existing.id]);
          sizeIds.push(existing.id);
        } else {
          const id = newId();
          await tx.execute("INSERT INTO product_sizes (id, product_id, label, sort_order) VALUES (?, ?, ?, ?)", [id, productId, size.label, pos]);
          sizeIds.push(id);
        }
      }
      await tx.execute(sizeIds.length ? `DELETE FROM product_sizes WHERE product_id = ? AND id NOT IN (${marks(sizeIds.length)})` : "DELETE FROM product_sizes WHERE product_id = ?", [productId, ...sizeIds]);

      // Suppliers
      if (new Set(suppliers.map((x) => x.supplier_id)).size !== suppliers.length) throw new BusinessError("DUPLICATE_SUPPLIER");
      const keep: string[] = [];
      for (const supplier of suppliers) {
        const found = UUID_RE.test(supplier.supplier_id) ? await tx.queryOne("SELECT id FROM suppliers WHERE id = ?", [supplier.supplier_id]) : null;
        if (!found) throw new BusinessError("INVALID_SUPPLIER");
        if (!Number.isFinite(supplier.purchase_price) || supplier.purchase_price < 0 || supplier.purchase_price >= 10000000000) throw new BusinessError("INVALID_PURCHASE_PRICE");
        await tx.execute(
          `INSERT INTO supplier_products (id, supplier_id, product_id, purchase_price, supplier_sku) VALUES (?, ?, ?, ?, ?)
           ON DUPLICATE KEY UPDATE purchase_price = VALUES(purchase_price), supplier_sku = VALUES(supplier_sku)`,
          [newId(), supplier.supplier_id, productId, fromCents(toCents(supplier.purchase_price)), supplier.supplier_sku]);
        keep.push(supplier.supplier_id);
      }
      // Only the association goes; the supplier and any purchase history stay.
      await tx.execute(keep.length ? `DELETE FROM supplier_products WHERE product_id = ? AND supplier_id NOT IN (${marks(keep.length)})` : "DELETE FROM supplier_products WHERE product_id = ?", [productId, ...keep]);

      return { colorIds, sizeIds };
    });
    return { ids, error: null };
  } catch (error) {
    return { ids: null, error: optionErrorMessage(msg(error)) };
  }
}

export type ProductOptions = {
  colors: Required<ProductColorInput>[];
  sizes: Required<ProductSizeInput>[];
  suppliers: ProductSupplierInput[];
};

export async function getAdminProductOptions(productId: string): Promise<ProductOptions> {
  try {
    const [colors, sizes, suppliers] = await Promise.all([
      db.query<Record<string, unknown>>("SELECT id, name, image_url, images, videos FROM product_colors WHERE product_id = ? ORDER BY sort_order ASC, id", [productId]),
      db.query<{ id: string; label: string }>("SELECT id, label FROM product_sizes WHERE product_id = ? ORDER BY sort_order ASC, id", [productId]),
      db.query<{ supplier_id: string; purchase_price: string; supplier_sku: string | null }>("SELECT supplier_id, purchase_price, supplier_sku FROM supplier_products WHERE product_id = ? ORDER BY created_at ASC, id", [productId]),
    ]);
    return {
      colors: normalizeRows<{ id: string; name: string; image_url: string | null; images: string[] | null; videos: string[] | null }>(colors).map((row) => ({
        id: row.id,
        name: row.name,
        image_url: row.image_url ?? "",
        images: row.images ?? [],
        videos: row.videos ?? [],
      })),
      sizes: sizes.map((row) => ({ id: row.id, label: row.label })),
      suppliers: suppliers.map((row) => ({ supplier_id: row.supplier_id, purchase_price: Number(row.purchase_price), supplier_sku: row.supplier_sku })),
    };
  } catch {
    return { colors: [], sizes: [], suppliers: [] };
  }
}

// stock_quantity is intentionally NOT part of this input — it's never set
// directly from the product form. A new product starts at 0; from then on
// it only ever changes via Purchases, customer orders (create_secure_order),
// and manual recounts on the Inventory page (setProductStock, below).
//
// purchase_price, unlike stock_quantity, IS editable here — a plain "current
// unit cost" field the admin can correct directly. Purchases still also
// overwrites it (to the latest received unit cost) whenever a purchase is
// marked received, same as before; editing it here is just another way it
// can change, not a replacement for that.
//
// Colors, sizes and supplier links are saved right after the product row, in
// a single transaction of their own. If that fails on create, the
// just-inserted product is removed again so no half-saved product is left.
export async function createProduct(input: ProductInput): Promise<{ id: string | null; error: string | null; optionIds?: SavedOptionIds }> {
  const invalid = validateProductOptions(input);
  if (invalid) return { id: null, error: invalid };

  const id = newId();
  try {
    await db.execute(
      `INSERT INTO products (id, name, description, category_id, purchase_price, selling_price, original_price, stock_quantity, image_url, images, videos,
                             is_active, is_best_seller, best_seller_order)
       VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?)`,
      [id, input.name, input.description || null, input.category_id, money(input.purchase_price), money(input.selling_price), money(input.original_price),
        input.image_url || null, JSON.stringify(input.images), JSON.stringify(input.videos), input.is_active ? 1 : 0, input.is_best_seller ? 1 : 0, input.best_seller_order]);
  } catch (error) {
    return { id: null, error: msg(error) };
  }

  const saved = await saveProductOptions(id, input);
  if (saved.error) {
    await db.execute("DELETE FROM products WHERE id = ?", [id]).catch(() => undefined);
    return { id: null, error: saved.error };
  }
  return { id, error: null, optionIds: saved.ids ?? undefined };
}

export async function updateProduct(id: string, input: ProductInput): Promise<{ error: string | null; optionIds?: SavedOptionIds }> {
  const invalid = validateProductOptions(input);
  if (invalid) return { error: invalid };

  try {
    await db.execute(
      `UPDATE products SET name = ?, description = ?, category_id = ?, purchase_price = ?, selling_price = ?, original_price = ?, image_url = ?, images = ?, videos = ?,
              is_active = ?, is_best_seller = ?, best_seller_order = ?, updated_at = CURRENT_TIMESTAMP(3) WHERE id = ?`,
      [input.name, input.description || null, input.category_id, money(input.purchase_price), money(input.selling_price), money(input.original_price),
        input.image_url || null, JSON.stringify(input.images), JSON.stringify(input.videos), input.is_active ? 1 : 0, input.is_best_seller ? 1 : 0, input.best_seller_order, id]);
  } catch (error) {
    return { error: msg(error) };
  }

  const saved = await saveProductOptions(id, input);
  if (saved.error) return { error: saved.error };
  return { error: null, optionIds: saved.ids ?? undefined };
}

export async function setProductActive(id: string, isActive: boolean): Promise<{ error: string | null }> {
  try {
    await db.execute("UPDATE products SET is_active = ?, updated_at = CURRENT_TIMESTAMP(3) WHERE id = ?", [isActive ? 1 : 0, id]);
    return { error: null };
  } catch (error) {
    return { error: msg(error) };
  }
}

// Backs the Inventory page's manual recount — directly overwrites
// stock_quantity instead of crediting/debiting it, for correcting the count
// to match a physical stock-take.
export async function setProductStock(id: string, quantity: number): Promise<{ error: string | null }> {
  if (!Number.isInteger(quantity) || quantity < 0) return { error: "Quantity must be a non-negative whole number." };
  try {
    await db.execute("UPDATE products SET stock_quantity = ?, updated_at = CURRENT_TIMESTAMP(3) WHERE id = ?", [quantity, id]);
    return { error: null };
  } catch (error) {
    return { error: msg(error) };
  }
}
