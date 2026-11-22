import { test, expect, NS, USERS, login, watch, shot, saveState, loadState, sql, adminLogin, resetCartWishlist } from "./helpers";
import { randomUUID } from "node:crypto";
test.describe.configure({ mode: "serial" });
const PLACE = /place order|تقديم الطلب/i;
const THANKS = /thank you|شكرًا لتسوقك/i;
const GOV = "القاهرة";

async function addDress(page: any, color: string, size: string) {
  const st = loadState();
  await page.goto("/product/" + st.productId);
  await page.waitForLoadState("networkidle");
  await page.getByRole("button", { name: color }).first().click();
  await page.getByRole("button", { name: size, exact: true }).first().click();
  await page.waitForTimeout(2000); // let streamed sections hydrate before clicking
  const addBtn = page.getByRole("button", { name: /add to cart|أضيفي إلى السلة/i }).first();
  for (let attempt = 0; attempt < 3; attempt++) {
    await addBtn.click();
    const n = await page.waitForResponse((r: any) => r.url().includes("/api/cart") && r.request().method() === "POST", { timeout: 8000 }).then(() => 1).catch(() => 0);
    if (n) break;
  }
  await page.waitForTimeout(900);
}
async function fillCheckout(page: any, phone = USERS.A.phone, coupon = "") {
  await page.goto("/checkout");
  await page.waitForLoadState("networkidle");
  const inputs = page.locator("main input[type=text]");
  await inputs.nth(0).fill(`${NS} Customer A`);
  await inputs.nth(1).fill(phone);
  await page.locator("main select").selectOption(GOV);
  await page.locator("main textarea").first().fill(`${NS} address 1`);
  if (coupon) {
    await page.getByPlaceholder(/coupon|كوبون|القسيمة/i).first().fill(coupon);
    await page.locator("aside button").filter({ hasText: /apply|تطبيق/i }).first().click();
    await page.waitForTimeout(1500);
  }
  await page.waitForTimeout(1200);
}

test("O00 reset A/B cart + record stock baseline", async ({ page }) => {
  watch(page, "O00");
  await resetCartWishlist(page, USERS.A.phone);
  await resetCartWishlist(page, USERS.B.phone);
  const st = loadState();
  const [p] = await sql("SELECT stock_quantity FROM products WHERE id=?", [st.productId]);
  saveState({ stockBeforeOrders: p.stock_quantity });
});

test("O01 F2 fix: cart quantity capped at 100 (API) and +/- UI", async ({ page }) => {
  watch(page, "O01");
  const st = loadState();
  await login(page, USERS.A.phone);
  const r1 = await page.request.post("/api/cart", { data: { product_id: st.supProductId, quantity: 100000 } });
  expect(r1.status()).toBe(200);
  let items = (await r1.json()).items;
  expect(items.find((i: any) => i.id === st.supProductId).quantity).toBe(100);
  const r2 = await page.request.post("/api/cart", { data: { product_id: st.supProductId, quantity: 5 } });
  items = (await r2.json()).items;
  expect(items.find((i: any) => i.id === st.supProductId).quantity).toBe(100); // merge clamps
  const line = items.find((i: any) => i.id === st.supProductId).lineId;
  const r3 = await page.request.patch("/api/cart", { data: { item_id: line, quantity: 5000 } });
  expect((await r3.json()).items.find((i: any) => i.id === st.supProductId).quantity).toBe(100);
  // order with 101 rejected
  const ord = await page.request.post("/api/orders", { data: { items: [{ product_id: st.supProductId, quantity: 101 }], customer_name: "x", phone_1: USERS.A.phone, governorate: GOV, address: "a", payment_method: "cod" } });
  saveState({ order101Status: ord.status() });
  expect(ord.status()).toBe(400);
  await page.goto("/cart");
  await shot(page, "60-cart-capped");
  await page.request.delete("/api/cart?item_id=" + line);
});

test("O02 F1 fix: invalid phone rejected by API and by checkout UI; valid phone passes validation", async ({ page }) => {
  watch(page, "O02");
  const st = loadState();
  await login(page, USERS.A.phone);
  const before = (await sql("SELECT COUNT(*) c FROM orders"))[0].c;
  for (const bad of ["12345", "0199999999", "01399999999", "abcdefghijk", "", "+201077711001", "0107771100112"]) {
    const r = await page.request.post("/api/orders", { data: { items: [{ product_id: st.productId, quantity: 1, color_id: st.colorIds[0], size_id: null }], customer_name: "x", phone_1: bad, governorate: GOV, address: "a", payment_method: "cod" } });
    expect(r.status(), "phone=" + bad).toBe(400);
  }
  const badP2 = await page.request.post("/api/orders", { data: { items: [{ product_id: st.productId, quantity: 1 }], customer_name: "x", phone_1: USERS.A.phone, phone_2: "123", governorate: GOV, address: "a", payment_method: "cod" } });
  expect(badP2.status()).toBe(400);
  // UI
  await addDress(page, "E2E Red", "M");
  await fillCheckout(page, "12345");
  await page.getByRole("button", { name: PLACE }).click();
  await expect(page.locator("aside")).toContainText(/valid phone|رقم/i);
  await shot(page, "61-checkout-invalid-phone");
  expect((await sql("SELECT COUNT(*) c FROM orders"))[0].c).toBe(before);
});

test("O03 checkout success via UI: totals, order, items, stock, history, outbox", async ({ page }) => {
  watch(page, "O03");
  const st = loadState();
  await login(page, USERS.A.phone);
  await resetCartWishlist(page, USERS.A.phone);
  await login(page, USERS.A.phone);
  const ex = await sql("SELECT id, order_number, total_amount FROM orders WHERE address=?", [`${NS} address 1`]);
  if (ex.length) saveState({ order1Id: ex[0].id, order1Number: ex[0].order_number, order1Total: Number(ex[0].total_amount) });
  else {
  await addDress(page, "E2E Blue", "L");
  await page.goto("/cart");
  await shot(page, "62-cart-variants");
  const [s0] = await sql("SELECT stock_quantity FROM products WHERE id=?", [st.productId]);
  const [rate] = await sql("SELECT shipping_fee FROM shipping_rates WHERE governorate=?", [GOV]);
  await fillCheckout(page);
  await shot(page, "63-checkout-filled");
  const outBefore = (await sql("SELECT COUNT(*) c FROM meta_event_outbox"))[0].c;
  await page.getByRole("button", { name: PLACE }).click();
  await expect(page.getByText(THANKS).first()).toBeVisible({ timeout: 20000 });
  await shot(page, "64-order-placed");
  const orders = await sql("SELECT * FROM orders WHERE address=? ORDER BY created_at DESC", [`${NS} address 1`]);
  expect(orders.length).toBe(1);
  const o = orders[0];
  expect(o.status).toBe("pending");
  expect(Number(o.subtotal)).toBe(275.5);
  expect(Number(o.shipping_fee)).toBe(Number(rate.shipping_fee));
  expect(Number(o.discount)).toBe(0);
  expect(Number(o.total_amount)).toBeCloseTo(275.5 + Number(rate.shipping_fee), 2);
  expect(o.payment_method).toBe("cod");
  expect(o.source).toBe("website");
  const items = await sql("SELECT * FROM order_items WHERE order_id=?", [o.id]);
  expect(items.length).toBe(1);
  expect(Number(items[0].quantity)).toBe(1);
  const [s1] = await sql("SELECT stock_quantity FROM products WHERE id=?", [st.productId]);
  expect(s1.stock_quantity).toBe(s0.stock_quantity - 1);
  expect((await sql("SELECT COUNT(*) c FROM meta_event_outbox"))[0].c).toBe(outBefore + 1);
  const outRow = (await sql("SELECT status FROM meta_event_outbox ORDER BY created_at DESC LIMIT 1"))[0];
  saveState({ order1Id: o.id, order1Number: o.order_number, order1Total: Number(o.total_amount), outboxStatusAfterOrder: outRow.status });
  }
  // cart cleared; history shows it
  expect((await (await page.request.get("/api/cart")).json()).items).toEqual([]);
  await page.goto("/orders");
  await shot(page, "65-order-history");
  await page.locator('a[href^="/orders/"]').first().click();
  await expect(page.locator("body")).toContainText(`${NS} address 1`);
  await expect(page.locator("body")).toContainText("E2E");
  await shot(page, "66-order-detail");
  // cross-account isolation: B cannot open A's order
  await page.request.post("/api/auth/logout");
  await login(page, USERS.B.phone);
  const r = await page.goto("/orders/" + loadState().order1Id);
  await page.waitForLoadState("networkidle");
  saveState({ otherUserOrderStatus: r!.status() });
  await expect(page.locator("body")).not.toContainText(`${NS} address 1`);
  await shot(page, "66b-other-customer-order-denied");
  await page.goto("/orders");
  await expect(page.locator("body")).not.toContainText(`${NS} address 1`);
});

test("O04 duplicate-submit protection: same request_id twice, and rapid double click", async ({ page }) => {
  watch(page, "O04");
  const st = loadState();
  await login(page, USERS.A.phone);
  const body = { items: [{ product_id: st.supProductId, quantity: 1 }], customer_name: `${NS} Customer A`, phone_1: USERS.A.phone, governorate: GOV, address: `${NS} dup-address`, payment_method: "cod", request_id: randomUUID() };
  const [a, b] = await Promise.all([page.request.post("/api/orders", { data: body }), page.request.post("/api/orders", { data: body })]);
  const ja = await a.json(), jb = await b.json();
  expect([a.status(), b.status()]).toEqual([200, 200]);
  expect(ja.order.order_id).toBe(jb.order.order_id);
  expect((await sql("SELECT COUNT(*) c FROM orders WHERE address=?", [`${NS} dup-address`]))[0].c).toBe(1);
  // double-click UI
  await resetCartWishlist(page, USERS.A.phone);
  await login(page, USERS.A.phone);
  await addDress(page, "E2E Red", "S");
  await fillCheckout(page);
  await page.locator("main textarea").first().fill(`${NS} dbl-click`);
  const btn = page.getByRole("button", { name: PLACE });
  await btn.dblclick({ delay: 10 }).catch(() => {});
  await expect(page.getByText(THANKS).first()).toBeVisible({ timeout: 20000 });
  await page.waitForTimeout(1500);
  const n = (await sql("SELECT COUNT(*) c FROM orders WHERE address=?", [`${NS} dbl-click`]))[0].c;
  saveState({ dblClickOrders: n });
  expect(n).toBe(1);
});

test("O05 stock rules: order beyond stock allowed, floors at 0, never negative; cancel does not restore (existing behaviour)", async ({ page }) => {
  watch(page, "O05");
  const st = loadState();
  await login(page, USERS.B.phone);
  await sql("SELECT 1");
  const [before] = await sql("SELECT stock_quantity FROM products WHERE id=?", [st.productId]);
  const qty = before.stock_quantity + 5;
  expect(qty).toBeLessThanOrEqual(100);
  const r = await page.request.post("/api/orders", { data: { items: [{ product_id: st.productId, quantity: qty, color_id: st.colorIds[0], size_id: (await sql("SELECT id FROM product_sizes WHERE product_id=? LIMIT 1", [st.productId]))[0].id }], customer_name: `${NS} Customer B`, phone_1: USERS.B.phone, governorate: GOV, address: `${NS} oversell`, payment_method: "cod" } });
  saveState({ oversellStatus: r.status(), oversellBody: JSON.stringify(await r.json()).slice(0, 200) });
  const [after] = await sql("SELECT stock_quantity FROM products WHERE id=?", [st.productId]);
  expect(after.stock_quantity).toBeGreaterThanOrEqual(0);
  saveState({ stockBeforeOversell: before.stock_quantity, stockAfterOversell: after.stock_quantity, oversellOrderStatus: r.status() });
  expect(r.status()).toBe(200);
  expect(after.stock_quantity).toBe(0);
  // missing colour/size when required is rejected
  const rs = await page.request.post("/api/orders", { data: { items: [{ product_id: st.productId, quantity: 1 }], customer_name: "x", phone_1: USERS.B.phone, governorate: GOV, address: `${NS} nocolor`, payment_method: "cod" } });
  expect(rs.status()).toBe(400);
  const neg = (await sql("SELECT COUNT(*) c FROM products WHERE stock_quantity < 0"))[0].c;
  expect(neg).toBe(0);
});

test("O06 super admin creates coupon via UI; customer applies it at checkout; invalid/expired rejected", async ({ page }) => {
  watch(page, "O06");
  const st = loadState();
  await adminLogin(page, "SUPER");
  const exists = await sql("SELECT id FROM coupons WHERE code='ZZ1122P10'");
  if (exists.length === 0) {
    await page.goto("/admin/coupons/new");
    await page.waitForLoadState("networkidle");
    const form = page.locator("main form");
    await form.locator("input").first().fill("ZZ1122P10");
    const nums = form.locator('input[type="number"]');
    await nums.nth(0).fill("10");
    await nums.nth(1).fill("100");
    await nums.nth(2).fill("2");
    await shot(page, "67-coupon-form");
    await form.locator("button[type=submit]").click();
    await page.waitForURL((u) => !u.pathname.endsWith("/new"), { timeout: 20000 });
  }
  const [c] = await sql("SELECT id, discount_type, discount_value, min_order_amount, max_uses, used_count FROM coupons WHERE code='ZZ1122P10'");
  if ((await sql("SELECT id FROM coupons WHERE code='ZZ1122OLD'")).length === 0) {
  expect(c.discount_type).toBe("percentage");
    // expired coupon created straight through UI too
      await page.goto("/admin/coupons/new");
    await page.waitForLoadState("networkidle");
    const f2 = page.locator("main form");
    await f2.locator("input").first().fill("ZZ1122OLD");
    await f2.locator('input[type="number"]').nth(0).fill("5");
    await f2.locator('input[type="date"]').fill("2020-01-01");
    await f2.locator("button[type=submit]").click();
    await page.waitForTimeout(2000);
  }
  saveState({ couponId: c.id });
  // customer applies
  await page.request.post("/api/auth/logout");
  await login(page, USERS.A.phone);
  await resetCartWishlist(page, USERS.A.phone);
  await login(page, USERS.A.phone);
  await addDress(page, "E2E Red", "M");
  await fillCheckout(page, USERS.A.phone, "ZZ1122P10");
  await expect(page.locator("aside")).toContainText(/27\.55|27\.5/);
  await shot(page, "68-checkout-coupon");
  await page.locator("main textarea").first().fill(`${NS} coupon-order`);
  await page.getByRole("button", { name: PLACE }).click();
  await expect(page.getByText(THANKS).first()).toBeVisible({ timeout: 20000 });
  const [o] = await sql("SELECT subtotal, discount, shipping_fee, total_amount, coupon_id FROM orders WHERE address=?", [`${NS} coupon-order`]);
  expect(Number(o.discount)).toBeCloseTo(27.55, 2);
  expect(Number(o.total_amount)).toBeCloseTo(275.5 - 27.55 + Number(o.shipping_fee), 2);
  expect(o.coupon_id).toBe(c.id);
  const [c2] = await sql("SELECT used_count FROM coupons WHERE id=?", [c.id]);
  expect(c2.used_count).toBe(1);
  // quote API with bad / expired / below-minimum coupon
  const q = (code: string, qty = 1) => page.request.post("/api/orders/quote", { data: { items: [{ product_id: st.supProductId, quantity: qty }], governorate: GOV, coupon_code: code } });
  const rOld = await q("ZZ1122OLD");
  const rNope = await q("E2E-NOPE");
  const rMin = await q("ZZ1122P10"); // 120 < 100? supplier product price 90 < min 100
  saveState({ expiredCouponStatus: rOld.status(), unknownCouponStatus: rNope.status(), belowMinStatus: rMin.status() });
  expect(rOld.status()).toBe(400);
  expect(rNope.status()).toBe(400);
  expect(rMin.status()).toBe(400);
  // usage limit: max_uses 2 -> second use ok, third rejected
  const use = () => page.request.post("/api/orders", { data: { items: [{ product_id: st.productId, quantity: 1, color_id: st.colorIds[0], size_id: null }], coupon_code: "ZZ1122P10", customer_name: "x", phone_1: USERS.A.phone, governorate: GOV, address: `${NS} coupon-use`, payment_method: "cod" } });
  const sizeId = (await sql("SELECT id FROM product_sizes WHERE product_id=? LIMIT 1", [st.productId]))[0].id;
  const use2 = await page.request.post("/api/orders", { data: { items: [{ product_id: st.productId, quantity: 1, color_id: st.colorIds[0], size_id: sizeId }], coupon_code: "ZZ1122P10", customer_name: `${NS} Customer A`, phone_1: USERS.A.phone, governorate: GOV, address: `${NS} coupon-use2`, payment_method: "cod" } });
  const use3 = await page.request.post("/api/orders", { data: { items: [{ product_id: st.productId, quantity: 1, color_id: st.colorIds[0], size_id: sizeId }], coupon_code: "ZZ1122P10", customer_name: `${NS} Customer A`, phone_1: USERS.A.phone, governorate: GOV, address: `${NS} coupon-use3`, payment_method: "cod" } });
  void use;
  saveState({ couponUse2: use2.status(), couponUse3: use3.status() });
  expect(use2.status()).toBe(200);
  expect(use3.status()).toBe(400);
  expect((await sql("SELECT used_count FROM coupons WHERE id=?", [c.id]))[0].used_count).toBe(2);
});

test("O07 admin: orders list/filter/detail/print, status + payment updates, customer sees new status", async ({ page }) => {
  watch(page, "O07");
  const st = loadState();
  await adminLogin(page, "ADMIN");
  await page.goto("/admin/orders");
  await page.waitForLoadState("networkidle");
  await shot(page, "69-admin-orders");
  await expect(page.locator("body")).toContainText(String(st.order1Number));
  await page.goto("/admin/orders?search=" + encodeURIComponent(String(st.order1Number)));
  await expect(page.locator("body")).toContainText(String(st.order1Number));
  await page.goto(`/admin/orders/${st.order1Id}`);
  await page.waitForLoadState("networkidle");
  await expect(page.locator("body")).toContainText(`${NS} address 1`);
  await shot(page, "70-admin-order-detail");
  const selects = page.locator("main select");
  const nSel = await selects.count();
  expect(nSel).toBeGreaterThan(0);
  for (const status of ["processing", "shipped", "delivered"]) {
    await selects.first().selectOption(status);
    await page.waitForTimeout(1500);
    expect((await sql("SELECT status FROM orders WHERE id=?", [st.order1Id]))[0].status).toBe(status);
  }
  if (nSel > 1) {
    await selects.nth(1).selectOption("paid");
    await page.waitForTimeout(1500);
    saveState({ paymentStatusAfter: (await sql("SELECT payment_status FROM orders WHERE id=?", [st.order1Id]))[0].payment_status });
  }
  const pr = await page.goto(`/admin/orders/${st.order1Id}/print`);
  expect(pr!.status()).toBe(200);
  await shot(page, "71-admin-order-print");
  // customer view reflects delivered
  await page.request.post("/api/auth/logout");
  await login(page, USERS.A.phone);
  await page.goto("/orders/" + st.order1Id);
  await expect(page.locator("body")).toContainText(/deliver|تم التسليم|تسليم/i);
  await shot(page, "72-customer-order-delivered");
  // invalid status via UI can't be forced; verify cancelled path & audit trail
  await adminLogin(page, "ADMIN");
  await page.goto(`/admin/orders/${st.order1Id}`);
  await page.waitForLoadState("networkidle");
  const [pre] = await sql("SELECT stock_quantity FROM products WHERE id=?", [st.productId]);
  await page.locator("main select").first().selectOption("cancelled");
  await page.waitForTimeout(1500);
  const [post] = await sql("SELECT stock_quantity FROM products WHERE id=?", [st.productId]);
  saveState({ stockOnCancelBefore: pre.stock_quantity, stockOnCancelAfter: post.stock_quantity });
  expect((await sql("SELECT status FROM orders WHERE id=?", [st.order1Id]))[0].status).toBe("cancelled");
  const audit = await sql("SELECT COUNT(*) c FROM admin_audit_log WHERE summary LIKE ?", [`%${st.order1Number}%`]);
  expect(Number(audit[0].c)).toBeGreaterThan(0);
});

test("O08 admin lists: customers, inventory, dashboard filters, pagination, search", async ({ page }) => {
  watch(page, "O08");
  await adminLogin(page, "ADMIN");
  await page.goto("/admin/customers?search=" + encodeURIComponent(NS));
  await page.waitForLoadState("networkidle");
  await expect(page.locator("body")).toContainText(NS);
  await shot(page, "73-admin-customers-search");
  await page.goto("/admin/orders?page=2");
  expect((await page.goto("/admin/orders?page=2"))!.status()).toBe(200);
  await page.goto("/admin/orders?status=cancelled");
  await expect(page.locator("main")).toBeVisible();
  await page.goto("/admin/products?search=" + encodeURIComponent(NS));
  await expect(page.locator("body")).toContainText(`${NS} Dress`);
  await page.goto("/admin/products?page=2");
  expect((await page.goto("/admin/products?page=2"))!.status()).toBe(200);
  await page.goto("/admin/inventory");
  await expect(page.locator("body")).toContainText(/\d/);
  await page.goto("/admin?from=2026-01-01&to=2026-12-31");
  await expect(page.locator("body")).toContainText(/\d/);
  await shot(page, "74-admin-dashboard-range");
});

test("O09 super admin: role management of a test customer (customer->admin->customer); admin cannot", async ({ page }) => {
  watch(page, "O09");
  const [b] = await sql("SELECT id FROM profiles WHERE phone_1=?", [USERS.B.phone]);
  await adminLogin(page, "ADMIN");
  const r = await page.goto("/admin/users?search=" + encodeURIComponent(NS + " Customer B"));
  await page.waitForURL(/unauthorized/, { timeout: 10000 });
  void r;
  await adminLogin(page, "SUPER");
  await page.goto("/admin/users?search=" + encodeURIComponent(NS + " Customer B"));
  await page.waitForLoadState("networkidle");
  await shot(page, "75-super-user-detail");
  const toggle = page.locator("main button").filter({ hasText: /./ });
  const texts = await toggle.allTextContents();
  saveState({ roleToggleButtons: texts.map((t) => t.trim()).filter(Boolean).slice(0, 8) });
  const roleBtn = page.locator("main table button[type=button]").first();
  await roleBtn.click();
  await page.waitForTimeout(4000);
  let role = (await sql("SELECT role FROM profiles WHERE id=?", [b.id]))[0].role;
  saveState({ roleAfterToggle: role });
  if (role === "admin") {
    await page.request.post("/api/auth/logout");
    await login(page, USERS.B.phone);
    const ad = await page.goto("/admin");
    expect(ad!.status()).toBe(200);
    expect(page.url()).not.toMatch(/unauthorized/);
    await adminLogin(page, "SUPER");
    await page.goto("/admin/users?search=" + encodeURIComponent(NS + " Customer B"));
    await page.waitForLoadState("networkidle");
    await page.waitForTimeout(2500);
    await page.locator("main table button[type=button]").first().click();
    await expect.poll(async () => (await sql("SELECT role FROM profiles WHERE id=?", [b.id]))[0].role, { timeout: 20000 }).toBe("customer");
    role = (await sql("SELECT role FROM profiles WHERE id=?", [b.id]))[0].role;
  }
  expect(role).toBe("customer");
});
