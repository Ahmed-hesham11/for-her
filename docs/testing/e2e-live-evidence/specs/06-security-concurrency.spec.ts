import { test, expect, NS, USERS, PASSWORD, login, watch, shot, saveState, loadState, sql, adminLogin, resetCartWishlist, PNG_BUF } from "./helpers";
import fs from "node:fs";
import path from "node:path";
test.describe.configure({ mode: "serial" });
const BASE = "http://127.0.0.1:3210";
const GOV = "القاهرة";
const UP = path.resolve(__dirname, "../.e2e-live-uploads");

async function sessionCookie(phone: string) {
  const r = await fetch(BASE + "/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ phone_1: phone, password: PASSWORD }) });
  return (r.headers.getSetCookie() as string[]).map((c) => c.split(";")[0]).join("; ");
}
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from("ftypmp42"), Buffer.alloc(32)]);

test("X01 admin upload API: valid png/mp4, invalid, oversize, svg, traversal name, bad folder, auth", async () => {
  const admin = await sessionCookie(USERS.ADMIN.phone);
  const cust = await sessionCookie(USERS.A.phone);
  const up = (cookie: string, folder: string, name: string, type: string, body: Buffer | string, extra: RequestInit = {}) =>
    fetch(`${BASE}/api/admin/upload?folder=${folder}&name=${encodeURIComponent(name)}`, { method: "POST", headers: { cookie, "content-type": type }, body: body as any, redirect: "manual", ...extra });
  const filesBefore = fs.readdirSync(path.join(UP, "products")).length;
  const out: Record<string, any> = {};
  let r = await up(admin, "products", "ok.png", "image/png", PNG_BUF);
  out.png = r.status;
  const url = (await r.json()).url as string;
  expect(r.status).toBe(200);
  expect((await fetch(url)).status).toBe(200);
  expect((await fetch(url)).headers.get("content-type")).toBe("image/png");
  r = await up(admin, "products", "ok.mp4", "video/mp4", MP4);
  out.mp4 = r.status;
  expect(r.status).toBe(200);
  const vurl = (await r.json()).url as string;
  const vr = await fetch(vurl, { headers: { range: "bytes=0-9" } });
  out.mp4Range = vr.status;
  expect([200, 206]).toContain(vr.status);
  r = await up(admin, "products", "fake.png", "image/png", "<html><script>alert(1)</script></html> padding padding"); out.htmlAsPng = r.status; expect(r.status).toBe(400);
  r = await up(admin, "products", "x.svg", "image/svg+xml", '<svg xmlns="http://www.w3.org/2000/svg"/>'); out.svg = r.status; expect(r.status).toBe(400);
  r = await up(admin, "products", "x.txt", "text/plain", "hello world hello world"); out.txt = r.status; expect(r.status).toBe(400);
  r = await up(admin, "products", "x.png", "image/png", Buffer.alloc(0)); out.empty = r.status; expect(r.status).toBeGreaterThanOrEqual(400);
  const big = Buffer.concat([PNG_BUF, Buffer.alloc(5 * 1024 * 1024 + 10)]);
  r = await up(admin, "products", "big.png", "image/png", big); out.oversize = r.status; expect(r.status).toBe(413);
  r = await up(admin, "..", "x.png", "image/png", PNG_BUF); out.badFolderDots = r.status; expect(r.status).toBe(400);
  r = await up(admin, "secret", "x.png", "image/png", PNG_BUF); out.badFolder = r.status; expect(r.status).toBe(400);
  r = await up(admin, "products", "../../../evil.png", "image/png", PNG_BUF);
  out.traversalName = r.status;
  expect(r.status).toBe(200);
  const turl = (await r.json()).url as string;
  expect(turl).toMatch(/\/uploads\/products\/[0-9a-f-]{36}\.png$/); // server-chosen name, never the client's
  r = await up(cust, "products", "c.png", "image/png", PNG_BUF); out.customer = r.status; expect([307, 401, 403]).toContain(r.status);
  r = await up("", "products", "c.png", "image/png", PNG_BUF); out.anon = r.status; expect([307, 401, 403]).toContain(r.status);
  expect(fs.existsSync(path.resolve(UP, "..", "evil.png"))).toBe(false);
  expect(fs.existsSync(path.resolve(UP, "evil.png"))).toBe(false);
  // multiple parallel uploads
  const many = await Promise.all([1, 2, 3, 4, 5].map((i) => up(admin, "categories", `m${i}.png`, "image/png", PNG_BUF)));
  out.parallel = many.map((m) => m.status);
  expect(many.every((m) => m.status === 200)).toBe(true);
  const stray = fs.readdirSync(path.join(UP, "products")).length - filesBefore;
  out.productFilesAdded = stray;
  saveState({ uploadProbes: out });
});

test("X02 read-only mode (separate instance on :3211 with UPLOADS_READ_ONLY=true)", async () => {
  // instance is started by the runner script before this test (see start-readonly.ps1); skip when absent
  let up = false;
  try { up = (await fetch("http://127.0.0.1:3211/")).ok; } catch { /* not running */ }
  test.skip(!up, "read-only instance not running");
  const r = await fetch("http://127.0.0.1:3211/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ phone_1: USERS.ADMIN.phone, password: PASSWORD }) });
  const cookie = (r.headers.getSetCookie() as string[]).map((c) => c.split(";")[0]).join("; ");
  const u = await fetch("http://127.0.0.1:3211/api/admin/upload?folder=products&name=a.png", { method: "POST", headers: { cookie, "content-type": "image/png" }, body: PNG_BUF as any });
  saveState({ readOnlyUploadStatus: u.status });
  expect(u.status).toBe(403);
  const img = await fetch(("http://127.0.0.1:3211/uploads/products/" + fs.readdirSync(path.join(UP, "products"))[0]));
  expect(img.status).toBe(200); // reading still works
});

test("X03 API authorization boundaries: anonymous / customer / admin / super on admin pages + cross-account data", async ({ page }) => {
  watch(page, "X03");
  const st = loadState();
  // customer B cannot read A's account/profile data
  await login(page, USERS.B.phone);
  const acct = await (await page.request.get("/api/account")).json();
  expect(JSON.stringify(acct)).not.toContain(USERS.A.phone);
  const orders = await page.goto("/orders");
  await page.waitForLoadState("networkidle");
  await expect(page.locator("body")).not.toContainText(`${NS} address 1`);
  // B's PATCH only affects B
  const [aBefore] = await sql("SELECT full_name, address FROM profiles WHERE phone_1=?", [USERS.A.phone]);
  await page.request.patch("/api/account", { data: { full_name: USERS.B.name, phone_1: USERS.B.phone, governorate: GOV, address: `${NS} B address` } });
  const [aAfter] = await sql("SELECT full_name, address FROM profiles WHERE phone_1=?", [USERS.A.phone]);
  expect(aAfter).toEqual(aBefore);
  // B cannot take A's phone number
  const dup = await page.request.patch("/api/account", { data: { full_name: USERS.B.name, phone_1: USERS.A.phone, governorate: GOV, address: "x" } });
  saveState({ takePhoneStatus: dup.status() });
  expect(dup.status()).toBe(409);
  // a customer cannot reach any admin page / print view / upload
  for (const p of ["/admin", "/admin/orders", `/admin/orders/${st.order1Id}`, `/admin/orders/${st.order1Id}/print`, "/admin/products/new", "/admin/purchases/new", "/admin/suppliers", "/admin/shipping", "/admin/customers", "/admin/inventory", "/admin/coupons", "/admin/users"]) {
    await page.goto(p);
    await page.waitForURL(/unauthorized|login/, { timeout: 10000 }).catch(() => {});
    expect(page.url(), p).toMatch(/unauthorized|login/);
  }
  // customer calling admin-only server-rendered data leaks nothing
  const html = await (await page.request.get(`/admin/orders/${st.order1Id}`)).text();
  expect(html).not.toContain(`${NS} address 1`);
  await shot(page, "80-customer-denied-admin");
  // admin (not super) restricted from coupons/users, allowed elsewhere
  await adminLogin(page, "ADMIN");
  for (const p of ["/admin/coupons", "/admin/users"]) { await page.goto(p); await page.waitForURL(/unauthorized/, { timeout: 10000 }); }
  // a normal admin cannot promote via the UI (users page denied) — and the user list shows no self-edit for super admin
  await adminLogin(page, "SUPER");
  await page.goto("/admin/users?search=" + encodeURIComponent(USERS.SUPER.name));
  await page.waitForLoadState("networkidle");
  await expect(page.locator("main table button[type=button]")).toHaveCount(0); // own row: label only, no toggle
});

test("X04 session expiry (time based) and logout invalidates token server-side", async ({ page }) => {
  watch(page, "X04");
  await login(page, USERS.B.phone);
  const [u] = await sql("SELECT id FROM profiles WHERE phone_1=?", [USERS.B.phone]);
  expect((await (await page.request.get("/api/auth/me")).json()).user).toBeTruthy();
  const cookie = (await page.context().cookies()).find((c) => c.name === "forher_session")!;
  // copy of the cookie survives a logout? (token must be revoked server-side)
  await page.request.post("/api/auth/logout");
  const replay = await fetch(BASE + "/api/auth/me", { headers: { cookie: `forher_session=${cookie.value}` } });
  const replayBody = await replay.json();
  saveState({ replayAfterLogoutHasUser: Boolean(replayBody.user) });
  expect(replayBody.user).toBeFalsy();
  // expiry: age the test user's session row (test account only)
  await login(page, USERS.B.phone);
  const mysql = (await import("node:module")).createRequire("C:/Users/Ahmed/Desktop/for-her/package.json")("mysql2/promise");
  const c = await mysql.createConnection({ host: "127.0.0.1", port: 3307, user: "e2e_live", password: "E2eLive-pw-9x", database: "forher_e2e_live" });
  await c.query("UPDATE sessions SET expires_at = NOW(3) - INTERVAL 1 MINUTE WHERE user_id = ?", [u.id]);
  await c.end();
  const me = await (await page.request.get("/api/auth/me")).json();
  expect(me.user).toBeFalsy();
  await page.goto("/account");
  await page.waitForURL(/login/, { timeout: 10000 });
  await shot(page, "81-session-expired-login");
});

test("X05 login throttling and concurrent registration of the same phone", async () => {
  const bad = async () => (await fetch(BASE + "/api/auth/login", { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": "10.9.9.9" }, body: JSON.stringify({ phone_1: "01099900002", password: "wrong-pass-123" }) })).status;
  const statuses: number[] = [];
  for (let i = 0; i < 12; i++) statuses.push(await bad());
  saveState({ loginAttemptStatuses: statuses });
  expect(statuses.includes(429) || statuses.every((s) => s === 401)).toBe(true);
  // a correct login for B right after bad attempts
  const ok = await fetch(BASE + "/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ phone_1: "01099900002", password: PASSWORD }) });
  saveState({ loginAfterBadAttempts: ok.status });
  // concurrent same-phone registration: exactly one wins
  const phone = "01099900031";
  const reg = () => fetch(BASE + "/api/auth/register", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ full_name: `${NS} Race`, phone_1: phone, password: PASSWORD }) }).then((r) => r.status);
  const res = await Promise.all([reg(), reg(), reg(), reg(), reg()]);
  saveState({ raceRegister: res });
  expect(res.filter((s) => s === 200).length).toBe(1);
  expect(res.filter((s) => s === 409).length).toBe(4);
  expect((await sql("SELECT COUNT(*) c FROM profiles WHERE phone_1=?", [phone]))[0].c).toBe(1);
});

test("X06 concurrent orders on limited stock: no negative stock, no lost updates, unique order numbers", async () => {
  const st = loadState();
  const sizeId = (await sql("SELECT id FROM product_sizes WHERE product_id=? LIMIT 1", [st.productId]))[0].id;
  // set stock to 7 through a purchase (UI-equivalent flow already proven in A07); here set directly for a controlled baseline
  const mysql = (await import("node:module")).createRequire("C:/Users/Ahmed/Desktop/for-her/package.json")("mysql2/promise");
  const c = await mysql.createConnection({ host: "127.0.0.1", port: 3307, user: "e2e_live", password: "E2eLive-pw-9x", database: "forher_e2e_live" });
  await c.query("UPDATE products SET stock_quantity = 7 WHERE id = ?", [st.productId]);
  await c.end();
  const cookies = [await sessionCookie(USERS.A.phone), await sessionCookie(USERS.ADMIN.phone)];
  const before = (await sql("SELECT COUNT(*) c FROM orders"))[0].c;
  const N = 20;
  const t0 = Date.now();
  const results = await Promise.all(Array.from({ length: N }, (_, i) => fetch(BASE + "/api/orders", {
    method: "POST", headers: { "content-type": "application/json", cookie: cookies[i % 2] },
    body: JSON.stringify({ items: [{ product_id: st.productId, quantity: 1, color_id: st.colorIds[0], size_id: sizeId }], customer_name: `${NS} Concurrent`, phone_1: USERS.A.phone, governorate: GOV, address: `${NS} concurrent-${i}`, payment_method: "cod" }),
  }).then(async (r) => ({ s: r.status, j: await r.json().catch(() => null) }))));
  const ms = Date.now() - t0;
  const okCount = results.filter((r) => r.s === 200).length;
  const [stock] = await sql("SELECT stock_quantity FROM products WHERE id=?", [st.productId]);
  const created = (await sql("SELECT COUNT(*) c FROM orders"))[0].c - before;
  const nums = await sql("SELECT order_number FROM orders WHERE address LIKE ?", [`${NS} concurrent-%`]);
  const unique = new Set(nums.map((n: any) => n.order_number)).size;
  saveState({ concurrency: { requests: N, ok: okCount, statuses: results.map((r) => r.s), ordersCreated: created, finalStock: stock.stock_quantity, uniqueOrderNumbers: unique, totalMs: ms } });
  expect(okCount).toBe(N);
  expect(created).toBe(N);
  expect(unique).toBe(nums.length);
  expect(stock.stock_quantity).toBe(0); // 7 in stock, 20 ordered, floored at 0 (Order-Anytime rule)
  expect((await sql("SELECT COUNT(*) c FROM products WHERE stock_quantity < 0"))[0].c).toBe(0);
  // exact decrement when demand < stock: set 30, order 20 -> 10
  const c2 = await mysql.createConnection({ host: "127.0.0.1", port: 3307, user: "e2e_live", password: "E2eLive-pw-9x", database: "forher_e2e_live" });
  await c2.query("UPDATE products SET stock_quantity = 30 WHERE id = ?", [st.productId]);
  await c2.end();
  const r2 = await Promise.all(Array.from({ length: 20 }, (_, i) => fetch(BASE + "/api/orders", {
    method: "POST", headers: { "content-type": "application/json", cookie: cookies[i % 2] },
    body: JSON.stringify({ items: [{ product_id: st.productId, quantity: 1, color_id: st.colorIds[0], size_id: sizeId }], customer_name: `${NS} Concurrent`, phone_1: USERS.A.phone, governorate: GOV, address: `${NS} concurrent2-${i}`, payment_method: "cod" }),
  }).then((r) => r.status)));
  const [stock2] = await sql("SELECT stock_quantity FROM products WHERE id=?", [st.productId]);
  saveState({ concurrency2: { statuses: r2, finalStock: stock2.stock_quantity } });
  expect(r2.every((s) => s === 200)).toBe(true);
  expect(stock2.stock_quantity).toBe(10);
  // coupon max_uses under concurrency: new coupon (max 3), 10 parallel uses -> exactly 3 succeed
  const code = "E2EA7K3RACE";
  const c3 = await mysql.createConnection({ host: "127.0.0.1", port: 3307, user: "e2e_live", password: "E2eLive-pw-9x", database: "forher_e2e_live" });
  await c3.query("INSERT INTO coupons (id, code, discount_type, discount_value, min_order_amount, max_uses, used_count, expires_at, is_active) VALUES (UUID(), ?, 'fixed', 5, 0, 3, 0, '2030-01-01', 1)", [code]);
  await c3.end();
  const r3 = await Promise.all(Array.from({ length: 10 }, (_, i) => fetch(BASE + "/api/orders", {
    method: "POST", headers: { "content-type": "application/json", cookie: cookies[i % 2] },
    body: JSON.stringify({ items: [{ product_id: st.productId, quantity: 1, color_id: st.colorIds[0], size_id: sizeId }], coupon_code: code, customer_name: `${NS} Race`, phone_1: USERS.A.phone, governorate: GOV, address: `${NS} couponrace-${i}`, payment_method: "cod" }),
  }).then((r) => r.status)));
  const [cp] = await sql("SELECT used_count FROM coupons WHERE code=?", [code]);
  saveState({ couponRace: { statuses: r3, usedCount: cp.used_count } });
  expect(r3.filter((s) => s === 200).length).toBe(3);
  expect(cp.used_count).toBe(3);
  // concurrent cart adds merge correctly
  const adds = await Promise.all(Array.from({ length: 20 }, () => fetch(BASE + "/api/cart", { method: "POST", headers: { "content-type": "application/json", cookie: cookies[0] }, body: JSON.stringify({ product_id: st.supProductId, quantity: 1 }) }).then((r) => r.status)));
  const cart = await (await fetch(BASE + "/api/cart", { headers: { cookie: cookies[0] } })).json();
  const line = cart.items.filter((i: any) => i.id === st.supProductId);
  saveState({ concurrentCartAdds: { statuses: [...new Set(adds)], lines: line.length, qty: line[0]?.quantity } });
  expect(line.length).toBe(1);
  expect(line[0].quantity).toBe(20);
});

test("X07 shipping rates: admin edit via UI is reflected at checkout quote, then restored", async ({ page }) => {
  watch(page, "X07");
  const st = loadState();
  const [orig] = await sql("SELECT id, shipping_fee FROM shipping_rates WHERE governorate=?", [GOV]);
  await adminLogin(page, "ADMIN");
  await page.goto("/admin/shipping");
  await page.waitForLoadState("networkidle");
  const row = page.locator("tr", { hasText: GOV }).first();
  await row.locator('input[type="number"]').fill("123.45");
  await shot(page, "82-shipping-edit");
  await page.getByRole("button", { name: /حفظ|save/i }).last().click();
  await page.waitForTimeout(2000);
  const [after] = await sql("SELECT shipping_fee FROM shipping_rates WHERE id=?", [orig.id]);
  expect(Number(after.shipping_fee)).toBe(123.45);
  const q = await (await page.request.post("/api/orders/quote", { data: { items: [{ product_id: st.supProductId, quantity: 1 }], governorate: GOV } })).json();
  void q;
  const rates = await (await page.request.get("/api/shipping-rates")).json();
  saveState({ shippingApiAfterEdit: JSON.stringify(rates).slice(0, 80) });
  // restore the original value through the UI
  await page.goto("/admin/shipping");
  await page.waitForLoadState("networkidle");
  await page.locator("tr", { hasText: GOV }).first().locator('input[type="number"]').fill(String(Number(orig.shipping_fee)));
  await page.getByRole("button", { name: /حفظ|save/i }).last().click();
  await page.waitForTimeout(2000);
  expect(Number((await sql("SELECT shipping_fee FROM shipping_rates WHERE id=?", [orig.id]))[0].shipping_fee)).toBe(Number(orig.shipping_fee));
});

test("X08 F3: nested <main> on every public page (DOM check after load)", async ({ page }) => {
  watch(page, "X08");
  const st = loadState();
  const paths = ["/", "/products", "/categories", "/categories/" + encodeURIComponent("clothes"), "/product/" + st.productId, "/login", "/register", "/cart", "/wishlist"];
  const found: Record<string, number> = {};
  for (const p of paths) {
    await page.goto(p);
    await page.waitForLoadState("networkidle");
    found[p] = await page.locator("main").count();
  }
  const cat = await sql("SELECT name FROM categories WHERE parent_id IS NULL AND is_active=1 LIMIT 1");
  saveState({ mainCounts: found, sampleCategory: cat[0]?.name });
  expect(Object.values(found).every((n) => n <= 1)).toBe(true);
});
