import { db, withTransaction } from "@/lib/db";
import { newId, normalizeRow, normalizeRows } from "@/lib/db/rows";

export type AdminCategory = {
  id: string;
  name: string;
  image_url: string | null;
  is_active: boolean;
  created_at: string;
  parent_id: string | null;
  parent_name: string | null;
  product_count: number;
  sort_order: number;
  show_on_home: boolean;
};

export type CategoryInput = {
  name: string;
  image_url: string;
  is_active: boolean;
  parent_id: string | null;
  show_on_home: boolean;
};

export type CategoryOption = { id: string; name: string };

const CATEGORY_FIELDS = "id, name, image_url, is_active, created_at, parent_id, sort_order, show_on_home";
const msg = (error: unknown) => (error instanceof Error ? error.message : "DB_ERROR");

export async function getAdminCategories(): Promise<{ categories: AdminCategory[]; error: string | null }> {
  try {
    const [categories, counts] = await Promise.all([
      db.query<Record<string, unknown>>(`SELECT ${CATEGORY_FIELDS} FROM categories ORDER BY sort_order ASC, name ASC`),
      db.query<{ category_id: string; n: string | number }>("SELECT category_id, COUNT(*) AS n FROM products GROUP BY category_id"),
    ]);
    const countById = new Map(counts.map((row) => [row.category_id, Number(row.n)]));

    type Row = Omit<AdminCategory, "product_count" | "parent_name">;
    const rows = normalizeRows<Row>(categories);
    const nameById = new Map(rows.map((row) => [row.id, row.name]));

    return {
      categories: rows.map((category) => ({
        ...category,
        parent_name: category.parent_id ? nameById.get(category.parent_id) ?? null : null,
        product_count: countById.get(category.id) ?? 0,
      })),
      error: null,
    };
  } catch (error) {
    return { categories: [], error: msg(error) };
  }
}

export async function getAdminCategoryById(id: string): Promise<AdminCategory | null> {
  try {
    const row = await db.queryOne<Record<string, unknown>>(`SELECT ${CATEGORY_FIELDS} FROM categories WHERE id = ?`, [id]);
    if (!row) return null;
    const data = normalizeRow<Omit<AdminCategory, "product_count" | "parent_name">>(row);

    const count = await db.queryOne<{ n: string | number }>("SELECT COUNT(*) AS n FROM products WHERE category_id = ?", [id]);
    let parent_name: string | null = null;
    if (data.parent_id) {
      parent_name = (await db.queryOne<{ name: string }>("SELECT name FROM categories WHERE id = ?", [data.parent_id]))?.name ?? null;
    }
    return { ...data, parent_name, product_count: Number(count?.n ?? 0) };
  } catch {
    return null;
  }
}

// Only top-level categories can be a parent — this is how the Clothes-only
// hierarchy stays exactly one level deep, with no special-casing of the
// name "Clothes" anywhere in the admin UI.
export async function getTopLevelCategoryOptions(excludeId?: string): Promise<CategoryOption[]> {
  try {
    return excludeId
      ? await db.query<CategoryOption>("SELECT id, name FROM categories WHERE parent_id IS NULL AND id <> ? ORDER BY sort_order ASC, name ASC", [excludeId])
      : await db.query<CategoryOption>("SELECT id, name FROM categories WHERE parent_id IS NULL ORDER BY sort_order ASC, name ASC");
  } catch {
    return [];
  }
}

export async function createCategory(input: CategoryInput): Promise<{ id: string | null; error: string | null }> {
  try {
    // New categories go to the end of their group (same parent).
    const last = input.parent_id
      ? await db.queryOne<{ sort_order: number }>("SELECT sort_order FROM categories WHERE parent_id = ? ORDER BY sort_order DESC LIMIT 1", [input.parent_id])
      : await db.queryOne<{ sort_order: number }>("SELECT sort_order FROM categories WHERE parent_id IS NULL ORDER BY sort_order DESC LIMIT 1");
    const sortOrder = last ? Number(last.sort_order) + 1 : 0;

    const id = newId();
    await db.execute(
      "INSERT INTO categories (id, name, image_url, is_active, parent_id, show_on_home, sort_order) VALUES (?, ?, ?, ?, ?, ?, ?)",
      [id, input.name, input.image_url || null, input.is_active ? 1 : 0, input.parent_id, input.show_on_home ? 1 : 0, sortOrder]);
    return { id, error: null };
  } catch (error) {
    return { id: null, error: msg(error) };
  }
}

export async function updateCategory(id: string, input: CategoryInput): Promise<{ error: string | null }> {
  try {
    await db.execute(
      "UPDATE categories SET name = ?, image_url = ?, is_active = ?, parent_id = ?, show_on_home = ? WHERE id = ?",
      [input.name, input.image_url || null, input.is_active ? 1 : 0, input.parent_id, input.show_on_home ? 1 : 0, id]);
    return { error: null };
  } catch (error) {
    return { error: msg(error) };
  }
}

// Saves a drag & drop result: `orderedIds` is one sibling group (all the
// top-level categories, or all subcategories of one parent) in its new order.
export async function reorderCategories(orderedIds: string[]): Promise<{ error: string | null }> {
  try {
    await withTransaction(async (tx) => {
      for (let index = 0; index < orderedIds.length; index++) {
        await tx.execute("UPDATE categories SET sort_order = ? WHERE id = ?", [index, orderedIds[index]]);
      }
    });
    return { error: null };
  } catch (error) {
    return { error: msg(error) };
  }
}
