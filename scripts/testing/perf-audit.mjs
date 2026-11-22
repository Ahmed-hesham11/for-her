// Local latency / concurrency / DB-connection audit against a LOCAL production-mode server + LOCAL test DB. Loopback only.
// Usage: BASE_URL=http://127.0.0.1:3201 RUNTIME_DB_URL=... [SERVER_PID=1234] node scripts/testing/perf-audit.mjs [out.json]
// Local numbers say nothing about Hostinger performance.
import fs from "node:fs";
import mysql from "mysql2/promise";

const BASE = process.env.BASE_URL ?? "http://127.0.0.1:3201";
const DBURL = process.env.RUNTIME_DB_URL;
const u = new URL(DBURL ?? "mysql://x@example.com/x");
if (!DBURL || !["127.0.0.1", "localhost"].includes(u.hostname) || !/test/i.test(u.pathname) || new URL(BASE).hostname !== "127.0.0.1") { console.error("REFUSED"); process.exit(2); }
const db = await mysql.createConnection({ uri: DBURL });
const q = async (s) => (await db.query(s))[0];
const status = async (name) => Number((await q(`SHOW GLOBAL STATUS LIKE '${name}'`))[0].Value);
const dbname = decodeURIComponent(u.pathname.slice(1));
const conns = async () => Number((await q(`SELECT COUNT(*) n FROM information_schema.processlist WHERE db='${dbname}'`))[0].n);

const login = async (phone) => { const r = await fetch(BASE + "/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ phone_1: phone, password: "Test-Pass-1234" }) }); return /forher_session=([^;]*)/.exec(r.headers.getSetCookie().join(";"))[1]; };
const [prod] = await q("SELECT id, stock_quantity FROM products WHERE is_active=1 AND stock_quantity>=10 AND has_sizes=0 AND NOT EXISTS (SELECT 1 FROM product_colors c WHERE c.product_id=products.id) ORDER BY id LIMIT 1");
const [gov] = await q("SELECT governorate FROM shipping_rates WHERE is_active=1 LIMIT 1");
const cust = await login("01000000001"), adm = await login("01000000003");
const pct = (a, p) => a.slice().sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * p))];
const out = { at: new Date().toISOString(), latency: [], concurrency: {}, db: {}, notes: [] };

async function time(name, method, path, { cookie, json } = {}, n = 8) {
  const ms = []; let statuses = new Set(); let qpr = [];
  for (let i = 0; i < n; i++) {
    const q0 = await status("Questions");
    const t0 = performance.now();
    const r = await fetch(BASE + path, { method, headers: { ...(cookie ? { cookie: "forher_session=" + cookie } : {}), ...(json ? { "content-type": "application/json" } : {}) }, body: json ? JSON.stringify(json) : undefined });
    await r.arrayBuffer(); ms.push(performance.now() - t0); statuses.add(r.status);
    qpr.push(await status("Questions") - q0 - 2); // minus the two SHOW STATUS probes themselves
  }
  const row = { name, method, path: path.slice(0, 60), n, status: [...statuses].join(","), first_ms: Math.round(ms[0]), median_ms: Math.round(pct(ms, 0.5)), p95_ms: Math.round(pct(ms, 0.95)), max_ms: Math.round(Math.max(...ms)), sql_per_request_median: pct(qpr, 0.5) };
  out.latency.push(row); console.log(JSON.stringify(row));
}
await time("home", "GET", "/");
await time("product listing", "GET", "/products");
await time("product listing page 2", "GET", "/products?page=2");
await time("product detail", "GET", `/product/${prod.id}`);
await time("search (Arabic)", "GET", "/products?q=" + encodeURIComponent("فستان"));
await time("categories", "GET", "/categories");
await time("shipping-rates API", "GET", "/api/shipping-rates");
await time("login API (bcrypt)", "POST", "/api/auth/login", { json: { phone_1: "01000000001", password: "Test-Pass-1234" } }, 6);
await time("cart API", "GET", "/api/cart", { cookie: cust });
await time("quote API", "POST", "/api/orders/quote", { cookie: cust, json: { items: [{ product_id: prod.id, quantity: 1 }], governorate: gov.governorate } });
await time("admin dashboard", "GET", "/admin", { cookie: adm }, 6);
await time("admin products", "GET", "/admin/products", { cookie: adm }, 6);
await time("admin orders", "GET", "/admin/orders", { cookie: adm }, 6);
await time("admin inventory", "GET", "/admin/inventory", { cookie: adm }, 6);

// checkout latency (creates real test orders in the disposable DB; stock restored afterwards)
{
  const stock0 = Number((await q(`SELECT stock_quantity s FROM products WHERE id='${prod.id}'`))[0].s); const ms = [];
  for (let i = 0; i < 6; i++) { const t0 = performance.now(); const r = await fetch(BASE + "/api/orders", { method: "POST", headers: { cookie: "forher_session=" + cust, "content-type": "application/json" }, body: JSON.stringify({ items: [{ product_id: prod.id, quantity: 1 }], customer_name: "PERF TEST", phone_1: "01000000001", governorate: gov.governorate, address: "perf test", payment_method: "cod", request_id: `perf-${Date.now()}-${i}` }) }); await r.arrayBuffer(); ms.push(performance.now() - t0); if (r.status !== 200) out.notes.push("checkout status " + r.status); }
  const row = { name: "checkout (create order)", method: "POST", path: "/api/orders", n: 6, median_ms: Math.round(pct(ms, 0.5)), p95_ms: Math.round(pct(ms, 0.95)), max_ms: Math.round(Math.max(...ms)) }; out.latency.push(row); console.log(JSON.stringify(row));
  await db.query("UPDATE products SET stock_quantity=? WHERE id=?", [stock0, prod.id]);
}

// concurrency: 100 mixed requests, 25 in flight
{
  const before = { conn: await conns(), maxUsed: await status("Max_used_connections"), threads: await status("Threads_connected") };
  const paths = ["/", "/products", `/product/${prod.id}`, "/categories", "/api/shipping-rates", "/products?q=" + encodeURIComponent("فستان")];
  const jobs = Array.from({ length: 200 }, (_, i) => paths[i % paths.length]); const ms = []; let ok = 0, bad = 0, peak = 0; let idx = 0;
  const sampler = setInterval(async () => { peak = Math.max(peak, await conns().catch(() => 0)); }, 100);
  const t0 = performance.now();
  await Promise.all(Array.from({ length: 25 }, async () => { for (;;) { const i = idx++; if (i >= jobs.length) return; const s = performance.now(); try { const r = await fetch(BASE + jobs[i]); await r.arrayBuffer(); if (r.status === 200) ok++; else bad++; } catch { bad++; } ms.push(performance.now() - s); } }));
  const total = performance.now() - t0; clearInterval(sampler);
  await new Promise((r) => setTimeout(r, 12000));
  out.concurrency = { requests: jobs.length, in_flight: 25, ok, failed: bad, total_ms: Math.round(total), rps: Math.round(jobs.length / (total / 1000)), median_ms: Math.round(pct(ms, 0.5)), p95_ms: Math.round(pct(ms, 0.95)), max_ms: Math.round(Math.max(...ms)) };
  out.db = { connections_before: before.conn, peak_connections_during_load: peak, connections_12s_after_load: await conns(), configured_pool_size: 8, max_used_connections_server_wide: await status("Max_used_connections"), slow_queries_counter: await status("Slow_queries") };
  console.log("CONCURRENCY", JSON.stringify(out.concurrency)); console.log("DB", JSON.stringify(out.db));
}
// checkout + login burst (write path under concurrency)
{
  const stock0 = Number((await q(`SELECT stock_quantity s FROM products WHERE id='${prod.id}'`))[0].s);
  const t0 = performance.now(); const rs = await Promise.all(Array.from({ length: 20 }, (_, i) => fetch(BASE + "/api/orders", { method: "POST", headers: { cookie: "forher_session=" + cust, "content-type": "application/json" }, body: JSON.stringify({ items: [{ product_id: prod.id, quantity: 1 }], customer_name: "PERF TEST", phone_1: "01000000001", governorate: gov.governorate, address: "perf test", payment_method: "cod", request_id: `burst-${Date.now()}-${i}` }) }).then(async (r) => { await r.arrayBuffer(); return r.status; })));
  const stock1 = Number((await q(`SELECT stock_quantity s FROM products WHERE id='${prod.id}'`))[0].s);
  out.concurrency.checkout_burst = { parallel_orders: 20, ok: rs.filter((s) => s === 200).length, other: rs.filter((s) => s !== 200), total_ms: Math.round(performance.now() - t0), stock_decrement: stock0 - stock1 };
  console.log("CHECKOUT BURST", JSON.stringify(out.concurrency.checkout_burst));
  await db.query("UPDATE products SET stock_quantity=? WHERE id=?", [stock0, prod.id]);
}
if (process.env.SERVER_PID) { try { const { execSync } = await import("node:child_process"); out.server_rss_mb = execSync(`powershell -NoProfile -Command "[math]::Round((Get-Process -Id ${process.env.SERVER_PID}).WorkingSet64/1MB)"`).toString().trim(); console.log("server RSS MB", out.server_rss_mb); } catch { /* ignore */ } }
await db.end();
fs.writeFileSync(process.argv[2] ?? "perf-results.json", JSON.stringify(out, null, 1));
