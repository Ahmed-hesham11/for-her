// Test helper: builds a throw-away MariaDB database from db/mariadb/001_schema.sql and seeds small deterministic fixtures.
// Safety: refuses any database whose name does not contain "test" or any non-loopback host.
import { readFileSync } from "node:fs";
import mysql from "mysql2/promise";

export const TEST_URL = process.env.TEST_MYSQL_URL ?? "";
const parsed = TEST_URL ? new URL(TEST_URL) : null;
export const TEST_DB = parsed ? decodeURIComponent(parsed.pathname.replace(/^\//, "")) : "";
export const appDbEnabled =
  Boolean(parsed) && /test/i.test(TEST_DB) && ["127.0.0.1", "localhost", "::1"].includes(parsed!.hostname);
export const appDbSkip: string | false = appDbEnabled
  ? false
  : TEST_URL
    ? `TEST_MYSQL_URL must be a loopback host and a database name containing "test" (got "${TEST_DB}")`
    : "TEST_MYSQL_URL not set";

/** Splits a mysql-client style script (supports DELIMITER) into single statements. */
export function splitSql(script: string): string[] {
  const out: string[] = [];
  let delimiter = ";";
  let buffer = "";
  for (const rawLine of script.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (/^DELIMITER\s+/i.test(line)) { delimiter = line.split(/\s+/)[1]; continue; }
    if (line.startsWith("--") || line === "") continue;
    buffer += rawLine + "\n";
    if (line.endsWith(delimiter)) {
      const stmt = buffer.trim().slice(0, -delimiter.length).trim();
      if (stmt) out.push(stmt);
      buffer = "";
    }
  }
  if (buffer.trim()) out.push(buffer.trim());
  return out;
}

export const IDS = {
  userA: "11111111-1111-4111-8111-111111111111",
  userB: "22222222-2222-4222-8222-222222222222",
  admin: "33333333-3333-4333-8333-333333333333",
  superAdmin: "44444444-4444-4444-8444-444444444444",
  catA: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  prodPlain: "b0000000-0000-4000-8000-000000000001", // 199.99, stock 5, no options
  prodColors: "b0000000-0000-4000-8000-000000000002", // 100.00, 2 colors
  prodSizes: "b0000000-0000-4000-8000-000000000003", // 50.50, one color + sizes
  prodInactive: "b0000000-0000-4000-8000-000000000004",
  prodEmoji: "b0000000-0000-4000-8000-000000000005", // Arabic + emoji name, 30.00
  colorRed: "c0000000-0000-4000-8000-000000000001",
  colorBlue: "c0000000-0000-4000-8000-000000000002",
  colorOnly: "c0000000-0000-4000-8000-000000000003",
  sizeM: "d0000000-0000-4000-8000-000000000001",
  sizeL: "d0000000-0000-4000-8000-000000000002",
  couponPct: "e0000000-0000-4000-8000-000000000001", // 10%
  couponFixed: "e0000000-0000-4000-8000-000000000002", // 20 fixed
  couponExpired: "e0000000-0000-4000-8000-000000000003",
  couponMin: "e0000000-0000-4000-8000-000000000004", // min order 500
  couponOnce: "e0000000-0000-4000-8000-000000000005", // max_uses 1
  couponInactive: "e0000000-0000-4000-8000-000000000006",
  supplier: "f0000000-0000-4000-8000-000000000001",
};

export async function rootConnection(withDb: boolean) {
  const u = new URL(TEST_URL);
  return mysql.createConnection({
    host: u.hostname, port: Number(u.port || 3306), user: decodeURIComponent(u.username), password: decodeURIComponent(u.password),
    ...(withDb ? { database: TEST_DB } : {}), charset: "utf8mb4", multipleStatements: false,
  });
}

export async function resetAppDb(): Promise<void> {
  if (!appDbEnabled) throw new Error("app db tests disabled");
  const admin = await rootConnection(false);
  await admin.query(`DROP DATABASE IF EXISTS \`${TEST_DB}\``);
  await admin.query(`CREATE DATABASE \`${TEST_DB}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_nopad_ci`);
  await admin.end();

  const conn = await rootConnection(true);
  const schema = readFileSync(new URL("../../db/mariadb/001_schema.sql", import.meta.url), "utf8")
    + (process.env.TEST_NO_TRIGGERS === "1" ? "" : "\n" + readFileSync(new URL("../../db/mariadb/002_triggers.sql", import.meta.url), "utf8"))
    + "\n" + readFileSync(new URL("../../db/mariadb/003_store_settings.sql", import.meta.url), "utf8");
  for (const stmt of splitSql(schema)) await conn.query(stmt);
  await seed(conn);
  await conn.end();
}

async function seed(conn: mysql.Connection) {
  const hash = "$2b$10$abcdefghijklmnopqrstuuABCDEFGHIJKLMNOPQRSTUVWXYZ01234"; // not a real credential
  await conn.query(
    `INSERT INTO profiles (id, full_name, phone_1, governorate, address, role, password_hash) VALUES
     (?, 'Customer A', '01000000001', 'Cairo', 'addr', 'customer', ?),
     (?, 'Customer B', '01000000002', 'Cairo', 'addr', 'customer', ?),
     (?, 'Admin', '01000000003', 'Cairo', 'addr', 'admin', ?),
     (?, 'Super Admin', '01000000004', 'Cairo', 'addr', 'super_admin', ?)`,
    [IDS.userA, hash, IDS.userB, hash, IDS.admin, hash, IDS.superAdmin, hash]);
  await conn.query("INSERT INTO categories (id, name) VALUES (?, 'Accessories')", [IDS.catA]);
  await conn.query("INSERT INTO suppliers (id, name) VALUES (?, 'Supplier One')", [IDS.supplier]);
  await conn.query(
    `INSERT INTO products (id, category_id, name, purchase_price, selling_price, stock_quantity, is_active, has_sizes) VALUES
     (?, ?, 'Plain product', 80.00, 199.99, 5, 1, 0),
     (?, ?, 'Color product', 40.00, 100.00, 50, 1, 0),
     (?, ?, 'Sized product', 20.00, 50.50, 50, 1, 1),
     (?, ?, 'Inactive product', 1.00, 10.00, 9, 0, 0),
     (?, ?, 'فستان 🌸 صيفي', 10.00, 30.00, 10, 1, 0)`,
    [IDS.prodPlain, IDS.catA, IDS.prodColors, IDS.catA, IDS.prodSizes, IDS.catA, IDS.prodInactive, IDS.catA, IDS.prodEmoji, IDS.catA]);
  await conn.query(
    `INSERT INTO product_colors (id, product_id, name, image_url, sort_order) VALUES
     (?, ?, 'Red', 'https://forher-272.com/uploads/products/red.jpg', 0),
     (?, ?, 'Blue', NULL, 1),
     (?, ?, 'Gold', NULL, 0)`,
    [IDS.colorRed, IDS.prodColors, IDS.colorBlue, IDS.prodColors, IDS.colorOnly, IDS.prodSizes]);
  await conn.query("INSERT INTO product_sizes (id, product_id, label, sort_order) VALUES (?, ?, 'M', 0), (?, ?, 'L', 1)", [IDS.sizeM, IDS.prodSizes, IDS.sizeL, IDS.prodSizes]);
  await conn.query("INSERT INTO shipping_rates (id, governorate, shipping_fee, is_active) VALUES (UUID(), 'Cairo', 50.00, 1), (UUID(), 'Giza', 60.00, 1), (UUID(), 'Closed', 99.00, 0)");
  await conn.query(
    `INSERT INTO coupons (id, code, discount_type, discount_value, min_order_amount, max_uses, used_count, expires_at, is_active) VALUES
     (?, 'PCT10', 'percentage', 10.00, 0, NULL, 0, NULL, 1),
     (?, 'FIX20', 'fixed', 20.00, 0, NULL, 0, NULL, 1),
     (?, 'OLD', 'fixed', 5.00, 0, NULL, 0, '2020-01-01 00:00:00', 1),
     (?, 'MIN500', 'fixed', 10.00, 500.00, NULL, 0, NULL, 1),
     (?, 'ONCE', 'fixed', 10.00, 0, 1, 0, NULL, 1),
     (?, 'OFF', 'fixed', 10.00, 0, NULL, 0, NULL, 0)`,
    [IDS.couponPct, IDS.couponFixed, IDS.couponExpired, IDS.couponMin, IDS.couponOnce, IDS.couponInactive]);
}
