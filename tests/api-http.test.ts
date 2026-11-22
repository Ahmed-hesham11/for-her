import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import bcrypt from "bcryptjs";
import { argon2id } from "hash-wasm";
import { appDbSkip, IDS, resetAppDb, rootConnection, TEST_URL } from "./helpers/app-db";

// HTTP-level API / authorization / IDOR / injection tests against a REAL `next start` server (production build)
// backed by a throw-away MariaDB. Requires: `npx next build` done, and
//   TEST_MYSQL_URL=mysql://root:pw@127.0.0.1:3307/forher_app_test npm test
// Port 3105 is used. Nothing here touches Supabase or any production system.

const PORT = 3105;
const BASE = `http://127.0.0.1:${PORT}`;
const PASSWORD = "Str0ng-Test-Pass!";
let server: ChildProcess | null = null;
let uploadDir = "";
let serverLog = "";

type Res = { status: number; json: any; text: string; headers: Headers; cookie: string | null }; // eslint-disable-line @typescript-eslint/no-explicit-any

async function http(pathname: string, opts: { method?: string; body?: unknown; cookie?: string | null; headers?: Record<string, string>; raw?: BodyInit; redirect?: RequestRedirect } = {}): Promise<Res> {
  const headers: Record<string, string> = { ...(opts.headers ?? {}) };
  if (opts.cookie) headers.cookie = opts.cookie;
  let body: BodyInit | undefined = opts.raw;
  if (opts.body !== undefined) { headers["content-type"] = "application/json"; body = JSON.stringify(opts.body); }
  const res = await fetch(`${BASE}${pathname}`, { method: opts.method ?? (body ? "POST" : "GET"), headers, body, redirect: opts.redirect ?? "manual" });
  const text = await res.text();
  let json: any = null; // eslint-disable-line @typescript-eslint/no-explicit-any
  try { json = JSON.parse(text); } catch { /* html */ }
  const setCookie = res.headers.getSetCookie?.().find((c) => c.startsWith("forher_session=")) ?? null;
  return { status: res.status, json, text, headers: res.headers, cookie: setCookie ? setCookie.split(";")[0] : null };
}

// Next streams page-level redirect()/notFound() as HTTP 200 once the shell has flushed; the markers below are what the
// browser acts on. Either form (real 307/404 or the streamed marker) counts, but the protected data must never appear.
const redirectsTo = (r: Res, target: string) => (r.status === 307 && (r.headers.get("location") ?? "").includes(target)) || r.text.includes(`NEXT_REDIRECT;replace;${target}`) || r.text.includes(`url=${target}`);
const isNotFound = (r: Res) => r.status === 404 || r.text.includes("NEXT_HTTP_ERROR_FALLBACK;404");
const utc = (ms: number) => new Date(ms).toISOString().replace("T", " ").replace("Z", ""); // the app stores/reads UTC

async function sql<T = Record<string, unknown>>(query: string, params: unknown[] = []): Promise<T[]> {
  const c = await rootConnection(true);
  try { const [rows] = await c.query(query, params); return rows as T[]; } finally { await c.end(); }
}

async function register(name: string, phone: string): Promise<{ cookie: string; id: string }> {
  const r = await http("/api/auth/register", { body: { full_name: name, phone_1: phone, password: PASSWORD } });
  assert.equal(r.status, 200, r.text);
  assert.ok(r.cookie);
  return { cookie: r.cookie!, id: r.json.user.id };
}
async function login(phone: string, password = PASSWORD): Promise<Res> {
  return http("/api/auth/login", { body: { phone_1: phone, password } });
}

describe("HTTP API on a real server + real MariaDB", { skip: appDbSkip }, () => {
  let alice: { cookie: string; id: string };
  let bob: { cookie: string; id: string };
  let adminCookie = "";
  let superCookie = "";

  before(async () => {
    assert.ok(existsSync(path.resolve(".next/BUILD_ID")), "run `npx next build` first");
    await resetAppDb();
    const hash = await bcrypt.hash(PASSWORD, 4);
    await sql("UPDATE profiles SET password_hash = ?", [hash]);
    uploadDir = mkdtempSync(path.join(tmpdir(), "forher-uploads-"));
    server = spawn(process.execPath, [path.resolve("node_modules/next/dist/bin/next"), "start", "-p", String(PORT)], {
      env: { ...process.env, DATABASE_URL: TEST_URL, DB_POOL_SIZE: "8", UPLOAD_DIR: uploadDir, NEXT_PUBLIC_SITE_URL: "", NODE_ENV: "production", META_CRON_SECRET: "test-cron-secret", META_CAPI_ACCESS_TOKEN: "", META_CAPI_TEST_EVENT_CODE: "" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    server.stdout?.on("data", (d) => { serverLog += d; });
    server.stderr?.on("data", (d) => { serverLog += d; });
    const started = Date.now();
    for (;;) {
      try { if ((await fetch(`${BASE}/api/shipping-rates`)).ok) break; } catch { /* not up yet */ }
      if (Date.now() - started > 60_000) throw new Error(`server did not start:\n${serverLog.slice(-2000)}`);
      await new Promise((r) => setTimeout(r, 500));
    }
    adminCookie = (await login("01000000003")).cookie!;
    superCookie = (await login("01000000004")).cookie!;
    alice = await register("Alice", "01011111111");
    bob = await register("Bob", "01022222222");
  });

  after(async () => {
    server?.kill();
    await new Promise((r) => setTimeout(r, 500));
    if (uploadDir) rmSync(uploadDir, { recursive: true, force: true });
  });

  // ------------------------------------------------------------------ authentication
  describe("authentication", () => {
    test("register validation: name, phone format, password length", async () => {
      assert.equal((await http("/api/auth/register", { body: { full_name: "", phone_1: "01033333333", password: PASSWORD } })).status, 400);
      assert.equal((await http("/api/auth/register", { body: { full_name: "X", phone_1: "12345", password: PASSWORD } })).status, 400);
      assert.equal((await http("/api/auth/register", { body: { full_name: "X", phone_1: "01033333333", password: "short" } })).status, 400);
      assert.equal((await http("/api/auth/register", { raw: "not json", headers: { "content-type": "application/json" } })).status, 400);
    });

    test("register: duplicate phone -> 409; 6 simultaneous registrations of one phone -> exactly one account", async () => {
      assert.equal((await http("/api/auth/register", { body: { full_name: "Alice2", phone_1: "01011111111", password: PASSWORD } })).status, 409);
      const results = await Promise.all(Array.from({ length: 6 }, () => http("/api/auth/register", { body: { full_name: "Race", phone_1: "01044444444", password: PASSWORD } })));
      assert.equal(results.filter((r) => r.status === 200).length, 1, results.map((r) => r.status).join());
      assert.equal(results.filter((r) => r.status === 409).length, 5);
      assert.equal((await sql("SELECT id FROM profiles WHERE phone_1 = '01044444444'")).length, 1);
    });

    test("session cookie is HttpOnly + SameSite=Lax, and only a SHA-256 hash of the token is stored", async () => {
      const r = await login("01011111111");
      const raw = r.headers.getSetCookie().find((c) => c.startsWith("forher_session="))!;
      assert.match(raw, /HttpOnly/i);
      assert.match(raw, /SameSite=lax/i);
      assert.match(raw, /Max-Age=2592000/);
      const token = r.cookie!.split("=")[1];
      const rows = await sql<{ token_hash: string }>("SELECT token_hash FROM sessions WHERE user_id = ?", [alice.id]);
      assert.ok(rows.length >= 1);
      assert.ok(rows.every((x) => /^[0-9a-f]{64}$/.test(x.token_hash) && x.token_hash !== token));
    });

    test("login: wrong password and unknown phone give the SAME generic 401; bad payloads 400", async () => {
      const wrong = await login("01011111111", "nope-nope-nope");
      const unknown = await login("01099999999");
      assert.equal(wrong.status, 401);
      assert.equal(unknown.status, 401);
      assert.deepEqual(wrong.json, unknown.json);
      assert.equal((await http("/api/auth/login", { body: {} })).status, 400);
    });

    test("/api/auth/me reflects the session; logout revokes it server-side", async () => {
      const r = await login("01022222222");
      const me = await http("/api/auth/me", { cookie: r.cookie });
      assert.equal(me.json.user.role, "customer");
      assert.equal(me.json.user.full_name, "Bob");
      assert.equal((await http("/api/auth/logout", { method: "POST", cookie: r.cookie })).status, 200);
      assert.equal((await http("/api/auth/me", { cookie: r.cookie })).json.user, null, "revoked token must not work");
      assert.equal((await http("/api/auth/me")).json.user, null);
      assert.equal((await http("/api/auth/me", { cookie: "forher_session=garbage" })).json.user, null);
    });

    test("session expiry: an expired session is rejected and deleted; sliding refresh extends a >1-day-old session to ~30 days", async () => {
      const r = await login("01011111111");
      const hashRow = (await sql<{ id: string }>("SELECT id FROM sessions WHERE user_id = ? ORDER BY created_at DESC LIMIT 1", [alice.id]))[0];
      await sql("UPDATE sessions SET expires_at = ? WHERE id = ?", [utc(Date.now() + 10 * 86400_000), hashRow.id]);
      assert.equal((await http("/api/auth/me", { cookie: r.cookie })).json.user.full_name, "Alice");
      const [after] = await sql<{ expires_at: Date }>("SELECT expires_at FROM sessions WHERE id = ?", [hashRow.id]);
      const days = (new Date(String(after.expires_at)).getTime() - Date.now()) / 86400_000;
      assert.ok(days > 29 && days <= 30.01, `expected ~30 days, got ${days}`);

      await sql("UPDATE sessions SET expires_at = ? WHERE id = ?", [utc(Date.now() - 60_000), hashRow.id]);
      assert.equal((await http("/api/auth/me", { cookie: r.cookie })).json.user, null);
      assert.equal((await sql("SELECT id FROM sessions WHERE id = ?", [hashRow.id])).length, 0, "expired session row is removed");
    });

    test("legacy Argon2 hashes still log in and are silently upgraded to bcrypt", async () => {
      const salt = new Uint8Array(16).fill(7);
      const legacy = await argon2id({ password: PASSWORD, salt, parallelism: 1, iterations: 2, memorySize: 1024, hashLength: 32, outputType: "encoded" });
      await sql("INSERT INTO profiles (id, full_name, phone_1, governorate, address, role, password_hash) VALUES (UUID(), 'Legacy', '01055555555', '', '', 'customer', ?)", [legacy]);
      assert.equal((await login("01055555555", "wrong-password")).status, 401);
      assert.equal((await login("01055555555")).status, 200);
      const [row] = await sql<{ password_hash: string }>("SELECT password_hash FROM profiles WHERE phone_1 = '01055555555'");
      assert.match(row.password_hash, /^\$2[aby]\$/);
      assert.equal((await login("01055555555")).status, 200, "bcrypt login works after the upgrade");
    });

    test("privilege escalation: /api/account PATCH cannot change role; duplicate phone -> 409; unauthenticated -> 401", async () => {
      assert.equal((await http("/api/account", { method: "PATCH", body: { full_name: "Alice", phone_1: "01011111111", role: "super_admin", id: IDS.superAdmin } })).status, 401);
      const ok = await http("/api/account", { method: "PATCH", cookie: alice.cookie, body: { full_name: "Alice", phone_1: "01011111111", governorate: "Cairo", address: "Street 1", role: "super_admin", id: IDS.superAdmin } });
      assert.equal(ok.status, 200);
      const [row] = await sql<{ role: string; address: string }>("SELECT role, address FROM profiles WHERE id = ?", [alice.id]);
      assert.deepEqual(row, { role: "customer", address: "Street 1" });
      assert.equal((await sql("SELECT address FROM profiles WHERE id = ?", [IDS.superAdmin]))[0].address, "addr", "other profile untouched");
      assert.equal((await http("/api/account", { method: "PATCH", cookie: alice.cookie, body: { full_name: "Alice", phone_1: "01022222222" } })).status, 409);
    });
  });

  // ------------------------------------------------------------------ authorization
  describe("authorization (admin area)", () => {
    test("anonymous /admin -> redirect to /login; customer -> /admin/unauthorized; admin -> 200", async () => {
      const anon = await http("/admin");
      assert.equal(anon.status, 307);
      assert.match(anon.headers.get("location") ?? "", /\/login\?redirect=%2Fadmin/);
      const cust = await http("/admin", { cookie: alice.cookie });
      assert.equal(cust.status, 307);
      assert.match(cust.headers.get("location") ?? "", /\/admin\/unauthorized/);
      const admin = await http("/admin", { cookie: adminCookie });
      assert.equal(admin.status, 200, admin.text.slice(0, 300));
    });

    test("a forged x-admin-session-user header grants nothing (middleware no longer trusts/forwards it)", async () => {
      const forged = encodeURIComponent(JSON.stringify({ id: IDS.superAdmin, full_name: "Evil", email: null, role: "super_admin" }));
      for (const p of ["/admin", "/admin/orders", "/admin/coupons", "/admin/users"]) {
        const r = await http(p, { headers: { "x-admin-session-user": forged } });
        assert.equal(r.status, 307, `${p} -> ${r.status}`);
      }
      const asCustomer = await http("/admin/orders", { cookie: alice.cookie, headers: { "x-admin-session-user": forged } });
      assert.equal(asCustomer.status, 307);
      assert.match(asCustomer.headers.get("location") ?? "", /unauthorized/);
      // A bogus cookie passes the (edge) cookie-presence gate but must fail the DB-verified requireAdmin().
      const bogus = await http("/admin/orders", { cookie: "forher_session=bogus", headers: { "x-admin-session-user": forged } });
      assert.equal(bogus.status, 307);
      assert.match(bogus.headers.get("location") ?? "", /\/login/);
      // API route that is NOT covered by the middleware matcher:
      const up = await http("/api/admin/upload?folder=products&name=a.png", { method: "POST", headers: { "x-admin-session-user": forged, "content-type": "image/png" }, raw: new Uint8Array([1, 2, 3]) });
      assert.notEqual(up.status, 200);
      assert.deepEqual(readdirSync(uploadDir), [], "nothing may be written by an unauthenticated upload");
    });

    test("super-admin-only pages (coupons, users) reject a plain admin", async () => {
      const coupons = await http("/admin/coupons", { cookie: adminCookie });
      assert.ok(redirectsTo(coupons, "/admin/unauthorized"), "plain admin must be bounced");
      assert.ok(!coupons.text.includes("PCT10") && !coupons.text.includes("MIN500"), "coupon data must not be rendered for a plain admin");
      const users = await http("/admin/users", { cookie: adminCookie });
      assert.ok(redirectsTo(users, "/admin/unauthorized"));
      assert.ok(!users.text.includes("Super Admin"), "user list must not be rendered for a plain admin");
      const superCoupons = await http("/admin/coupons", { cookie: superCookie });
      assert.equal(superCoupons.status, 200);
      assert.ok(superCoupons.text.includes("PCT10"));
      assert.equal((await http("/admin/users", { cookie: superCookie })).status, 200);
    });

    test("every admin page renders for a super admin against the migrated schema (no 500s)", async () => {
      const pages = ["/admin", "/admin/products", "/admin/products/new", `/admin/products/${IDS.prodColors}`, `/admin/products/${IDS.prodColors}/details`, "/admin/categories", "/admin/categories/new",
        `/admin/categories/${IDS.catA}`, "/admin/orders", "/admin/orders/new", "/admin/inventory", "/admin/suppliers", "/admin/suppliers/new", `/admin/suppliers/${IDS.supplier}`, "/admin/purchases",
        "/admin/purchases/new", "/admin/coupons", `/admin/coupons/${IDS.couponPct}`, "/admin/shipping", "/admin/customers", `/admin/customers/${IDS.userA}`, "/admin/users", `/admin/users/${IDS.userA}`];
      for (const p of pages) {
        const r = await http(p, { cookie: superCookie });
        assert.equal(r.status, 200, `${p} -> ${r.status}\n${serverLog.slice(-600)}`);
      }
    });

    test("admin upload: anonymous/customer blocked; admin can upload a PNG, it is served back; traversal and bad types rejected", async () => {
      const png = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==", "base64"));
      const mk = (cookie?: string, type = "image/png", name = "x.png", folder = "products") =>
        http(`/api/admin/upload?folder=${folder}&name=${name}`, { method: "POST", cookie, headers: { "content-type": type }, raw: png });
      assert.notEqual((await mk()).status, 200);
      assert.notEqual((await mk(alice.cookie)).status, 200);
      assert.equal((await mk(alice.cookie)).json, null);
      assert.equal((await mk(adminCookie, "image/png", "x.png", "..")).status, 400, "folder allowlist");
      assert.equal((await mk(adminCookie, "text/html", "x.html")).status, 400, "only image/video");
      const ok = await mk(adminCookie);
      assert.equal(ok.status, 200, ok.text);
      assert.match(ok.json.url, /\/uploads\/products\/[0-9a-f-]{36}\.png$/);
      const served = await fetch(`${BASE}${new URL(ok.json.url).pathname}`);
      assert.equal(served.status, 200);
      assert.equal(served.headers.get("content-type"), "image/png");
      assert.equal(served.headers.get("x-content-type-options"), "nosniff");
      assert.equal((await fetch(`${BASE}/uploads/..%2f..%2fpackage.json`)).status, 404);
      assert.equal((await fetch(`${BASE}/uploads/products/..%2f..%2f..%2fpackage.json`)).status, 404);
      assert.equal((await fetch(`${BASE}/uploads/products/nope.png`)).status, 404);
      const big = await http("/api/admin/upload?folder=products&name=big.png", { method: "POST", cookie: adminCookie, headers: { "content-type": "image/png", "content-length": String(6 * 1024 * 1024) }, raw: png }).catch(() => null);
      if (big) assert.ok([413, 400, 500].includes(big.status));
      // the audit log recorded the upload under the admin's identity
      await new Promise((r) => setTimeout(r, 300));
      const log = await sql<{ actor_id: string; action: string }>("SELECT actor_id, action FROM admin_audit_log WHERE action = 'upload'");
      assert.ok(log.some((l) => l.actor_id === IDS.admin));
    });

    test("cron endpoint requires the bearer secret", async () => {
      assert.equal((await http("/api/cron/meta-events")).status, 401);
      assert.equal((await http("/api/cron/meta-events", { headers: { authorization: "Bearer wrong" } })).status, 401);
      const ok = await http("/api/cron/meta-events", { headers: { authorization: "Bearer test-cron-secret" } });
      assert.equal(ok.status, 200);
    });
  });

  // ------------------------------------------------------------------ cart / wishlist ownership
  describe("cart & wishlist ownership (IDOR)", () => {
    test("cart requires auth; each user only ever sees and edits their own lines", async () => {
      assert.deepEqual((await http("/api/cart")).json, { items: [] });
      assert.equal((await http("/api/cart", { body: { product_id: IDS.prodPlain, quantity: 1 } })).status, 401);

      const add = await http("/api/cart", { cookie: alice.cookie, body: { product_id: IDS.prodPlain, quantity: 2 } });
      assert.equal(add.status, 200);
      assert.equal(add.json.items.length, 1);
      const line = add.json.items[0];
      assert.equal(line.price, 199.99);
      assert.equal(line.quantity, 2);

      assert.deepEqual((await http("/api/cart", { cookie: bob.cookie })).json.items, []);
      // Bob tries to change / delete Alice's line by id
      const patch = await http("/api/cart", { method: "PATCH", cookie: bob.cookie, body: { item_id: line.lineId, quantity: 99 } });
      assert.deepEqual(patch.json, { items: [] });
      await http(`/api/cart?item_id=${line.lineId}`, { method: "DELETE", cookie: bob.cookie });
      const still = await http("/api/cart", { cookie: alice.cookie });
      assert.equal(still.json.items[0].quantity, 2, "Alice's line must be unchanged");

      const upd = await http("/api/cart", { method: "PATCH", cookie: alice.cookie, body: { item_id: line.lineId, quantity: 5 } });
      assert.equal(upd.json.items[0].quantity, 5);
      assert.deepEqual((await http("/api/cart", { method: "PATCH", cookie: alice.cookie, body: { item_id: line.lineId, quantity: 0 } })).json.items, []);
    });

    test("cart: 10 concurrent adds of one product/color merge into ONE line with the exact quantity", async () => {
      await http("/api/cart", { method: "DELETE", cookie: bob.cookie });
      const rs = await Promise.all(Array.from({ length: 10 }, () => http("/api/cart", { cookie: bob.cookie, body: { product_id: IDS.prodColors, color_id: IDS.colorRed, quantity: 1 } })));
      assert.ok(rs.every((r) => r.status === 200), rs.map((r) => r.status).join());
      const items = (await http("/api/cart", { cookie: bob.cookie })).json.items;
      assert.equal(items.length, 1);
      assert.equal(items[0].quantity, 10);
      assert.equal(items[0].colorName, "Red");
      assert.equal(items[0].image, "https://forher-272.com/uploads/products/red.jpg");
    });

    test("cart validation: option rules, inactive/missing product, malformed ids", async () => {
      const add = (b: Record<string, unknown>) => http("/api/cart", { cookie: alice.cookie, body: b });
      assert.match((await add({ product_id: IDS.prodColors })).json.error, /choose a color/i);
      assert.match((await add({ product_id: IDS.prodColors, color_id: IDS.colorOnly })).json.error, /not available/i);
      assert.match((await add({ product_id: IDS.prodSizes })).json.error, /choose a size/i);
      assert.equal((await add({ product_id: IDS.prodInactive })).status, 400);
      assert.equal((await add({ product_id: "b0000000-0000-4000-8000-0000000000ff" })).status, 400);
      assert.equal((await add({ product_id: "1' OR '1'='1" })).status, 400);
      assert.equal((await add({})).status, 400);
      assert.equal((await http("/api/cart", { method: "PATCH", cookie: alice.cookie, body: { item_id: "x'; DROP TABLE carts;--", quantity: 1 } })).status, 400);
      assert.equal(Number((await sql<{ n: number }>("SELECT COUNT(*) AS n FROM carts"))[0].n) >= 1, true, "tables still exist");
    });

    test("wishlist: own-only, idempotent add, delete only affects the caller", async () => {
      assert.equal((await http("/api/wishlist", { body: { product_id: IDS.prodPlain } })).status, 401);
      assert.deepEqual((await http("/api/wishlist")).json, { items: [] });
      const a1 = await http("/api/wishlist", { cookie: alice.cookie, body: { product_id: IDS.prodPlain } });
      const a2 = await http("/api/wishlist", { cookie: alice.cookie, body: { product_id: IDS.prodPlain } });
      assert.equal(a1.status, 200);
      assert.equal(a2.status, 200);
      assert.equal(a2.json.items.length, 1);
      assert.equal((await http("/api/wishlist", { cookie: bob.cookie, body: { product_id: IDS.prodPlain } })).json.items.length, 1);
      await http(`/api/wishlist?product_id=${IDS.prodPlain}`, { method: "DELETE", cookie: bob.cookie });
      assert.equal((await http("/api/wishlist", { cookie: bob.cookie })).json.items.length, 0);
      assert.equal((await http("/api/wishlist", { cookie: alice.cookie })).json.items.length, 1, "Alice's wishlist untouched by Bob's delete");
      assert.equal((await http("/api/wishlist", { cookie: alice.cookie, body: { product_id: "'; DROP TABLE wishlists;--" } })).status, 400, "malformed id is a client error (was 500 before the 2026-11-21 audit fix)");
      assert.equal(Number((await sql<{ n: number }>("SELECT COUNT(*) AS n FROM wishlists"))[0].n) >= 1, true);
    });
  });

  // ------------------------------------------------------------------ orders
  describe("checkout & orders", () => {
    const order = (cookie: string | null, over: Record<string, unknown> = {}) => http("/api/orders", {
      cookie, body: { items: [{ product_id: IDS.prodEmoji, quantity: 2 }], customer_name: "Alice", phone_1: "01011111111", governorate: "Cairo", address: "Street 1", payment_method: "cod", ...over },
    });
    let aliceOrderId = "";

    test("quote requires auth, validates the payload, and is computed server-side (client prices ignored)", async () => {
      const body = { items: [{ product_id: IDS.prodPlain, quantity: 2, price: 0.01 }], governorate: "Cairo", coupon_code: "pct10" };
      assert.equal((await http("/api/orders/quote", { body })).status, 401);
      const q = await http("/api/orders/quote", { cookie: alice.cookie, body });
      assert.equal(q.status, 200);
      assert.deepEqual(q.json.quote, { subtotal: 399.98, discount: 40, shipping_fee: 50, total_amount: 409.98 });
      assert.equal((await http("/api/orders/quote", { cookie: alice.cookie, body: { items: [] } })).status, 400);
      assert.match((await http("/api/orders/quote", { cookie: alice.cookie, body: { ...body, coupon_code: "OLD" } })).json.error, /expired/i);
    });

    test("order: unauthenticated -> 401; invalid payload / business errors -> 400 with friendly message", async () => {
      assert.equal((await order(null)).status, 401);
      assert.equal((await order(alice.cookie, { items: [] })).status, 400);
      assert.match((await order(alice.cookie, { governorate: "Atlantis" })).json.error, /valid governorate/i);
      assert.match((await order(alice.cookie, { items: [{ product_id: IDS.prodColors, quantity: 1 }] })).json.error, /choose a color/i);
      assert.match((await order(alice.cookie, { coupon_code: "nope" })).json.error, /invalid/i);
      assert.equal((await http("/api/orders", { cookie: alice.cookie, raw: "{bad", headers: { "content-type": "application/json" } })).status, 400);
    });

    test("order: totals are server-side; client-supplied prices/totals/user ids are ignored; duplicate request_id returns the same order", async () => {
      const r1 = await order(alice.cookie, { request_id: "http-req-1", items: [{ product_id: IDS.prodPlain, quantity: 1, unit_price: 0.01, price: 0.01 }], total_amount: 0.01, user_id: IDS.userB });
      assert.equal(r1.status, 200, r1.text);
      assert.equal(r1.json.order.total_amount, 249.99);
      aliceOrderId = r1.json.order.order_id;
      const [row] = await sql<{ user_id: string; total_amount: string }>("SELECT user_id, total_amount FROM orders WHERE id = ?", [aliceOrderId]);
      assert.deepEqual(row, { user_id: alice.id, total_amount: "249.99" });
      const r2 = await order(alice.cookie, { request_id: "http-req-1", items: [{ product_id: IDS.prodPlain, quantity: 1 }] });
      assert.equal(r2.json.order.order_id, aliceOrderId);
      assert.equal((await sql("SELECT id FROM orders WHERE request_id = 'http-req-1'")).length, 1);
    });

    test("order: 8 parallel identical submissions (double-click / retry storm) create ONE order", async () => {
      const rs = await Promise.all(Array.from({ length: 8 }, () => order(bob.cookie, { request_id: "storm-1", customer_name: "Bob", phone_1: "01022222222" })));
      assert.ok(rs.every((r) => r.status === 200), rs.map((r) => r.status + r.text.slice(0, 80)).join("|"));
      assert.equal(new Set(rs.map((r) => r.json.order.order_id)).size, 1);
      assert.equal((await sql("SELECT id FROM orders WHERE request_id = 'storm-1'")).length, 1);
    });

    test("orders pages: a user sees only their orders; another user's order id is a 404 (no existence leak); anonymous -> login", async () => {
      assert.ok(redirectsTo(await http("/orders"), "/login"));
      const list = await http("/orders", { cookie: alice.cookie });
      assert.equal(list.status, 200);
      const own = await http(`/orders/${aliceOrderId}`, { cookie: alice.cookie });
      assert.equal(own.status, 200);
      assert.match(own.text, /Alice/);
      const foreign = await http(`/orders/${aliceOrderId}`, { cookie: bob.cookie });
      assert.ok(isNotFound(foreign));
      assert.ok(!foreign.text.includes("Street 1") && !foreign.text.includes("01011111111"), "another user's order data must not be rendered");
      assert.ok(redirectsTo(await http(`/orders/${aliceOrderId}`), "/login"));
      assert.ok(isNotFound(await http(`/orders/not-a-uuid`, { cookie: alice.cookie })));
      assert.ok(isNotFound(await http(`/orders/${encodeURIComponent("' OR 1=1 --")}`, { cookie: alice.cookie })));
    });

    test("meta outbox row exists for the new order (trigger) and the order shows in the admin list for admins only", async () => {
      assert.equal((await sql("SELECT id FROM meta_event_outbox WHERE order_id = ?", [aliceOrderId])).length, 1);
      const adminList = await http("/admin/orders", { cookie: adminCookie });
      assert.equal(adminList.status, 200);
      assert.equal((await http(`/admin/orders/${aliceOrderId}`, { cookie: adminCookie })).status, 200);
      assert.equal((await http(`/admin/orders/${aliceOrderId}`, { cookie: alice.cookie })).status, 307);
    });
  });

  // ------------------------------------------------------------------ public storefront, injection & XSS
  describe("storefront, SQL injection and XSS", () => {
    test("public pages render from MariaDB: home, listing, product (Arabic + emoji), categories, sitemap, shipping rates", async () => {
      for (const p of ["/", "/products", "/categories", "/cart", "/login", "/register"]) assert.equal((await http(p)).status, 200, p);
      const product = await http(`/product/${IDS.prodEmoji}`);
      assert.equal(product.status, 200);
      assert.match(product.text, /فستان 🌸 صيفي/);
      const inactive = await http(`/product/${IDS.prodInactive}`);
      assert.ok(isNotFound(inactive), "inactive products are not public");
      assert.ok(!inactive.text.includes("Inactive product"));
      assert.ok(isNotFound(await http(`/product/not-a-uuid`)));
      const rates = await http("/api/shipping-rates");
      assert.deepEqual(rates.json.governorates, ["Cairo", "Giza"], "inactive rates hidden, sorted");
      assert.match((await http("/sitemap.xml")).text, new RegExp(IDS.prodEmoji));
      assert.equal((await http(`/categories/${encodeURIComponent("accessories")}`)).status, 200);
    });

    test("SQL injection attempts are inert (login, search, coupon, query strings, admin filters)", async () => {
      const evil = ["' OR '1'='1", "'; DROP TABLE products;--", "\" OR 1=1 --", "%' UNION SELECT password_hash FROM profiles --", "\\"];
      for (const e of evil) {
        assert.equal((await http("/api/auth/login", { body: { phone_1: e, password: e } })).status, 401, e);
        const s = await http(`/products?q=${encodeURIComponent(e)}&sort=${encodeURIComponent(e)}&page=${encodeURIComponent(e)}`);
        assert.ok(s.status < 500, `${e} -> ${s.status}`);
        assert.ok(!/\$2[aby]\$\d\d\$/.test(s.text), "no password hash may ever be rendered");
        const q = await http("/api/orders/quote", { cookie: alice.cookie, body: { items: [{ product_id: IDS.prodPlain, quantity: 1 }], coupon_code: e, governorate: e } });
        assert.ok([200, 400].includes(q.status));
        const a = await http(`/admin/orders?search=${encodeURIComponent(e)}&status=${encodeURIComponent(e)}`, { cookie: adminCookie });
        assert.ok(a.status < 500, `admin orders ${e} -> ${a.status}`);
        const ap = await http(`/admin/products?search=${encodeURIComponent(e)}&category=${encodeURIComponent(e)}`, { cookie: adminCookie });
        assert.ok(ap.status < 500, `admin products ${e} -> ${ap.status}`);
      }
      const still = await sql<{ n: number }>("SELECT COUNT(*) AS n FROM products");
      assert.ok(Number(still[0].n) >= 5, "products table intact");
      assert.equal((await sql("SELECT password_hash FROM profiles LIMIT 1")).length, 1);
    });

    test("stored XSS: a malicious full name is HTML-escaped wherever it is rendered back", async () => {
      const payload = `<img src=x onerror=alert(1)><script>alert('x')</script>`;
      const evil = await register(payload, "01066666666");
      const acct = await http("/account", { cookie: evil.cookie });
      assert.equal(acct.status, 200);
      assert.ok(!acct.text.includes("<script>alert('x')</script>"), "raw script tag must not appear");
      assert.ok(!acct.text.includes("<img src=x onerror=alert(1)>"));
      const adminUsers = await http("/admin/users", { cookie: superCookie });
      assert.equal(adminUsers.status, 200);
      assert.ok(!adminUsers.text.includes("<script>alert('x')</script>"), "admin list must escape it too");
    });

    test("no sensitive data leaks: API errors never include SQL, credentials or stack traces", async () => {
      const probes = [
        await http("/api/orders", { cookie: alice.cookie, body: { items: [{ product_id: IDS.prodPlain, quantity: 1 }], customer_name: null, phone_1: "x", governorate: "Cairo", address: null } }),
        await http("/api/wishlist", { cookie: alice.cookie, body: { product_id: "zzz" } }),
        await http("/api/account", { method: "PATCH", cookie: alice.cookie, body: { phone_1: "x".repeat(500) } }),
      ];
      for (const p of probes) {
        assert.ok(!/SELECT |INSERT INTO|UPDATE \w+ SET|mysql|ER_[A-Z_]+|DB_[A-Z_]+_\d+|\$2[aby]\$|\n\s+at \w+/.test(p.text), p.text.slice(0, 200));
      }
      const secrets = [process.env.PGPASSWORD, process.env.SUPABASE_SERVICE_ROLE_KEY].filter(Boolean) as string[];
      for (const s of secrets) assert.ok(!serverLog.includes(s));
    });
  });
  // ------------------------------------------------------------------ regressions found by the runtime audit (2026-11-21)
  describe("runtime-audit regressions", () => {
    test("/api/account PATCH rejects missing/empty name or phone and leaves the profile untouched", async () => {
      const before = (await sql<{ full_name: string; phone_1: string }>("SELECT full_name, phone_1 FROM profiles WHERE id = ?", [alice.id]))[0];
      for (const body of [{}, { full_name: 5 }, { full_name: "Alice" }, { phone_1: "01011111111" }, { full_name: "  ", phone_1: "01011111111" }]) {
        assert.equal((await http("/api/account", { method: "PATCH", cookie: alice.cookie, body })).status, 400, JSON.stringify(body));
      }
      assert.equal((await http("/api/account", { method: "PATCH", cookie: alice.cookie, raw: "{bad", headers: { "content-type": "application/json" } })).status, 400);
      const after = (await sql<{ full_name: string; phone_1: string }>("SELECT full_name, phone_1 FROM profiles WHERE id = ?", [alice.id]))[0];
      assert.deepEqual(after, before);
    });

    test("/api/admin/upload checks the file's real bytes: fake images and videos are rejected, real ones still work", async () => {
      const up = (body: Uint8Array | string, type: string, name = "x.png", cookie = adminCookie) =>
        http(`/api/admin/upload?folder=products&name=${name}`, { method: "POST", cookie, headers: { "content-type": type }, raw: (typeof body === "string" ? Buffer.from(body) : body) as BodyInit });
      const files = () => readdirSync(path.join(uploadDir, "products")).length;
      const ascii = (t: string) => Array.from(t).map((c) => c.charCodeAt(0));
      const pad = (b: number[]) => Uint8Array.from([...b, ...new Array(64).fill(7)]);
      const before = existsSync(path.join(uploadDir, "products")) ? files() : 0;
      // rejected: text, HTML, SVG, PHP and a PNG body declared as a video, and a JPEG body declared as video
      for (const [type, name, body] of [
        ["image/png", "x.png", "this is not an image at all"],
        ["image/jpeg", "x.jpg", "<!doctype html><script>alert(1)</script>"],
        ["image/svg+xml", "x.svg", "<svg xmlns='http://www.w3.org/2000/svg' onload='alert(1)'/>"],
        ["image/png", "shell.php.png", "<?php system($_GET['c']); ?>"],
        ["video/mp4", "x.mp4", pad([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])],
        ["image/png", "x.png", pad([0, 0, 0, 0x18, ...ascii("ftypisom")])],
      ] as [string, string, Uint8Array | string][]) {
        const r = await up(body, type, name);
        assert.equal(r.status, 400, `${type} ${name}: ${r.text.slice(0, 120)}`);
      }
      assert.equal((await up("", "image/png")).status, 400, "empty body");
      assert.equal(files(), before, "no rejected upload may leave a file behind");
      // accepted: a real file of each family, including a name/type mismatch of the same kind (valid before, still valid)
      const ok = [
        ["image/jpeg", "a.jpg", pad([0xff, 0xd8, 0xff, 0xe0])],
        ["image/png", "a.png", pad([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])],
        ["image/gif", "a.gif", pad(ascii("GIF89a"))],
        ["image/webp", "a.webp", pad([...ascii("RIFF"), 1, 2, 3, 4, ...ascii("WEBP")])],
        ["image/avif", "a.avif", pad([0, 0, 0, 0x18, ...ascii("ftypavif")])],
        ["image/png", "wrongly-named.png", pad([0xff, 0xd8, 0xff, 0xe0])],
        ["video/mp4", "a.mp4", pad([0, 0, 0, 0x18, ...ascii("ftypisom")])],
        ["video/webm", "a.webm", pad([0x1a, 0x45, 0xdf, 0xa3])],
        ["video/quicktime", "a.mov", pad([0, 0, 0, 0x14, ...ascii("ftypqt  ")])],
      ] as [string, string, Uint8Array][];
      for (const [type, name, body] of ok) {
        const r = await up(body, type, name);
        assert.equal(r.status, 200, `${type} ${name}: ${r.text.slice(0, 120)}`);
        assert.equal((await fetch(`${BASE}${new URL(r.json.url).pathname}`)).status, 200);
      }
      assert.equal(files(), before + ok.length);
      // a 1-byte-chunk stream (slow client) is judged on the same first bytes
      const slow = new ReadableStream({ start(c) { for (const b of pad([0xff, 0xd8, 0xff, 0xe0])) c.enqueue(Uint8Array.of(b)); c.close(); } });
      const r = await fetch(`${BASE}/api/admin/upload?folder=products&name=slow.jpg`, { method: "POST", headers: { cookie: adminCookie, "content-type": "image/jpeg" }, body: slow, duplex: "half" } as RequestInit);
      assert.equal(r.status, 200, await r.text());
    });

    test("unknown URLs return a real HTTP 404 (soft-404 fix), valid pages are unaffected, also for crawlers", async () => {
      const GOOGLEBOT = { "user-agent": "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)" };
      const unknown = ["/definitely-not-a-page", "/no-such-slug", "/product/11111111-2222-4333-8444-555555555555", "/product/not-a-uuid",
        "/categories/no-such-category", "/categories/accessories/no-such-sub"];
      for (const url of unknown) {
        for (const headers of [{}, GOOGLEBOT]) {
          const r = await http(url, { headers });
          assert.equal(r.status, 404, `${url} ${Object.keys(headers).length ? "(Googlebot)" : ""} -> ${r.status}`);
          assert.match(r.text, /404/, `${url}: the 404 page is still shown`);
        }
      }
      // valid dynamic and collection routes keep working
      for (const url of [`/product/${IDS.prodPlain}`, `/product/${IDS.prodEmoji}`, "/categories/accessories", "/offers", "/new-arrivals", "/best-sellers", "/sale", "/contact-us", "/accessories", "/bags", "/jewelry"]) {
        const r = await http(url);
        assert.equal(r.status, 200, `${url} -> ${r.status}`);
      }
      // routes with real data render it, and a 404 is not cached into a later valid request
      assert.match((await http(`/product/${IDS.prodPlain}`)).text, /Plain product/);
      assert.equal((await http("/product/11111111-2222-4333-8444-555555555555")).status, 404);
      assert.equal((await http(`/product/${IDS.prodPlain}`)).status, 200);
      // case and encoding variants of a valid collection slug still resolve (the page lower-cases and decodes the slug)
      assert.equal((await http("/Offers")).status, 200);
      // a customer's own order and someone else's order: unchanged behaviour (still redirect/streamed not-found markers handled by existing tests)
    });

    test("/api/wishlist POST: malformed or nonexistent product id is a 400, not a 500", async () => {
      assert.equal((await http("/api/wishlist", { cookie: alice.cookie, body: { product_id: "not-a-uuid" } })).status, 400);
      assert.equal((await http("/api/wishlist", { cookie: alice.cookie, body: { product_id: "11111111-2222-4333-8444-555555555555" } })).status, 400);
      assert.equal((await http("/api/wishlist", { cookie: alice.cookie, body: { product_id: IDS.prodPlain } })).status, 200);
      await http(`/api/wishlist?product_id=${IDS.prodPlain}`, { method: "DELETE", cookie: alice.cookie });
    });
  });

});
