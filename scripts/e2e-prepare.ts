// Prepares the isolated E2E database (schema + deterministic fixtures + real bcrypt passwords) and nothing else.
// Done automatically by playwright.config.ts. Requires E2E_MYSQL_URL (loopback host, database name containing "test").
import bcrypt from "bcryptjs";

async function main() {
  const url = process.env.E2E_MYSQL_URL;
  if (!url) throw new Error("E2E_MYSQL_URL is required");
  process.env.TEST_MYSQL_URL = url;
  const helper = await import("../tests/helpers/app-db");
  if (!helper.appDbEnabled) throw new Error(String(helper.appDbSkip || "E2E database refused (must be loopback and contain 'test')"));
  await helper.resetAppDb();
  const conn = await helper.rootConnection(true);
  await conn.query("UPDATE profiles SET password_hash = ?", [await bcrypt.hash("E2e-Pass-1234", 6)]);
  // The home page lists best sellers; flag two fixture products so it has product cards.
  await conn.query("UPDATE products SET is_best_seller = 1, best_seller_order = 1 WHERE id IN (?, ?)", [helper.IDS.prodPlain, helper.IDS.prodColors]);
  await conn.end();
  console.log("e2e database ready");
}
main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
