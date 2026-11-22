import { afterEach, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { readDbConfig, isDbConfigured, DbConfigError } from "../lib/db/config";
import { BusinessError, DatabaseError, classifyDbError, toAppError, isDuplicateEntry, isRetryable } from "../lib/db/errors";
import { __setPoolFactoryForTests, closePool, db, getPool, makeQueryable, type DbConnection, type DbPool, type QueryRequest } from "../lib/db/pool";
import { withTransaction } from "../lib/db/transaction";

// Pure unit tests with in-memory fakes. NO MySQL server is involved here, so
// nothing in this file proves behaviour against real MySQL/MariaDB — see
// tests/db-integration.test.ts (skipped unless TEST_MYSQL_URL is provided).

const driverError = (props: Record<string, unknown>) => Object.assign(new Error(String(props.sqlMessage ?? props.code ?? "driver")), props);

// ---------------------------------------------------------------- fakes
type Behaviour = {
  // called for every query on a connection or pool; may throw
  onQuery?: (request: QueryRequest, connectionId: number) => unknown;
  beginError?: unknown;
  commitError?: unknown;
  rollbackError?: unknown;
  getConnectionError?: unknown;
};

function makeFakePool(behaviour: Behaviour = {}) {
  const events: string[] = [];
  const queries: Array<{ sql: string; values?: unknown[]; timeout?: number; connectionId: number | "pool" }> = [];
  let nextConnectionId = 1;
  let ended = false;

  const pool: DbPool = {
    async query(request) {
      queries.push({ ...request, connectionId: "pool" });
      return [behaviour.onQuery ? behaviour.onQuery(request, 0) : []];
    },
    async getConnection() {
      if (behaviour.getConnectionError) throw behaviour.getConnectionError;
      const id = nextConnectionId++;
      events.push(`get#${id}`);
      const connection: DbConnection = {
        async query(request) {
          queries.push({ ...request, connectionId: id });
          events.push(`query#${id}`);
          return [behaviour.onQuery ? behaviour.onQuery(request, id) : []];
        },
        async beginTransaction() {
          if (behaviour.beginError) throw behaviour.beginError;
          events.push(`begin#${id}`);
        },
        async commit() {
          if (behaviour.commitError) throw behaviour.commitError;
          events.push(`commit#${id}`);
        },
        async rollback() {
          if (behaviour.rollbackError) throw behaviour.rollbackError;
          events.push(`rollback#${id}`);
        },
        release() {
          events.push(`release#${id}`);
        },
        destroy() {
          events.push(`destroy#${id}`);
        },
      };
      return connection;
    },
    async end() {
      ended = true;
    },
  };
  return { pool, events, queries, wasEnded: () => ended };
}

const ENV_KEYS = ["DATABASE_URL", "DB_HOST", "DB_PORT", "DB_USER", "DB_PASSWORD", "DB_NAME", "DB_POOL_SIZE", "DB_CONNECT_TIMEOUT_MS", "DB_QUERY_TIMEOUT_MS", "DB_QUEUE_LIMIT", "DB_IDLE_TIMEOUT_MS", "DB_SSL"];
let savedEnv: Record<string, string | undefined>;

beforeEach(() => {
  savedEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
  for (const key of ENV_KEYS) delete process.env[key];
  process.env.DATABASE_URL = "mysql://app_user:p%40ss@127.0.0.1:3306/forher_unit_test";
});

afterEach(async () => {
  await closePool();
  __setPoolFactoryForTests(null);
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
});

// ---------------------------------------------------------------- config
describe("readDbConfig", () => {
  test("parses DATABASE_URL, decoding the password, with conservative defaults", () => {
    const config = readDbConfig({ DATABASE_URL: "mysql://app_user:p%40ss@db.example.test:3307/shop" });
    assert.equal(config.host, "db.example.test");
    assert.equal(config.port, 3307);
    assert.equal(config.user, "app_user");
    assert.equal(config.password, "p@ss");
    assert.equal(config.database, "shop");
    assert.equal(config.connectionLimit, 4);
    assert.equal(config.connectTimeoutMs, 10_000);
    assert.equal(config.queryTimeoutMs, 30_000);
    assert.equal(config.ssl, false);
  });

  test("falls back to separate DB_* variables, default port 3306", () => {
    const config = readDbConfig({ DB_HOST: "localhost", DB_USER: "u", DB_PASSWORD: "x", DB_NAME: "n" });
    assert.deepEqual([config.host, config.port, config.user, config.database], ["localhost", 3306, "u", "n"]);
  });

  test("pool size and timeouts come from the environment, not assumptions", () => {
    const config = readDbConfig({ DATABASE_URL: "mysql://u:p@h/d", DB_POOL_SIZE: "2", DB_CONNECT_TIMEOUT_MS: "3000", DB_QUERY_TIMEOUT_MS: "0", DB_SSL: "true" });
    assert.deepEqual([config.connectionLimit, config.connectTimeoutMs, config.queryTimeoutMs, config.ssl], [2, 3000, 0, true]);
  });

  test("rejects missing configuration without echoing any value", () => {
    assert.equal(isDbConfigured({}), false);
    assert.throws(() => readDbConfig({}), DbConfigError);
  });

  test("rejects invalid numbers and non-mysql URLs; error never contains the password", () => {
    assert.throws(() => readDbConfig({ DATABASE_URL: "mysql://u:p@h/d", DB_POOL_SIZE: "0" }), /DB_POOL_SIZE/);
    assert.throws(() => readDbConfig({ DATABASE_URL: "mysql://u:p@h/d", DB_POOL_SIZE: "abc" }), /DB_POOL_SIZE/);
    try {
      readDbConfig({ DATABASE_URL: "postgres://u:SuperSecret@h/d" });
      assert.fail("should have thrown");
    } catch (error) {
      assert.ok(error instanceof DbConfigError);
      assert.ok(!(error as Error).message.includes("SuperSecret"));
    }
  });
});

// ---------------------------------------------------------------- errors
describe("error mapping", () => {
  test("1062 → duplicate_entry (replaces Postgres 23505)", () => {
    assert.equal(classifyDbError(driverError({ errno: 1062, code: "ER_DUP_ENTRY" })).kind, "duplicate_entry");
    assert.equal(isDuplicateEntry(driverError({ errno: 1062 })), true);
    assert.equal(isDuplicateEntry(driverError({ errno: 1213 })), false);
  });

  test("foreign key, deadlock, lock timeout, data errors", () => {
    assert.equal(classifyDbError({ errno: 1451 }).kind, "foreign_key");
    assert.equal(classifyDbError({ errno: 1452 }).kind, "foreign_key");
    assert.equal(classifyDbError({ errno: 1213 }).kind, "deadlock");
    assert.equal(classifyDbError({ errno: 1205 }).kind, "lock_timeout");
    assert.equal(classifyDbError({ errno: 1048 }).kind, "data_invalid");
    assert.equal(classifyDbError({ errno: 1406 }).kind, "data_invalid");
  });

  test("connection problems incl. too many connections", () => {
    for (const props of [{ code: "ECONNREFUSED" }, { code: "PROTOCOL_CONNECTION_LOST" }, { code: "ETIMEDOUT" }, { errno: 1040 }, { errno: 1203 }, { code: "ER_TOO_MANY_USER_CONNECTIONS" }]) {
      assert.equal(classifyDbError(props).kind, "connection", JSON.stringify(props));
    }
  });

  test("unknown / non-object errors are classified safely", () => {
    assert.equal(classifyDbError(null).kind, "unknown");
    assert.equal(classifyDbError("boom").kind, "unknown");
    assert.equal(classifyDbError(new Error("x")).kind, "unknown");
  });

  test("only deadlock and lock timeout are retryable; BusinessError never is", () => {
    assert.equal(isRetryable(driverError({ errno: 1213 })), true);
    assert.equal(isRetryable(driverError({ errno: 1205 })), true);
    assert.equal(isRetryable(driverError({ errno: 1062 })), false);
    assert.equal(isRetryable(new BusinessError("EMPTY_CART")), false);
  });

  test("BusinessError keeps the Postgres-era contract: message === code", () => {
    const error = new BusinessError("INVALID_COUPON");
    assert.equal(error.message, "INVALID_COUPON");
    assert.equal(error.code, "INVALID_COUPON");
    assert.ok(error instanceof Error);
  });

  test("MySQL SIGNAL (1644) carrying an UPPER_SNAKE message becomes a BusinessError", () => {
    const mapped = toAppError(driverError({ errno: 1644, sqlState: "45000", sqlMessage: "COUPON_USAGE_LIMIT_REACHED" }));
    assert.ok(mapped instanceof BusinessError);
    assert.equal(mapped.message, "COUPON_USAGE_LIMIT_REACHED");
    // a free-text SIGNAL is NOT trusted as a business code
    assert.ok(toAppError(driverError({ errno: 1644, sqlMessage: "some free text" })) instanceof DatabaseError);
  });

  test("DatabaseError message never leaks SQL, values or driver text", () => {
    const raw = driverError({ errno: 1062, sqlMessage: "Duplicate entry 'secret@example.com' for key 'email'", sql: "INSERT INTO profiles ... 'secret@example.com'" });
    const mapped = toAppError(raw) as DatabaseError;
    assert.ok(mapped instanceof DatabaseError);
    assert.equal(mapped.message, "DB_DUPLICATE_ENTRY_1062");
    assert.ok(!mapped.message.includes("secret@example.com"));
    assert.equal(mapped.cause, raw); // kept for server-side logging only
  });

  test("already-mapped errors pass through untouched", () => {
    const business = new BusinessError("EMPTY_CART");
    assert.equal(toAppError(business), business);
  });
});

// ---------------------------------------------------------------- pool
describe("singleton pool", () => {
  test("is created lazily, once, and shared", () => {
    let created = 0;
    const fake = makeFakePool();
    __setPoolFactoryForTests(() => {
      created += 1;
      return fake.pool;
    });
    assert.equal(created, 0, "importing/configuring must not open a pool");
    const a = getPool();
    const b = getPool();
    assert.equal(a, b);
    assert.equal(created, 1);
  });

  test("closePool() ends the pool and the next call rebuilds it", async () => {
    let created = 0;
    const fake = makeFakePool();
    __setPoolFactoryForTests(() => (created++, fake.pool));
    getPool();
    await closePool();
    assert.equal(fake.wasEnded(), true);
    getPool();
    assert.equal(created, 2);
  });

  test("the pool is built from env config (pool size reaches the factory)", () => {
    process.env.DB_POOL_SIZE = "3";
    let seen = 0;
    const fake = makeFakePool();
    __setPoolFactoryForTests((config) => ((seen = config.connectionLimit), fake.pool));
    getPool();
    assert.equal(seen, 3);
  });

  test("missing configuration fails at first use with DbConfigError, not at import", async () => {
    delete process.env.DATABASE_URL;
    __setPoolFactoryForTests(() => makeFakePool().pool);
    await assert.rejects(() => db.query("SELECT 1"), DbConfigError);
  });

  test("db.query uses placeholders + the configured per-query timeout, returns rows", async () => {
    process.env.DB_QUERY_TIMEOUT_MS = "1234";
    const fake = makeFakePool({ onQuery: () => [{ id: 1 }, { id: 2 }] });
    __setPoolFactoryForTests(() => fake.pool);
    const rows = await db.query<{ id: number }>("SELECT id FROM t WHERE x = ?", ["a'b; DROP TABLE t"]);
    assert.deepEqual(rows, [{ id: 1 }, { id: 2 }]);
    assert.deepEqual(fake.queries[0].values, ["a'b; DROP TABLE t"]); // passed as a value, not spliced into SQL
    assert.equal(fake.queries[0].sql, "SELECT id FROM t WHERE x = ?");
    assert.equal(fake.queries[0].timeout, 1234);
  });

  test("queryOne returns null for no rows; execute normalises the result header", async () => {
    const fake = makeFakePool({
      onQuery: (request) => (request.sql.startsWith("SELECT") ? [] : { affectedRows: 3, changedRows: 2, insertId: "42" }),
    });
    __setPoolFactoryForTests(() => fake.pool);
    assert.equal(await db.queryOne("SELECT 1 WHERE 0"), null);
    assert.deepEqual(await db.execute("UPDATE t SET a = ?", [1]), { affectedRows: 3, changedRows: 2, insertId: "42" });
  });

  test("driver errors are mapped (SQL/params never appear in the thrown message)", async () => {
    const fake = makeFakePool({ onQuery: () => { throw driverError({ errno: 1062, sql: "INSERT ... 'x'" }); } });
    __setPoolFactoryForTests(() => fake.pool);
    await assert.rejects(
      () => db.execute("INSERT INTO t (a) VALUES (?)", ["x"]),
      (error: unknown) => error instanceof DatabaseError && error.kind === "duplicate_entry" && !error.message.includes("INSERT"),
    );
  });

  test("no timeout option is sent when DB_QUERY_TIMEOUT_MS=0", async () => {
    const fake = makeFakePool();
    const q = makeQueryable(fake.pool, 0);
    await q.query("SELECT 1");
    assert.equal("timeout" in fake.queries[0], false);
  });
});

// ---------------------------------------------------------------- transactions
describe("withTransaction", () => {
  test("commits and releases the connection on success; returns fn's result", async () => {
    const fake = makeFakePool();
    __setPoolFactoryForTests(() => fake.pool);
    const result = await withTransaction(async (tx) => {
      await tx.execute("UPDATE t SET a = 1");
      return "done";
    });
    assert.equal(result, "done");
    assert.deepEqual(fake.events, ["get#1", "begin#1", "query#1", "commit#1", "release#1"]);
  });

  test("all statements run on the SAME dedicated connection, never on the shared pool", async () => {
    const fake = makeFakePool();
    __setPoolFactoryForTests(() => fake.pool);
    await withTransaction(async (tx) => {
      await tx.query("SELECT 1");
      await tx.execute("UPDATE t SET a = 1");
    });
    assert.deepEqual([...new Set(fake.queries.map((q) => q.connectionId))], [1]);
  });

  test("rolls back, releases and rethrows the SAME BusinessError instance (no commit)", async () => {
    const fake = makeFakePool();
    __setPoolFactoryForTests(() => fake.pool);
    const business = new BusinessError("EMPTY_CART");
    await assert.rejects(
      () => withTransaction(async () => { throw business; }),
      (error: unknown) => error === business,
    );
    assert.deepEqual(fake.events, ["get#1", "begin#1", "rollback#1", "release#1"]);
  });

  test("rolls back on driver errors and maps them", async () => {
    const fake = makeFakePool({ onQuery: () => { throw driverError({ errno: 1452 }); } });
    __setPoolFactoryForTests(() => fake.pool);
    await assert.rejects(
      () => withTransaction((tx) => tx.execute("INSERT INTO c VALUES (?)", [1])),
      (error: unknown) => error instanceof DatabaseError && error.kind === "foreign_key",
    );
    assert.ok(fake.events.includes("rollback#1"));
    assert.ok(!fake.events.includes("commit#1"));
    assert.ok(fake.events.includes("release#1"));
  });

  test("if ROLLBACK itself fails the connection is destroyed, not returned to the pool", async () => {
    const fake = makeFakePool({ rollbackError: driverError({ code: "PROTOCOL_CONNECTION_LOST" }) });
    __setPoolFactoryForTests(() => fake.pool);
    await assert.rejects(() => withTransaction(async () => { throw new BusinessError("X_FAILED"); }), BusinessError);
    assert.ok(fake.events.includes("destroy#1"));
    assert.ok(!fake.events.includes("release#1"));
  });

  test("COMMIT failure → rollback attempted, connection destroyed, error mapped", async () => {
    const fake = makeFakePool({ commitError: driverError({ code: "PROTOCOL_CONNECTION_LOST" }) });
    __setPoolFactoryForTests(() => fake.pool);
    await assert.rejects(() => withTransaction(async () => 1), (error: unknown) => error instanceof DatabaseError && error.kind === "connection");
    assert.ok(fake.events.includes("rollback#1"));
    assert.ok(fake.events.includes("destroy#1"));
    assert.ok(!fake.events.includes("release#1"));
  });

  test("BEGIN failure destroys the connection", async () => {
    const fake = makeFakePool({ beginError: driverError({ code: "PROTOCOL_CONNECTION_LOST" }) });
    __setPoolFactoryForTests(() => fake.pool);
    await assert.rejects(() => withTransaction(async () => 1), DatabaseError);
    assert.deepEqual(fake.events, ["get#1", "destroy#1"]);
  });

  test("failing to obtain a connection surfaces a connection DatabaseError", async () => {
    const fake = makeFakePool({ getConnectionError: driverError({ errno: 1040 }) });
    __setPoolFactoryForTests(() => fake.pool);
    await assert.rejects(() => withTransaction(async () => 1), (error: unknown) => error instanceof DatabaseError && error.kind === "connection");
  });

  test("deadlock is retried on a fresh transaction and then succeeds", async () => {
    let attempts = 0;
    const fake = makeFakePool();
    __setPoolFactoryForTests(() => fake.pool);
    const result = await withTransaction(async () => {
      attempts += 1;
      if (attempts === 1) throw driverError({ errno: 1213 });
      return "ok";
    });
    assert.equal(result, "ok");
    assert.equal(attempts, 2);
    assert.deepEqual(fake.events.filter((e) => e.startsWith("rollback") || e.startsWith("commit")), ["rollback#1", "commit#2"]);
    assert.deepEqual(fake.events.filter((e) => e.startsWith("release")), ["release#1", "release#2"]);
  });

  test("retries are bounded: persistent deadlock throws after retries+1 attempts", async () => {
    let attempts = 0;
    const fake = makeFakePool();
    __setPoolFactoryForTests(() => fake.pool);
    await assert.rejects(
      () => withTransaction(async () => { attempts += 1; throw driverError({ errno: 1213 }); }, { retries: 2 }),
      (error: unknown) => error instanceof DatabaseError && error.kind === "deadlock",
    );
    assert.equal(attempts, 3);
  });

  test("BusinessError and duplicate-entry are never retried", async () => {
    let attempts = 0;
    const fake = makeFakePool();
    __setPoolFactoryForTests(() => fake.pool);
    await assert.rejects(() => withTransaction(async () => { attempts += 1; throw new BusinessError("INVALID_COUPON"); }), BusinessError);
    await assert.rejects(() => withTransaction(async () => { attempts += 1; throw driverError({ errno: 1062 }); }), DatabaseError);
    assert.equal(attempts, 2);
  });

  test("isolation level is set (before BEGIN) only when requested", async () => {
    const fake = makeFakePool();
    __setPoolFactoryForTests(() => fake.pool);
    await withTransaction(async () => 1, { isolationLevel: "READ COMMITTED" });
    assert.deepEqual(fake.events.slice(0, 3), ["get#1", "query#1", "begin#1"]);
    assert.equal(fake.queries[0].sql, "SET TRANSACTION ISOLATION LEVEL READ COMMITTED");

    const plain = makeFakePool();
    __setPoolFactoryForTests(() => plain.pool);
    await withTransaction(async () => 1);
    assert.deepEqual(plain.events, ["get#1", "begin#1", "commit#1", "release#1"]);
  });

  test("pool exhaustion does not leak: every acquired connection is released/destroyed exactly once", async () => {
    const fake = makeFakePool();
    __setPoolFactoryForTests(() => fake.pool);
    await Promise.allSettled([
      withTransaction(async () => 1),
      withTransaction(async () => { throw new BusinessError("A"); }),
      withTransaction(async () => { throw driverError({ errno: 1062 }); }),
    ]);
    const acquired = fake.events.filter((e) => e.startsWith("get#")).length;
    const returned = fake.events.filter((e) => e.startsWith("release#") || e.startsWith("destroy#")).length;
    assert.equal(acquired, returned);
  });
});
