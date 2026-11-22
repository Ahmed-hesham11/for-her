// MySQL data-access layer for FOR HER (isolated — nothing in the app imports
// this yet). Server-only: never import from a "use client" module.
export { readDbConfig, isDbConfigured, DbConfigError, type DbConfig } from "./config";
export { BusinessError, DatabaseError, classifyDbError, toAppError, isDuplicateEntry, isRetryable, businessCodeFromDriverError, type DbErrorKind } from "./errors";
export { db, getPool, pingDb, closePool, makeQueryable, type Queryable, type ExecResult, type DbPool, type DbConnection } from "./pool";
export { withTransaction, type TransactionOptions, type IsolationLevel } from "./transaction";
