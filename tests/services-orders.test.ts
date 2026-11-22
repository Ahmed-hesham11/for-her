import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { appDbEnabled, appDbSkip, IDS, resetAppDb, TEST_URL } from "./helpers/app-db";

// REAL MariaDB integration tests for the ported order RPCs (create_secure_order, calculate_order_quote,
// resolve_item_options). Run with:
//   TEST_MYSQL_URL=mysql://root:pw@127.0.0.1:3307/forher_app_test npm test
// A skip is NOT a pass: without TEST_MYSQL_URL nothing here is verified.

type Services = typeof import("../lib/services/orders");
type Dbm = typeof import("../lib/db");
let svc: Services;
let dbm: Dbm;

async function code(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
    return "NO_ERROR";
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

const base = { userId: IDS.userA, governorate: "Cairo", customerName: "Customer A", phone1: "01000000001", address: "addr", paymentMethod: "cod" };
const item = (product_id: string, quantity = 1, extra: { color_id?: string | null; size_id?: string | null } = {}) => ({ product_id, quantity, ...extra });

describe("order services on real MariaDB", { skip: appDbSkip }, () => {
  before(async () => {
    process.env.DATABASE_URL = TEST_URL;
    process.env.DB_POOL_SIZE = "16";
    await resetAppDb();
    dbm = await import("../lib/db");
    svc = await import("../lib/services/orders");
  });
  after(async () => { if (appDbEnabled) await dbm.closePool(); });

  beforeEach(async () => {
    for (const t of ["order_items", "meta_event_outbox", "orders", "cart_items", "carts"]) await dbm.db.execute(`DELETE FROM ${t}`);
    await dbm.db.execute("UPDATE products SET stock_quantity = 50 WHERE id <> ?", [IDS.prodPlain]);
    await dbm.db.execute("UPDATE products SET stock_quantity = 5 WHERE id = ?", [IDS.prodPlain]);
    await dbm.db.execute("UPDATE coupons SET used_count = 0");
  });

  // ---------------------------------------------------------------- quotes
  test("quote: exact decimal totals (3 x 199.99 + 50 shipping)", async () => {
    const q = await svc.calculateOrderQuote({ items: [item(IDS.prodPlain, 3)], governorate: "Cairo" });
    assert.deepEqual(q, { subtotal: 599.97, discount: 0, shipping_fee: 50, total_amount: 649.97 });
  });

  test("quote: percentage coupon is rounded half-up to cents; coupon code is case-insensitive", async () => {
    const q = await svc.calculateOrderQuote({ items: [item(IDS.prodPlain, 1)], couponCode: " pct10 ", governorate: "Giza" });
    // 199.99 * 10% = 19.999 -> 20.00
    assert.deepEqual(q, { subtotal: 199.99, discount: 20, shipping_fee: 60, total_amount: 239.99 });
  });

  test("quote: fixed discount is clamped to the subtotal", async () => {
    await dbm.db.execute("UPDATE coupons SET discount_value = 9999 WHERE id = ?", [IDS.couponFixed]);
    const q = await svc.calculateOrderQuote({ items: [item(IDS.prodEmoji, 1)], couponCode: "FIX20", governorate: "Cairo" });
    assert.equal(q.discount, 30);
    assert.equal(q.total_amount, 50);
    await dbm.db.execute("UPDATE coupons SET discount_value = 20 WHERE id = ?", [IDS.couponFixed]);
  });

  test("quote: business error codes are preserved exactly", async () => {
    const q = (o: Parameters<Services["calculateOrderQuote"]>[0]) => code(svc.calculateOrderQuote(o));
    assert.equal(await q({ items: [] }), "EMPTY_CART");
    assert.equal(await q({ items: null }), "EMPTY_CART");
    assert.equal(await q({ items: [item(IDS.prodPlain, 0)] }), "INVALID_QUANTITY");
    assert.equal(await q({ items: [item(IDS.prodPlain, 1.5)] }), "INVALID_QUANTITY");
    assert.equal(await q({ items: [item("b0000000-0000-4000-8000-0000000000ff")] }), "INVALID_PRODUCT");
    assert.equal(await q({ items: [item("not-a-uuid")] }), "INVALID_PRODUCT");
    assert.equal(await q({ items: [item(IDS.prodInactive)] }), "INACTIVE_PRODUCT");
    assert.equal(await q({ items: [item(IDS.prodPlain)], couponCode: "NOPE" }), "INVALID_COUPON");
    assert.equal(await q({ items: [item(IDS.prodPlain)], couponCode: "OFF" }), "INVALID_COUPON");
    assert.equal(await q({ items: [item(IDS.prodPlain)], couponCode: "OLD" }), "EXPIRED_COUPON");
    assert.equal(await q({ items: [item(IDS.prodPlain)], couponCode: "MIN500" }), "MINIMUM_ORDER_NOT_MET");
    await dbm.db.execute("UPDATE coupons SET used_count = 1 WHERE id = ?", [IDS.couponOnce]);
    assert.equal(await q({ items: [item(IDS.prodPlain)], couponCode: "ONCE" }), "COUPON_USAGE_LIMIT_REACHED");
  });

  // ---------------------------------------------------------------- create order
  test("create: totals, snapshots, stock, coupon counter, cart cleared, Meta outbox row (trigger)", async () => {
    await dbm.db.execute("INSERT INTO carts (id, user_id) VALUES ('99999999-9999-4999-8999-999999999999', ?)", [IDS.userA]);
    await dbm.db.execute("INSERT INTO cart_items (id, cart_id, product_id, quantity) VALUES (UUID(), '99999999-9999-4999-8999-999999999999', ?, 1)", [IDS.prodPlain]);

    const order = await svc.createSecureOrder({ ...base, items: [item(IDS.prodPlain, 2), item(IDS.prodColors, 1, { color_id: IDS.colorRed })], couponCode: "PCT10", requestId: "req-1" });
    // subtotal 399.98 + 100.00 = 499.98 ; discount 10% = 49.998 -> 50.00 ; shipping 50
    assert.equal(order.subtotal, 499.98);
    assert.equal(order.discount, 50);
    assert.equal(order.shipping_fee, 50);
    assert.equal(order.total_amount, 499.98);
    assert.ok(order.order_number >= 1);

    const row = await dbm.db.queryOne<Record<string, string>>("SELECT status, payment_status, subtotal, discount, total_amount, request_id, coupon_id FROM orders WHERE id = ?", [order.order_id]);
    assert.equal(row?.status, "pending");
    assert.equal(row?.payment_status, "pending");
    assert.equal(row?.total_amount, "499.98");
    assert.equal(row?.coupon_id, IDS.couponPct);

    const lines = await dbm.db.query<Record<string, string | number | null>>("SELECT product_id, quantity, unit_price, total_price, unit_cost, color_name, image_url FROM order_items WHERE order_id = ? ORDER BY unit_price DESC", [order.order_id]);
    assert.equal(lines.length, 2);
    assert.equal(lines[0].unit_price, "199.99");
    assert.equal(lines[0].total_price, "399.98");
    assert.equal(lines[0].unit_cost, "80.00");
    assert.equal(lines[1].color_name, "Red");
    assert.equal(lines[1].image_url, "https://forher-272.com/uploads/products/red.jpg");

    const stock = await dbm.db.queryOne<{ a: number; b: number }>("SELECT (SELECT stock_quantity FROM products WHERE id = ?) AS a, (SELECT stock_quantity FROM products WHERE id = ?) AS b", [IDS.prodPlain, IDS.prodColors]);
    assert.deepEqual({ a: Number(stock?.a), b: Number(stock?.b) }, { a: 3, b: 49 });
    assert.equal(Number((await dbm.db.queryOne<{ n: number }>("SELECT used_count AS n FROM coupons WHERE id = ?", [IDS.couponPct]))?.n), 1);
    assert.equal(Number((await dbm.db.queryOne<{ n: number }>("SELECT COUNT(*) AS n FROM cart_items"))?.n), 0, "cart must be emptied");
    const outbox = await dbm.db.queryOne<{ event_name: string; event_id: string; status: string }>("SELECT event_name, event_id, status FROM meta_event_outbox WHERE order_id = ?", [order.order_id]);
    assert.deepEqual(outbox, { event_name: "Purchase", event_id: order.order_id, status: "pending" });
  });

  test("create: the SAME order_number sequence never repeats", async () => {
    const a = await svc.createSecureOrder({ ...base, items: [item(IDS.prodEmoji)] });
    const b = await svc.createSecureOrder({ ...base, items: [item(IDS.prodEmoji)] });
    assert.ok(b.order_number > a.order_number);
  });

  test("create: business error codes (incl. option errors) are preserved exactly", async () => {
    const c = (o: Partial<Parameters<Services["createSecureOrder"]>[0]> & { items: ReturnType<typeof item>[] | null }) => code(svc.createSecureOrder({ ...base, ...o }));
    assert.equal(await c({ userId: null, items: [item(IDS.prodPlain)] }), "AUTHENTICATION_REQUIRED");
    assert.equal(await c({ items: [] }), "EMPTY_CART");
    assert.equal(await c({ items: [item(IDS.prodPlain)], paymentMethod: "bitcoin" }), "INVALID_PAYMENT_METHOD");
    assert.equal(await c({ items: [item(IDS.prodPlain)], governorate: "Nowhere" }), "INVALID_GOVERNORATE");
    assert.equal(await c({ items: [item(IDS.prodPlain)], governorate: "Closed" }), "INVALID_GOVERNORATE");
    assert.equal(await c({ items: [item(IDS.prodPlain, 0)] }), "INVALID_QUANTITY");
    assert.equal(await c({ items: [item("b0000000-0000-4000-8000-0000000000ff")] }), "INVALID_PRODUCT");
    assert.equal(await c({ items: [item(IDS.prodInactive)] }), "INACTIVE_PRODUCT");
    assert.equal(await c({ items: [item(IDS.prodColors)] }), "COLOR_REQUIRED");
    assert.equal(await c({ items: [item(IDS.prodColors, 1, { color_id: IDS.colorOnly })] }), "INVALID_COLOR"); // another product's color
    assert.equal(await c({ items: [item(IDS.prodPlain, 1, { color_id: IDS.colorRed })] }), "INVALID_COLOR");
    assert.equal(await c({ items: [item(IDS.prodSizes)] }), "SIZE_REQUIRED");
    assert.equal(await c({ items: [item(IDS.prodSizes, 1, { size_id: "d0000000-0000-4000-8000-0000000000ff" })] }), "INVALID_SIZE");
    assert.equal(await c({ items: [item(IDS.prodPlain, 1, { size_id: IDS.sizeM })] }), "INVALID_SIZE");
    assert.equal(await c({ items: [item(IDS.prodPlain)], couponCode: "NOPE" }), "INVALID_COUPON");
    assert.equal(await c({ items: [item(IDS.prodPlain)], couponCode: "OLD" }), "EXPIRED_COUPON");
    assert.equal(await c({ items: [item(IDS.prodPlain)], couponCode: "MIN500" }), "MINIMUM_ORDER_NOT_MET");
    assert.equal(await c({ items: [item(IDS.prodSizes, 1, { size_id: IDS.sizeL })] }), "NO_ERROR"); // single color auto-selected
    const line = await dbm.db.queryOne<{ color_name: string; size_name: string }>("SELECT color_name, size_name FROM order_items");
    assert.deepEqual(line, { color_name: "Gold", size_name: "L" });
  });

  test("create: a failure rolls EVERYTHING back (no order, stock and coupon untouched)", async () => {
    const result = await code(svc.createSecureOrder({ ...base, items: [item(IDS.prodPlain, 2), item(IDS.prodInactive)], couponCode: "PCT10" }));
    assert.equal(result, "INACTIVE_PRODUCT");
    assert.equal(Number((await dbm.db.queryOne<{ n: number }>("SELECT COUNT(*) AS n FROM orders"))?.n), 0);
    assert.equal(Number((await dbm.db.queryOne<{ n: number }>("SELECT stock_quantity AS n FROM products WHERE id = ?", [IDS.prodPlain]))?.n), 5);
    assert.equal(Number((await dbm.db.queryOne<{ n: number }>("SELECT used_count AS n FROM coupons WHERE id = ?", [IDS.couponPct]))?.n), 0);
  });

  test("create: DB-level failure after partial work also rolls back (NOT NULL customer name)", async () => {
    const result = await code(svc.createSecureOrder({ ...base, customerName: null, items: [item(IDS.prodPlain, 2)], couponCode: "PCT10" }));
    assert.match(result, /^DB_/);
    assert.equal(Number((await dbm.db.queryOne<{ n: number }>("SELECT COUNT(*) AS n FROM orders"))?.n), 0);
    assert.equal(Number((await dbm.db.queryOne<{ n: number }>("SELECT used_count AS n FROM coupons WHERE id = ?", [IDS.couponPct]))?.n), 0);
  });

  test("create: Arabic + emoji product names survive into order_items", async () => {
    const o = await svc.createSecureOrder({ ...base, items: [item(IDS.prodEmoji, 2)], notes: "ملاحظة 🌸" });
    const l = await dbm.db.queryOne<{ product_name: string }>("SELECT product_name FROM order_items WHERE order_id = ?", [o.order_id]);
    assert.equal(l?.product_name, "فستان 🌸 صيفي");
    const n = await dbm.db.queryOne<{ notes: string }>("SELECT notes FROM orders WHERE id = ?", [o.order_id]);
    assert.equal(n?.notes, "ملاحظة 🌸");
  });

  // ---------------------------------------------------------------- idempotency
  test("idempotency: same (user, request_id) returns the same order, once", async () => {
    const a = await svc.createSecureOrder({ ...base, items: [item(IDS.prodPlain)], requestId: "dup-1" });
    const b = await svc.createSecureOrder({ ...base, items: [item(IDS.prodPlain)], requestId: " dup-1 " });
    assert.equal(a.order_id, b.order_id);
    assert.equal(a.order_number, b.order_number);
    assert.equal(Number((await dbm.db.queryOne<{ n: number }>("SELECT COUNT(*) AS n FROM orders"))?.n), 1);
    assert.equal(Number((await dbm.db.queryOne<{ n: number }>("SELECT stock_quantity AS n FROM products WHERE id = ?", [IDS.prodPlain]))?.n), 4, "stock must be deducted once");
  });

  test("idempotency: 15 parallel identical requests create exactly ONE order", async () => {
    const results = await Promise.allSettled(Array.from({ length: 15 }, () => svc.createSecureOrder({ ...base, items: [item(IDS.prodPlain)], requestId: "parallel-1", couponCode: "FIX20" })));
    assert.ok(results.every((r) => r.status === "fulfilled"), JSON.stringify(results.filter((r) => r.status === "rejected")));
    const ids = new Set(results.map((r) => (r as PromiseFulfilledResult<{ order_id: string }>).value.order_id));
    assert.equal(ids.size, 1);
    assert.equal(Number((await dbm.db.queryOne<{ n: number }>("SELECT COUNT(*) AS n FROM orders"))?.n), 1);
    assert.equal(Number((await dbm.db.queryOne<{ n: number }>("SELECT used_count AS n FROM coupons WHERE id = ?", [IDS.couponFixed]))?.n), 1, "coupon consumed once");
  });

  test("idempotency is per user: another user may reuse the same request_id", async () => {
    const a = await svc.createSecureOrder({ ...base, items: [item(IDS.prodPlain)], requestId: "shared" });
    const b = await svc.createSecureOrder({ ...base, userId: IDS.userB, items: [item(IDS.prodPlain)], requestId: "shared" });
    assert.notEqual(a.order_id, b.order_id);
  });

  // ---------------------------------------------------------------- concurrency
  test("stock: 12 simultaneous buyers of a stock-5 product — ordering when out of stock is ALLOWED by design; stock floors at 0; no lost updates, no errors", async () => {
    // NOTE: the Postgres production function never rejected for stock (migrations allow_ordering_when_out_of_stock +
    // clamp_stock_at_zero), so "exactly 5 succeed" is NOT the live business rule. This test pins the real behaviour.
    const users = [IDS.userA, IDS.userB];
    const results = await Promise.allSettled(Array.from({ length: 12 }, (_, i) => svc.createSecureOrder({ ...base, userId: users[i % 2], items: [item(IDS.prodPlain)], requestId: `buyer-${i}` })));
    assert.equal(results.filter((r) => r.status === "fulfilled").length, 12, JSON.stringify(results.filter((r) => r.status === "rejected")));
    assert.equal(Number((await dbm.db.queryOne<{ n: number }>("SELECT stock_quantity AS n FROM products WHERE id = ?", [IDS.prodPlain]))?.n), 0);
    assert.equal(Number((await dbm.db.queryOne<{ n: number }>("SELECT COUNT(*) AS n FROM orders"))?.n), 12);
    assert.equal(Number((await dbm.db.queryOne<{ n: number }>("SELECT COUNT(DISTINCT order_number) AS n FROM orders"))?.n), 12);
  });

  test("stock: concurrent orders on a well-stocked product decrement exactly (no lost update)", async () => {
    const users = [IDS.userA, IDS.userB];
    const results = await Promise.allSettled(Array.from({ length: 20 }, (_, i) => svc.createSecureOrder({ ...base, userId: users[i % 2], items: [item(IDS.prodColors, 2, { color_id: IDS.colorRed })] })));
    assert.equal(results.filter((r) => r.status === "fulfilled").length, 20);
    assert.equal(Number((await dbm.db.queryOne<{ n: number }>("SELECT stock_quantity AS n FROM products WHERE id = ?", [IDS.prodColors]))?.n), 50 - 40);
  });

  test("stock: carts with the same products in opposite order never deadlock-fail", async () => {
    const results = await Promise.allSettled(Array.from({ length: 12 }, (_, i) =>
      svc.createSecureOrder({ ...base, userId: i % 2 ? IDS.userA : IDS.userB, items: i % 2 ? [item(IDS.prodPlain), item(IDS.prodEmoji)] : [item(IDS.prodEmoji), item(IDS.prodPlain)] })));
    assert.ok(results.every((r) => r.status === "fulfilled"), JSON.stringify(results.filter((r) => r.status === "rejected")));
  });

  test("coupon: max_uses=1 with 6 parallel orders -> exactly one succeeds, the rest get COUPON_USAGE_LIMIT_REACHED", async () => {
    const results = await Promise.allSettled(Array.from({ length: 6 }, (_, i) =>
      svc.createSecureOrder({ ...base, userId: i % 2 ? IDS.userA : IDS.userB, items: [item(IDS.prodColors, 1, { color_id: IDS.colorBlue })], couponCode: "ONCE", requestId: `once-${i}` })));
    const ok = results.filter((r) => r.status === "fulfilled").length;
    const failures = results.filter((r): r is PromiseRejectedResult => r.status === "rejected").map((r) => (r.reason as Error).message);
    assert.equal(ok, 1);
    assert.deepEqual([...new Set(failures)], ["COUPON_USAGE_LIMIT_REACHED"]);
    assert.equal(Number((await dbm.db.queryOne<{ n: number }>("SELECT used_count AS n FROM coupons WHERE id = ?", [IDS.couponOnce]))?.n), 1);
  });

  // ---------------------------------------------------------------- DB constraints behind the services
  test("schema: UNIQUE(user_id, request_id) is enforced by the database itself", async () => {
    await svc.createSecureOrder({ ...base, items: [item(IDS.prodPlain)], requestId: "uq" });
    const result = await code(dbm.db.execute(
      "INSERT INTO orders (id, user_id, customer_name, phone_1, governorate, address, request_id) VALUES (UUID(), ?, 'x', '1', 'Cairo', 'a', 'uq')", [IDS.userA]));
    assert.equal(result, "DB_DUPLICATE_ENTRY_1062");
  });

  test("schema: stock is floored at 0 by the trigger on insert and update", { skip: process.env.TEST_NO_TRIGGERS === "1" && "optional triggers not installed" }, async () => {
    await dbm.db.execute("UPDATE products SET stock_quantity = -7 WHERE id = ?", [IDS.prodPlain]);
    assert.equal(Number((await dbm.db.queryOne<{ n: number }>("SELECT stock_quantity AS n FROM products WHERE id = ?", [IDS.prodPlain]))?.n), 0);
  });

  test("schema: CHECK constraints reject bad data (status, money, quantity)", async () => {
    const o = await svc.createSecureOrder({ ...base, items: [item(IDS.prodPlain)] });
    assert.match(await code(dbm.db.execute("UPDATE orders SET status = 'bogus' WHERE id = ?", [o.order_id])), /^DB_/);
    assert.match(await code(dbm.db.execute("UPDATE orders SET total_amount = -1 WHERE id = ?", [o.order_id])), /^DB_/);
    assert.match(await code(dbm.db.execute("UPDATE order_items SET quantity = 0 WHERE order_id = ?", [o.order_id])), /^DB_/);
  });

  test("schema: cart_items option key — same product/color/size cannot be inserted twice, different color can", async () => {
    await dbm.db.execute("INSERT INTO carts (id, user_id) VALUES (UUID(), ?)", [IDS.userA]);
    const cart = await dbm.db.queryOne<{ id: string }>("SELECT id FROM carts WHERE user_id = ?", [IDS.userA]);
    await dbm.db.execute("INSERT INTO cart_items (id, cart_id, product_id, quantity, color_id) VALUES (UUID(), ?, ?, 1, ?)", [cart!.id, IDS.prodColors, IDS.colorRed]);
    assert.equal(await code(dbm.db.execute("INSERT INTO cart_items (id, cart_id, product_id, quantity, color_id) VALUES (UUID(), ?, ?, 1, ?)", [cart!.id, IDS.prodColors, IDS.colorRed])), "DB_DUPLICATE_ENTRY_1062");
    await dbm.db.execute("INSERT INTO cart_items (id, cart_id, product_id, quantity, color_id) VALUES (UUID(), ?, ?, 1, ?)", [cart!.id, IDS.prodColors, IDS.colorBlue]);
    // NULL color twice is also a duplicate (this is what the COALESCE expression index guaranteed in Postgres)
    await dbm.db.execute("INSERT INTO cart_items (id, cart_id, product_id, quantity) VALUES (UUID(), ?, ?, 1)", [cart!.id, IDS.prodPlain]);
    assert.equal(await code(dbm.db.execute("INSERT INTO cart_items (id, cart_id, product_id, quantity) VALUES (UUID(), ?, ?, 1)", [cart!.id, IDS.prodPlain])), "DB_DUPLICATE_ENTRY_1062");
  });

  test("schema: NO PAD collation keeps 'Accessories' and 'Accessories ' distinct (production data quirk)", async () => {
    await dbm.db.execute("INSERT INTO categories (id, name) VALUES (UUID(), 'Accessories ')");
    const n = await dbm.db.queryOne<{ n: number }>("SELECT COUNT(*) AS n FROM categories WHERE name LIKE 'Accessories%'");
    assert.equal(Number(n?.n), 2);
    await dbm.db.execute("DELETE FROM categories WHERE name = 'Accessories '");
  });
});
