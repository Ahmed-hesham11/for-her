import { db } from "@/lib/db";
import { marks, normalizeRow, normalizeRows } from "@/lib/db/rows";
import { memo } from "@/lib/memo-cache";
import type { Category, Product, ProductColor } from "@/lib/storefront-data";

const FALLBACK_IMAGE = "https://images.unsplash.com/photo-1524504388940-b1c1722653e1?auto=format&fit=crop&w=900&q=80";
const CATEGORY_IMAGE_FALLBACKS: Record<string, string> = {
  blouse: "https://images.unsplash.com/photo-1551028719-00167b16eac5?auto=format&fit=crop&w=900&q=80",
  chemise: "https://images.unsplash.com/photo-1598032895397-b9472444bf93?auto=format&fit=crop&w=900&q=80",
  burkini: "https://images.unsplash.com/photo-1538805060514-97d9cc17730c?auto=format&fit=crop&w=900&q=80",
  swimsuit: "https://images.unsplash.com/photo-1566206091558-7f218b696731?auto=format&fit=crop&w=900&q=80",
  pants: "https://images.unsplash.com/photo-1506629905607-d405b7a7c708?auto=format&fit=crop&w=900&q=80",
  jeans: "https://images.unsplash.com/photo-1542272604-787c3835535d?auto=format&fit=crop&w=900&q=80",
  jacket: "https://images.unsplash.com/photo-1551028719-00167b16eac5?auto=format&fit=crop&w=900&q=80",
  coat: "https://images.unsplash.com/photo-1539533018447-63fcce2678e3?auto=format&fit=crop&w=900&q=80",
  "t-shirt": "https://images.unsplash.com/photo-1521572163474-6864f9cf17ab?auto=format&fit=crop&w=900&q=80",
  hoodie: "https://images.unsplash.com/photo-1556821840-3a63f95609a7?auto=format&fit=crop&w=900&q=80",
  scarf: "https://images.unsplash.com/photo-1601924994987-69e26d50dc26?auto=format&fit=crop&w=900&q=80",
  dress: "https://images.unsplash.com/photo-1496747611176-843222e1e57c?auto=format&fit=crop&w=900&q=80",
  top: "https://images.unsplash.com/photo-1485968579580-b6d095142e6e?auto=format&fit=crop&w=900&q=80",
  "basic sweater": "https://images.unsplash.com/photo-1576566588028-4147f3842f27?auto=format&fit=crop&w=900&q=80",
  pullover: "https://images.unsplash.com/photo-1620799140408-edc6dcb6d633?auto=format&fit=crop&w=900&q=80",
  skirt: "https://images.unsplash.com/photo-1583496661160-fb5886a13d91?auto=format&fit=crop&w=900&q=80",
  pyjama: "https://images.unsplash.com/photo-1596755389378-c31d21fd1273?auto=format&fit=crop&w=900&q=80",
  suit: "https://images.unsplash.com/photo-1490481651871-ab68de25d43d?auto=format&fit=crop&w=900&q=80",
  "hand chain": "https://images.unsplash.com/photo-1611652022419-a9419f74343d?auto=format&fit=crop&w=900&q=80",
  necklace: "https://images.unsplash.com/photo-1515562141207-7a88fb7ce338?auto=format&fit=crop&w=900&q=80",
  ring: "https://images.unsplash.com/photo-1605100804763-247f67b3557e?auto=format&fit=crop&w=900&q=80",
  earring: "https://images.unsplash.com/photo-1635767798638-3e25273a8236?auto=format&fit=crop&w=900&q=80",
  bracelet: "https://images.unsplash.com/photo-1611652022419-a9419f74343d?auto=format&fit=crop&w=900&q=80",
  "ankle bracelet": "https://images.unsplash.com/photo-1617038220319-276d3cfab638?auto=format&fit=crop&w=900&q=80",
  bangles: "https://images.unsplash.com/photo-1611085583191-a3b181a88401?auto=format&fit=crop&w=900&q=80",
  clothes: "https://images.unsplash.com/photo-1489987707025-afc232f7ea0f?auto=format&fit=crop&w=900&q=80",
};

// Single shared categories fetch — getCategories(), getProducts() (for
// category-name resolution), getBestSellers(), getProductById(), and
// getRelatedProducts() all reuse this instead of each querying "categories"
// separately.
export function getCategories(): Promise<Category[]> {
  return memo("categories", 5 * 60_000, fetchCategories);
}

async function fetchCategories(): Promise<Category[]> {
  try {
    const rows = await db.query<Record<string, unknown>>(
      "SELECT id, name, image_url, parent_id, show_on_home FROM categories WHERE is_active = 1 ORDER BY sort_order ASC, name ASC");
    return normalizeRows<{ id: string; name: string; image_url: string | null; parent_id: string | null; show_on_home: boolean }>(rows).map((category) => ({
      id: String(category.id),
      name: category.name,
      image: category.image_url || CATEGORY_IMAGE_FALLBACKS[category.name.toLowerCase()] || FALLBACK_IMAGE,
      slug: category.name.toLowerCase().replace(/\s+/g, "-"),
      parentId: category.parent_id ? String(category.parent_id) : null,
      showOnHome: category.show_on_home !== false,
    }));
  } catch {
    return [];
  }
}

// Top-level categories only (Clothes shows as one card; its subcategories
// are browsed on /categories/[slug], not listed individually here).
export async function getTopLevelCategories(): Promise<Category[]> {
  const categories = await getCategories();
  return categories.filter((category) => category.parentId === null);
}

// Direct children of the category identified by `parentSlug`. Returns an
// empty array both when the slug doesn't resolve and when that category has
// no children — callers treat both the same way (not a hierarchical page).
export async function getSubcategories(parentSlug: string): Promise<Category[]> {
  const categories = await getCategories();
  const parent = categories.find((category) => category.slug === parentSlug.toLowerCase());
  if (!parent) return [];
  return categories.filter((category) => category.parentId === parent.id);
}

type ProductRow = {
  id: string;
  name: string;
  selling_price: number | null;
  original_price: number | null;
  image_url: string | null;
  category_id: string | null;
  description?: string | null;
  stock_quantity: number | null;
  has_sizes?: boolean | null;
  product_colors?: ColorRow[] | null;
};

type ColorRow = { id: string; name: string; image_url: string | null; images?: string[] | null; videos?: string[] | null; sort_order: number | null };

function bySortOrder(a: ColorRow, b: ColorRow) {
  return (a.sort_order ?? 0) - (b.sort_order ?? 0);
}

function mapColors(rows: ColorRow[] | null | undefined, fallbackImage: string, withGallery: boolean): ProductColor[] {
  return [...(rows ?? [])].sort(bySortOrder).map((color) => ({
    id: String(color.id),
    name: color.name,
    image: color.image_url || color.images?.[0] || fallbackImage,
    ...(withGallery ? { gallery: color.images ?? [], videos: color.videos ?? [] } : {}),
  }));
}

function mapProductRow(item: ProductRow, categoryNames: Map<string, string>): Product {
  const image = item.image_url || FALLBACK_IMAGE;
  const colors = mapColors(item.product_colors, image, false);
  return {
    id: String(item.id),
    name: item.name,
    price: Number(item.selling_price ?? 0),
    originalPrice: item.original_price === null ? null : Number(item.original_price),
    image,
    category: item.category_id ? categoryNames.get(String(item.category_id)) ?? "Accessories" : "Accessories",
    description: item.description || "",
    stock: Number(item.stock_quantity ?? 0),
    hasSizes: Boolean(item.has_sizes),
    ...(colors.length > 0 ? { colors } : {}),
  };
}

// No `description` here: listings never show it, and it is the heaviest column.
// Only the product detail page (and the search index) read it.
const BASE_PRODUCT_COLUMNS = "p.id, p.name, p.selling_price, p.original_price, p.image_url, p.category_id, p.stock_quantity, p.has_sizes";

// Public storefront queries only ever see ACTIVE products — the filter that RLS ("is_active" read policy) used to
// enforce is now explicit in every query below.
const ACTIVE = "p.is_active = 1";

// Listings only need each color's name + main image for the card swatches —
// the per-color extra images are fetched on the detail page alone.
async function attachColors(rows: ProductRow[]): Promise<ProductRow[]> {
  if (rows.length === 0) return rows;
  const ids = rows.map((row) => row.id);
  const colorRows = await db.query<Record<string, unknown>>(
    `SELECT id, product_id, name, image_url, sort_order FROM product_colors WHERE product_id IN (${marks(ids.length)}) ORDER BY sort_order ASC, id`, ids);
  const byProduct = new Map<string, ColorRow[]>();
  for (const raw of colorRows) {
    const color = normalizeRow<ColorRow & { product_id: string }>(raw);
    const list = byProduct.get(color.product_id) ?? [];
    list.push(color);
    byProduct.set(color.product_id, list);
  }
  return rows.map((row) => ({ ...row, product_colors: byProduct.get(String(row.id)) ?? [] }));
}

async function queryProducts(sql: string, params: unknown[] = []): Promise<ProductRow[]> {
  const rows = normalizeRows<ProductRow>(await db.query<Record<string, unknown>>(sql, params));
  return attachColors(rows);
}

async function fetchCatalog(): Promise<Product[]> {
  const startedAt = performance.now();
  try {
    // The whole active catalog (no row cap).
    const [productRows, categories] = await Promise.all([
      queryProducts(`SELECT ${BASE_PRODUCT_COLUMNS} FROM products p WHERE ${ACTIVE} ORDER BY p.created_at DESC, p.id ASC`),
      getCategories(),
    ]);
    const categoryNames = new Map(categories.map((category) => [category.id, category.name]));
    const products = productRows.map((item) => mapProductRow(item, categoryNames));
    if (process.env.NODE_ENV !== "production") console.debug(`[perf] catalog fetch: ${(performance.now() - startedAt).toFixed(0)}ms (${products.length} products)`);
    return products;
  } catch {
    return [];
  }
}

export type CatalogSort = "newest" | "price_asc" | "price_desc" | "name_asc";

// One page of the active catalog, filtered/sorted/paginated in the database so
// browsing pages only ever loads `pageSize` products instead of all of them.
export function getProductsPage(options: { categoryIds: string[] | null; sort: CatalogSort; page: number; pageSize: number }): Promise<{ products: Product[]; total: number; page: number }> {
  return memo(`page:${JSON.stringify(options)}`, 10 * 60_000, () => fetchProductsPage(options));
}

async function fetchProductsPage(options: { categoryIds: string[] | null; sort: CatalogSort; page: number; pageSize: number }): Promise<{ products: Product[]; total: number; page: number }> {
  if (options.categoryIds?.length === 0) return { products: [], total: 0, page: 1 };

  try {
    const where = options.categoryIds ? `${ACTIVE} AND p.category_id IN (${marks(options.categoryIds.length)})` : ACTIVE;
    const params = options.categoryIds ?? [];
    const orderBy =
      options.sort === "price_asc" ? "p.selling_price ASC" : options.sort === "price_desc" ? "p.selling_price DESC" : options.sort === "name_asc" ? "p.name ASC" : "p.created_at DESC";
    const pageSize = Math.max(1, Math.trunc(options.pageSize));

    const run = (page: number) =>
      queryProducts(`SELECT ${BASE_PRODUCT_COLUMNS} FROM products p WHERE ${where} ORDER BY ${orderBy}, p.id ASC LIMIT ? OFFSET ?`, [...params, pageSize, (page - 1) * pageSize]);
    const countRow = () => db.queryOne<{ n: string | number }>(`SELECT COUNT(*) AS n FROM products p WHERE ${where}`, params);

    const [first, categories, countFirst] = await Promise.all([run(options.page), getCategories(), countRow()]);
    let data = first;
    let page = options.page;
    const total = Number(countFirst?.n ?? 0);

    // Asked for a page past the end: serve the last page instead.
    if (data.length === 0 && page > 1) {
      page = Math.max(1, Math.ceil(total / pageSize));
      data = await run(page);
    }

    const categoryNames = new Map(categories.map((category) => [category.id, category.name]));
    return { products: data.map((item) => mapProductRow(item, categoryNames)), total, page };
  } catch {
    return { products: [], total: 0, page: 1 };
  }
}

// Lean, cached index used only for search: just enough to match and sort, so a
// keystroke never pulls full product rows. Rebuilt every 2 h or on admin edits.
export type SearchIndexEntry = { id: string; categoryId: string | null; name: string; description: string; price: number; createdAt: string };

export function getSearchIndex(): Promise<SearchIndexEntry[]> {
  return memo("search-index", 2 * 60 * 60_000, async () => {
    let rows: Record<string, unknown>[];
    try {
      rows = await db.query<Record<string, unknown>>(
        "SELECT p.id, p.name, p.description, p.category_id, p.selling_price, p.created_at FROM products p WHERE p.is_active = 1 ORDER BY p.created_at DESC, p.id ASC");
    } catch {
      throw new Error("search index failed");
    }
    return normalizeRows<{ id: string; name: string; description: string | null; category_id: string | null; selling_price: number | null; created_at: string }>(rows).map((row) => ({
      id: String(row.id),
      categoryId: row.category_id ? String(row.category_id) : null,
      name: row.name,
      description: row.description || "",
      price: Number(row.selling_price ?? 0),
      createdAt: row.created_at,
    }));
  });
}

// Full product cards for a specific list of ids (one search results page), in the given order.
export async function getProductsByIds(ids: string[]): Promise<Product[]> {
  if (ids.length === 0) return [];
  try {
    const [data, categories] = await Promise.all([
      queryProducts(`SELECT ${BASE_PRODUCT_COLUMNS} FROM products p WHERE ${ACTIVE} AND p.id IN (${marks(ids.length)})`, ids),
      getCategories(),
    ]);
    const categoryNames = new Map(categories.map((category) => [category.id, category.name]));
    const byId = new Map(data.map((row) => [String(row.id), mapProductRow(row, categoryNames)]));
    return ids.flatMap((id) => byId.get(id) ?? []);
  } catch {
    return [];
  }
}

// Ids only, for the sitemap: the full catalog rows (images, colors) are ~1MB
// and the sitemap needs none of it.
export function getActiveProductIds(): Promise<string[]> {
  return memo("product-ids", 6 * 60 * 60_000, async () => {
    try {
      const rows = await db.query<{ id: string }>("SELECT id FROM products WHERE is_active = 1 ORDER BY created_at DESC, id ASC");
      return rows.map((row) => String(row.id));
    } catch {
      throw new Error("product ids failed");
    }
  });
}

export async function getProducts() {
  return memo("catalog", 60 * 60_000, fetchCatalog);
}

async function fetchBestSellers(limit: number): Promise<Product[]> {
  try {
    const [productRows, categories] = await Promise.all([
      queryProducts(
        `SELECT ${BASE_PRODUCT_COLUMNS} FROM products p WHERE ${ACTIVE} AND p.is_best_seller = 1
          ORDER BY p.best_seller_order IS NULL, p.best_seller_order ASC, p.created_at DESC, p.id ASC LIMIT ?`, [Math.max(1, Math.trunc(limit))]),
      getCategories(),
    ]);
    const categoryNames = new Map(categories.map((category) => [category.id, category.name]));
    return productRows.map((item) => mapProductRow(item, categoryNames));
  } catch {
    return [];
  }
}

export async function getBestSellers(limit = 5) {
  return memo(`best-sellers:${limit}`, 5 * 60_000, () => fetchBestSellers(limit));
}

// Targeted single-product lookup — avoids fetching the general catalog just to find one product by id.
export function getProductById(id: string): Promise<Product | null> {
  return memo(`product:${id}`, 10 * 60_000, () => fetchProductById(id));
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function fetchProductById(id: string): Promise<Product | null> {
  if (!UUID_RE.test(id)) return null;
  try {
    const [rawRow, colorRows, sizeRows, categories] = await Promise.all([
      db.queryOne<Record<string, unknown>>(`SELECT ${BASE_PRODUCT_COLUMNS}, p.description, p.images, p.videos FROM products p WHERE p.id = ? AND ${ACTIVE}`, [id]),
      db.query<Record<string, unknown>>("SELECT id, name, image_url, images, videos, sort_order FROM product_colors WHERE product_id = ? ORDER BY sort_order ASC, id", [id]),
      db.query<{ id: string; label: string; sort_order: number }>("SELECT id, label, sort_order FROM product_sizes WHERE product_id = ? ORDER BY sort_order ASC, id", [id]),
      getCategories(),
    ]);
    if (!rawRow) return null;

    const categoryNames = new Map(categories.map((category) => [category.id, category.name]));
    const row = normalizeRow<ProductRow & { images: string[] | null; videos: string[] | null }>(rawRow);
    row.product_colors = normalizeRows<ColorRow>(colorRows);
    const mapped = mapProductRow(row, categoryNames);
    const colors = mapColors(row.product_colors, mapped.image, true);
    const sizes = sizeRows.map((size) => ({ id: String(size.id), label: size.label }));
    return {
      ...mapped,
      gallery: row.images ?? [],
      videos: row.videos ?? [],
      colors: colors.length > 0 ? colors : undefined,
      sizes: row.has_sizes && sizes.length > 0 ? sizes : undefined,
      hasSizes: Boolean(row.has_sizes) && sizes.length > 0,
    };
  } catch {
    return null;
  }
}

// Related products, filtered server-side by the resolved category id rather
// than fetching every product and filtering by category name in JS.
export function getRelatedProducts(categoryName: string, excludeId: string, limit = 4): Promise<Product[]> {
  return memo(`related:${categoryName}:${excludeId}:${limit}`, 30 * 60_000, () => fetchRelatedProducts(categoryName, excludeId, limit));
}

async function fetchRelatedProducts(categoryName: string, excludeId: string, limit: number): Promise<Product[]> {
  const categories = await getCategories();
  const category = categories.find((item) => item.name.toLowerCase() === categoryName.toLowerCase());
  if (!category || !UUID_RE.test(excludeId)) return [];

  try {
    const data = await queryProducts(
      `SELECT ${BASE_PRODUCT_COLUMNS} FROM products p WHERE p.category_id = ? AND ${ACTIVE} AND p.id <> ? ORDER BY p.created_at DESC, p.id ASC LIMIT ?`,
      [category.id, excludeId, Math.max(1, Math.trunc(limit))]);
    const categoryNames = new Map(categories.map((item) => [item.id, item.name]));
    return data.map((item) => mapProductRow(item, categoryNames));
  } catch {
    return [];
  }
}
