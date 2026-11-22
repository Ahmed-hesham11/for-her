import mysql from "mysql2/promise";
import { readDbConfig, type DbConfig } from "./config";
import { toAppError } from "./errors";

// ---------------------------------------------------------------------------
// Minimal structural types so the layer can be unit-tested with fakes (no
// MySQL server needed) while the real implementation is mysql2/promise.
// ---------------------------------------------------------------------------

export type QueryRequest = { sql: string; values?: unknown[]; timeout?: number };

export interface DbConnection {
  query(request: QueryRequest): Promise<[unknown, unknown?]>;
  beginTransaction(): Promise<void>;
  commit(): Promise<void>;
  rollback(): Promise<void>;
  release(): void;
  destroy(): void;
}

export interface DbPool {
  query(request: QueryRequest): Promise<[unknown, unknown?]>;
  getConnection(): Promise<DbConnection>;
  end(): Promise<void>;
}

export type ExecResult = { affectedRows: number; insertId: number | string; changedRows: number };

// Anything that can run a statement: the shared pool, or a connection that is
// inside a transaction. Repository functions should accept this type so the
// same code runs standalone or inside withTransaction().
export interface Queryable {
  // Rows of a SELECT. Use `?` placeholders ONLY — never interpolate values.
  // `WHERE id IN (?)` accepts an array.
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  queryOne<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T | null>;
  // INSERT / UPDATE / DELETE.
  execute(sql: string, params?: unknown[]): Promise<ExecResult>;
}

type Runner = { query(request: QueryRequest): Promise<[unknown, unknown?]> };

export function makeQueryable(runner: Runner, queryTimeoutMs: number): Queryable {
  const run = async (sql: string, params: unknown[] | undefined): Promise<unknown> => {
    try {
      const [result] = await runner.query({ sql, values: params, ...(queryTimeoutMs > 0 ? { timeout: queryTimeoutMs } : {}) });
      return result;
    } catch (error) {
      // Mapped to a DatabaseError / BusinessError; SQL text and parameters are
      // deliberately not copied into the message.
      throw toAppError(error);
    }
  };

  return {
    async query<T>(sql: string, params?: unknown[]) {
      const result = await run(sql, params);
      return (Array.isArray(result) ? result : []) as T[];
    },
    async queryOne<T>(sql: string, params?: unknown[]) {
      const result = await run(sql, params);
      return Array.isArray(result) && result.length > 0 ? (result[0] as T) : null;
    },
    async execute(sql: string, params?: unknown[]) {
      const result = (await run(sql, params)) as Partial<ExecResult> | null;
      return {
        affectedRows: Number(result?.affectedRows ?? 0),
        changedRows: Number(result?.changedRows ?? 0),
        insertId: result?.insertId ?? 0,
      };
    },
  };
}

// ---------------------------------------------------------------------------
// Singleton pool. Lives on globalThis (same approach as lib/memo-cache.ts) so
// every route bundle and every dev HMR reload shares ONE pool instead of each
// opening its own set of connections against the host's connection cap.
// ---------------------------------------------------------------------------

type PoolHolder = { pool: DbPool; queryTimeoutMs: number };
type PoolFactory = (config: DbConfig) => DbPool;

const globalStore = globalThis as unknown as { __forHerDbPool?: PoolHolder; __forHerDbPoolFactory?: PoolFactory };

function createMysqlPool(config: DbConfig): DbPool {
  const pool = mysql.createPool({
    host: config.host,
    port: config.port,
    user: config.user,
    password: config.password,
    database: config.database,
    charset: "utf8mb4",
    // Dates are stored/read as UTC. dateStrings returns "YYYY-MM-DD HH:MM:SS"
    // strings (no implicit JS Date/timezone shifts); display conversion to
    // Cairo time stays in lib/format-date.ts.
    timezone: "Z",
    dateStrings: true,
    // DECIMAL stays a string (decimalNumbers: false) so money never silently
    // becomes a float; BIGINT likewise.
    decimalNumbers: false,
    supportBigNumbers: true,
    bigNumberStrings: true,
    // Single statement per call — blocks stacked-query injection.
    multipleStatements: false,
    waitForConnections: true,
    connectionLimit: config.connectionLimit,
    maxIdle: config.connectionLimit,
    idleTimeout: config.idleTimeoutMs,
    queueLimit: config.queueLimit,
    connectTimeout: config.connectTimeoutMs,
    enableKeepAlive: true,
    keepAliveInitialDelay: 10_000,
    ...(config.ssl ? { ssl: { rejectUnauthorized: true } } : {}),
  });

  // NOW()/CURRENT_TIMESTAMP must be UTC regardless of the server's zone.
  pool.pool.on("connection", (connection) => {
    // Deterministic strict mode regardless of Hostinger's (unverified) default sql_mode.
    // READ COMMITTED = PostgreSQL's default isolation level, which the original RPCs were written for. MariaDB 11.6+ defaults to
    // REPEATABLE READ with innodb_snapshot_isolation=ON, which aborts concurrent updates with error 1020 ("Record has changed").
    connection.query("SET time_zone = '+00:00', sql_mode = 'STRICT_ALL_TABLES,NO_ENGINE_SUBSTITUTION,ERROR_FOR_DIVISION_BY_ZERO', transaction_isolation = 'READ-COMMITTED'");
  });

  return pool as unknown as DbPool;
}

export function getPoolHolder(): PoolHolder {
  const existing = globalStore.__forHerDbPool;
  if (existing) return existing;

  const config = readDbConfig(); // throws DbConfigError (no values echoed) when unset
  const pool = (globalStore.__forHerDbPoolFactory ?? createMysqlPool)(config);
  const holder: PoolHolder = { pool, queryTimeoutMs: config.queryTimeoutMs };
  globalStore.__forHerDbPool = holder;
  return holder;
}

export function getPool(): DbPool {
  return getPoolHolder().pool;
}

// Shared, pool-backed Queryable. Resolves the pool lazily so importing this
// module never opens a connection (or throws) until the first query.
export const db: Queryable = {
  // async so a missing-config error becomes a rejected promise, never a sync throw
  query: async (sql, params) => makeQueryable(getPool(), getPoolHolder().queryTimeoutMs).query(sql, params),
  queryOne: async (sql, params) => makeQueryable(getPool(), getPoolHolder().queryTimeoutMs).queryOne(sql, params),
  execute: async (sql, params) => makeQueryable(getPool(), getPoolHolder().queryTimeoutMs).execute(sql, params),
};

// Health probe — explicit only; nothing calls this automatically.
export async function pingDb(): Promise<boolean> {
  try {
    await db.queryOne("SELECT 1 AS ok");
    return true;
  } catch {
    return false;
  }
}

export async function closePool(): Promise<void> {
  const holder = globalStore.__forHerDbPool;
  globalStore.__forHerDbPool = undefined;
  if (holder) await holder.pool.end().catch(() => {});
}

// Test hook: inject a fake pool factory (or null to restore the real one) and
// drop any existing pool so the next call rebuilds it.
export function __setPoolFactoryForTests(factory: PoolFactory | null): void {
  globalStore.__forHerDbPoolFactory = factory ?? undefined;
  globalStore.__forHerDbPool = undefined;
}
