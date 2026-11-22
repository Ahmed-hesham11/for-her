import { getPoolHolder, makeQueryable, type Queryable } from "./pool";
import { BusinessError, toAppError, isRetryable } from "./errors";

export type IsolationLevel = "READ COMMITTED" | "REPEATABLE READ" | "SERIALIZABLE";

export type TransactionOptions = {
  // Applies to this transaction only (SET TRANSACTION before BEGIN).
  // Default: the server's default (REPEATABLE READ on InnoDB).
  isolationLevel?: IsolationLevel;
  // Extra attempts after a deadlock / lock-wait timeout. Default 2.
  // BusinessError and every non-lock error are never retried.
  retries?: number;
};

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

// Runs `fn` inside a transaction on ONE dedicated connection.
//   - COMMIT when fn resolves.
//   - ROLLBACK when fn throws (BusinessError, driver error, anything).
//   - The connection is ALWAYS returned to the pool; if ROLLBACK itself fails
//     the connection is destroyed instead, so a half-open transaction can't be
//     handed to the next caller.
//   - Deadlocks / lock-wait timeouts are retried with jittered backoff. Because
//     the whole of `fn` re-runs, it must contain only DB work and be safe to
//     repeat — no emails, no cache writes, no external calls inside it.
//
// All statements that must be atomic have to go through the `tx` argument, not
// the shared `db` (which would use a different connection and escape the
// transaction).
export async function withTransaction<T>(fn: (tx: Queryable) => Promise<T>, options: TransactionOptions = {}): Promise<T> {
  const maxRetries = options.retries ?? 2;
  let attempt = 0;

  for (;;) {
    try {
      return await runOnce(fn, options);
    } catch (error) {
      if (attempt < maxRetries && isRetryable(error)) {
        attempt += 1;
        await sleep(20 * attempt + Math.floor(Math.random() * 30));
        continue;
      }
      throw error;
    }
  }
}

async function runOnce<T>(fn: (tx: Queryable) => Promise<T>, options: TransactionOptions): Promise<T> {
  const { pool, queryTimeoutMs } = getPoolHolder();

  let connection;
  try {
    connection = await pool.getConnection();
  } catch (error) {
    throw toAppError(error);
  }

  let broken = false;
  let begun = false;
  try {
    if (options.isolationLevel) {
      // Value comes from a closed union type, never from user input.
      await connection.query({ sql: `SET TRANSACTION ISOLATION LEVEL ${options.isolationLevel}` });
    }
    await connection.beginTransaction();
    begun = true;

    let result: T;
    try {
      result = await fn(makeQueryable(connection, queryTimeoutMs));
    } catch (error) {
      try {
        await connection.rollback();
      } catch {
        broken = true; // connection state unknown → must not be reused
      }
      throw error instanceof BusinessError ? error : toAppError(error);
    }

    try {
      await connection.commit();
    } catch (error) {
      try {
        await connection.rollback();
      } catch {
        // ignore — connection is discarded below
      }
      broken = true;
      throw toAppError(error);
    }
    return result;
  } catch (error) {
    // SET TRANSACTION / BEGIN failed (connection lost, etc.): never reuse it.
    if (!begun) broken = true;
    throw toAppError(error); // already-mapped errors pass through unchanged
  } finally {
    if (broken) connection.destroy();
    else connection.release();
  }
}
