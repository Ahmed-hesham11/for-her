// Row normalisation: makes MariaDB rows look exactly like the PostgREST rows the
// application was written against (booleans, arrays, numbers, ISO timestamps).
// Money is still computed in SQL / integer cents; Number() is applied only at the
// boundary, because the old API returned JSON numbers (numeric(10,2) fits a double exactly).
import { randomUUID } from "node:crypto";

const BOOL_COLS = new Set(["is_active", "is_best_seller", "has_sizes", "show_on_home", "confirmed", "printed"]);
const JSON_COLS = new Set(["images", "videos", "context"]);
const NUM_COLS = new Set([
  "purchase_price", "selling_price", "original_price", "subtotal", "discount", "shipping_fee", "total_amount", "unit_price", "total_price",
  "unit_cost", "total_cost", "discount_value", "min_order_amount", "stock_quantity", "minimum_stock", "quantity", "sort_order",
  "best_seller_order", "max_uses", "used_count", "order_number", "purchase_number", "attempts",
]);
const MYSQL_TS = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d+)?$/;

export function newId(): string {
  return randomUUID();
}

/** "2026-11-20 01:24:20.123" (UTC, from DATETIME(3)) -> "2026-11-20T01:24:20.123Z". */
export function toIso(value: unknown): unknown {
  if (typeof value === "string" && MYSQL_TS.test(value)) return value.replace(" ", "T") + (value.includes(".") ? "" : ".000") + "Z";
  if (value instanceof Date) return value.toISOString();
  return value;
}

/** ISO / Date -> "YYYY-MM-DD HH:MM:SS.mmm" (UTC) for DATETIME(3) parameters. */
export function toDb(value: Date | string | number): string {
  return new Date(value).toISOString().replace("T", " ").replace("Z", "");
}

export function normalizeRow<T = Record<string, unknown>>(row: Record<string, unknown> | null | undefined): T {
  if (!row) return row as unknown as T;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) {
    if (value === null || value === undefined) { out[key] = null; continue; }
    if (BOOL_COLS.has(key)) out[key] = value === 1 || value === true || value === "1";
    else if (JSON_COLS.has(key)) {
      if (typeof value === "string") { try { out[key] = JSON.parse(value); } catch { out[key] = value; } } else out[key] = value;
    } else if (NUM_COLS.has(key) && (typeof value === "string" || typeof value === "bigint")) out[key] = Number(value);
    else if (key.endsWith("_at") || key === "event_time") out[key] = toIso(value);
    else out[key] = value;
  }
  return out as T;
}

export function normalizeRows<T = Record<string, unknown>>(rows: Record<string, unknown>[]): T[] {
  return rows.map((r) => normalizeRow<T>(r));
}

/** "?,?,?" for IN (...) lists; callers must guard against empty arrays. */
export function marks(n: number): string {
  return Array.from({ length: n }, () => "?").join(",");
}

/** Escapes LIKE wildcards in user search text (Postgres ilike %term% with `%`/`_` treated literally by the old code? no — kept literal here). */
export function likeTerm(term: string): string {
  return `%${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

/** Postgres CHECK/ENUM-like cents arithmetic helpers for exact money math. */
export function toCents(value: number | string): bigint {
  const s = typeof value === "number" ? value.toFixed(2) : String(value);
  const neg = s.startsWith("-");
  const [i, f = ""] = s.replace("-", "").split(".");
  const c = BigInt(i) * 100n + BigInt((f + "00").slice(0, 2));
  return neg ? -c : c;
}
export function fromCents(c: bigint): string {
  const neg = c < 0n; const a = neg ? -c : c;
  return `${neg ? "-" : ""}${a / 100n}.${String(a % 100n).padStart(2, "0")}`;
}
