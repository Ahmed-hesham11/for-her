// Error model for the MySQL layer.
//
// BusinessError mirrors how the Postgres RPCs reported rule violations:
// `raise exception ... message = 'EMPTY_CART'` surfaced to the app as
// `error.message === "EMPTY_CART"`. Routes that map `error.message` to a
// user-facing text keep working unchanged when code throws a BusinessError.

export class BusinessError extends Error {
  readonly code: string;

  constructor(code: string) {
    super(code);
    this.name = "BusinessError";
    this.code = code;
  }
}

export type DbErrorKind =
  | "duplicate_entry" // 1062 — replaces Postgres 23505
  | "foreign_key" // 1451 / 1452
  | "deadlock" // 1213 — retryable
  | "lock_timeout" // 1205 — retryable
  | "connection" // refused / lost / timeout / too many connections
  | "data_invalid" // 1048 null, 1406 too long, 1264 out of range, 1292 bad value
  | "query_timeout" // client-side per-query timeout
  | "unknown";

// Never carries SQL text, parameters or credentials — only a safe summary.
export class DatabaseError extends Error {
  readonly kind: DbErrorKind;
  readonly errno: number | null;
  readonly sqlState: string | null;
  readonly retryable: boolean;

  constructor(kind: DbErrorKind, errno: number | null, sqlState: string | null, options?: { cause?: unknown }) {
    super(`DB_${kind.toUpperCase()}${errno ? `_${errno}` : ""}`, options);
    this.name = "DatabaseError";
    this.kind = kind;
    this.errno = errno;
    this.sqlState = sqlState;
    this.retryable = kind === "deadlock" || kind === "lock_timeout";
  }
}

type DriverErrorShape = { errno?: unknown; code?: unknown; sqlState?: unknown; sqlMessage?: unknown; message?: unknown };

const CONNECTION_ERRNOS = new Set([1040 /* too many connections */, 1203 /* max_user_connections */, 1129, 1130, 2002, 2003, 2006, 2013, 2055]);
const CONNECTION_CODES = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "ETIMEDOUT",
  "EPIPE",
  "ENOTFOUND",
  "EAI_AGAIN",
  "PROTOCOL_CONNECTION_LOST",
  "PROTOCOL_SEQUENCE_TIMEOUT",
  "ER_CON_COUNT_ERROR",
  "ER_TOO_MANY_USER_CONNECTIONS",
  "POOL_CLOSED",
]);

function asNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

// Classifies a raw driver error. Pure: no I/O, safe to unit-test.
export function classifyDbError(error: unknown): { kind: DbErrorKind; errno: number | null; sqlState: string | null } {
  if (!error || typeof error !== "object") return { kind: "unknown", errno: null, sqlState: null };
  const e = error as DriverErrorShape;
  const errno = asNumber(e.errno);
  const sqlState = typeof e.sqlState === "string" ? e.sqlState : null;
  const code = typeof e.code === "string" ? e.code : "";

  if (code === "QUERY_TIMEOUT" || (code === "PROTOCOL_SEQUENCE_TIMEOUT" && /query/i.test(String(e.message ?? "")))) {
    return { kind: "query_timeout", errno, sqlState };
  }
  if (errno === 1062 || code === "ER_DUP_ENTRY") return { kind: "duplicate_entry", errno, sqlState };
  if (errno === 1451 || errno === 1452 || code === "ER_ROW_IS_REFERENCED_2" || code === "ER_NO_REFERENCED_ROW_2") {
    return { kind: "foreign_key", errno, sqlState };
  }
  if (errno === 1213 || code === "ER_LOCK_DEADLOCK") return { kind: "deadlock", errno, sqlState };
  if (errno === 1205 || code === "ER_LOCK_WAIT_TIMEOUT") return { kind: "lock_timeout", errno, sqlState };
  if ((errno !== null && CONNECTION_ERRNOS.has(errno)) || CONNECTION_CODES.has(code)) return { kind: "connection", errno, sqlState };
  if (errno === 1048 || errno === 1406 || errno === 1264 || errno === 1292 || errno === 1366) return { kind: "data_invalid", errno, sqlState };
  return { kind: "unknown", errno, sqlState };
}

// A MySQL SIGNAL (errno 1644, SQLSTATE 45000) with a message that is itself an
// UPPER_SNAKE code is a business error raised by a trigger/procedure. Lets
// DB-level rules keep the same identifiers the Postgres functions used.
const BUSINESS_CODE = /^[A-Z][A-Z0-9_]{2,63}$/;

export function businessCodeFromDriverError(error: unknown): string | null {
  if (!error || typeof error !== "object") return null;
  const e = error as DriverErrorShape;
  if (asNumber(e.errno) !== 1644) return null;
  const message = typeof e.sqlMessage === "string" ? e.sqlMessage : typeof e.message === "string" ? e.message : "";
  return BUSINESS_CODE.test(message) ? message : null;
}

// Normalises anything thrown while talking to the database:
//   BusinessError / DatabaseError → returned as-is
//   SIGNAL with a business code   → BusinessError
//   other driver errors           → DatabaseError (no SQL/params in message)
export function toAppError(error: unknown): Error {
  if (error instanceof BusinessError || error instanceof DatabaseError) return error;
  const business = businessCodeFromDriverError(error);
  if (business) return new BusinessError(business);
  const { kind, errno, sqlState } = classifyDbError(error);
  return new DatabaseError(kind, errno, sqlState, { cause: error });
}

export function isDuplicateEntry(error: unknown): boolean {
  if (error instanceof DatabaseError) return error.kind === "duplicate_entry";
  return classifyDbError(error).kind === "duplicate_entry";
}

export function isRetryable(error: unknown): boolean {
  if (error instanceof BusinessError) return false;
  if (error instanceof DatabaseError) return error.retryable;
  const { kind } = classifyDbError(error);
  return kind === "deadlock" || kind === "lock_timeout";
}
