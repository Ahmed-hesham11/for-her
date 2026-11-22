// TypeScript port of the Postgres RPCs create_secure_order, calculate_order_quote and resolve_item_options.
// Same inputs, same JSON-shaped outputs, same BusinessError codes (message === code), same locking intent:
//  * per-user mutex  : Postgres pg_advisory_xact_lock(user)  ->  SELECT ... FROM profiles WHERE id=? FOR UPDATE
//  * product locks   : FOR UPDATE on every product in the order, taken in id order (deadlock-free; error
//                      precedence is still evaluated in the cart's item order, like the original loop)
//  * idempotency     : (user_id, request_id) lookup under the mutex, backed by the new UNIQUE key
// Money is exact: all arithmetic in integer cents (BigInt), never JS floats.
import { BusinessError, isDuplicateEntry, withTransaction, db, type Queryable } from "@/lib/db";
import { fromCents, newId, toCents } from "@/lib/db/rows";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type OrderItemInput = { product_id: string; quantity: number; color_id?: string | null; size_id?: string | null };

export type OrderQuote = { subtotal: number; discount: number; shipping_fee: number; total_amount: number };
export type CreatedOrder = OrderQuote & { order_id: string; order_number: number };

export type CreateOrderInput = {
  userId: string | null;
  items: OrderItemInput[] | null;
  couponCode?: string | null;
  customerName?: string | null;
  phone1?: string | null;
  phone2?: string | null;
  governorate?: string | null;
  address?: string | null;
  paymentMethod: string;
  notes?: string | null;
  requestId?: string | null;
};

export type ResolvedOptions = {
  r_color_id: string | null;
  r_color_name: string | null;
  r_color_image_url: string | null;
  r_size_id: string | null;
  r_size_name: string | null;
};

const num = (cents: bigint) => Number(fromCents(cents));

function parseQuantity(value: unknown): number {
  const n = typeof value === "number" ? value : typeof value === "string" && /^-?\d+$/.test(value.trim()) ? Number(value) : NaN;
  if (!Number.isInteger(n) || n < 1) throw new BusinessError("INVALID_QUANTITY");
  return n;
}

function assertItems(items: unknown): asserts items is OrderItemInput[] {
  if (!Array.isArray(items) || items.length === 0) throw new BusinessError("EMPTY_CART");
}

// ---- resolve_item_options -------------------------------------------------------------------------------
export async function resolveItemOptions(q: Queryable, productId: string, colorId: string | null, sizeId: string | null): Promise<ResolvedOptions> {
  if ((colorId && !UUID_RE.test(colorId))) throw new BusinessError("INVALID_COLOR");
  if ((sizeId && !UUID_RE.test(sizeId))) throw new BusinessError("INVALID_SIZE");

  const colors = await q.query<{ id: string; name: string; image_url: string | null }>(
    "SELECT id, name, image_url FROM product_colors WHERE product_id = ?", [productId]);
  let color: { id: string; name: string; image_url: string | null } | null = null;
  if (colors.length > 0) {
    if (!colorId) {
      if (colors.length === 1) color = colors[0];
      else throw new BusinessError("COLOR_REQUIRED");
    } else {
      color = colors.find((c) => c.id.toLowerCase() === colorId.toLowerCase()) ?? null;
      if (!color) throw new BusinessError("INVALID_COLOR");
    }
  } else if (colorId) {
    throw new BusinessError("INVALID_COLOR");
  }

  const product = await q.queryOne<{ has_sizes: number | boolean }>("SELECT has_sizes FROM products WHERE id = ?", [productId]);
  const requiresSize = Boolean(product && (product.has_sizes === 1 || product.has_sizes === true));
  const sizes = await q.query<{ id: string; label: string }>("SELECT id, label FROM product_sizes WHERE product_id = ?", [productId]);
  let size: { id: string; label: string } | null = null;
  if (requiresSize && sizes.length > 0) {
    if (!sizeId) throw new BusinessError("SIZE_REQUIRED");
    size = sizes.find((s) => s.id.toLowerCase() === sizeId.toLowerCase()) ?? null;
    if (!size) throw new BusinessError("INVALID_SIZE");
  } else if (sizeId) {
    throw new BusinessError("INVALID_SIZE");
  }

  return {
    r_color_id: color?.id ?? null, r_color_name: color?.name ?? null, r_color_image_url: color?.image_url ?? null,
    r_size_id: size?.id ?? null, r_size_name: size?.label ?? null,
  };
}

// ---- shared pricing helpers -----------------------------------------------------------------------------
// Port of the orders_enqueue_meta_purchase trigger, done in the application so it works on hosts that refuse CREATE TRIGGER
// (binary logging without SUPER). INSERT IGNORE + UNIQUE (order_id, event_name) makes it a no-op if the optional trigger also exists,
// and it only runs for customer orders (the trigger skipped orders without a user_id). Runs inside the order's transaction.
async function enqueuePurchaseEvent(tx: Queryable, orderId: string, userId: string | null): Promise<void> {
  if (!userId) return;
  await tx.execute(
    `INSERT IGNORE INTO meta_event_outbox (id, order_id, event_name, event_id, event_time)
     SELECT UUID(), id, 'Purchase', id, created_at FROM orders WHERE id = ?`,
    [orderId],
  );
}

type ProductRow = { id: string; name: string; selling_price: string; purchase_price?: string; stock_quantity?: number; is_active: number };
type CouponRow = { id: string; discount_type: string; discount_value: string; min_order_amount: string | null; max_uses: number | null; used_count: number; is_active: number; expired: number };

async function loadCoupon(q: Queryable, code: string, lock: boolean): Promise<CouponRow | null> {
  return q.queryOne<CouponRow>(
    `SELECT id, discount_type, discount_value, min_order_amount, max_uses, used_count, is_active, (expires_at IS NOT NULL AND expires_at <= NOW(3)) AS expired
       FROM coupons WHERE LOWER(code) = LOWER(?)${lock ? " FOR UPDATE" : ""}`, [code]);
}

/** Validates the coupon exactly like the RPCs and returns the discount in cents (clamped to [0, subtotal]). */
function couponDiscountCents(coupon: CouponRow | null, subtotalC: bigint): bigint {
  if (!coupon || !coupon.is_active) throw new BusinessError("INVALID_COUPON");
  if (Number(coupon.expired) === 1) throw new BusinessError("EXPIRED_COUPON");
  if (coupon.min_order_amount !== null && subtotalC < toCents(coupon.min_order_amount)) throw new BusinessError("MINIMUM_ORDER_NOT_MET");
  if (coupon.max_uses !== null && Number(coupon.used_count ?? 0) >= Number(coupon.max_uses)) throw new BusinessError("COUPON_USAGE_LIMIT_REACHED");
  let discount: bigint;
  if (["percentage", "percent"].includes(coupon.discount_type.toLowerCase())) {
    // subtotal * value / 100, rounded half-up to cents (numeric rounding is half away from zero).
    discount = (subtotalC * toCents(coupon.discount_value) + 5000n) / 10000n;
  } else {
    discount = toCents(coupon.discount_value);
  }
  return discount < 0n ? 0n : discount > subtotalC ? subtotalC : discount;
}

async function shippingFeeCents(q: Queryable, governorate: string | null | undefined): Promise<bigint | null> {
  const g = (governorate ?? "").trim();
  if (!g) return null;
  const row = await q.queryOne<{ shipping_fee: string }>(
    "SELECT shipping_fee FROM shipping_rates WHERE LOWER(TRIM(governorate)) = LOWER(?) AND is_active = 1", [g]);
  return row ? toCents(row.shipping_fee) : null;
}

// ---- calculate_order_quote ------------------------------------------------------------------------------
export async function calculateOrderQuote(input: { items: OrderItemInput[] | null; couponCode?: string | null; governorate?: string | null }): Promise<OrderQuote> {
  assertItems(input.items);
  const products = new Map<string, ProductRow>();
  const ids = [...new Set(input.items.map((i) => String(i?.product_id ?? "")).filter((id) => UUID_RE.test(id)).map((id) => id.toLowerCase()))];
  if (ids.length) {
    const rows = await db.query<ProductRow>(`SELECT id, name, selling_price, is_active FROM products WHERE id IN (${ids.map(() => "?").join(",")})`, ids);
    for (const r of rows) products.set(r.id.toLowerCase(), r);
  }

  let subtotalC = 0n;
  for (const item of input.items) {
    const qty = parseQuantity(item?.quantity);
    const product = products.get(String(item?.product_id ?? "").toLowerCase());
    if (!product) throw new BusinessError("INVALID_PRODUCT");
    if (!Number(product.is_active)) throw new BusinessError("INACTIVE_PRODUCT");
    subtotalC += toCents(product.selling_price) * BigInt(qty);
  }

  let discountC = 0n;
  const code = (input.couponCode ?? "").trim();
  if (code) discountC = couponDiscountCents(await loadCoupon(db, code, false), subtotalC);

  // Deliberate fix: Postgres' `SELECT ... INTO` left shipping NULL for an unknown governorate, which made the quote
  // total 0. An unknown/inactive governorate now quotes 0 shipping (create_secure_order still rejects it).
  const shipC = (await shippingFeeCents(db, input.governorate)) ?? 0n;
  let totalC = subtotalC + shipC - discountC;
  if (totalC < 0n) totalC = 0n;
  return { subtotal: num(subtotalC), discount: num(discountC), shipping_fee: num(shipC), total_amount: num(totalC) };
}

// ---- create_secure_order --------------------------------------------------------------------------------
function orderSummary(row: { id: string; order_number: string | number; subtotal: string; discount: string; shipping_fee: string; total_amount: string }): CreatedOrder {
  return {
    order_id: row.id, order_number: Number(row.order_number),
    subtotal: num(toCents(row.subtotal)), discount: num(toCents(row.discount)),
    shipping_fee: num(toCents(row.shipping_fee)), total_amount: num(toCents(row.total_amount)),
  };
}

async function findByRequestId(q: Queryable, userId: string, requestId: string) {
  return q.queryOne<{ id: string; order_number: string; subtotal: string; discount: string; shipping_fee: string; total_amount: string }>(
    "SELECT id, order_number, subtotal, discount, shipping_fee, total_amount FROM orders WHERE user_id = ? AND request_id = ? ORDER BY created_at DESC LIMIT 1",
    [userId, requestId]);
}

export async function createSecureOrder(input: CreateOrderInput): Promise<CreatedOrder> {
  if (!input.userId) throw new BusinessError("AUTHENTICATION_REQUIRED");
  assertItems(input.items);
  if (!["cod", "card"].includes(input.paymentMethod)) throw new BusinessError("INVALID_PAYMENT_METHOD");
  const userId = input.userId;
  const requestId = (input.requestId ?? "").trim();
  const items = input.items;

  try {
    return await withTransaction(async (tx) => {
      // Per-user mutex (replaces pg_advisory_xact_lock): concurrent checkouts of one user are serialised.
      await tx.query("SELECT id FROM profiles WHERE id = ? FOR UPDATE", [userId]);

      if (requestId) {
        const existing = await findByRequestId(tx, userId, requestId);
        if (existing) return orderSummary(existing);
      }

      const shipC = await shippingFeeCents(tx, input.governorate);
      if (shipC === null) throw new BusinessError("INVALID_GOVERNORATE");

      // Lock every distinct product up front in id order (no lock-order deadlocks between carts).
      const ids = [...new Set(items.map((i) => String(i?.product_id ?? "")).filter((id) => UUID_RE.test(id)).map((id) => id.toLowerCase()))].sort();
      const products = new Map<string, ProductRow>();
      if (ids.length) {
        const rows = await tx.query<ProductRow>(
          `SELECT id, name, selling_price, purchase_price, stock_quantity, is_active FROM products WHERE id IN (${ids.map(() => "?").join(",")}) ORDER BY id FOR UPDATE`, ids);
        for (const r of rows) products.set(r.id.toLowerCase(), r);
      }

      let subtotalC = 0n;
      const lines: { product: ProductRow; qty: number; option: ResolvedOptions }[] = [];
      for (const item of items) {
        const qty = parseQuantity(item?.quantity);
        const product = products.get(String(item?.product_id ?? "").toLowerCase());
        if (!product) throw new BusinessError("INVALID_PRODUCT");
        if (!Number(product.is_active)) throw new BusinessError("INACTIVE_PRODUCT");
        const option = await resolveItemOptions(tx, product.id, item.color_id || null, item.size_id || null);
        subtotalC += toCents(product.selling_price) * BigInt(qty);
        lines.push({ product, qty, option });
      }

      let discountC = 0n;
      let couponId: string | null = null;
      const code = (input.couponCode ?? "").trim();
      if (code) {
        const coupon = await loadCoupon(tx, code, true);
        discountC = couponDiscountCents(coupon, subtotalC);
        couponId = coupon!.id;
        await tx.execute("UPDATE coupons SET used_count = COALESCE(used_count, 0) + 1 WHERE id = ?", [couponId]);
      }

      let totalC = subtotalC + shipC - discountC;
      if (totalC < 0n) totalC = 0n;

      const orderId = newId();
      await tx.execute(
        `INSERT INTO orders (id, user_id, customer_name, phone_1, phone_2, governorate, address, payment_method, payment_status, status,
                             subtotal, discount, shipping_fee, total_amount, coupon_id, notes, request_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', 'pending', ?, ?, ?, ?, ?, ?, ?)`,
        [orderId, userId, input.customerName ?? null, input.phone1 ?? null, (input.phone2 ?? "") === "" ? null : input.phone2, input.governorate ?? null,
          input.address ?? null, input.paymentMethod, fromCents(subtotalC), fromCents(discountC), fromCents(shipC), fromCents(totalC), couponId,
          (input.notes ?? "").trim() || null, requestId || null]);
      const created = await tx.queryOne<{ order_number: string }>("SELECT order_number FROM orders WHERE id = ?", [orderId]);

      for (const { product, qty, option } of lines) {
        await tx.execute(
          `INSERT INTO order_items (id, order_id, product_id, product_name, quantity, unit_price, total_price, unit_cost, color_id, color_name, size_id, size_name, image_url)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [newId(), orderId, product.id, product.name, qty, product.selling_price, fromCents(toCents(product.selling_price) * BigInt(qty)),
            product.purchase_price ?? "0.00", option.r_color_id, option.r_color_name, option.r_size_id, option.r_size_name, option.r_color_image_url]);
        // Ordering when out of stock is allowed by design; stock is floored at 0 here (and by the optional trigger in 002_triggers.sql).
        await tx.execute("UPDATE products SET stock_quantity = GREATEST(stock_quantity - ?, 0) WHERE id = ?", [qty, product.id]);
      }

      await enqueuePurchaseEvent(tx, orderId, userId);

      const cart = await tx.queryOne<{ id: string }>("SELECT id FROM carts WHERE user_id = ? FOR UPDATE", [userId]);
      if (cart) await tx.execute("DELETE FROM cart_items WHERE cart_id = ?", [cart.id]);

      return { order_id: orderId, order_number: Number(created?.order_number ?? 0), subtotal: num(subtotalC), discount: num(discountC), shipping_fee: num(shipC), total_amount: num(totalC) };
    });
  } catch (error) {
    // Backstop: the UNIQUE (user_id, request_id) key fired (should be impossible under the per-user mutex).
    if (requestId && isDuplicateEntry(error)) {
      const existing = await findByRequestId(db, userId, requestId);
      if (existing) return orderSummary(existing);
    }
    throw error;
  }
}
