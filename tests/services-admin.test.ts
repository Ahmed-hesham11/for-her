import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { appDbEnabled, appDbSkip, IDS, resetAppDb, TEST_URL } from "./helpers/app-db";

// REAL MariaDB tests for the admin data layer (ports of admin_create_purchase, admin_create_manual_order,
// admin_save_product_options, admin_set_user_role, the report RPCs, ...).

/* eslint-disable @typescript-eslint/no-explicit-any */
let m: Record<string, any> = {};
let dbm: typeof import("../lib/db");

const n = async (sql: string, params: unknown[] = []) => Number(((await dbm.db.queryOne<{ n: string | number }>(sql, params)) as { n: string | number }).n);

async function clean() {
  for (const t of ["order_items", "meta_event_outbox", "orders", "cart_items", "carts", "purchase_items", "purchases", "supplier_products", "wishlists", "admin_audit_log", "store_settings"]) await dbm.db.execute(`DELETE FROM ${t}`);
  await dbm.db.execute("DELETE FROM products WHERE id NOT IN (?, ?, ?, ?, ?)", [IDS.prodPlain, IDS.prodColors, IDS.prodSizes, IDS.prodInactive, IDS.prodEmoji]);
  await dbm.db.execute("DELETE FROM categories WHERE id <> ?", [IDS.catA]);
  await dbm.db.execute("DELETE FROM suppliers WHERE id <> ?", [IDS.supplier]);
  await dbm.db.execute("UPDATE shipping_rates SET shipping_fee = 50, is_active = 1 WHERE governorate = 'Cairo'");
  await dbm.db.execute("UPDATE products SET original_price = NULL, is_active = IF(id = ?, 0, 1), stock_quantity = 50, purchase_price = 10, selling_price = 100 WHERE id <> ?", [IDS.prodInactive, IDS.prodPlain]);
  await dbm.db.execute("UPDATE products SET is_active = 1 WHERE id = ?", [IDS.prodPlain]);
  await dbm.db.execute("UPDATE products SET selling_price = 50.50, purchase_price = 20 WHERE id = ?", [IDS.prodSizes]);
  await dbm.db.execute("UPDATE products SET selling_price = 30, purchase_price = 10 WHERE id = ?", [IDS.prodEmoji]);
  await dbm.db.execute("UPDATE products SET purchase_price = 40 WHERE id = ?", [IDS.prodColors]);
  await dbm.db.execute("UPDATE products SET stock_quantity = 5, purchase_price = 80, selling_price = 199.99 WHERE id = ?", [IDS.prodPlain]);
  await dbm.db.execute("UPDATE profiles SET role = 'customer' WHERE id IN (?, ?)", [IDS.userA, IDS.userB]);
}

describe("admin services on real MariaDB", { skip: appDbSkip }, () => {
  before(async () => {
    process.env.DATABASE_URL = TEST_URL;
    process.env.DB_POOL_SIZE = "16";
    await resetAppDb();
    dbm = await import("../lib/db");
    m = {
      purchases: await import("../lib/admin/purchases"),
      orders: await import("../lib/admin/orders"),
      products: await import("../lib/admin/products"),
      users: await import("../lib/admin/users"),
      data: await import("../lib/admin/data"),
      customers: await import("../lib/admin/customers"),
      coupons: await import("../lib/admin/coupons"),
      categories: await import("../lib/admin/categories"),
      suppliers: await import("../lib/admin/suppliers"),
      shipping: await import("../lib/admin/shipping"),
      svc: await import("../lib/services/orders"),
      memo: await import("../lib/memo-cache"),
      store: await import("../lib/storefront-data-server"),
    };
  });
  after(async () => { if (appDbEnabled) await dbm.closePool(); });
  beforeEach(clean);

  // ------------------------------------------------------------------ supplier termination
  test("terminateSupplier: deactivates supplier + its exclusive products, keeps products shared with another active supplier", async () => {
    const other = (await m.suppliers.createSupplier({ name: "Other", phone: "", email: "", address: "", notes: "", is_active: true })).id;
    const dead = (await m.suppliers.createSupplier({ name: "Dead", phone: "", email: "", address: "", notes: "", is_active: true })).id;
    const link = (s: string, p: string) => dbm.db.execute("INSERT INTO supplier_products (id, supplier_id, product_id, purchase_price) VALUES (UUID(), ?, ?, 5)", [s, p]);
    await link(dead, IDS.prodPlain);      // exclusive -> off
    await link(dead, IDS.prodColors);     // shared with active "other" -> stays
    await link(other, IDS.prodColors);
    await link(IDS.supplier, IDS.prodSizes); // unrelated supplier's product -> untouched
    const active = (id: string) => n("SELECT is_active AS n FROM products WHERE id = ?", [id]);
    const sup = (id: string) => n("SELECT is_active AS n FROM suppliers WHERE id = ?", [id]);

    const r = await m.suppliers.terminateSupplier(dead);
    assert.equal(r.error, null);
    assert.equal(r.deactivated, 1);
    assert.equal(r.kept, 1);
    assert.equal(await sup(dead), 0);
    assert.equal(await sup(other), 1);
    assert.equal(await sup(IDS.supplier), 1);
    assert.equal(await active(IDS.prodPlain), 0);
    assert.equal(await active(IDS.prodColors), 1);
    assert.equal(await active(IDS.prodSizes), 1);
    assert.equal(await n("SELECT COUNT(*) AS n FROM supplier_products WHERE supplier_id = ?", [dead]), 2); // links/history kept

    // Shared product whose other supplier is already inactive is NOT protected.
    await dbm.db.execute("UPDATE suppliers SET is_active = 0 WHERE id = ?", [other]);
    await dbm.db.execute("UPDATE suppliers SET is_active = 1 WHERE id = ?", [dead]);
    const r2 = await m.suppliers.terminateSupplier(dead);
    assert.equal(r2.deactivated, 2);
    assert.equal(await active(IDS.prodColors), 0);

    // Idempotent, and unknown supplier errors without touching anything.
    assert.equal((await m.suppliers.terminateSupplier(dead)).error, null);
    assert.equal((await m.suppliers.terminateSupplier("f0000000-0000-4000-8000-0000000000ee")).error, "SUPPLIER_NOT_FOUND");
    assert.equal(await active(IDS.prodSizes), 1);
  });

  test("restoreSupplier: re-enables the supplier and only the products the termination switched off", async () => {
    const mk = async (name: string) => (await m.suppliers.createSupplier({ name, phone: "", email: "", address: "", notes: "", is_active: true })).id;
    const a = await mk("A"), b = await mk("B");
    const link = (s: string, p: string) => dbm.db.execute("INSERT INTO supplier_products (id, supplier_id, product_id, purchase_price) VALUES (UUID(), ?, ?, 5)", [s, p]);
    await link(a, IDS.prodPlain);   // only A
    await link(a, IDS.prodColors);  // shared A+B
    await link(b, IDS.prodColors);
    await link(a, IDS.prodSizes);   // hidden manually before -> must stay hidden
    await dbm.db.execute("UPDATE products SET is_active = 0 WHERE id = ?", [IDS.prodSizes]);
    const active = (id: string) => n("SELECT is_active AS n FROM products WHERE id = ?", [id]);

    // simple round trip
    await m.suppliers.terminateSupplier(a);
    assert.equal(await active(IDS.prodPlain), 0);
    const r = await m.suppliers.restoreSupplier(a);
    assert.equal(r.error, null);
    assert.equal(r.reactivated, 1);
    assert.equal(await n("SELECT is_active AS n FROM suppliers WHERE id = ?", [a]), 1);
    assert.equal(await active(IDS.prodPlain), 1);
    assert.equal(await active(IDS.prodColors), 1);
    assert.equal(await active(IDS.prodSizes), 0);
    assert.equal(await n("SELECT COUNT(*) AS n FROM store_settings WHERE name LIKE 'supplier_term:%'"), 0);

    // A ends (colors survives thanks to B), then B ends (colors goes off), then A comes back -> colors back on
    await m.suppliers.terminateSupplier(a);
    assert.equal(await active(IDS.prodColors), 1);
    await m.suppliers.terminateSupplier(b);
    assert.equal(await active(IDS.prodColors), 0);
    const r2 = await m.suppliers.restoreSupplier(a);
    assert.equal(r2.reactivated, 2); // plain + colors
    assert.equal(await active(IDS.prodColors), 1);
    assert.equal(await active(IDS.prodSizes), 0);

    // restoring something never terminated is harmless; unknown id errors
    assert.equal((await m.suppliers.restoreSupplier(b)).error, null);
    assert.equal((await m.suppliers.restoreSupplier("f0000000-0000-4000-8000-0000000000ee")).error, "SUPPLIER_NOT_FOUND");
  });

  // ------------------------------------------------------------------ purchases
  test("purchase: created as 'received', total exact, stock added and purchase_price updated", async () => {
    const r = await m.purchases.createPurchase({ supplier_id: IDS.supplier, purchase_date: "2026-11-20", notes: " restock ", items: [
      { product_id: IDS.prodPlain, quantity: 10, unit_cost: 75.35 }, { product_id: IDS.prodColors, quantity: 3, unit_cost: 12.1 }] });
    assert.equal(r.error, null);
    const p = await dbm.db.queryOne<Record<string, string>>("SELECT status, total_amount, notes, purchase_date FROM purchases WHERE id = ?", [r.id]);
    assert.deepEqual({ ...p }, { status: "received", total_amount: "789.80", notes: "restock", purchase_date: "2026-11-20" });
    assert.equal(await n("SELECT stock_quantity AS n FROM products WHERE id = ?", [IDS.prodPlain]), 15);
    assert.equal(await n("SELECT purchase_price AS n FROM products WHERE id = ?", [IDS.prodPlain]), 75.35);
    const detail = await m.purchases.getAdminPurchaseById(r.id);
    assert.equal(detail.items.length, 2);
    assert.equal(detail.purchase.supplier_name, "Supplier One");
    assert.equal(detail.purchase.total_amount, 789.8);
    const list = await m.purchases.getAdminPurchases({ search: "Supplier" });
    assert.equal(list.total, 1);
  });

  test("purchase: invalid product / FK failure rolls everything back (no purchase row, stock untouched)", async () => {
    const bad = await m.purchases.createPurchase({ supplier_id: IDS.supplier, purchase_date: "2026-11-20", notes: "", items: [
      { product_id: IDS.prodPlain, quantity: 10, unit_cost: 1 }, { product_id: "b0000000-0000-4000-8000-0000000000ff", quantity: 1, unit_cost: 1 }] });
    assert.equal(bad.error, "INVALID_PRODUCT");
    const bad2 = await m.purchases.createPurchase({ supplier_id: "f0000000-0000-4000-8000-0000000000ff", purchase_date: "2026-11-20", notes: "", items: [{ product_id: IDS.prodPlain, quantity: 10, unit_cost: 1 }] });
    assert.match(bad2.error, /^DB_FOREIGN_KEY/);
    assert.equal(await n("SELECT COUNT(*) AS n FROM purchases"), 0);
    assert.equal(await n("SELECT stock_quantity AS n FROM products WHERE id = ?", [IDS.prodPlain]), 5);
  });

  test("purchase: 12 concurrent purchases add up exactly (no lost updates)", async () => {
    const rs = await Promise.all(Array.from({ length: 12 }, () => m.purchases.createPurchase({ supplier_id: IDS.supplier, purchase_date: "2026-11-20", notes: "", items: [{ product_id: IDS.prodColors, quantity: 2, unit_cost: 9.99 }] })));
    assert.ok(rs.every((r: { error: string | null }) => r.error === null), JSON.stringify(rs.filter((r: { error: string | null }) => r.error)));
    assert.equal(await n("SELECT stock_quantity AS n FROM products WHERE id = ?", [IDS.prodColors]), 50 + 24);
    assert.equal(await n("SELECT SUM(total_amount) AS n FROM purchases"), 239.76);
  });

  test("purchase: client-side validation messages", async () => {
    assert.equal((await m.purchases.createPurchase({ supplier_id: "", purchase_date: "x", notes: "", items: [] })).error, "Supplier is required.");
    assert.equal((await m.purchases.createPurchase({ supplier_id: IDS.supplier, purchase_date: "x", notes: "", items: [] })).error, "Add at least one product line.");
    assert.match((await m.purchases.createPurchase({ supplier_id: IDS.supplier, purchase_date: "x", notes: "", items: [{ product_id: IDS.prodPlain, quantity: 0, unit_cost: 1 }] })).error, /whole quantity/);
  });

  // ------------------------------------------------------------------ manual / social orders
  const manual = (items: any[], over: Record<string, unknown> = {}) => m.orders.createManualOrder({
    customer_name: " Sara ", phone_1: "01234567890", phone_2: "", governorate: "Cairo", address: "Street", payment_method: "cod", notes: "", discount: 0, items, ...over });
  const line = (product_id: string | null, quantity: number, over: Record<string, unknown> = {}) => ({ product_id, custom_name: null, unit_price: null, image_url: null, quantity, ...over });

  test("social order invoice page name: stored only when given, shown only on that order, validated", async () => {
    const a = await manual([line(IDS.prodPlain, 1)], { invoice_page_name: "  Lovely Page  " });
    const b = await manual([line(IDS.prodPlain, 1)]);
    const c = await manual([line(IDS.prodPlain, 1)], { invoice_page_name: "   " });
    assert.equal((await m.orders.getAdminOrderById(a.id)).order.invoice_page_name, "Lovely Page");
    assert.equal((await m.orders.getAdminOrderById(b.id)).order.invoice_page_name, null);
    assert.equal((await m.orders.getAdminOrderById(c.id)).order.invoice_page_name, null);
    assert.equal(await n("SELECT COUNT(*) AS n FROM store_settings WHERE name LIKE 'order_page:%'"), 1);
    const tooLong = await manual([line(IDS.prodPlain, 1)], { invoice_page_name: "x".repeat(61) });
    assert.match(tooLong.error, /أطول/);
    // website orders never read it
    const web = await m.svc.createSecureOrder({ userId: IDS.userA, items: [{ product_id: IDS.prodEmoji, quantity: 1 }], governorate: "Cairo", customerName: "Alice A", phone1: "01000000001", address: "a", paymentMethod: "cod" });
    assert.equal((await m.orders.getAdminOrderById(web.order_id)).order.invoice_page_name, null);
  });

  test("manual order: source=social, user_id NULL, shipping + clamped discount, stock deducted (floor 0), no Meta outbox row", async () => {
    const r = await manual([line(IDS.prodPlain, 7), line(IDS.prodColors, 1, { unit_price: 1, color_id: IDS.colorBlue })], { discount: 1_000_000 });
    assert.equal(r.error, null);
    const o = await dbm.db.queryOne<Record<string, string | null>>("SELECT user_id, source, status, subtotal, discount, shipping_fee, total_amount, customer_name, phone_2 FROM orders WHERE id = ?", [r.id]);
    // Catalog pricing is authoritative (100 for the second item even though 1 was submitted); discount clamps to subtotal.
    assert.deepEqual({ ...o }, { user_id: null, source: "social", status: "pending", subtotal: "1499.93", discount: "1499.93", shipping_fee: "50.00", total_amount: "50.00", customer_name: "Sara", phone_2: null });
    assert.equal(await n("SELECT stock_quantity AS n FROM products WHERE id = ?", [IDS.prodPlain]), 0, "5 - 7 floors at 0");
    const items = await dbm.db.query<Record<string, string | null>>("SELECT unit_price, total_price, unit_cost, color_id, color_name FROM order_items WHERE order_id = ? ORDER BY unit_price DESC", [r.id]);
    assert.deepEqual(items.map((i) => ({ ...i })), [{ unit_price: "199.99", total_price: "1399.93", unit_cost: "80.00", color_id: null, color_name: null }, { unit_price: "100.00", total_price: "100.00", unit_cost: "40.00", color_id: IDS.colorBlue, color_name: "Blue" }]);
    assert.equal(await n("SELECT COUNT(*) AS n FROM meta_event_outbox"), 0);
  });

  test("manual order: custom (off-catalog) line is stored without touching stock — fixes the live 9-values-for-8-columns bug", async () => {
    const r = await manual([line(null, 2, { custom_name: "قطعة خاصة 🌸", unit_price: 33.33, image_url: "https://forher-272.com/uploads/orders/x.jpg" })]);
    assert.equal(r.error, null, r.error);
    const it = await dbm.db.queryOne<Record<string, any>>("SELECT product_id, product_name, quantity, unit_price, total_price, unit_cost, image_url FROM order_items WHERE order_id = ?", [r.id]);
    assert.deepEqual({ ...it }, { product_id: null, product_name: "قطعة خاصة 🌸", quantity: 2, unit_price: "33.33", total_price: "66.66", unit_cost: null, image_url: "https://forher-272.com/uploads/orders/x.jpg" });
    assert.equal(await n("SELECT SUM(stock_quantity) AS n FROM products"), 5 + 50 * 4);
  });

  test("manual order: error codes preserved", async () => {
    assert.equal((await manual([line(IDS.prodPlain, 1)], { governorate: "Atlantis" })).error, "INVALID_GOVERNORATE");
    assert.equal((await manual([line(IDS.prodPlain, 1)], { payment_method: "x" })).error, "INVALID_PAYMENT_METHOD");
    assert.equal((await manual([line(IDS.prodInactive, 1)])).error, "INACTIVE_PRODUCT");
    assert.equal((await manual([line("b0000000-0000-4000-8000-0000000000ff", 1)])).error, "INVALID_PRODUCT");
    assert.equal((await manual([line(IDS.prodColors, 1, { color_id: "c0000000-0000-4000-8000-000000000099" })])).error, "INVALID_COLOR");
    assert.equal((await manual([line(null, 1, { custom_name: "x", unit_price: null })])).error, "كل سطر يحتاج منتجًا من الموقع، أو اسم وسعر لمنتج غير موجود في الموقع.");
    assert.equal(await n("SELECT COUNT(*) AS n FROM orders"), 0, "failed manual orders leave nothing behind");
  });

  test("order status / payment / confirmed / printed updates + admin list filters", async () => {
    const o = await m.svc.createSecureOrder({ userId: IDS.userA, items: [{ product_id: IDS.prodEmoji, quantity: 1 }], governorate: "Cairo", customerName: "Alice A", phone1: "01000000001", address: "a", paymentMethod: "cod" });
    assert.equal((await m.orders.updateOrderStatus(o.order_id, "shipped")).error, null);
    assert.equal((await m.orders.updatePaymentStatus(o.order_id, "paid")).error, null);
    assert.equal((await m.orders.updateOrderConfirmed(o.order_id, true)).error, null);
    assert.equal((await m.orders.updateOrderPrinted(o.order_id, true)).error, null);
    assert.match((await m.orders.updateOrderStatus(o.order_id, "bogus")).error, /^DB_/);
    const d = await m.orders.getAdminOrderById(o.order_id);
    assert.deepEqual({ status: d.order.status, pay: d.order.payment_status, c: d.order.confirmed, p: d.order.printed, n: d.order.order_count, items: d.items.length }, { status: "shipped", pay: "paid", c: true, p: true, n: 1, items: 1 });
    assert.equal((await m.orders.getAdminOrders({ status: "shipped" })).total, 1);
    assert.equal((await m.orders.getAdminOrders({ status: "pending" })).total, 0);
    assert.equal((await m.orders.getAdminOrders({ paymentStatus: "paid", search: "Alice" })).total, 1);
    assert.equal((await m.orders.getAdminOrders({ search: `#${o.order_number}` })).total, 1);
    assert.equal((await m.orders.getAdminOrders({ categoryId: IDS.catA })).total, 1);
    // product filter: matches orders containing that product, combines with other filters, ignores junk ids
    assert.equal((await m.orders.getAdminOrders({ productId: IDS.prodEmoji })).total, 1);
    assert.equal((await m.orders.getAdminOrders({ productId: IDS.prodPlain })).total, 0);
    assert.equal((await m.orders.getAdminOrders({ productId: IDS.prodEmoji, status: "pending" })).total, 0);
    assert.equal((await m.orders.getAdminOrders({ productId: "x' OR 1=1 --" })).total, 1);
    // free-text product name: matches the name written on the line (all words, any order), not customer fields
    const emojiName = (await dbm.db.queryOne<{ product_name: string }>("SELECT product_name FROM order_items WHERE order_id = ?", [o.order_id]))!.product_name;
    const firstWord = emojiName.split(" ")[0];
    assert.equal((await m.orders.getAdminOrders({ productName: firstWord })).total, 1);
    assert.equal((await m.orders.getAdminOrders({ productName: "zzz-no-such-product" })).total, 0);
    assert.equal((await m.orders.getAdminOrders({ productName: "Alice" })).total, 0); // customer name is not a product name
    assert.equal((await m.orders.getAdminOrders({ productName: firstWord, status: "pending" })).total, 0);
    assert.equal((await m.orders.getAdminOrders({ productName: "%" })).total, 1); // blank after sanitising -> no filter
    assert.equal((await m.orders.getAdminOrders({ categoryId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaff" })).total, 0);
    const today = new Date().toISOString().slice(0, 10);
    assert.equal((await m.orders.getAdminOrders({ dateFrom: today, dateTo: today })).total, 1);
    assert.equal((await m.orders.getAdminOrders({ dateTo: "2020-01-01" })).total, 0);
    assert.equal((await m.orders.getAdminOrders({ search: "'; DROP TABLE orders;--" })).error, null);
  });

  // ------------------------------------------------------------------ product options
  const baseProduct = (over: Record<string, unknown> = {}) => ({
    name: "New ✨ منتج", description: "d", category_id: IDS.catA, purchase_price: 10, selling_price: 25.5, original_price: 30, image_url: "https://forher-272.com/uploads/products/a.jpg",
    images: ["https://forher-272.com/uploads/products/b.jpg"], videos: [], is_active: true, is_best_seller: false, best_seller_order: null, has_sizes: true,
    colors: [{ name: "Red", image_url: "u1", images: ["g1", "g2"], videos: [] }, { name: "Blue", image_url: "", images: [], videos: [] }],
    sizes: [{ label: "S" }, { label: "M" }], suppliers: [{ supplier_id: IDS.supplier, purchase_price: 9.5, supplier_sku: "SUP-BASE-1" }], ...over });

  test("product create: row + colors (JSON arrays) + sizes + supplier link; ids returned in order; round-trips Arabic/emoji", async () => {
    const r = await m.products.createProduct(baseProduct());
    assert.equal(r.error, null, r.error);
    assert.equal(r.optionIds.colorIds.length, 2);
    assert.equal(r.optionIds.sizeIds.length, 2);
    const p = await m.products.getAdminProductById(r.id);
    assert.deepEqual({ name: p.name, price: p.selling_price, orig: p.original_price, stock: p.stock_quantity, sizes: p.has_sizes, images: p.images, cat: p.category_name }, { name: "New ✨ منتج", price: 25.5, orig: 30, stock: 0, sizes: true, images: ["https://forher-272.com/uploads/products/b.jpg"], cat: "Accessories" });
    const o = await m.products.getAdminProductOptions(r.id);
    assert.deepEqual(o.colors.map((c: any) => [c.name, c.image_url, c.images]), [["Red", "u1", ["g1", "g2"]], ["Blue", "", []]]);
    assert.deepEqual(o.sizes.map((s: any) => s.label), ["S", "M"]);
    assert.deepEqual(o.suppliers, [{ supplier_id: IDS.supplier, purchase_price: 9.5, supplier_sku: "SUP-BASE-1" }]);
  });

  test("supplier product price and supplier SKU round-trip when edited", async () => {
    const r = await m.products.createProduct(baseProduct());
    assert.equal(r.error, null, r.error);
    const updated = await m.products.updateProduct(r.id, baseProduct({
      suppliers: [{ supplier_id: IDS.supplier, purchase_price: 12.75, supplier_sku: "SUP-EDITED-2" }],
    }));
    assert.equal(updated.error, null, updated.error);
    const options = await m.products.getAdminProductOptions(r.id);
    assert.deepEqual(options.suppliers, [{ supplier_id: IDS.supplier, purchase_price: 12.75, supplier_sku: "SUP-EDITED-2" }]);
  });

  test("product update keeps option ids (carts/orders reference them), reorders, removes dropped ones and unlinks suppliers", async () => {
    const r = await m.products.createProduct(baseProduct());
    const [red, blue] = r.optionIds.colorIds;
    await dbm.db.execute("INSERT INTO carts (id, user_id) VALUES (UUID(), ?)", [IDS.userA]);
    await dbm.db.execute("INSERT INTO cart_items (id, cart_id, product_id, quantity, color_id) SELECT UUID(), id, ?, 1, ? FROM carts WHERE user_id = ?", [r.id, blue, IDS.userA]);
    const u = await m.products.updateProduct(r.id, baseProduct({ colors: [{ id: red, name: "Crimson", image_url: "", images: [], videos: [] }], sizes: [{ id: r.optionIds.sizeIds[1], label: "M2" }, { label: "XL" }], suppliers: [] }));
    assert.equal(u.error, null, u.error);
    assert.equal(u.optionIds.colorIds[0], red, "existing color keeps its id");
    const o = await m.products.getAdminProductOptions(r.id);
    assert.deepEqual(o.colors.map((c: any) => c.name), ["Crimson"]);
    assert.deepEqual(o.sizes.map((s: any) => s.label), ["M2", "XL"]);
    assert.equal(o.sizes[0].id, r.optionIds.sizeIds[1]);
    assert.deepEqual(o.suppliers, []);
    assert.equal(await n("SELECT COUNT(*) AS n FROM cart_items WHERE color_id = ?", [blue]), 0, "removed color cascades out of carts");
  });

  test("product options: validation messages and server-side rejection", async () => {
    assert.equal((await m.products.createProduct(baseProduct({ colors: [{ name: "A", image_url: "", images: [], videos: [] }, { name: "a", image_url: "", images: [], videos: [] }] }))).error, "لا يمكن تكرار اسم اللون لنفس المنتج.");
    assert.equal((await m.products.createProduct(baseProduct({ sizes: [] }))).error, "أضف مقاسًا واحدًا على الأقل أو اختر «لا» لخيار المقاسات.");
    assert.equal((await m.products.createProduct(baseProduct({ suppliers: [{ supplier_id: IDS.supplier, purchase_price: -1 }] }))).error, "سعر الشراء من المورد غير صالح.");
    assert.equal((await m.products.createProduct(baseProduct({ suppliers: [{ supplier_id: IDS.supplier, purchase_price: 1, supplier_sku: "x".repeat(101) }] }))).error, "Supplier SKU must be 100 characters or fewer.");
    // a supplier id that does not exist passes client validation but fails in the transaction -> product removed again
    const before = await n("SELECT COUNT(*) AS n FROM products");
    const r = await m.products.createProduct(baseProduct({ suppliers: [{ supplier_id: "f0000000-0000-4000-8000-0000000000ff", purchase_price: 1 }] }));
    assert.equal(r.error, "أحد الموردين المحددين غير موجود.");
    assert.equal(await n("SELECT COUNT(*) AS n FROM products"), before, "no half-saved product is left behind");
    assert.equal(await n("SELECT COUNT(*) AS n FROM product_colors WHERE name = 'Red' AND product_id NOT IN (?, ?, ?)", [IDS.prodColors, IDS.prodSizes, IDS.prodPlain]), 0);
  });

  test("stock recount, activate toggle and low-stock listing", async () => {
    assert.equal((await m.products.setProductStock(IDS.prodPlain, 3)).error, null);
    assert.equal((await m.products.setProductStock(IDS.prodPlain, -1)).error, "Quantity must be a non-negative whole number.");
    const low = await m.products.getAdminProducts({ stock: "low" });
    assert.deepEqual(low.products.map((p: any) => p.id), [IDS.prodPlain]);
    assert.equal((await m.products.getAdminProducts({ stock: "out" })).total, 0);
    await m.products.setProductActive(IDS.prodPlain, false);
    assert.equal((await m.products.getAdminProductCounts()).inactive, 2);
    assert.equal((await m.products.getAdminProducts({ search: "فستان" })).total, 1, "Arabic search");
    assert.equal((await m.products.getAdminProducts({ search: "🌸" })).total, 1, "emoji search");
  });

  // ------------------------------------------------------------------ users / roles
  test("role changes: only a super admin, never self, never another super admin; error strings preserved", async () => {
    const set = (actor: string, target: string, role: any) => m.users.setUserRole(actor, target, role);
    assert.equal((await set(IDS.superAdmin, IDS.userA, "admin")).error, null);
    assert.equal(await n("SELECT COUNT(*) AS n FROM profiles WHERE id = ? AND role = 'admin'", [IDS.userA]), 1);
    assert.equal((await set(IDS.superAdmin, IDS.userA, "customer")).error, null);
    assert.match((await set(IDS.admin, IDS.userA, "admin")).error, /للسوبر أدمن فقط/, "plain admin cannot change roles");
    assert.match((await set(IDS.superAdmin, IDS.superAdmin, "admin")).error, /دورك الخاص/);
    assert.match((await set(IDS.superAdmin, "11111111-1111-4111-8111-1111111111ff", "admin")).error, /غير موجود/);
    assert.match((await set(IDS.userA, IDS.userB, "admin")).error, /للسوبر أدمن فقط/, "customer cannot escalate anyone");
    assert.equal(await n("SELECT COUNT(*) AS n FROM profiles WHERE role = 'customer' AND id IN (?, ?)", [IDS.userA, IDS.userB]), 2);
    assert.match((await set(IDS.superAdmin, IDS.userA, "super_admin" as any)).error, /تعذّر|غير صالح/, "cannot grant super_admin");
    const list = await m.users.getAdminUsers({ role: "admin" });
    assert.equal(list.total, 1);
    assert.equal((await m.users.getAdminUsers({ search: "01000000004" })).total, 1);
  });

  // ------------------------------------------------------------------ reports (financial maths)
  test("dashboard / revenue / profit / top sellers / customers: exact figures", async () => {
    const mk = (userId: string, items: any[], coupon?: string) => m.svc.createSecureOrder({ userId, items, couponCode: coupon, governorate: "Cairo", customerName: "C", phone1: "010", address: "a", paymentMethod: "cod" });
    const o1 = await mk(IDS.userA, [{ product_id: IDS.prodPlain, quantity: 2 }]); // 399.98 + 50 = 449.98, cost 160
    const o2 = await mk(IDS.userB, [{ product_id: IDS.prodEmoji, quantity: 3 }], "FIX20"); // 90 -20 +50 = 120, cost 30
    const o3 = await mk(IDS.userA, [{ product_id: IDS.prodEmoji, quantity: 1 }]); // 80, will be cancelled
    await m.orders.updateOrderStatus(o3.order_id, "cancelled");
    m.memo.clearMemoCache();
    const dash = await m.data.getDashboardOverview({});
    assert.deepEqual(dash.errors, []);
    assert.equal(dash.kpis.totalRevenue, 569.98);
    assert.equal(dash.kpis.totalOrders, 3);
    assert.equal(dash.kpis.pendingOrders, 2);
    assert.equal(dash.kpis.totalCustomers, 2);
    assert.equal(dash.kpis.totalProducts, 5);
    assert.equal(dash.revenueSummary.today, 569.98);
    assert.equal(dash.revenueSummary.last7Days, 569.98);
    assert.equal(dash.revenueSummary.last30Days, 569.98);
    const todayRow = dash.revenueProfitByDay.find((d: any) => d.day === new Date().toISOString().slice(0, 10));
    assert.deepEqual({ ...todayRow, day: undefined }, { day: undefined, revenue: 569.98, cost: 190, profit: 379.98, ordersCount: 2 });
    assert.equal(dash.revenueProfitByDay.length, 14, "default range is 14 days, zero-filled");
    assert.deepEqual(dash.orderStatusCounts.filter((s: any) => s.count).map((s: any) => [s.status, s.count]), [["pending", 2], ["cancelled", 1]]);
    assert.deepEqual(dash.topSellingProducts.map((t: any) => [t.product_name, t.units_sold, t.revenue]), [["فستان 🌸 صيفي", 3, 90], ["Plain product", 2, 399.98]]);
    const c = await m.customers.getAdminCustomers({});
    const a = c.customers.find((x: any) => x.id === IDS.userA);
    assert.deepEqual([a.order_count, a.total_spent], [1, 449.98], "cancelled orders are excluded from customer stats");
    assert.equal((await m.customers.getAdminCustomerDetail(IDS.userB)).total_spent, 120);
    assert.equal((await m.customers.getCustomerOrders(IDS.userA)).length, 2);
    void o1; void o2;
  });

  // ------------------------------------------------------------------ coupons / categories / suppliers / shipping
  test("coupons: CRUD, uppercase code, validation, uniqueness (case-insensitive), search", async () => {
    const input = { code: " spring ", discount_type: "percentage", discount_value: 15.5, min_order_amount: 100, max_uses: 3, expires_at: "2030-01-01T00:00:00.000Z", is_active: true };
    const c = await m.coupons.createCoupon(input);
    assert.equal(c.error, null, c.error);
    const got = await m.coupons.getAdminCouponById(c.id);
    assert.deepEqual({ code: got.code, v: got.discount_value, min: got.min_order_amount, max: got.max_uses, exp: got.expires_at, act: got.is_active }, { code: "SPRING", v: 15.5, min: 100, max: 3, exp: "2030-01-01T00:00:00.000Z", act: true });
    assert.match((await m.coupons.createCoupon({ ...input, code: "Spring" })).error, /^DB_DUPLICATE_ENTRY/);
    assert.equal((await m.coupons.createCoupon({ ...input, code: "X", discount_value: 150 })).error, "Percentage discount cannot exceed 100.");
    assert.equal((await m.coupons.updateCoupon(c.id, { ...input, discount_value: 5 })).error, null);
    assert.equal((await m.coupons.getAdminCoupons("spr")).coupons.length, 1);
    assert.equal((await m.coupons.deleteCoupon(c.id)).error, null);
    assert.equal(await m.coupons.getAdminCouponById(c.id), null);
  });

  test("categories: new ones go to the end of their group; reorder is atomic; product counts", async () => {
    const a = await m.categories.createCategory({ name: "Rings 💍", image_url: "", is_active: true, parent_id: null, show_on_home: true });
    const b = await m.categories.createCategory({ name: "Sub", image_url: "", is_active: true, parent_id: a.id, show_on_home: false });
    assert.equal((await m.categories.createCategory({ name: "Rings 💍", image_url: "", is_active: true, parent_id: null, show_on_home: true })).error?.slice(0, 15), "DB_DUPLICATE_EN");
    assert.equal((await m.categories.reorderCategories([IDS.catA, a.id])).error, null);
    const list = await m.categories.getAdminCategories();
    assert.deepEqual(list.categories.filter((c: any) => !c.parent_id).map((c: any) => c.name), ["Accessories", "Rings 💍"]);
    const sub = list.categories.find((c: any) => c.id === b.id);
    assert.deepEqual([sub.parent_name, sub.sort_order, sub.show_on_home], ["Rings 💍", 0, false]);
    assert.equal(list.categories.find((c: any) => c.id === IDS.catA).product_count, 5);
    assert.deepEqual((await m.categories.getTopLevelCategoryOptions(a.id)).map((c: any) => c.name), ["Accessories"]);
  });

  test("suppliers + shipping rates: update and listing", async () => {
    const s = await m.suppliers.createSupplier({ name: "مورد 🌟", phone: "0".repeat(78), email: "", address: "", notes: "", is_active: true });
    assert.equal(s.error, null, "phone up to 78+ chars must fit (production has 78)");
    assert.equal((await m.suppliers.getAdminSupplierById(s.id)).name, "مورد 🌟");
    assert.equal((await m.suppliers.updateSupplier(s.id, { name: "مورد", phone: "1", email: "", address: "", notes: "n", is_active: false })).error, null);
    assert.equal((await m.suppliers.getAdminSuppliers("مورد")).suppliers.length, 1);
    const { rates } = await m.shipping.getAdminShippingRates();
    assert.deepEqual(rates.map((r: any) => r.governorate), ["Cairo", "Closed", "Giza"]);
    assert.equal((await m.shipping.updateShippingRates([{ id: rates[0].id, shipping_fee: 55.55, is_active: false }])).error, null);
    const after2 = (await m.shipping.getAdminShippingRates()).rates[0];
    assert.deepEqual([after2.shipping_fee, after2.is_active], [55.55, false]);
  });

  // ------------------------------------------------------------------ cache
  test("memo cache: values are served stale until clearMemoCache(); the storefront reflects admin writes right after", async () => {
    m.memo.clearMemoCache();
    const before = await m.store.getProducts();
    assert.equal(before.filter((p: any) => p.id === IDS.prodEmoji).length, 1);
    await dbm.db.execute("UPDATE products SET is_active = 0 WHERE id = ?", [IDS.prodEmoji]);
    assert.equal((await m.store.getProducts()).filter((p: any) => p.id === IDS.prodEmoji).length, 1, "cached");
    m.memo.clearMemoCache();
    assert.equal((await m.store.getProducts()).filter((p: any) => p.id === IDS.prodEmoji).length, 0, "fresh after invalidation");
    await dbm.db.execute("UPDATE products SET is_active = 1 WHERE id = ?", [IDS.prodEmoji]);
    m.memo.clearMemoCache();
    const one = await m.store.getProductById(IDS.prodSizes);
    assert.deepEqual({ colors: one.colors.map((c: any) => c.name), sizes: one.sizes.map((s: any) => s.label), has: one.hasSizes, price: one.price }, { colors: ["Gold"], sizes: ["M", "L"], has: true, price: 50.5 });
    assert.equal(await m.store.getProductById(IDS.prodInactive), null);
    const page = await m.store.getProductsPage({ categoryIds: [IDS.catA], sort: "price_asc", page: 1, pageSize: 2 });
    assert.deepEqual([page.products.length, page.total], [2, 4]);
    assert.ok(page.products[0].price <= page.products[1].price);
  });

  test("every admin write action invalidates the storefront cache (static guarantee on lib/admin/actions.ts)", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync(new URL("../lib/admin/actions.ts", import.meta.url), "utf8");
    for (const fn of ["setActiveAction", "setProductActiveAction", "setProductStockAction", "createProductAction", "updateProductAction", "createCategoryAction", "updateCategoryAction", "reorderCategoriesAction", "createPurchaseAction", "createManualOrderAction"]) {
      const body = src.slice(src.indexOf(`export async function ${fn}`)).split("\nexport async function ")[0];
      assert.ok(body.includes("refreshStorefront()"), `${fn} must call refreshStorefront()`);
    }
    for (const fn of Array.from(src.matchAll(/export async function (\w+Action)/g)).map((x) => x[1])) {
      const body = src.slice(src.indexOf(`export async function ${fn}`)).split("\nexport async function ")[0];
      assert.ok(/requireAdmin\(\)|requireSuperAdmin\(\)/.test(body), `${fn} must verify the caller's role itself`);
    }
  });
});
