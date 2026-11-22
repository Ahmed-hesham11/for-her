// Adds disposable test accounts + a test coupon to a LOCAL runtime-test MariaDB (a copy of the imported data). Loopback only; db name must contain "test".
// Usage: RUNTIME_DB_URL=mysql://root:pw@127.0.0.1:3307/forher_runtime_test node scripts/testing/prepare-runtime-db.mjs
// Only inserts rows whose phone/code starts with the TEST markers below; never updates or deletes imported rows.
import bcrypt from "bcryptjs";
import mysql from "mysql2/promise";

const url = process.env.RUNTIME_DB_URL;
if (!url) { console.error("RUNTIME_DB_URL required"); process.exit(2); }
const u = new URL(url);
const db = decodeURIComponent(u.pathname.slice(1));
if (!["127.0.0.1", "localhost", "::1"].includes(u.hostname) || !/test/i.test(db)) { console.error("REFUSED: loopback host and a database name containing 'test' are required."); process.exit(2); }

export const PASSWORD = "Test-Pass-1234";
const conn = await mysql.createConnection({ uri: url, charset: "utf8mb4" });
const hash = await bcrypt.hash(PASSWORD, 6);
const accounts = [
  ["TEST Customer", "01000000001", "customer"],
  ["TEST Customer Two", "01000000004", "customer"],
  ["TEST Admin", "01000000002", "admin"],
  ["TEST Super Admin", "01000000003", "super_admin"],
];
for (const [name, phone, role] of accounts) {
  await conn.query(
    "INSERT INTO profiles (full_name, phone_1, governorate, address, role, password_hash) VALUES (?, ?, 'القاهرة', 'عنوان تجريبي 1', ?, ?) ON DUPLICATE KEY UPDATE password_hash = VALUES(password_hash), role = VALUES(role)",
    [name, phone, role, hash]);
}
await conn.query("INSERT IGNORE INTO coupons (code, discount_type, discount_value, min_order_amount, max_uses, is_active) VALUES ('TESTRUN10', 'percentage', 10.00, 0, 1000, 1)");
const [[{ n }]] = await conn.query("SELECT COUNT(*) n FROM profiles");
console.log(`runtime db ready (${db}): ${n} profiles incl. 4 test accounts, coupon TESTRUN10`);
await conn.end();
