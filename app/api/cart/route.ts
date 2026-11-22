import { MAX_LINE_QUANTITY } from "@/lib/cart-limits";
import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth/current-user";
import { db, isDuplicateEntry } from "@/lib/db";
import { marks, newId } from "@/lib/db/rows";
import { resolveItemOptions } from "@/lib/services/orders";

const FALLBACK_IMAGE = "https://images.unsplash.com/photo-1524504388940-b1c1722653e1?auto=format&fit=crop&w=900&q=80";
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NIL_UUID = "00000000-0000-0000-0000-000000000000";

const OPTION_ERRORS: Record<string, string> = {
  COLOR_REQUIRED: "Please choose a color.",
  INVALID_COLOR: "That color is not available for this product.",
  SIZE_REQUIRED: "Please choose a size.",
  INVALID_SIZE: "That size is not available for this product.",
};

// Line ids are only checked for a safe shape; they are always applied together with the caller's own cart id.
function lineId(value: unknown): string | null {
  const text = typeof value === "number" ? String(value) : value;
  return typeof text === "string" && /^[\w-]{1,64}$/.test(text) && UUID_PATTERN.test(text) ? text : null;
}

function optionalUuid(value: unknown): string | null {
  return typeof value === "string" && UUID_PATTERN.test(value) ? value : null;
}

async function ensureCartId(userId: string): Promise<string | null> {
  try {
    const existing = await db.queryOne<{ id: string }>("SELECT id FROM carts WHERE user_id = ? LIMIT 1", [userId]);
    if (existing) return existing.id;
    const id = newId();
    try {
      await db.execute("INSERT INTO carts (id, user_id) VALUES (?, ?)", [id, userId]);
      return id;
    } catch (error) {
      // Concurrent first request created the cart (UNIQUE user_id) — use it.
      if (isDuplicateEntry(error)) return (await db.queryOne<{ id: string }>("SELECT id FROM carts WHERE user_id = ?", [userId]))?.id ?? null;
      return null;
    }
  } catch {
    return null;
  }
}

// Each cart line is one (product, color, size) combination. `id` stays the
// product id (checkout and the server re-price from it); `lineId` identifies
// the line itself for quantity edits and removal.
async function loadCartItems(cartId: string) {
  const cartItems = await db.query<{ id: string; product_id: string; quantity: number; color_id: string | null; size_id: string | null }>(
    "SELECT id, product_id, quantity, color_id, size_id FROM cart_items WHERE cart_id = ?", [cartId]);
  if (cartItems.length === 0) return [];

  const productIds = [...new Set(cartItems.map((row) => row.product_id))];
  const colorIds = [...new Set(cartItems.map((row) => row.color_id).filter((id): id is string => Boolean(id)))];
  const sizeIds = [...new Set(cartItems.map((row) => row.size_id).filter((id): id is string => Boolean(id)))];

  const [products, colors, sizes] = await Promise.all([
    db.query<{ id: string; name: string; selling_price: string; image_url: string | null }>(`SELECT id, name, selling_price, image_url FROM products WHERE id IN (${marks(productIds.length)})`, productIds),
    colorIds.length > 0 ? db.query<{ id: string; name: string; image_url: string | null }>(`SELECT id, name, image_url FROM product_colors WHERE id IN (${marks(colorIds.length)})`, colorIds) : Promise.resolve([]),
    sizeIds.length > 0 ? db.query<{ id: string; label: string }>(`SELECT id, label FROM product_sizes WHERE id IN (${marks(sizeIds.length)})`, sizeIds) : Promise.resolve([]),
  ]);
  const productMap = new Map(products.map((product) => [String(product.id), product]));
  const colorMap = new Map(colors.map((color) => [String(color.id), color]));
  const sizeMap = new Map(sizes.map((size) => [String(size.id), size]));

  return cartItems
    .map((row) => {
      const product = productMap.get(String(row.product_id));
      // Product was deleted or deactivated after being added — drop it
      // from view rather than showing stale/fabricated details.
      if (!product) return null;
      const color = row.color_id ? colorMap.get(String(row.color_id)) : undefined;
      const size = row.size_id ? sizeMap.get(String(row.size_id)) : undefined;
      return {
        lineId: String(row.id),
        id: String(product.id),
        name: String(product.name),
        // Always the live price from the products table — never client-supplied.
        price: Number(product.selling_price ?? 0),
        image: color?.image_url || product.image_url || FALLBACK_IMAGE,
        quantity: Number(row.quantity),
        colorId: color ? String(color.id) : null,
        colorName: color ? String(color.name) : null,
        sizeId: size ? String(size.id) : null,
        sizeName: size ? String(size.label) : null,
      };
    })
    .filter((item): item is NonNullable<typeof item> => item !== null);
}

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ items: [] });

  const cartId = await ensureCartId(user.id);
  if (!cartId) return NextResponse.json({ error: "Unable to load your cart right now." }, { status: 500 });

  return NextResponse.json({ items: await loadCartItems(cartId) });
}

export async function POST(request: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Authentication required." }, { status: 401 });

  const body = await request.json().catch(() => null);
  const productId = typeof body?.product_id === "string" ? body.product_id : "";
  const quantity = Math.min(MAX_LINE_QUANTITY, Math.max(1, Math.floor(Number(body?.quantity) || 1)));
  if (!productId) return NextResponse.json({ error: "product_id is required." }, { status: 400 });

  const product = UUID_PATTERN.test(productId)
    ? await db.queryOne<{ id: string; is_active: number }>("SELECT id, is_active FROM products WHERE id = ?", [productId])
    : null;
  if (!product || !product.is_active) return NextResponse.json({ error: "This product is no longer available." }, { status: 400 });

  // The color/size are validated against the product on the server (the same
  // rules checkout applies) — a color or size belonging to another product,
  // or a missing required one, is rejected here.
  let resolved;
  try {
    resolved = await resolveItemOptions(db, productId, optionalUuid(body?.color_id), optionalUuid(body?.size_id));
  } catch (error) {
    const message = OPTION_ERRORS[(error instanceof Error ? error.message : "").split(":", 1)[0]];
    if (message) return NextResponse.json({ error: message }, { status: 400 });
    return NextResponse.json({ error: "Unable to add this item to your cart right now." }, { status: 500 });
  }
  const colorId = resolved.r_color_id;
  const sizeId = resolved.r_size_id;

  const cartId = await ensureCartId(user.id);
  if (!cartId) return NextResponse.json({ error: "Unable to update your cart right now." }, { status: 500 });

  // Same product + color + size merges into the existing line (atomic, keyed on the UNIQUE option key).
  try {
    const addToExisting = async () => {
      const res = await db.execute(
        `UPDATE cart_items SET quantity = LEAST(quantity + ?, ${MAX_LINE_QUANTITY})
          WHERE cart_id = ? AND product_id = ? AND color_key = COALESCE(?, '${NIL_UUID}') AND size_key = COALESCE(?, '${NIL_UUID}')`,
        [quantity, cartId, productId, colorId, sizeId]);
      return res.affectedRows > 0;
    };
    if (!(await addToExisting())) {
      try {
        await db.execute("INSERT INTO cart_items (id, cart_id, product_id, quantity, color_id, size_id) VALUES (?, ?, ?, ?, ?, ?)", [newId(), cartId, productId, quantity, colorId, sizeId]);
      } catch (error) {
        // A concurrent add created the line first (unique index) — merge into it.
        if (!isDuplicateEntry(error) || !(await addToExisting())) throw error;
      }
    }
  } catch {
    return NextResponse.json({ error: "Unable to add this item to your cart right now." }, { status: 500 });
  }

  return NextResponse.json({ items: await loadCartItems(cartId) });
}

export async function PATCH(request: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Authentication required." }, { status: 401 });

  const body = await request.json().catch(() => null);
  const itemId = lineId(body?.item_id);
  const quantity = Math.min(MAX_LINE_QUANTITY, Math.max(0, Math.floor(Number(body?.quantity) || 0)));
  if (!itemId) return NextResponse.json({ error: "item_id is required." }, { status: 400 });

  // Ownership: lines are only touched through the caller's own cart (cart_id = the user's cart).
  const cart = await db.queryOne<{ id: string }>("SELECT id FROM carts WHERE user_id = ?", [user.id]);
  if (!cart) return NextResponse.json({ items: [] });

  try {
    if (quantity <= 0) await db.execute("DELETE FROM cart_items WHERE cart_id = ? AND id = ?", [cart.id, itemId]);
    else await db.execute("UPDATE cart_items SET quantity = ? WHERE cart_id = ? AND id = ?", [quantity, cart.id, itemId]);
  } catch {
    return NextResponse.json({ error: "Unable to update your cart right now." }, { status: 500 });
  }

  return NextResponse.json({ items: await loadCartItems(cart.id) });
}

export async function DELETE(request: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Authentication required." }, { status: 401 });

  const cart = await db.queryOne<{ id: string }>("SELECT id FROM carts WHERE user_id = ?", [user.id]);
  if (!cart) return NextResponse.json({ items: [] });

  const itemId = lineId(new URL(request.url).searchParams.get("item_id"));

  if (itemId) {
    try {
      await db.execute("DELETE FROM cart_items WHERE cart_id = ? AND id = ?", [cart.id, itemId]);
    } catch {
      return NextResponse.json({ error: "Unable to remove this item right now." }, { status: 500 });
    }
    return NextResponse.json({ items: await loadCartItems(cart.id) });
  }

  try {
    await db.execute("DELETE FROM cart_items WHERE cart_id = ?", [cart.id]);
  } catch {
    return NextResponse.json({ error: "Unable to clear your cart right now." }, { status: 500 });
  }
  return NextResponse.json({ items: [] });
}
