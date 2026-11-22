import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { __setPoolFactoryForTests, closePool, db } from "../lib/db/pool";
import { withTransaction } from "../lib/db/transaction";
import { BusinessError, DatabaseError } from "../lib/db/errors";

// REAL-MySQL integration tests. They run ONLY when TEST_MYSQL_URL points at a
// throwaway database, e.g.
//   TEST_MYSQL_URL=mysql://root:pw@127.0.0.1:3307/forher_test npm test
// (local Docker MySQL 8 / MariaDB 10.6, never Hostinger production).
//
// Safety: the database name must contain "test", otherwise the whole file is
// refused, so it can't be pointed at a real database by mistake. All tables
// created here are prefixed `_dbtest_` and dropped afterwards.
// When TEST_MYSQL_URL is absent every test is SKIPPED — a skip is not a pass.

const url = process.env.TEST_MYSQL_URL;
const dbName = url ? decodeURIComponent(new URL(url).pathname.replace(/^\//, "")) : "";
const enabled = Boolean(url) && /test/i.test(dbName);
const skip = enabled ? false : url ? `TEST_MYSQL_URL database "${dbName}" does not contain "test" — refusing to run` : "TEST_MYSQL_URL not set (no real MySQL available)";

describe("MySQL integration (real server)", { skip }, () => {
  before(async () => {
    process.env.DATABASE_URL = url;
    __setPoolFactoryForTests(null);
    await db.execute("DROP TABLE IF EXISTS _dbtest_items");
    await db.execute(
      "CREATE TABLE _dbtest_items (id CHAR(36) PRIMARY KEY, name VARCHAR(100) CHARACTER SET utf8mb4 NOT NULL, price DECIMAL(12,2) NOT NULL, stock INT NOT NULL, meta JSON NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE KEY uq_name (name)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4",
    );
  });

  after(async () => {
    if (!enabled) return;
    await db.execute("DROP TABLE IF EXISTS _dbtest_items");
    await closePool();
  });

  test("connects and reports the server version (record this for the compatibility report)", async () => {
    const row = await db.queryOne<{ v: string }>("SELECT VERSION() AS v");
    assert.ok(row?.v);
    console.log(`# server version: ${row.v}`);
  });

  test("Arabic + emoji round-trip with utf8mb4", async () => {
    await db.execute("INSERT INTO _dbtest_items (id, name, price, stock) VALUES (UUID(), ?, 10.50, 1)", ["فستان 🌸 صيفي"]);
    const row = await db.queryOne<{ name: string }>("SELECT name FROM _dbtest_items WHERE name = ?", ["فستان 🌸 صيفي"]);
    assert.equal(row?.name, "فستان 🌸 صيفي");
  });

  test("DECIMAL stays an exact string; dates stay UTC strings", async () => {
    await db.execute("INSERT INTO _dbtest_items (id, name, price, stock) VALUES (UUID(), 'dec', 0.10, 1)");
    const row = await db.queryOne<{ price: unknown; created_at: unknown }>("SELECT price, created_at FROM _dbtest_items WHERE name = 'dec'");
    assert.equal(typeof row?.price, "string");
    assert.equal(row?.price, "0.10");
    assert.equal(typeof row?.created_at, "string");
  });

  test("duplicate key is mapped to a duplicate_entry DatabaseError", async () => {
    await db.execute("INSERT INTO _dbtest_items (id, name, price, stock) VALUES (UUID(), 'dup', 1, 1)");
    await assert.rejects(
      () => db.execute("INSERT INTO _dbtest_items (id, name, price, stock) VALUES (UUID(), 'dup', 1, 1)"),
      (error: unknown) => error instanceof DatabaseError && error.kind === "duplicate_entry",
    );
  });

  test("transaction rolls back all writes when a BusinessError is thrown", async () => {
    await assert.rejects(
      () =>
        withTransaction(async (tx) => {
          await tx.execute("INSERT INTO _dbtest_items (id, name, price, stock) VALUES (UUID(), 'rolled-back', 1, 1)");
          throw new BusinessError("EMPTY_CART");
        }),
      BusinessError,
    );
    assert.equal(await db.queryOne("SELECT 1 FROM _dbtest_items WHERE name = 'rolled-back'"), null);
  });

  test("SELECT ... FOR UPDATE serialises concurrent decrements: no overselling", async () => {
    await db.execute("INSERT INTO _dbtest_items (id, name, price, stock) VALUES ('00000000-0000-4000-8000-000000000001', 'stock-race', 5, 5)");
    const buy = () =>
      withTransaction(async (tx) => {
        const row = await tx.queryOne<{ stock: number }>("SELECT stock FROM _dbtest_items WHERE id = ? FOR UPDATE", ["00000000-0000-4000-8000-000000000001"]);
        if (!row || row.stock < 1) throw new BusinessError("INSUFFICIENT_STOCK");
        await tx.execute("UPDATE _dbtest_items SET stock = stock - 1 WHERE id = ?", ["00000000-0000-4000-8000-000000000001"]);
      });
    const results = await Promise.allSettled(Array.from({ length: 12 }, buy));
    const ok = results.filter((r) => r.status === "fulfilled").length;
    const final = await db.queryOne<{ stock: number }>("SELECT stock FROM _dbtest_items WHERE id = '00000000-0000-4000-8000-000000000001'");
    assert.equal(ok, 5);
    assert.equal(Number(final?.stock), 0);
  });

  test("JSON column round-trip and JSON_CONTAINS", async () => {
    await db.execute("INSERT INTO _dbtest_items (id, name, price, stock, meta) VALUES (UUID(), 'json', 1, 1, ?)", [JSON.stringify(["a.jpg", "b.jpg"])]);
    const hit = await db.queryOne("SELECT 1 FROM _dbtest_items WHERE JSON_CONTAINS(meta, ?)", [JSON.stringify("b.jpg")]);
    assert.ok(hit);
  });

  test("JSON column read-back shape on this server (observed, not assumed)", async () => {
    await db.execute("INSERT INTO _dbtest_items (id, name, price, stock, meta) VALUES (UUID(), 'json-parse', 1, 1, ?)", [JSON.stringify({ a: [1, 2] })]);
    const row = await db.queryOne<{ meta: unknown }>("SELECT meta FROM _dbtest_items WHERE name = 'json-parse'");
    // MariaDB 11.8.9 + mysql2 3.x: the driver auto-parses JSON columns (observed: "object").
    // Repository code should still go through one tolerant helper (parse if string) so a
    // server/driver that returns text can't break it.
    console.log(`# meta column arrives as: ${typeof row?.meta}`);
    const parsed = typeof row?.meta === "string" ? JSON.parse(row.meta) : row?.meta;
    assert.deepEqual(parsed, { a: [1, 2] });
  });

  test("every pooled connection runs in UTC and returns UTC date strings", async () => {
    const row = await db.queryOne<{ tz: string; now_utc: string; utc: string }>("SELECT @@session.time_zone AS tz, NOW() AS now_utc, UTC_TIMESTAMP() AS utc");
    assert.equal(row?.tz, "+00:00");
    assert.equal(row?.now_utc, row?.utc);
  });

  test("recursive CTE + window function work (replacements for generate_series / DISTINCT ON)", async () => {
    const days = await db.query<{ d: string }>(
      "WITH RECURSIVE days(d) AS (SELECT DATE('2026-11-01') UNION ALL SELECT d + INTERVAL 1 DAY FROM days WHERE d < DATE('2026-11-05')) SELECT d FROM days",
    );
    assert.equal(days.length, 5);
    const ranked = await db.query<{ n: string; rn: string }>("SELECT name AS n, ROW_NUMBER() OVER (ORDER BY name) AS rn FROM _dbtest_items ORDER BY name LIMIT 2");
    assert.equal(ranked.length, 2);
  });

  test("named lock (replacement for pg_advisory_xact_lock) works on one connection", async () => {
    const row = await db.queryOne<{ got: string | number }>("SELECT GET_LOCK('forher_test_lock', 1) AS got");
    assert.equal(Number(row?.got), 1);
  });

  test("SKIP LOCKED really skips: two concurrent claimers never get the same row", async () => {
    await db.execute("DELETE FROM _dbtest_items WHERE name LIKE 'outbox-%'");
    for (const n of [1, 2, 3]) {
      await db.execute("INSERT INTO _dbtest_items (id, name, price, stock) VALUES (UUID(), ?, 1, 1)", [`outbox-${n}`]);
    }
    const claimed: string[][] = [[], []];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const claim = (slot: number, hold: boolean) =>
      withTransaction(async (tx) => {
        const rows = await tx.query<{ name: string }>("SELECT name FROM _dbtest_items WHERE name LIKE 'outbox-%' ORDER BY name LIMIT 2 FOR UPDATE SKIP LOCKED");
        claimed[slot] = rows.map((r) => r.name);
        if (hold) await gate; // keep the first claimer's locks while the second one runs
      });
    const first = claim(0, true);
    await new Promise((resolve) => setTimeout(resolve, 300));
    await claim(1, false); // must not block and must not receive the first claimer's rows
    release();
    await first;
    assert.deepEqual(claimed[0], ["outbox-1", "outbox-2"]);
    assert.deepEqual(claimed[1], ["outbox-3"]);
  });

  test("a real deadlock is detected (1213) and withTransaction retries it to success", async () => {
    await db.execute("INSERT INTO _dbtest_items (id, name, price, stock) VALUES ('00000000-0000-4000-8000-0000000000a1', 'dl-a', 1, 1), ('00000000-0000-4000-8000-0000000000a2', 'dl-b', 1, 1)");
    let attempts = 0;
    let arrived = 0;
    const barrier = async () => {
      arrived += 1;
      while (arrived < 2 && attempts <= 2) await new Promise((resolve) => setTimeout(resolve, 20));
    };
    const worker = (first: string, second: string) =>
      withTransaction(async (tx) => {
        attempts += 1;
        await tx.queryOne("SELECT id FROM _dbtest_items WHERE id = ? FOR UPDATE", [first]);
        await barrier(); // both hold their first lock before asking for the second
        await tx.queryOne("SELECT id FROM _dbtest_items WHERE id = ? FOR UPDATE", [second]);
      });
    const a1 = "00000000-0000-4000-8000-0000000000a1";
    const a2 = "00000000-0000-4000-8000-0000000000a2";
    const results = await Promise.allSettled([worker(a1, a2), worker(a2, a1)]);
    assert.ok(results.every((r) => r.status === "fulfilled"), JSON.stringify(results.map((r) => r.status)));
    assert.ok(attempts >= 3, `expected a retry after a deadlock, attempts=${attempts}`);
  });
});
