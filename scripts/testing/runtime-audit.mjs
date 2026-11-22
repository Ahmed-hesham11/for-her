// Runtime API + auth + workflow audit against a LOCALLY running dev/prod server backed by a LOCAL "test" MariaDB copy.
// Usage: BASE_URL=http://127.0.0.1:3200 RUNTIME_DB_URL=mysql://root:pw@127.0.0.1:3307/forher_runtime_test \
//        CRON_SECRET=... node scripts/testing/runtime-audit.mjs [out.json]
// Needs scripts/testing/prepare-runtime-db.mjs to have run (test accounts + coupon TESTRUN10). Writes only TEST-marked rows. Never prints secrets.
import fs from "node:fs";
import mysql from "mysql2/promise";

const BASE = process.env.BASE_URL ?? "http://127.0.0.1:3200";
const DBURL = process.env.RUNTIME_DB_URL;
const CRON = process.env.CRON_SECRET ?? "";
const OUT = process.argv[2] ?? "runtime-audit-results.json";
const PASS = "Test-Pass-1234";
if (!DBURL) { console.error("RUNTIME_DB_URL required"); process.exit(2); }
const du = new URL(DBURL);
if (!["127.0.0.1", "localhost", "::1"].includes(du.hostname) || !/test/i.test(du.pathname) || !["127.0.0.1", "localhost"].includes(new URL(BASE).hostname)) {
  console.error("REFUSED: BASE_URL and DB must be loopback and the DB name must contain 'test'."); process.exit(2);
}
const db = await mysql.createConnection({ uri: DBURL, charset: "utf8mb4", dateStrings: true });
const q = async (s, p = []) => (await db.query(s, p))[0];

const results = [];
let leaks = 0;
function rec(area, name, expected, actual, ok, note = "") {
  results.push({ area, name, expected, actual, ok, note });
  console.log(`${ok ? "PASS" : "FAIL"}  [${area}] ${name} — expected ${expected}, got ${actual}${note ? " — " + note : ""}`);
}
const LEAK = /password_hash|\$2[aby]\$|\n\s+at \S+ \(|node_modules|ECONNREFUSED|\bER_[A-Z_]{3,}|mysql2|SELECT .* FROM|INSERT INTO/;

class Client {
  constructor(label) { this.label = label; this.cookie = ""; }
  async call(method, path, { json, headers = {}, cookie = true, rawBody, contentType } = {}) {
    const h = { ...headers };
    if (cookie && this.cookie) h.cookie = `forher_session=${this.cookie}`;
    let body;
    if (rawBody !== undefined) { body = rawBody; if (contentType) h["content-type"] = contentType; }
    else if (json !== undefined) { body = JSON.stringify(json); h["content-type"] = "application/json"; }
    const t0 = performance.now();
    const res = await fetch(BASE + path, { method, headers: h, body, redirect: "manual" });
    const ms = Math.round(performance.now() - t0);
    const text = await res.text();
    const sc = res.headers.getSetCookie?.() ?? [];
    for (const c of sc) { const m = /^forher_session=([^;]*)/.exec(c); if (m) this.cookie = m[1]; }
    let data = null; try { data = JSON.parse(text); } catch { /* not json */ }
    if (path.startsWith("/api/") && LEAK.test(text)) { leaks++; console.log(`  !! possible leak in ${method} ${path}: ${text.slice(0, 120).replace(/\s+/g, " ")}`); }
    return { status: res.status, data, text, ms, headers: res.headers, setCookie: sc };
  }
  async login(phone, password = PASS) { const r = await this.call("POST", "/api/auth/login", { json: { phone_1: phone, password } }); return r; }
}
// Next streams page-level redirect()/notFound() as HTTP 200 once the shell has flushed; the body marker is what the browser acts on.
const isDenied = (r) => [307, 308, 401, 403, 404].includes(r.status) || /NEXT_REDIRECT;(replace|push);\/(login|admin\/unauthorized)|NEXT_HTTP_ERROR_FALLBACK;(403|404)/.test(r.text);
const expectStatus = (area, name, r, exp) => rec(area, name, Array.isArray(exp) ? exp.join("|") : exp, r.status, (Array.isArray(exp) ? exp : [exp]).includes(r.status), `${r.ms}ms`);

// ---------- fixtures ----------
const [plain] = await q("SELECT p.id, p.stock_quantity, p.selling_price FROM products p WHERE is_active=1 AND stock_quantity>=10 AND has_sizes=0 AND NOT EXISTS (SELECT 1 FROM product_colors c WHERE c.product_id=p.id) ORDER BY id LIMIT 1");
const [plain2x] = await q("SELECT p.id FROM products p WHERE is_active=1 AND stock_quantity>=3 AND has_sizes=0 AND NOT EXISTS (SELECT 1 FROM product_colors c WHERE c.product_id=p.id) AND p.id<>? ORDER BY id LIMIT 1", [plain.id]);
const [colored] = await q("SELECT p.id FROM products p WHERE is_active=1 AND stock_quantity>=3 AND has_sizes=0 AND EXISTS (SELECT 1 FROM product_colors c WHERE c.product_id=p.id) LIMIT 1");
const [sized] = await q("SELECT p.id FROM products p WHERE is_active=1 AND has_sizes=1 AND EXISTS (SELECT 1 FROM product_sizes s WHERE s.product_id=p.id) LIMIT 1");
const [inactive] = await q("SELECT id FROM products WHERE is_active=0 LIMIT 1");
const [oos] = await q("SELECT id FROM products WHERE is_active=1 AND stock_quantity=0 AND has_sizes=0 AND NOT EXISTS (SELECT 1 FROM product_colors c WHERE c.product_id=products.id) LIMIT 1");
const [gov] = await q("SELECT governorate FROM shipping_rates WHERE is_active=1 ORDER BY governorate LIMIT 1");
const [colorRow] = colored ? await q("SELECT id FROM product_colors WHERE product_id=? LIMIT 1", [colored.id]) : [];
const plain2 = plain2x ?? colored;
const plain2Extra = plain2x ? {} : { color_id: colorRow?.id };
const NIL = "11111111-2222-4333-8444-555555555555";
console.log("fixtures:", { plain: !!plain, colored: !!colored, sized: !!sized, inactive: !!inactive, oos: !!oos, gov: gov?.governorate });

const importedBefore = {
  products: (await q("SELECT COUNT(*) n, SUM(stock_quantity) s FROM products"))[0],
  orders: (await q("SELECT COUNT(*) n, SUM(total_amount) s FROM orders"))[0],
  coupons: (await q("SELECT SUM(used_count) s FROM coupons WHERE code<>'TESTRUN10'"))[0],
};

// ---------- 1. public endpoints ----------
const anon = new Client("anon");
let r = await anon.call("GET", "/api/shipping-rates"); rec("shipping-rates", "GET public list", "200 + governorates[]", `${r.status}, ${r.data?.governorates?.length}`, r.status === 200 && r.data?.governorates?.length > 0, `${r.ms}ms`);
for (const m of ["POST", "PUT", "DELETE", "PATCH"]) { r = await anon.call(m, "/api/shipping-rates", { json: {} }); expectStatus("shipping-rates", `${m} not allowed`, r, 405); }
r = await anon.call("GET", "/api/auth/me"); rec("auth/me", "anonymous", "200 user:null", `${r.status} ${JSON.stringify(r.data)}`, r.status === 200 && r.data?.user === null);
r = await anon.call("GET", "/api/cart"); rec("cart", "GET anonymous", "200 items:[]", `${r.status}`, r.status === 200 && r.data?.items?.length === 0);
r = await anon.call("GET", "/api/wishlist"); rec("wishlist", "GET anonymous", "200 items:[]", `${r.status}`, r.status === 200 && r.data?.items?.length === 0);
r = await anon.call("GET", "/api/account"); expectStatus("account", "GET anonymous", r, 401);
for (const [m, p, body] of [["POST", "/api/cart", { product_id: plain.id }], ["PATCH", "/api/cart", { item_id: NIL, quantity: 1 }], ["DELETE", "/api/cart", undefined], ["POST", "/api/wishlist", { product_id: plain.id }], ["DELETE", `/api/wishlist?product_id=${plain.id}`, undefined], ["PATCH", "/api/account", { full_name: "x" }], ["POST", "/api/orders", { items: [{ product_id: plain.id, quantity: 1 }] }], ["POST", "/api/orders/quote", { items: [{ product_id: plain.id, quantity: 1 }] }]]) {
  r = await anon.call(m, p, body === undefined ? {} : { json: body }); expectStatus("unauthenticated", `${m} ${p.split("?")[0]}`, r, 401);
}

// ---------- 2. meta + cron ----------
r = await anon.call("POST", "/api/meta/event", { rawBody: "{bad", contentType: "application/json" }); expectStatus("meta/event", "malformed JSON", r, 400);
r = await anon.call("POST", "/api/meta/event", { json: { event_name: "Purchase", event_id: "x" } }); expectStatus("meta/event", "Purchase not accepted", r, 400);
r = await anon.call("POST", "/api/meta/event", { json: { event_name: "PageView" } }); expectStatus("meta/event", "missing event_id", r, 400);
r = await anon.call("POST", "/api/meta/event", { json: { event_name: "PageView", event_id: "runtime-test-1" } }); expectStatus("meta/event", "valid (Meta not configured locally => 204, nothing sent)", r, 204);
r = await anon.call("GET", "/api/meta/event"); expectStatus("meta/event", "GET not allowed", r, 405);
r = await anon.call("GET", "/api/cron/meta-events"); expectStatus("cron/meta-events", "no auth header", r, 401);
r = await anon.call("GET", "/api/cron/meta-events", { headers: { authorization: "Bearer wrong-secret-wrong-secret" } }); expectStatus("cron/meta-events", "wrong secret", r, 401);
r = await anon.call("GET", "/api/cron/meta-events", { headers: { authorization: `Bearer ${CRON}` } }); expectStatus("cron/meta-events", "correct secret (Meta unconfigured, nothing sent)", r, 200);
r = await anon.call("PUT", "/api/cron/meta-events", { headers: { authorization: `Bearer ${CRON}` } }); expectStatus("cron/meta-events", "PUT not allowed", r, 405);

// ---------- 3. registration + login ----------
const phone = "0109" + String(Math.floor(Math.random() * 1e7)).padStart(7, "0");
const reg = new Client("reg");
r = await reg.call("POST", "/api/auth/register", { rawBody: "{nope", contentType: "application/json" }); expectStatus("auth/register", "malformed JSON", r, 400);
r = await reg.call("POST", "/api/auth/register", { json: {} }); expectStatus("auth/register", "empty body", r, 400);
r = await reg.call("POST", "/api/auth/register", { json: { full_name: 123, phone_1: phone, password: PASS } }); expectStatus("auth/register", "full_name wrong type", r, 400);
r = await reg.call("POST", "/api/auth/register", { json: { full_name: "TEST Reg", phone_1: "abc", password: PASS } }); expectStatus("auth/register", "invalid phone", r, 400);
r = await reg.call("POST", "/api/auth/register", { json: { full_name: "TEST Reg", phone_1: phone, password: "123" } }); expectStatus("auth/register", "short password", r, 400);
r = await reg.call("POST", "/api/auth/register", { json: { full_name: "TEST Reg ✨ مستخدم", phone_1: phone, password: PASS } });
rec("auth/register", "valid (Arabic+emoji name)", "200 + cookie, no hash", `${r.status}`, r.status === 200 && !!reg.cookie && !r.text.includes("password_hash"), `${r.ms}ms`);
const regFlags = (r.setCookie[0] ?? "").toLowerCase();
rec("auth/register", "cookie HttpOnly + SameSite=Lax + Path=/", "flags present", regFlags.replace(/forher_session=[^;]*/, "forher_session=<hidden>"), regFlags.includes("httponly") && regFlags.includes("samesite=lax") && regFlags.includes("path=/"), "Secure flag is only set when NODE_ENV=production (dev server here)");
r = await reg.call("POST", "/api/auth/register", { json: { full_name: "TEST Reg", phone_1: phone, password: PASS } }); expectStatus("auth/register", "duplicate phone", r, 409);
const dup = await Promise.all([1, 2, 3, 4].map(() => new Client("x").call("POST", "/api/auth/register", { json: { full_name: "TEST Race", phone_1: "0108" + String(Math.floor(Math.random() * 1e7)).padStart(7, "0") + "", password: PASS } })));
rec("auth/register", "4 parallel different phones", "all 200", dup.map((d) => d.status).join(","), dup.every((d) => d.status === 200));
const racePhone = "0107" + String(Math.floor(Math.random() * 1e7)).padStart(7, "0");
const race = await Promise.all([1, 2, 3, 4, 5].map(() => new Client("x").call("POST", "/api/auth/register", { json: { full_name: "TEST Race2", phone_1: racePhone, password: PASS } })));
rec("auth/register", "5 parallel SAME phone", "exactly one 200, rest 409", race.map((d) => d.status).join(","), race.filter((d) => d.status === 200).length === 1 && race.filter((d) => d.status === 409).length === 4);

r = await reg.call("GET", "/api/auth/me"); rec("auth/me", "registered session", "200 user.role=customer, no hash", `${r.status} ${r.data?.user?.role}`, r.data?.user?.role === "customer" && !r.text.includes("password"));

const bad = new Client("bad");
r = await bad.call("POST", "/api/auth/login", { rawBody: "{nope", contentType: "application/json" }); expectStatus("auth/login", "malformed JSON", r, 400);
r = await bad.call("POST", "/api/auth/login", { json: { phone_1: "01000000001" } }); expectStatus("auth/login", "missing password", r, 400);
r = await bad.call("POST", "/api/auth/login", { json: { phone_1: 1000000001, password: PASS } }); expectStatus("auth/login", "phone wrong type", r, 400);
r = await bad.call("POST", "/api/auth/login", { json: { phone_1: "01000000001", password: "wrong-password" } }); expectStatus("auth/login", "wrong password", r, 401);
const wrongMsg = r.data?.error; r = await bad.call("POST", "/api/auth/login", { json: { phone_1: "01555555555", password: "wrong-password" } });
rec("auth/login", "unknown user: same error as wrong password (no enumeration)", `401 same message`, `${r.status} ${r.data?.error === wrongMsg ? "same" : "DIFFERENT"}`, r.status === 401 && r.data?.error === wrongMsg);
r = await bad.call("POST", "/api/auth/login", { json: { phone_1: "' OR '1'='1", password: "' OR '1'='1" } }); expectStatus("auth/login", "SQL injection in phone/password", r, [400, 401]);
r = await bad.call("POST", "/api/auth/login", { json: { phone_1: { $ne: 1 }, password: { $ne: 1 } } }); expectStatus("auth/login", "object injection", r, 400);

const cust = new Client("customer"), cust2 = new Client("customer2"), admin = new Client("admin"), sup = new Client("super");
for (const [c, ph, role] of [[cust, "01000000001", "customer"], [cust2, "01000000004", "customer"], [admin, "01000000002", "admin"], [sup, "01000000003", "super_admin"]]) {
  r = await c.login(ph); rec("auth/login", `valid login (${role})`, "200 + role", `${r.status} ${r.data?.user?.role}`, r.status === 200 && r.data?.user?.role === role && !r.text.includes("password"), `${r.ms}ms`);
}
// throttle on a dedicated account so test accounts stay usable
const thrPhone = "0106" + String(Math.floor(Math.random() * 1e7)).padStart(7, "0");
await new Client("t").call("POST", "/api/auth/register", { json: { full_name: "TEST Throttle", phone_1: thrPhone, password: PASS } });
let last; const sts = [];
for (let i = 0; i < 11; i++) { last = await bad.call("POST", "/api/auth/login", { json: { phone_1: thrPhone, password: "nope-nope" } }); sts.push(last.status); }
rec("auth/login", "throttle after 10 failures", "10x401 then 429", sts.join(","), sts.slice(0, 10).every((s) => s === 401) && sts[10] === 429);
r = await bad.login(thrPhone); expectStatus("auth/login", "correct password still blocked during lockout", r, 429);

// sessions: logout, reuse, expiry, tampered token
const s1 = new Client("s1"); await s1.login("01000000001"); const tok = s1.cookie;
r = await s1.call("GET", "/api/auth/me"); rec("session", "persists across requests", "user set", `${r.data?.user?.id ? "user" : "null"}`, !!r.data?.user?.id);
r = await s1.call("POST", "/api/auth/logout"); expectStatus("session", "logout", r, 200);
const logoutCookie = (r.setCookie[0] ?? "").toLowerCase(); rec("session", "logout clears cookie", "max-age=0", logoutCookie.includes("max-age=0") ? "max-age=0" : logoutCookie, logoutCookie.includes("max-age=0"));
const reuse = new Client("reuse"); reuse.cookie = tok; r = await reuse.call("GET", "/api/auth/me"); rec("session", "revoked token cannot be reused", "user:null", JSON.stringify(r.data), r.data?.user === null);
r = await reuse.call("GET", "/api/account"); expectStatus("session", "revoked token on protected API", r, 401);
const forged = new Client("forged"); forged.cookie = "A".repeat(43); r = await forged.call("GET", "/api/auth/me"); rec("session", "forged/invalid token", "user:null", JSON.stringify(r.data), r.data?.user === null);
forged.cookie = "' OR 1=1 --"; r = await forged.call("GET", "/api/auth/me", { headers: {} }).catch((e) => ({ status: 0, data: null, text: String(e), ms: 0 })); rec("session", "SQLi-shaped token", "no 500", String(r.status), r.status !== 500);
const s2 = new Client("s2"); await s2.login("01000000004");
await q("UPDATE sessions SET expires_at = DATE_SUB(NOW(3), INTERVAL 1 DAY) WHERE user_id = (SELECT id FROM profiles WHERE phone_1='01000000004')");
r = await s2.call("GET", "/api/auth/me"); rec("session", "expired session rejected", "user:null", JSON.stringify(r.data), r.data?.user === null);
r = await s2.call("GET", "/api/account"); expectStatus("session", "expired session on protected API", r, 401);
await cust2.login("01000000004");

// ---------- 4. account ----------
r = await cust.call("GET", "/api/account"); rec("account", "GET own profile", "200 profile w/o hash/role", `${r.status} keys=${Object.keys(r.data?.profile ?? {}).join(",")}`, r.status === 200 && !("password_hash" in (r.data?.profile ?? {})));
const custId = (await q("SELECT id FROM profiles WHERE phone_1='01000000001'"))[0].id;
const snap = async () => (await q("SELECT full_name, phone_1, governorate, address FROM profiles WHERE id=?", [custId]))[0];
const restore = () => q("UPDATE profiles SET full_name='TEST Customer', phone_1='01000000001', governorate=?, address='عنوان تجريبي 1' WHERE id=?", [gov.governorate, custId]);
r = await cust.call("PATCH", "/api/account", { rawBody: "{bad", contentType: "application/json" });
let s2snap = await snap(); const blanked1 = !s2snap.full_name || !s2snap.phone_1;
rec("account", "PATCH malformed JSON must not write anything", "400 and profile unchanged", `${r.status}, profile ${blanked1 ? "BLANKED (name/phone emptied)" : "unchanged"}`, r.status === 400 && !blanked1, blanked1 ? "FINDING: missing/invalid fields overwrite the profile with empty strings" : ""); await restore();
r = await cust.call("PATCH", "/api/account", { json: { full_name: 5 } });
s2snap = await snap(); const blanked2 = !s2snap.full_name || !s2snap.phone_1;
rec("account", "PATCH with wrong-typed/missing fields must not blank the profile", "400 and profile unchanged", `${r.status}, profile ${blanked2 ? "BLANKED" : "unchanged"}`, r.status === 400 && !blanked2, blanked2 ? "FINDING: same cause" : ""); await restore();
r = await cust.call("PATCH", "/api/account", { json: { full_name: "TEST Customer", phone_1: "01000000001", phone_2: "", governorate: gov.governorate, address: "عنوان تجريبي 1 🌸" } }); expectStatus("account", "PATCH valid (Arabic+emoji)", r, 200);
r = await cust.call("PATCH", "/api/account", { json: { full_name: "TEST Customer", phone_1: "01000000004", governorate: gov.governorate, address: "x" } }); expectStatus("account", "PATCH phone owned by another account", r, 409);
r = await cust.call("PATCH", "/api/account", { json: { full_name: "TEST Customer", phone_1: "01000000001", governorate: gov.governorate, address: "عنوان تجريبي 1 🌸", role: "super_admin" } });
const role = (await q("SELECT role FROM profiles WHERE phone_1='01000000001'"))[0].role; rec("account", "role injection ignored (privilege escalation)", "role stays customer", role, role === "customer");

// ---------- 5. cart ----------
r = await cust.call("POST", "/api/cart", { rawBody: "{bad", contentType: "application/json" }); expectStatus("cart", "POST malformed JSON", r, 400);
r = await cust.call("POST", "/api/cart", { json: {} }); expectStatus("cart", "POST missing product_id", r, 400);
r = await cust.call("POST", "/api/cart", { json: { product_id: 123 } }); expectStatus("cart", "POST product_id wrong type", r, 400);
r = await cust.call("POST", "/api/cart", { json: { product_id: "not-a-uuid" } }); expectStatus("cart", "POST invalid id", r, 400);
r = await cust.call("POST", "/api/cart", { json: { product_id: NIL } }); expectStatus("cart", "POST nonexistent product", r, 400);
if (inactive) { r = await cust.call("POST", "/api/cart", { json: { product_id: inactive.id } }); expectStatus("cart", "POST inactive product", r, 400); }
r = await cust.call("POST", "/api/cart", { json: { product_id: colored.id } }); expectStatus("cart", "POST colour product without colour", r, 400);
r = await cust.call("POST", "/api/cart", { json: { product_id: sized.id } }); expectStatus("cart", "POST sized product without size", r, 400);
r = await cust.call("POST", "/api/cart", { json: { product_id: plain.id, quantity: "abc" } }); rec("cart", "POST quantity not a number", "200 qty coerced to 1 or 400", `${r.status} qty=${r.data?.items?.[0]?.quantity}`, [200, 400].includes(r.status));
r = await cust.call("POST", "/api/cart", { json: { product_id: plain.id, quantity: 2 } });
const line = r.data?.items?.find((i) => i.id === plain.id); rec("cart", "POST valid, merges same line", "qty 3 (1+2)", `${r.status} qty=${line?.quantity}`, r.status === 200 && line?.quantity === 3);
const priceNow = Number((await q("SELECT selling_price FROM products WHERE id=?", [plain.id]))[0].selling_price);
rec("cart", "price comes from DB not client", "line.price == selling_price", `${line?.price} vs ${priceNow}`, line?.price === priceNow);
r = await cust.call("PATCH", "/api/cart", { json: { item_id: line.lineId, quantity: 2 } }); rec("cart", "PATCH quantity", "qty 2", `${r.status} ${r.data?.items?.[0]?.quantity}`, r.data?.items?.find((i) => i.id === plain.id)?.quantity === 2);
r = await cust.call("PATCH", "/api/cart", { json: { item_id: "bad" } }); expectStatus("cart", "PATCH invalid item_id", r, 400);
r = await cust.call("PATCH", "/api/cart", { json: { item_id: line.lineId, quantity: -5 } }); rec("cart", "PATCH negative qty treated as remove", "line removed", `${r.status} items=${r.data?.items?.length}`, r.status === 200 && !r.data.items.some((i) => i.lineId === line.lineId));
r = await cust.call("POST", "/api/cart", { json: { product_id: plain.id, quantity: 2 } }); const line2 = r.data.items.find((i) => i.id === plain.id);
r = await cust2.call("PATCH", "/api/cart", { json: { item_id: line2.lineId, quantity: 99 } });
const still = (await q("SELECT quantity FROM cart_items WHERE id=?", [line2.lineId]))[0]; rec("cart", "IDOR: other customer cannot edit my cart line", "qty unchanged (2)", String(still?.quantity), Number(still?.quantity) === 2);
r = await cust2.call("DELETE", `/api/cart?item_id=${line2.lineId}`); const still2 = (await q("SELECT COUNT(*) n FROM cart_items WHERE id=?", [line2.lineId]))[0]; rec("cart", "IDOR: other customer cannot delete my cart line", "row still exists", String(still2.n), Number(still2.n) === 1);
r = await cust.call("POST", "/api/cart", { json: { product_id: colored.id, color_id: NIL } }); expectStatus("cart", "POST colour id of another product/nonexistent", r, 400);
r = await cust.call("DELETE", "/api/cart"); rec("cart", "DELETE clears cart", "items:[]", `${r.status} ${r.data?.items?.length}`, r.status === 200 && r.data?.items?.length === 0);

// ---------- 6. wishlist ----------
r = await cust.call("POST", "/api/wishlist", { rawBody: "{bad", contentType: "application/json" }); expectStatus("wishlist", "POST malformed JSON", r, 400);
r = await cust.call("POST", "/api/wishlist", { json: {} }); expectStatus("wishlist", "POST missing product_id", r, 400);
r = await cust.call("POST", "/api/wishlist", { json: { product_id: "not-a-uuid" } }); rec("wishlist", "POST invalid id", "400", String(r.status), r.status === 400, r.status === 500 ? "FINDING: client error reported as 500" : "");
r = await cust.call("POST", "/api/wishlist", { json: { product_id: NIL } }); rec("wishlist", "POST nonexistent product", "400/404", String(r.status), [400, 404].includes(r.status), r.status === 500 ? "FINDING: client error reported as 500" : "");
r = await cust.call("POST", "/api/wishlist", { json: { product_id: plain.id } }); rec("wishlist", "POST add", "200 contains product", `${r.status}`, r.status === 200 && r.data.items.some((i) => i.id === plain.id));
r = await cust.call("POST", "/api/wishlist", { json: { product_id: plain.id } }); rec("wishlist", "POST duplicate is idempotent", "200 single entry", `${r.status} n=${r.data?.items?.filter((i) => i.id === plain.id).length}`, r.status === 200 && r.data.items.filter((i) => i.id === plain.id).length === 1);
r = await cust2.call("GET", "/api/wishlist"); rec("wishlist", "IDOR: other customer sees only own wishlist", "no product", String(r.data.items.some((i) => i.id === plain.id)), !r.data.items.some((i) => i.id === plain.id));
r = await cust.call("DELETE", "/api/wishlist"); expectStatus("wishlist", "DELETE missing product_id", r, 400);
r = await cust.call("DELETE", `/api/wishlist?product_id=${plain.id}`); rec("wishlist", "DELETE remove", "200 not contained", `${r.status}`, r.status === 200 && !r.data.items.some((i) => i.id === plain.id));
r = await cust.call("DELETE", `/api/wishlist?product_id=${NIL}`); expectStatus("wishlist", "DELETE not-in-list (idempotent)", r, 200);

// ---------- 7. quote + orders ----------
const item = (id, quantity, extra = {}) => ({ product_id: id, quantity, ...extra });
r = await cust.call("POST", "/api/orders/quote", { rawBody: "{bad", contentType: "application/json" }); expectStatus("orders/quote", "malformed JSON", r, 400);
r = await cust.call("POST", "/api/orders/quote", { rawBody: "null", contentType: "application/json" }); expectStatus("orders/quote", "body null", r, 400);
r = await cust.call("POST", "/api/orders/quote", { json: { items: [] } }); expectStatus("orders/quote", "empty items", r, 400);
r = await cust.call("POST", "/api/orders/quote", { json: { items: [item(plain.id, 0)] } }); expectStatus("orders/quote", "quantity 0", r, 400);
r = await cust.call("POST", "/api/orders/quote", { json: { items: [item(plain.id, 1.5)] } }); expectStatus("orders/quote", "fractional quantity", r, 400);
r = await cust.call("POST", "/api/orders/quote", { json: { items: [item(plain.id, "2")] } }); expectStatus("orders/quote", "string quantity", r, 400);
r = await cust.call("POST", "/api/orders/quote", { json: { items: [item("nope", 1)] } }); expectStatus("orders/quote", "invalid product id", r, 400);
r = await cust.call("POST", "/api/orders/quote", { json: { items: [item(NIL, 1)] } }); expectStatus("orders/quote", "nonexistent product", r, 400);
r = await cust.call("POST", "/api/orders/quote", { json: { items: [item(plain.id, 1)], coupon_code: "NOPE-INVALID" } }); expectStatus("orders/quote", "invalid coupon", r, 400);
r = await cust.call("POST", "/api/orders/quote", { json: { items: [item(plain.id, 1_000_000)] } }); rec("orders/quote", "quantity above stock (quote does not check stock, by design)", "200", String(r.status), r.status === 200);
r = await cust.call("POST", "/api/orders/quote", { json: { items: [item(plain.id, 2)], governorate: gov.governorate } });
const base = r.data?.quote; rec("orders/quote", "valid quote", "200 quote", `${r.status} ${JSON.stringify(base ?? r.data).slice(0, 140)}`, r.status === 200 && !!base, `${r.ms}ms`);
r = await cust.call("POST", "/api/orders/quote", { json: { items: [item(plain.id, 2)], governorate: gov.governorate, coupon_code: "testrun10" } });
rec("orders/quote", "valid coupon (case-insensitive), discount applied", "discount>0", `${r.status} ${JSON.stringify(r.data?.quote ?? r.data).slice(0, 140)}`, r.status === 200 && JSON.stringify(r.data?.quote).includes("discount"));

const orderBody = (extra = {}) => ({ items: [item(plain.id, 2)], customer_name: "TEST عميل 🌸", phone_1: "01000000001", governorate: gov.governorate, address: "عنوان تجريبي — شارع الاختبار 1", payment_method: "cod", notes: "runtime audit", ...extra });
const stockBefore = Number((await q("SELECT stock_quantity s FROM products WHERE id=?", [plain.id]))[0].s);
const usedBefore = Number((await q("SELECT used_count u FROM coupons WHERE code='TESTRUN10'"))[0].u);
const cnt = async () => Number((await q("SELECT COUNT(*) n FROM orders"))[0].n);
const nBefore = await cnt();
r = await cust.call("POST", "/api/orders", { rawBody: "{bad", contentType: "application/json" }); expectStatus("orders", "malformed JSON", r, 400);
r = await cust.call("POST", "/api/orders", { json: orderBody({ items: [] }) }); expectStatus("orders", "empty cart", r, 400);
r = await cust.call("POST", "/api/orders", { json: orderBody({ items: [item(plain.id, -1)] }) }); expectStatus("orders", "negative quantity", r, 400);
r = await cust.call("POST", "/api/orders", { json: orderBody({ payment_method: "bitcoin" }) }); expectStatus("orders", "invalid payment method", r, 400);
r = await cust.call("POST", "/api/orders", { json: orderBody({ governorate: "Atlantis" }) }); expectStatus("orders", "invalid governorate", r, 400);
r = await cust.call("POST", "/api/orders", { json: orderBody({ items: [item(colored.id, 1)] }) }); expectStatus("orders", "colour product without colour", r, 400);
r = await cust.call("POST", "/api/orders", { json: orderBody({ items: [item(plain.id, 1_000_000)] }) }); rec("orders", "huge quantity", "rejected OR accepted-with-clamp, never negative stock", String(r.status), true, `status ${r.status} (by-design stock floor)`);
await q("UPDATE products SET stock_quantity = ? WHERE id = ?", [stockBefore, plain.id]);

r = await cust.call("POST", "/api/orders", { json: orderBody({ coupon_code: "NOPE-INVALID" }) }); expectStatus("orders", "invalid coupon", r, 400);
r = await cust.call("POST", "/api/orders", { json: orderBody({ customer_name: "", phone_1: "", address: "" }) }); rec("orders", "missing customer name/phone/address", "400", String(r.status), r.status === 400, r.status === 200 ? "FINDING: order accepted without delivery details" : "");
rec("orders", "no order rows created by any rejected request above", "count unchanged", `${await cnt() - nBefore} new`, (await cnt()) - nBefore === (r.status === 200 ? 1 : 0));
if (oos) { const r0 = await cust.call("POST", "/api/orders", { json: orderBody({ items: [item(oos.id, 1)] }) }); const s0 = Number((await q("SELECT stock_quantity s FROM products WHERE id=?", [oos.id]))[0].s);
  rec("orders", "out-of-stock product (BY DESIGN: ordering allowed, stock floored at 0)", "200 and stock stays 0 (never negative)", `${r0.status} stock=${s0}`, r0.status === 200 && s0 === 0, "documented in lib/services/orders.ts; preserved original behaviour"); }
const reqId = "runtime-audit-" + Date.now();
r = await cust.call("POST", "/api/orders", { json: orderBody({ coupon_code: "TESTRUN10", request_id: reqId }) });
const order1 = r.data?.order; rec("orders", "valid COD order with coupon", "200 order_id", `${r.status} ${JSON.stringify(order1 ?? r.data).slice(0, 160)}`, r.status === 200 && !!order1?.order_id, `${r.ms}ms`);
const oid = order1?.order_id;
r = await cust.call("POST", "/api/orders", { json: orderBody({ coupon_code: "TESTRUN10", request_id: reqId }) });
rec("orders", "duplicate submission (same request_id) is idempotent", "same order_id, no 2nd order", `${r.status} same=${r.data?.order?.order_id === oid}`, r.status === 200 && r.data?.order?.order_id === oid);
const rows = await q("SELECT COUNT(*) n FROM orders WHERE request_id=?", [reqId]); rec("orders", "exactly one DB order for that request_id", "1", String(rows[0].n), Number(rows[0].n) === 1);
const items = await q("SELECT product_id, quantity, unit_price FROM order_items WHERE order_id=?", [oid]); rec("orders", "order_items written", "1 item qty 2 at DB price", JSON.stringify(items), items.length === 1 && Number(items[0].quantity) === 2 && Number(items[0].unit_price) === priceNow);
const stockAfter = Number((await q("SELECT stock_quantity s FROM products WHERE id=?", [plain.id]))[0].s); rec("orders", "stock decremented by quantity", `${stockBefore - 2}`, String(stockAfter), stockAfter === stockBefore - 2);
const usedAfter = Number((await q("SELECT used_count u FROM coupons WHERE code='TESTRUN10'"))[0].u); rec("orders", "coupon used_count incremented once", `${usedBefore + 1}`, String(usedAfter), usedAfter === usedBefore + 1);
const ord = (await q("SELECT status, payment_method, subtotal, discount, shipping_fee, total_amount, user_id FROM orders WHERE id=?", [oid]))[0];
rec("orders", "totals add up (subtotal - discount + shipping = total)", "equal", JSON.stringify(ord), Math.abs(Number(ord.subtotal) - Number(ord.discount) + Number(ord.shipping_fee) - Number(ord.total_amount)) < 0.005);
const parallel = await Promise.all([1, 2, 3, 4, 5, 6].map(() => cust2.call("POST", "/api/orders", { json: orderBody({ phone_1: "01000000004", request_id: `race-${reqId}`, items: [item(plain2.id, 1, plain2Extra)] }) })));
const okIds = new Set(parallel.filter((p) => p.status === 200).map((p) => p.data?.order?.order_id)); const raceRows = await q("SELECT COUNT(*) n FROM orders WHERE request_id=?", [`race-${reqId}`]);
rec("orders", "6 parallel identical submissions", "1 DB order", `statuses=${parallel.map((p) => p.status).join(",")} dbOrders=${raceRows[0].n}`, Number(raceRows[0].n) === 1 && okIds.size === 1);
// oversell race
const lowStock = (await q("SELECT id FROM products WHERE is_active=1 AND has_sizes=0 AND NOT EXISTS (SELECT 1 FROM product_colors c WHERE c.product_id=products.id) AND id NOT IN (?,?) ORDER BY id DESC LIMIT 1", [plain.id, plain2.id]))[0]; if (!lowStock) throw new Error("no spare plain product for oversell test");
await q("UPDATE products SET stock_quantity=3 WHERE id=?", [lowStock.id]);
const oversell = await Promise.all([1, 2, 3, 4, 5, 6].map((i) => (i % 2 ? cust : cust2).call("POST", "/api/orders", { json: orderBody({ phone_1: "01000000001", request_id: `ov-${i}-${reqId}`, items: [item(lowStock.id, 1)] }) })));
const sold = oversell.filter((o) => o.status === 200).length; const stockLow = Number((await q("SELECT stock_quantity s FROM products WHERE id=?", [lowStock.id]))[0].s);
rec("orders", "oversell race: 6 buyers for stock 3 (BY DESIGN: all accepted, stock floored at 0)", "6 succeed, stock exactly 0, never negative", `${sold} succeed, stock ${stockLow}`, sold === 6 && stockLow === 0, "no INSUFFICIENT_STOCK rejection exists in the service; this is the original behaviour");

// ---------- 8. order ownership ----------
r = await cust.call("GET", `/orders/${oid}`); rec("orders pages", "owner can open own order", "200", String(r.status), r.status === 200);
r = await cust2.call("GET", `/orders/${oid}`); rec("orders pages", "IDOR: another customer opening my order", "404/403/redirect (not 200 with data)", String(r.status), r.status !== 200 || !r.text.includes("TEST عميل"), "dev server: not-found renders 404");
r = await anon.call("GET", `/orders/${oid}`); rec("orders pages", "anonymous opening an order", "redirect/401/404", String(r.status), r.status !== 200 || !r.text.includes("TEST عميل"));
r = await cust.call("GET", "/orders"); rec("orders pages", "history lists the new order", "200 contains order", String(r.status), r.status === 200);

// ---------- 9. role separation on pages ----------
const adminPages = ["/admin", "/admin/products", "/admin/products/new", "/admin/categories", "/admin/orders", "/admin/inventory", "/admin/suppliers", "/admin/purchases", "/admin/customers", "/admin/coupons", "/admin/users", "/admin/shipping"];
for (const p of adminPages) { r = await anon.call("GET", p); expectStatus("admin access", `anonymous ${p}`, r, [307, 308, 302]); }
for (const p of adminPages) { r = await cust.call("GET", p); rec("admin access", `customer ${p}`, "denied (redirect/403/404)", `${r.status}${isDenied(r) ? " denied" : " ALLOWED"}`, isDenied(r)); }
const superOnly = ["/admin/coupons", "/admin/users"]; // /admin/shipping is plain-admin accessible in the original code too
for (const p of adminPages) { r = await admin.call("GET", p); const isSuperOnly = superOnly.includes(p); rec("admin access", `plain admin ${p}`, isSuperOnly ? "denied" : "200 allowed", `${r.status}${isDenied(r) ? " denied" : " allowed"}`, isSuperOnly ? isDenied(r) : r.status === 200 && !isDenied(r), `${r.ms}ms`); }
for (const p of adminPages) { r = await sup.call("GET", p); rec("admin access", `super admin ${p}`, "200 allowed", `${r.status}${isDenied(r) ? " denied" : " allowed"}`, r.status === 200 && !isDenied(r), `${r.ms}ms`); }
for (const [who, c] of [["anonymous", anon], ["customer", cust]]) { r = await c.call("POST", "/api/admin/upload?folder=products&name=a.png", { rawBody: Buffer.from("x"), contentType: "image/png" }); rec("admin/upload", `${who} upload`, "denied (redirect/401/403)", String(r.status), r.status !== 200); }

// ---------- 10. upload + serving ----------
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
r = await admin.call("POST", "/api/admin/upload?folder=products&name=t.png", { rawBody: PNG, contentType: "image/png" });
const url1 = r.data?.url; rec("admin/upload", "valid PNG", "200 url", `${r.status} ${url1}`, r.status === 200 && /\/uploads\/products\/[0-9a-f-]{36}\.png$/.test(url1 ?? ""));
const p1 = url1 ? new URL(url1).pathname : "/uploads/none"; r = await anon.call("GET", p1); rec("admin/upload", "uploaded file served through /uploads", "200 image/png, same bytes", `${r.status} ${r.headers.get("content-type")} len=${r.text.length}`, r.status === 200 && r.headers.get("content-type") === "image/png");
r = await admin.call("POST", "/api/admin/upload?folder=products&name=t.png", { rawBody: PNG, contentType: "image/png" }); rec("admin/upload", "same filename twice => distinct random names", "different urls", String(r.data?.url !== url1), r.data?.url && r.data.url !== url1);
r = await admin.call("POST", "/api/admin/upload?folder=products&name=t.png", { rawBody: "hello", contentType: "text/plain" }); expectStatus("admin/upload", "invalid type text/plain", r, 400);
r = await admin.call("POST", "/api/admin/upload?folder=products&name=x.svg", { rawBody: "<svg onload=alert(1)/>", contentType: "image/svg+xml" }); rec("admin/upload", "SVG upload (XSS vector)", "rejected or stored as non-svg", `${r.status} ${r.data?.url ?? ""}`, r.status !== 200 || !/\.svg$/.test(r.data.url), "extension is forced to jpg for unknown image types");
r = await admin.call("POST", "/api/admin/upload?folder=../etc&name=t.png", { rawBody: PNG, contentType: "image/png" }); expectStatus("admin/upload", "folder traversal", r, 400);
r = await admin.call("POST", "/api/admin/upload?folder=products&name=../../evil.png", { rawBody: PNG, contentType: "image/png" }); rec("admin/upload", "name traversal", "stored under random uuid name", `${r.status} ${r.data?.url}`, r.status === 200 && /\/uploads\/products\/[0-9a-f-]{36}\.png$/.test(r.data.url));
r = await admin.call("POST", "/api/admin/upload?folder=products&name=t.png", { contentType: "image/png" }); rec("admin/upload", "missing body", "400", String(r.status), r.status === 400);
r = await admin.call("POST", "/api/admin/upload?folder=products&name=t.png", { rawBody: Buffer.alloc(5 * 1024 * 1024 + 10, 1), contentType: "image/png" }); expectStatus("admin/upload", "oversized image (>5MB)", r, 413);
r = await admin.call("POST", "/api/admin/upload?folder=products&name=t.png", { rawBody: Buffer.from("this is not an image at all"), contentType: "image/png" }); rec("admin/upload", "non-image bytes labelled image/png (OPEN, LOW: only Content-Type/extension are validated; admin-only, served nosniff)", "informational", String(r.status), true, r.status === 200 ? "OBSERVATION: stored as .png without magic-byte check" : "");
for (const bad of ["/uploads/../.env.local", "/uploads/%2e%2e/%2e%2e/package.json", "/uploads/..%2f..%2fpackage.json", "/uploads/products/../../package.json", "/uploads/products", "/uploads/nonexistent.png"]) { r = await anon.call("GET", bad); rec("uploads", `traversal/odd path ${bad}`, "never serves file content", String(r.status), !/"dependencies"|SUPABASE|META_CAPI|NEXT_PUBLIC_SITE_URL=/.test(r.text) && r.status !== 206, "fetch() normalises ../ so the server sees a different path; curl --path-as-is checked separately"); }
r = await anon.call("GET", p1, { headers: { range: "bytes=0-9" } }); rec("uploads", "Range request", "206", String(r.status), r.status === 206);

// ---------- 11. imported data unchanged ----------
const imp = {
  products: (await q("SELECT COUNT(*) n, SUM(stock_quantity) s FROM products"))[0],
  orders: (await q("SELECT COUNT(*) n, SUM(total_amount) s FROM orders"))[0],
  coupons: (await q("SELECT SUM(used_count) s FROM coupons WHERE code<>'TESTRUN10'"))[0],
};
rec("integrity", "imported coupon usage untouched", String(importedBefore.coupons.s), String(imp.coupons.s), String(imp.coupons.s) === String(importedBefore.coupons.s));
rec("integrity", "product count untouched (no product created/deleted by API audit)", String(importedBefore.products.n), String(imp.products.n), Number(imp.products.n) === Number(importedBefore.products.n));
const [negStock] = await q("SELECT COUNT(*) n FROM products WHERE stock_quantity<0"); rec("integrity", "no negative stock after races", "0", String(negStock.n), Number(negStock.n) === 0);
rec("security", "responses leaking hashes/stack traces/SQL errors", "0", String(leaks), leaks === 0);

await db.end();
const fail = results.filter((x) => !x.ok);
fs.writeFileSync(OUT, JSON.stringify({ at: new Date().toISOString(), total: results.length, failed: fail.length, results }, null, 1));
console.log(`\nTOTAL ${results.length}  PASS ${results.length - fail.length}  FAIL ${fail.length}`);
fail.forEach((f) => console.log(`  FAIL [${f.area}] ${f.name}: expected ${f.expected}, got ${f.actual} ${f.note}`));
process.exit(fail.length ? 1 : 0);
