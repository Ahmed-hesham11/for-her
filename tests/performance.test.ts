import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import mysql from "mysql2/promise";

// Performance + index-usage checks on a LOCAL copy of the migrated production data (2,148 products, 286 orders, ...).
//   PERF_MYSQL_URL=mysql://root:pw@127.0.0.1:3307/forher_dev npm test
// Read-only against the data (one temporary admin session row is inserted and removed). Loopback hosts only.
// Thresholds are deliberately generous (CI-machine noise); the printed numbers are what matters for the report.

const url = process.env.PERF_MYSQL_URL ?? "";
const parsed = url ? new URL(url) : null;
const enabled = Boolean(parsed) && ["127.0.0.1", "localhost", "::1"].includes(parsed!.hostname);
const skip = enabled ? false : "PERF_MYSQL_URL not set (or not loopback)";
const PORT = 3107;
const BASE = `http://127.0.0.1:${PORT}`;

let server: ChildProcess | null = null;
let log = "";
let conn: mysql.Connection;
let adminToken = "";
let adminSessionId = "";
let sampleProduct = "";

const cfg = () => ({ host: parsed!.hostname, port: Number(parsed!.port || 3306), user: decodeURIComponent(parsed!.username), password: decodeURIComponent(parsed!.password), database: decodeURIComponent(parsed!.pathname.slice(1)) });

async function time(pathname: string, cookie?: string): Promise<number> {
  const t0 = performance.now();
  const res = await fetch(`${BASE}${pathname}`, { headers: cookie ? { cookie } : {}, redirect: "manual" });
  await res.arrayBuffer();
  assert.ok(res.status === 200, `${pathname} -> ${res.status}`);
  return performance.now() - t0;
}
const pct = (xs: number[], p: number) => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor((p / 100) * xs.length))];
const fmt = (n: number) => `${n.toFixed(0)}ms`;

describe("performance on migrated production-size data", { skip }, () => {
  before(async () => {
    assert.ok(existsSync(path.resolve(".next/BUILD_ID")), "run `npx next build` first");
    conn = await mysql.createConnection(cfg());
    const [[admin]] = (await conn.query("SELECT id FROM profiles WHERE role = 'super_admin' LIMIT 1")) as unknown as [{ id: string }[]];
    const token = randomBytes(32).toString("base64url");
    adminToken = token;
    adminSessionId = crypto.randomUUID();
    await conn.query("INSERT INTO sessions (id, user_id, token_hash, expires_at) VALUES (?, ?, ?, UTC_TIMESTAMP(3) + INTERVAL 1 DAY)", [adminSessionId, admin.id, createHash("sha256").update(token).digest("hex")]);
    const [[p]] = (await conn.query("SELECT id FROM products WHERE is_active = 1 ORDER BY created_at DESC LIMIT 1")) as unknown as [{ id: string }[]];
    sampleProduct = p.id;
    server = spawn(process.execPath, [path.resolve("node_modules/next/dist/bin/next"), "start", "-p", String(PORT)], {
      env: { ...process.env, DATABASE_URL: url, DB_POOL_SIZE: "8", NODE_ENV: "production", META_CAPI_ACCESS_TOKEN: "", META_CAPI_TEST_EVENT_CODE: "" }, stdio: ["ignore", "pipe", "pipe"],
    });
    server.stdout?.on("data", (d) => { log += d; });
    server.stderr?.on("data", (d) => { log += d; });
    const started = Date.now();
    for (;;) {
      try { if ((await fetch(`${BASE}/api/shipping-rates`)).ok) break; } catch { /* starting */ }
      if (Date.now() - started > 60_000) throw new Error(`server did not start\n${log.slice(-1500)}`);
      await new Promise((r) => setTimeout(r, 400));
    }
  });

  after(async () => {
    server?.kill();
    if (conn) { await conn.query("DELETE FROM sessions WHERE id = ?", [adminSessionId]); await conn.end(); }
  });

  const cookie = () => `forher_session=${adminToken}`;

  test("page latency (warm, sequential x15): median / p95 within budget", async () => {
    const budgets: [string, string, number | null, number][] = [
      ["home", "/", null, 1500], ["products listing", "/products", null, 1500], ["products page 3 sorted by price", "/products?page=3&sort=price_asc", null, 1500],
      ["search (Arabic)", "/products?q=" + encodeURIComponent("فستان"), null, 2500], ["product detail", `/product/${sampleProduct}`, null, 1500],
      ["categories", "/categories", null, 1500], ["shipping API", "/api/shipping-rates", null, 500],
      ["admin dashboard", "/admin", 1, 4000], ["admin orders list", "/admin/orders", 1, 2000], ["admin products list", "/admin/products", 1, 2000],
      ["admin customers", "/admin/customers", 1, 2500], ["admin inventory", "/admin/inventory", 1, 2500],
    ];
    const rows: string[] = [];
    for (const [name, p, needsAdmin, budget] of budgets) {
      await time(p, needsAdmin ? cookie() : undefined); // warm up (fills caches, JIT)
      const xs: number[] = [];
      for (let i = 0; i < 15; i++) xs.push(await time(p, needsAdmin ? cookie() : undefined));
      const med = pct(xs, 50), p95 = pct(xs, 95);
      rows.push(`${name.padEnd(34)} median ${fmt(med).padStart(7)}  p95 ${fmt(p95).padStart(7)}  (budget ${budget}ms)`);
      assert.ok(p95 < budget, `${name}: p95 ${fmt(p95)} exceeds ${budget}ms`);
    }
    console.log("# PERF latency\n# " + rows.join("\n# "));
  });

  test("concurrency: 60 parallel requests across storefront + admin pages all succeed within budget (pool of 8, no exhaustion)", async () => {
    const paths: [string, boolean][] = [["/products", false], [`/product/${sampleProduct}`, false], ["/", false], ["/api/shipping-rates", false], ["/admin/orders", true], ["/admin", true]];
    const t0 = performance.now();
    const results = await Promise.all(Array.from({ length: 60 }, (_, i) => { const [p, a] = paths[i % paths.length]; return time(p, a ? cookie() : undefined).catch((e: Error) => e); }));
    const errors = results.filter((r): r is Error => r instanceof Error);
    const xs = results.filter((r): r is number => typeof r === "number");
    console.log(`# PERF 60 concurrent: ${xs.length} ok, ${errors.length} failed, total ${fmt(performance.now() - t0)}, median ${fmt(pct(xs, 50))}, p95 ${fmt(pct(xs, 95))}`);
    assert.deepEqual(errors.map((e) => e.message), []);
    assert.ok(pct(xs, 95) < 10_000);
  });

  test("the connection pool is respected: server never needs more than DB_POOL_SIZE connections", async () => {
    await Promise.all(Array.from({ length: 40 }, () => time("/products")));
    const [rows] = (await conn.query("SELECT COUNT(*) AS n FROM information_schema.processlist WHERE user = ? AND db = ?", [cfg().user, cfg().database])) as unknown as [{ n: number }[]];
    // this test's own connection + the server's pool (8) + small headroom
    assert.ok(Number(rows[0].n) <= 8 + 4, `open connections: ${rows[0].n}`);
  });

  test("index usage: hot queries never full-scan the big tables (EXPLAIN)", async () => {
    // Real values (not made-up ones), otherwise EXPLAIN reports "impossible WHERE" and proves nothing.
    const [[u]] = (await conn.query("SELECT o.user_id, o.id, o.request_id, c.id AS cart_id, p.category_id, p.id AS product_id FROM orders o JOIN carts c ON c.user_id = o.user_id JOIN order_items i ON i.order_id = o.id JOIN products p ON p.id = i.product_id WHERE o.user_id IS NOT NULL LIMIT 1")) as unknown as [{ user_id: string; id: string; request_id: string | null; cart_id: string; category_id: string; product_id: string }[]];
    const [[tok]] = (await conn.query("SELECT token_hash FROM sessions LIMIT 1")) as unknown as [{ token_hash: string }[]];
    const [[prof]] = (await conn.query("SELECT phone_1 FROM profiles LIMIT 1")) as unknown as [{ phone_1: string }[]];
    const [[cp]] = (await conn.query("SELECT code FROM coupons LIMIT 1")) as unknown as [{ code: string }[]];
    const cases: [string, string, unknown[]][] = [
      ["session lookup by token hash", "SELECT s.id FROM sessions s JOIN profiles p ON p.id = s.user_id WHERE s.token_hash = ?", [tok.token_hash]],
      ["customer orders", "SELECT id FROM orders WHERE user_id = ? ORDER BY created_at DESC", [u.user_id]],
      ["order items of an order", "SELECT * FROM order_items WHERE order_id = ?", [u.id]],
      ["cart lines of a cart", "SELECT * FROM cart_items WHERE cart_id = ?", [u.cart_id]],
      ["wishlist of a user", "SELECT product_id FROM wishlists WHERE user_id = ? ORDER BY created_at DESC", [u.user_id]],
      ["products of a category", "SELECT id FROM products WHERE category_id = ? AND is_active = 1", [u.category_id]],
      ["colors of a product", "SELECT * FROM product_colors WHERE product_id = ? ORDER BY sort_order", [u.product_id]],
      ["supplier products of a product", "SELECT * FROM supplier_products WHERE product_id = ?", [u.product_id]],
      ["admin audit by actor", "SELECT * FROM admin_audit_log WHERE actor_id = ? ORDER BY created_at DESC LIMIT 30", [u.user_id]],
      ["orders by status", "SELECT id FROM orders WHERE status = 'pending'", []],
      ["idempotency lookup", "SELECT id FROM orders WHERE user_id = ? AND request_id = ?", [u.user_id, u.request_id ?? "none"]],
      ["outbox due scan", "SELECT id FROM meta_event_outbox WHERE status = 'pending' AND next_attempt_at <= NOW(3) ORDER BY next_attempt_at LIMIT 5", []],
      ["coupon by code", "SELECT * FROM coupons WHERE code = ?", [cp.code]],
      ["profile by phone", "SELECT id FROM profiles WHERE phone_1 = ?", [prof.phone_1]],
    ];
    const lines: string[] = [];
    for (const [name, sql, params] of cases) {
      const [plan] = (await conn.query(`EXPLAIN ${sql}`, params)) as unknown as [{ table: string; type: string; key: string | null; rows: number }[]];
      lines.push(`${name.padEnd(34)} ${plan.map((r) => `${r.table}:${r.type}:${r.key ?? "-"}:${r.rows}`).join(" | ")}`);
      assert.ok(plan.every((r) => r.table !== null), `${name}: EXPLAIN gave no table (impossible WHERE) — test data is wrong`);
      for (const r of plan) {
        const smallTable = Number(r.rows) <= 100; // full scans of tiny tables are fine
        assert.ok(r.type !== "ALL" || smallTable, `${name}: full scan of ${r.table} (${r.rows} rows)`);
      }
    }
    console.log("# EXPLAIN\n# " + lines.join("\n# "));
  });

  test("no query is slow: the whole storefront catalog load stays fast (2,037 active products with colours)", async () => {
    const t0 = performance.now();
    const [rows] = (await conn.query("SELECT p.id, p.name, p.selling_price FROM products p WHERE p.is_active = 1 ORDER BY p.created_at DESC")) as unknown as [unknown[]];
    const [colors] = (await conn.query("SELECT id, product_id, name, image_url FROM product_colors")) as unknown as [unknown[]];
    const ms = performance.now() - t0;
    console.log(`# PERF catalog+colors raw SQL: ${rows.length} products, ${colors.length} colors in ${fmt(ms)}`);
    assert.ok(ms < 1500);
  });
});
