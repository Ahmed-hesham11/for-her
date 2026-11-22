import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth/current-user";
import { db, isDuplicateEntry } from "@/lib/db";
import { marks, newId, normalizeRow } from "@/lib/db/rows";

const FALLBACK_IMAGE = "https://images.unsplash.com/photo-1524504388940-b1c1722653e1?auto=format&fit=crop&w=900&q=80";
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type ProductRow = {
  id: string;
  name: string;
  selling_price: number | null;
  original_price: number | null;
  image_url: string | null;
  category_id: string | null;
  description: string | null;
  stock_quantity: number | null;
  has_sizes: boolean | null;
  product_colors: { id: string; name: string; image_url: string | null; sort_order: number | null }[] | null;
};

function mapProductRow(row: ProductRow, categoryNames: Map<string, string>) {
  const image = row.image_url || FALLBACK_IMAGE;
  // Colors and the has-sizes flag let the wishlist decide whether a product
  // can be added straight to the cart or needs its options chosen first.
  const colors = [...(row.product_colors ?? [])]
    .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0))
    .map((color) => ({ id: String(color.id), name: color.name, image: color.image_url || image }));
  return {
    id: String(row.id),
    name: row.name,
    price: Number(row.selling_price ?? 0),
    originalPrice: row.original_price === null ? null : Number(row.original_price),
    image,
    category: row.category_id ? categoryNames.get(String(row.category_id)) ?? "Accessories" : "Accessories",
    description: row.description || "",
    stock: Number(row.stock_quantity ?? 0),
    hasSizes: Boolean(row.has_sizes),
    ...(colors.length > 0 ? { colors } : {}),
  };
}

async function loadWishlistItems(userId: string) {
  // Ownership: always scoped to the caller's user_id.
  const rows = await db.query<{ product_id: string }>("SELECT product_id FROM wishlists WHERE user_id = ? ORDER BY created_at DESC, id", [userId]);
  if (rows.length === 0) return [];

  const productIds = rows.map((row) => row.product_id);
  const [productRows, colorRows, categoryRows] = await Promise.all([
    db.query<Record<string, unknown>>(
      `SELECT id, name, selling_price, original_price, image_url, category_id, description, stock_quantity, has_sizes
         FROM products WHERE id IN (${marks(productIds.length)})`, productIds),
    db.query<{ id: string; product_id: string; name: string; image_url: string | null; sort_order: number }>(
      `SELECT id, product_id, name, image_url, sort_order FROM product_colors WHERE product_id IN (${marks(productIds.length)})`, productIds),
    db.query<{ id: string; name: string }>("SELECT id, name FROM categories"),
  ]);

  const categoryNames = new Map(categoryRows.map((category) => [String(category.id), category.name]));
  const colorsByProduct = new Map<string, ProductRow["product_colors"]>();
  for (const color of colorRows) {
    const list = colorsByProduct.get(String(color.product_id)) ?? [];
    list.push({ id: color.id, name: color.name, image_url: color.image_url, sort_order: Number(color.sort_order) });
    colorsByProduct.set(String(color.product_id), list);
  }
  const productMap = new Map(productRows.map((row) => {
    const normalized = normalizeRow<ProductRow>(row);
    normalized.product_colors = colorsByProduct.get(String(normalized.id)) ?? [];
    return [String(normalized.id), normalized] as const;
  }));

  // Keep the wishlist's most-recently-added-first order. A product missing from productMap was deleted
  // after being wishlisted — drop it rather than showing stale data, same handling as before.
  return productIds
    .map((id) => {
      const row = productMap.get(id);
      return row ? mapProductRow(row, categoryNames) : null;
    })
    .filter((product): product is NonNullable<typeof product> => product !== null);
}

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ items: [] });
  return NextResponse.json({ items: await loadWishlistItems(user.id) });
}

export async function POST(request: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Authentication required." }, { status: 401 });

  const body = await request.json().catch(() => null);
  const productId = typeof body?.product_id === "string" ? body.product_id : "";
  if (!productId) return NextResponse.json({ error: "product_id is required." }, { status: 400 });

  // A malformed id or a product that does not exist is a client error, not a server failure.
  if (!UUID_PATTERN.test(productId)) return NextResponse.json({ error: "Invalid product." }, { status: 400 });
  const exists = await db.queryOne("SELECT id FROM products WHERE id = ?", [productId]).catch(() => undefined);
  if (exists === null) return NextResponse.json({ error: "This product is no longer available." }, { status: 400 });

  try {
    await db.execute("INSERT INTO wishlists (id, user_id, product_id) VALUES (?, ?, ?)", [newId(), user.id, productId]);
  } catch (error) {
    // Duplicate key: another click/tab already added this product. The row exists exactly as intended, so this isn't a failure.
    if (!isDuplicateEntry(error)) {
      return NextResponse.json({ error: "Unable to add this item to your wishlist right now." }, { status: 500 });
    }
  }

  return NextResponse.json({ items: await loadWishlistItems(user.id) });
}

export async function DELETE(request: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Authentication required." }, { status: 401 });

  const productId = new URL(request.url).searchParams.get("product_id");
  if (!productId) return NextResponse.json({ error: "product_id is required." }, { status: 400 });

  try {
    await db.execute("DELETE FROM wishlists WHERE user_id = ? AND product_id = ?", [user.id, productId]);
  } catch {
    return NextResponse.json({ error: "Unable to remove this item from your wishlist right now." }, { status: 500 });
  }

  return NextResponse.json({ items: await loadWishlistItems(user.id) });
}
