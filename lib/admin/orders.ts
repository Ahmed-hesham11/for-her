import { BusinessError, db, withTransaction } from "@/lib/db";
import { fromCents, likeTerm, marks, newId, normalizeRow, normalizeRows, toCents } from "@/lib/db/rows";
import { sanitizeForPostgrest } from "@/lib/search";

export { ORDER_STATUSES, PAYMENT_STATUSES } from "@/lib/admin/order-constants";

export type AdminOrderListItem = {
  id: string;
  order_number: number | null;
  customer_name: string;
  phone_1: string;
  governorate: string;
  created_at: string;
  subtotal: number;
  discount: number;
  shipping_fee: number;
  total_amount: number;
  payment_method: string;
  payment_status: string;
  status: string;
  confirmed: boolean;
  printed: boolean;
  source: string;
  item_count: number;
  // How many orders (of any source — website, social, manual) share this
  // same phone_1. There's no single customer id spanning every order type —
  // website orders always carry a real user_id, social/manual ones never do
  // — so phone number is the only field that reliably groups "the same
  // person" across all of them.
  order_count: number;
};

export type AdminOrderDetail = AdminOrderListItem & {
  user_id: string;
  phone_2: string | null;
  address: string;
  notes: string | null;
  // Social orders only: the page name printed in the invoice header instead of
  // "FOR HER" (null = the normal FOR HER header).
  invoice_page_name?: string | null;
};

export type AdminOrderItem = {
  id: string;
  // Null for a custom (off-catalog) line — see
  // 20261008010000_manual_order_custom_items.sql.
  product_id: string | null;
  product_name: string;
  quantity: number;
  unit_price: number;
  total_price: number;
  image_url: string | null;
  // Snapshots taken when the order was placed; null for older orders and
  // products without colors/sizes.
  color_name: string | null;
  size_name: string | null;
};

export type OrderListParams = {
  search?: string;
  status?: string;
  paymentStatus?: string;
  categoryId?: string;
  productId?: string;
  // Free text matched against the product name written on the order lines (also finds custom/off-catalog lines).
  productName?: string;
  dateFrom?: string;
  dateTo?: string;
  sortDir?: "asc" | "desc";
  page?: number;
  pageSize?: number;
};

export type OrderListResult = {
  orders: AdminOrderListItem[];
  total: number;
  page: number;
  pageSize: number;
  error: string | null;
};

const ORDER_FIELDS = "o.id, o.order_number, o.customer_name, o.phone_1, o.governorate, o.created_at, o.subtotal, o.discount, o.shipping_fee, o.total_amount, o.payment_method, o.payment_status, o.status, o.confirmed, o.printed, o.source";
const msg = (error: unknown) => (error instanceof Error ? error.message : "DB_ERROR");
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// "2026-11-01" or an ISO timestamp -> "2026-11-01 00:00:00" (UTC), mirroring how PostgREST compared a bare date.
const dayStart = (value: string) => `${value.slice(0, 10)} 00:00:00`;

export async function getAdminOrders(params: OrderListParams = {}): Promise<OrderListResult> {
  const page = Math.max(1, params.page ?? 1);
  const pageSize = params.pageSize ?? 20;

  try {
    const where: string[] = [];
    const values: unknown[] = [];

    if (params.categoryId) {
      where.push("o.id IN (SELECT oi.order_id FROM order_items oi JOIN products p ON p.id = oi.product_id WHERE p.category_id = ?)");
      values.push(params.categoryId);
    }
    if (params.productId && UUID_RE.test(params.productId)) {
      where.push("o.id IN (SELECT oi.order_id FROM order_items oi WHERE oi.product_id = ?)");
      values.push(params.productId);
    }
    if (params.productName) {
      const words = sanitizeForPostgrest(params.productName).split(" ").filter(Boolean).slice(0, 8);
      if (words.length) {
        where.push(`o.id IN (SELECT oi.order_id FROM order_items oi WHERE ${words.map(() => "oi.product_name LIKE ?").join(" AND ")})`);
        values.push(...words.map(likeTerm));
      }
    }
    if (params.search) {
      // Order numbers are displayed as "#1001", so accept the leading "#" too.
      const term = sanitizeForPostgrest(params.search.replace(/^\s*#/, ""));
      if (term) {
        const numeric = Number(term);
        const like = likeTerm(term);
        if (Number.isInteger(numeric)) { where.push("(o.customer_name LIKE ? OR o.phone_1 LIKE ? OR o.order_number = ?)"); values.push(like, like, numeric); }
        else { where.push("(o.customer_name LIKE ? OR o.phone_1 LIKE ?)"); values.push(like, like); }
      }
    }
    if (params.status) { where.push("o.status = ?"); values.push(params.status); }
    if (params.paymentStatus) { where.push("o.payment_status = ?"); values.push(params.paymentStatus); }
    if (params.dateFrom) { where.push("o.created_at >= ?"); values.push(dayStart(params.dateFrom)); }
    if (params.dateTo) { where.push("o.created_at <= ?"); values.push(`${params.dateTo.slice(0, 10)} 23:59:59.999`); }
    const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const dir = params.sortDir === "asc" ? "ASC" : "DESC";

    const [rows, total] = await Promise.all([
      db.query<Record<string, unknown>>(
        `SELECT ${ORDER_FIELDS} FROM orders o ${clause} ORDER BY o.created_at ${dir}, o.id LIMIT ? OFFSET ?`, [...values, pageSize, (page - 1) * pageSize]),
      db.queryOne<{ n: string | number }>(`SELECT COUNT(*) AS n FROM orders o ${clause}`, values),
    ]);

    const orders = normalizeRows<AdminOrderListItem>(rows);
    const orderIds = orders.map((order) => order.id);

    const itemCounts = new Map<string, number>();
    if (orderIds.length > 0) {
      const itemRows = await db.query<{ order_id: string; n: string | number }>(
        `SELECT order_id, COUNT(*) AS n FROM order_items WHERE order_id IN (${marks(orderIds.length)}) GROUP BY order_id`, orderIds);
      for (const row of itemRows) itemCounts.set(row.order_id, Number(row.n));
    }

    const orderCountByPhone = new Map<string, number>();
    const phones = [...new Set(orders.map((order) => order.phone_1).filter(Boolean))];
    if (phones.length > 0) {
      const phoneRows = await db.query<{ phone_1: string; n: string | number }>(
        `SELECT phone_1, COUNT(*) AS n FROM orders WHERE phone_1 IN (${marks(phones.length)}) GROUP BY phone_1`, phones);
      for (const row of phoneRows) orderCountByPhone.set(row.phone_1, Number(row.n));
    }

    return {
      orders: orders.map((order) => ({
        ...order,
        item_count: itemCounts.get(order.id) ?? 0,
        order_count: orderCountByPhone.get(order.phone_1) ?? 1,
      })),
      total: Number(total?.n ?? 0),
      page,
      pageSize,
      error: null,
    };
  } catch (error) {
    return { orders: [], total: 0, page, pageSize, error: msg(error) };
  }
}

export async function getAdminOrderById(id: string): Promise<{ order: AdminOrderDetail; items: AdminOrderItem[] } | null> {
  if (!UUID_RE.test(id)) return null;
  try {
    const row = await db.queryOne<Record<string, unknown>>(
      `SELECT o.id, o.user_id, o.order_number, o.customer_name, o.phone_1, o.phone_2, o.governorate, o.address, o.created_at, o.subtotal, o.discount,
              o.shipping_fee, o.total_amount, o.payment_method, o.payment_status, o.status, o.confirmed, o.printed, o.source, o.notes
         FROM orders o WHERE o.id = ?`, [id]);
    if (!row) return null;
    const order = normalizeRow<AdminOrderDetail & { notes: string | null }>(row);

    const countRow = await db.queryOne<{ n: string | number }>("SELECT COUNT(*) AS n FROM orders WHERE phone_1 = ?", [order.phone_1]);

    const itemRows = await db.query<Record<string, unknown>>(
      `SELECT i.id, i.product_id, i.product_name, i.quantity, i.unit_price, i.total_price, i.image_url, i.color_name, i.size_name,
              p.image_url AS product_image, c.image_url AS color_image, c.images AS color_images
         FROM order_items i
         LEFT JOIN products p ON p.id = i.product_id
         LEFT JOIN product_colors c ON c.id = i.color_id
        WHERE i.order_id = ? ORDER BY i.created_at ASC, i.id`, [id]);

    // The picture the customer actually chose: the image stored on the line
    // when the order was placed (the color's image, or a custom line's own),
    // then the chosen color's current image, and only then the product's main
    // image. `||` rather than `??` so an empty-string image also falls through.
    const mappedItems = itemRows.map((raw) => {
      const item = normalizeRow<Record<string, unknown>>(raw);
      const colorImages = (item.color_images as string[] | null) ?? null;
      const image = (item.image_url as string | null) || (item.color_image as string | null) || colorImages?.[0] || (item.product_image as string | null) || null;
      return {
        id: item.id as string,
        product_id: (item.product_id as string | null) ?? null,
        product_name: item.product_name as string,
        quantity: Number(item.quantity),
        unit_price: Number(item.unit_price),
        total_price: Number(item.total_price),
        image_url: image,
        color_name: (item.color_name as string | null) ?? null,
        size_name: (item.size_name as string | null) ?? null,
      } satisfies AdminOrderItem;
    });

    // Older rows created before the request_id column existed may still carry
    // create_secure_order's checkout idempotency marker in notes — never a
    // real customer note, so it's never worth showing here.
    const notes = order.notes?.startsWith("checkout-request:") ? null : order.notes;

    let invoicePageName: string | null = null;
    if (order.source === "social") {
      try {
        invoicePageName = (await db.queryOne<{ value: string }>("SELECT value FROM store_settings WHERE name = ?", [PAGE_NAME_PREFIX + id]))?.value ?? null;
      } catch {
        invoicePageName = null; // table not created yet -> plain FOR HER invoice
      }
    }

    return {
      order: { ...order, notes, invoice_page_name: invoicePageName, item_count: mappedItems.length, order_count: Number(countRow?.n ?? 1) } as AdminOrderDetail,
      items: mappedItems,
    };
  } catch {
    return null;
  }
}

// Backs the bulk print page (/admin/orders/print?ids=...) — one call per
// selected order is simple and fine at this store's order volume; results
// come back in the same order as the requested ids (missing/invalid ids are
// just dropped) so the printed sheets match what the admin selected.
export async function getAdminOrdersByIds(ids: string[]): Promise<{ order: AdminOrderDetail; items: AdminOrderItem[] }[]> {
  const results = await Promise.all(ids.map((id) => getAdminOrderById(id)));
  return results.filter((result): result is { order: AdminOrderDetail; items: AdminOrderItem[] } => result !== null);
}

async function updateOrderField(id: string, column: "status" | "payment_status" | "confirmed" | "printed", value: string | number): Promise<{ error: string | null }> {
  try {
    await db.execute(`UPDATE orders SET ${column} = ?, updated_at = CURRENT_TIMESTAMP(3) WHERE id = ?`, [value, id]);
    return { error: null };
  } catch (error) {
    return { error: msg(error) };
  }
}

export const updateOrderStatus = (id: string, status: string) => updateOrderField(id, "status", status);
export const updatePaymentStatus = (id: string, paymentStatus: string) => updateOrderField(id, "payment_status", paymentStatus);
export const updateOrderConfirmed = (id: string, confirmed: boolean) => updateOrderField(id, "confirmed", confirmed ? 1 : 0);
export const updateOrderPrinted = (id: string, printed: boolean) => updateOrderField(id, "printed", printed ? 1 : 0);

// A line is either an existing catalog product (product_id set — unit_price
// is then an optional per-order override of its selling_price, falling back
// to the product's own price when null; custom_name/image_url are ignored)
// or a one-off item that isn't in the catalog at all — sold once through a
// DM/comment and never listed on the storefront (product_id null,
// custom_name + unit_price required instead, image_url optional since
// there's no products row to source a photo from). It never touches
// stock_quantity, since there's no product row behind it.
export type NewManualOrderItem = {
  product_id: string | null;
  custom_name: string | null;
  unit_price: number | null;
  image_url: string | null;
  quantity: number;
  color_id?: string | null;
};

export type ManualOrderInput = {
  customer_name: string;
  phone_1: string;
  phone_2: string;
  governorate: string;
  address: string;
  payment_method: string;
  notes: string;
  discount: number;
  items: NewManualOrderItem[];
  // Empty/undefined = invoice says FOR HER; otherwise this page name is printed instead.
  invoice_page_name?: string | null;
};

export const INVOICE_PAGE_NAME_MAX = 60;
// Kept in store_settings (one row per order) so no orders-table migration is needed
// and nothing but social orders' invoices ever reads it.
const PAGE_NAME_PREFIX = "order_page:";

// Logs an order that came in through DMs/comments on social media rather
// than the storefront checkout — same effect as create_secure_order
// (deducts stock, becomes a real order the rest of the admin — dashboard,
// WhatsApp confirm, print invoice, status — treats identically), just
// entered by the admin instead of run by the customer through cart/checkout.
// There's no authenticated customer behind it, so user_id is left null and
// `source` is set to 'social' to distinguish it in the orders list.
// Port of the admin_create_manual_order RPC (same checks, order and error codes).
export async function createManualOrder(input: ManualOrderInput): Promise<{ id: string | null; error: string | null }> {
  if (!input.customer_name.trim()) return { id: null, error: "اسم العميل مطلوب." };
  if (!input.phone_1.trim()) return { id: null, error: "رقم الهاتف مطلوب." };
  if (!input.governorate) return { id: null, error: "المحافظة مطلوبة." };
  if (input.items.length === 0) return { id: null, error: "أضف منتجًا واحدًا على الأقل." };
  const pageName = (input.invoice_page_name ?? "").trim();
  if ([...pageName].length > INVOICE_PAGE_NAME_MAX) return { id: null, error: `اسم البيدج أطول من ${INVOICE_PAGE_NAME_MAX} حرف.` };
  if (input.items.some((item) => item.quantity < 1)) {
    return { id: null, error: "كل سطر يحتاج كمية 1 على الأقل." };
  }
  if (input.items.some((item) => !item.product_id && (!item.custom_name?.trim() || item.unit_price === null || item.unit_price < 0))) {
    return { id: null, error: "كل سطر يحتاج منتجًا من الموقع، أو اسم وسعر لمنتج غير موجود في الموقع." };
  }
  if (input.items.some((item) => item.product_id && item.unit_price !== null && item.unit_price < 0)) {
    return { id: null, error: "سعر الوحدة يجب أن يكون 0 أو أكثر." };
  }

  try {
    const id = await withTransaction(async (tx) => {
      // Defence in depth: the same guards, order and codes as the admin_create_manual_order RPC (the callers above normally catch these first).
      if (!input.customer_name?.trim()) throw new BusinessError("CUSTOMER_NAME_REQUIRED");
      if (!input.phone_1?.trim()) throw new BusinessError("PHONE_REQUIRED");
      if (!Array.isArray(input.items) || input.items.length === 0) throw new BusinessError("EMPTY_ITEMS");
      if (!["cod", "card"].includes(input.payment_method)) throw new BusinessError("INVALID_PAYMENT_METHOD");

      const rate = await tx.queryOne<{ shipping_fee: string }>(
        "SELECT shipping_fee FROM shipping_rates WHERE LOWER(TRIM(governorate)) = LOWER(?) AND is_active = 1", [input.governorate.trim()]);
      if (!rate) throw new BusinessError("INVALID_GOVERNORATE");
      const shipC = toCents(rate.shipping_fee);

      // Lock every catalog product once, in id order (deadlock-free).
      const ids = [...new Set(input.items.map((i) => i.product_id).filter((p): p is string => Boolean(p && p.trim() && UUID_RE.test(p))).map((p) => p.toLowerCase()))].sort();
      const products = new Map<string, { id: string; name: string; selling_price: string; purchase_price: string; is_active: number }>();
      if (ids.length) {
        const rows = await tx.query<{ id: string; name: string; selling_price: string; purchase_price: string; is_active: number }>(
          `SELECT id, name, selling_price, purchase_price, is_active FROM products WHERE id IN (${marks(ids.length)}) ORDER BY id FOR UPDATE`, ids);
        for (const r of rows) products.set(r.id.toLowerCase(), r);
      }

      type Line = { product: (typeof products extends Map<string, infer P> ? P : never) | null; item: NewManualOrderItem; priceC: bigint };
      const lines: Line[] = [];
      let subtotalC = 0n;
      for (const item of input.items) {
        if (!Number.isInteger(item.quantity) || item.quantity < 1) throw new BusinessError("INVALID_QUANTITY");
        const productId = item.product_id?.trim() ?? "";
        if (productId) {
          const product = products.get(productId.toLowerCase());
          if (!product) throw new BusinessError("INVALID_PRODUCT");
          if (!Number(product.is_active)) throw new BusinessError("INACTIVE_PRODUCT");
          const colorId = item.color_id?.trim() ?? "";
          const colors = await tx.query<{ id: string; name: string; image_url: string | null }>("SELECT id, name, image_url FROM product_colors WHERE product_id = ? ORDER BY sort_order ASC, id ASC", [product.id]);
          if (colors.length > 1 && !colorId) throw new BusinessError("COLOR_REQUIRED");
          const color = colorId ? colors.find((option) => option.id.toLowerCase() === colorId.toLowerCase()) ?? null : colors[0] ?? null;
          if (colorId && !color) throw new BusinessError("INVALID_COLOR");
          const priceC = toCents(product.selling_price);
          subtotalC += priceC * BigInt(item.quantity);
          lines.push({ product, item: { ...item, color_id: color?.id ?? null, custom_name: color?.name ?? null, image_url: color?.image_url ?? null }, priceC });
        } else {
          if (!item.custom_name?.trim()) throw new BusinessError("CUSTOM_ITEM_NAME_REQUIRED");
          if (item.unit_price === null || item.unit_price < 0) throw new BusinessError("INVALID_CUSTOM_PRICE");
          const priceC = toCents(item.unit_price);
          subtotalC += priceC * BigInt(item.quantity);
          lines.push({ product: null, item, priceC });
        }
      }

      let discountC = Number.isFinite(input.discount) ? toCents(Math.max(input.discount, 0)) : 0n;
      if (discountC > subtotalC) discountC = subtotalC;
      let totalC = subtotalC + shipC - discountC;
      if (totalC < 0n) totalC = 0n;

      const orderId = newId();
      await tx.execute(
        `INSERT INTO orders (id, user_id, customer_name, phone_1, phone_2, governorate, address, payment_method, payment_status, status,
                             subtotal, discount, shipping_fee, total_amount, notes, source)
         VALUES (?, NULL, ?, ?, ?, ?, ?, ?, 'pending', 'pending', ?, ?, ?, ?, ?, 'social')`,
        [orderId, input.customer_name.trim(), input.phone_1.trim(), input.phone_2.trim() || null, input.governorate, input.address,
          input.payment_method, fromCents(subtotalC), fromCents(discountC), fromCents(shipC), fromCents(totalC), input.notes.trim() || null]);

      if (pageName) {
        await tx.execute("INSERT INTO store_settings (name, value) VALUES (?, ?) ON DUPLICATE KEY UPDATE value = VALUES(value)", [PAGE_NAME_PREFIX + orderId, pageName]);
      }

      for (const { product, item, priceC } of lines) {
        const totalPrice = fromCents(priceC * BigInt(item.quantity));
        if (product) {
          await tx.execute(
            "INSERT INTO order_items (id, order_id, product_id, product_name, quantity, unit_price, total_price, unit_cost, color_id, color_name, image_url) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            [newId(), orderId, product.id, product.name, item.quantity, fromCents(priceC), totalPrice, product.purchase_price, item.color_id ?? null, item.custom_name ?? null, item.image_url ?? null]);
          await tx.execute("UPDATE products SET stock_quantity = GREATEST(stock_quantity - ?, 0) WHERE id = ?", [item.quantity, product.id]);
        } else {
          // Custom (off-catalog) line: never touches stock. NOTE: the live Postgres function had 9 values for 8 columns
          // here (leftover from the SKU removal), so custom lines failed there; this port implements the intended insert.
          await tx.execute(
            "INSERT INTO order_items (id, order_id, product_id, product_name, quantity, unit_price, total_price, unit_cost, image_url) VALUES (?, ?, NULL, ?, ?, ?, ?, NULL, ?)",
            [newId(), orderId, item.custom_name!.trim(), item.quantity, fromCents(priceC), totalPrice, item.image_url?.trim() || null]);
        }
      }
      return orderId;
    });
    return { id, error: null };
  } catch (error) {
    return { id: null, error: msg(error) };
  }
}
