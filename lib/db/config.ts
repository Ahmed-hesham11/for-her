// Database configuration read from environment variables. Server-only:
// never import lib/db from a "use client" module and never prefix these
// variables with NEXT_PUBLIC_.
//
// Nothing here assumes a Hostinger MySQL version or connection limit; every
// limit is an explicit, overridable setting with a deliberately small default.
//
//   DATABASE_URL             mysql://user:pass@host:3306/dbname  (preferred)
//   -- or --
//   DB_HOST, DB_PORT (3306), DB_USER, DB_PASSWORD, DB_NAME
//
//   DB_POOL_SIZE             max pooled connections        (default 4)
//   DB_CONNECT_TIMEOUT_MS    TCP/handshake timeout         (default 10000)
//   DB_QUERY_TIMEOUT_MS      per-query client timeout      (default 30000, 0 = none)
//   DB_QUEUE_LIMIT           max callers waiting for a connection (default 100, 0 = unlimited)
//   DB_IDLE_TIMEOUT_MS       close idle connections after  (default 60000)
//   DB_SSL                   "true" to enable TLS          (default off)

export type DbConfig = {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
  connectionLimit: number;
  connectTimeoutMs: number;
  queryTimeoutMs: number;
  queueLimit: number;
  idleTimeoutMs: number;
  ssl: boolean;
};

export class DbConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DbConfigError";
  }
}

type Env = Record<string, string | undefined>;

function intSetting(env: Env, name: string, fallback: number, min: number, max: number): number {
  const raw = env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new DbConfigError(`${name} must be an integer between ${min} and ${max}.`);
  }
  return value;
}

export function isDbConfigured(env: Env = process.env): boolean {
  return Boolean(env.DATABASE_URL?.trim() || (env.DB_HOST?.trim() && env.DB_USER?.trim() && env.DB_NAME?.trim()));
}

// Error messages name the variable only — never echo a value (it may be a password).
export function readDbConfig(env: Env = process.env): DbConfig {
  let host: string;
  let port: number;
  let user: string;
  let password: string;
  let database: string;

  const url = env.DATABASE_URL?.trim();
  if (url) {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      throw new DbConfigError("DATABASE_URL is not a valid URL.");
    }
    if (parsed.protocol !== "mysql:" && parsed.protocol !== "mariadb:") {
      throw new DbConfigError("DATABASE_URL must start with mysql://.");
    }
    host = parsed.hostname;
    port = parsed.port ? Number(parsed.port) : 3306;
    user = decodeURIComponent(parsed.username);
    password = decodeURIComponent(parsed.password);
    database = decodeURIComponent(parsed.pathname.replace(/^\//, ""));
  } else {
    host = env.DB_HOST?.trim() ?? "";
    port = intSetting(env, "DB_PORT", 3306, 1, 65535);
    user = env.DB_USER?.trim() ?? "";
    password = env.DB_PASSWORD ?? "";
    database = env.DB_NAME?.trim() ?? "";
  }

  if (!host || !user || !database) {
    throw new DbConfigError("Database is not configured: set DATABASE_URL or DB_HOST, DB_USER and DB_NAME.");
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new DbConfigError("Database port is invalid.");

  return {
    host,
    port,
    user,
    password,
    database,
    connectionLimit: intSetting(env, "DB_POOL_SIZE", 4, 1, 100),
    connectTimeoutMs: intSetting(env, "DB_CONNECT_TIMEOUT_MS", 10_000, 1, 120_000),
    queryTimeoutMs: intSetting(env, "DB_QUERY_TIMEOUT_MS", 30_000, 0, 600_000),
    queueLimit: intSetting(env, "DB_QUEUE_LIMIT", 100, 0, 100_000),
    idleTimeoutMs: intSetting(env, "DB_IDLE_TIMEOUT_MS", 60_000, 1_000, 3_600_000),
    ssl: env.DB_SSL?.trim().toLowerCase() === "true",
  };
}
