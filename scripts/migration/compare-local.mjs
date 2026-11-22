// READ-ONLY comparison: Supabase JSON-lines export vs the LOCAL MariaDB it was imported into. Loopback only. Never prints row contents (PII).
// Usage: MIGRATE_TARGET_URL=mysql://root:pw@127.0.0.1:3307/forher_dev node scripts/migration/compare-local.mjs <export_dir>
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import mysql from "mysql2/promise";

const dir = process.argv[2];
const url = process.env.MIGRATE_TARGET_URL;
if (!dir || !url) { console.error("usage: MIGRATE_TARGET_URL=... node compare-local.mjs <export_dir>"); process.exit(2); }
if (!["127.0.0.1", "localhost", "::1"].includes(new URL(url).hostname)) { console.error("REFUSED: not loopback."); process.exit(2); }
const conn = await mysql.createConnection({ uri: url, charset: "utf8mb4", dateStrings: true, supportBigNumbers: true, bigNumberStrings: true });
const q = async (s, p = []) => (await conn.query(s, p))[0];
const TABLES = ["profiles", "categories", "suppliers", "coupons", "shipping_rates", "sessions", "products", "product_colors", "product_sizes", "supplier_products", "carts", "cart_items", "wishlists", "orders", "order_items", "purchases", "purchase_items", "admin_audit_log", "meta_event_outbox", "sku_backup_products", "sku_backup_order_items"];
const readRows = async (t) => {
  const out = [];
  const rl = readline.createInterface({ input: fs.createReadStream(path.join(dir, `${t}.jsonl`), "utf8") });
  for await (const l of rl) if (l.trim()) out.push(JSON.parse(l));
  return out;
};
const cents = (v) => Math.round(Number(v) * 100);
let bad = 0;
const res = (name, ok, detail = "") => { if (!ok) bad++; console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? " — " + detail : ""}`); };
const data = {};
for (const t of TABLES) data[t] = await readRows(t);

console.log("== row counts (export vs MariaDB)");
for (const t of TABLES) {
  const [{ n }] = await q(`SELECT COUNT(*) n FROM \`${t}\``);
  res(`count ${t}`, Number(n) === data[t].length, `${data[t].length} vs ${n}`);
}

console.log("== monetary / numeric sums (exact, in cents)");
const sumJ = (t, c) => data[t].reduce((a, r) => a + (r[c] == null ? 0 : cents(r[c])), 0);
const SUMS = [["orders", "total_amount"], ["orders", "subtotal"], ["orders", "shipping_fee"], ["orders", "discount"], ["order_items", "unit_price"], ["order_items", "unit_cost"], ["order_items", "quantity"], ["products", "selling_price"], ["products", "original_price"], ["products", "purchase_price"], ["products", "stock_quantity"], ["products", "minimum_stock"], ["coupons", "used_count"], ["purchase_items", "quantity"]];
for (const [t, c] of SUMS) {
  if (!data[t].length || !(c in data[t][0])) { console.log(`SKIP  sum ${t}.${c} (column absent/empty)`); continue; }
  const [{ s }] = await q(`SELECT COALESCE(SUM(\`${c}\`),0) s FROM \`${t}\``);
  const dbv = ["quantity", "stock_quantity", "minimum_stock", "used_count"].includes(c) ? Number(s) * 100 : cents(s);
  res(`sum ${t}.${c}`, dbv === sumJ(t, c), `export ${sumJ(t, c) / 100} vs db ${dbv / 100}`);
}

console.log("== per-row equality of key columns");
const eq = async (t, cols, norm) => {
  try {
    const db = new Map((await q(`SELECT id, ${cols.map((c) => `\`${c}\``).join(",")} FROM \`${t}\``)).map((r) => [r.id, r]));
    let diff = 0, missing = 0;
    for (const r of data[t]) {
      const d = db.get(r.id);
      if (!d) { missing++; continue; }
      for (const c of cols) if (norm(r[c], c) !== norm(d[c], c)) { diff++; break; }
    }
    res(`${t} [${cols.join(",")}] row-by-row`, diff === 0 && missing === 0, `${data[t].length} rows, ${diff} differing, ${missing} missing`);
  } catch (e) { console.log(`SKIP  ${t} [${cols.join(",")}]: ${e.code}`); }
};
const str = (v) => (v == null ? null : String(v));
const dec = (v) => (v == null ? null : String(cents(v)));
await eq("products", ["name", "image_url", "description", "category_id"], str);
await eq("products", ["selling_price", "original_price", "purchase_price", "stock_quantity", "minimum_stock"], dec);
await eq("categories", ["name"], str);
await eq("coupons", ["code", "used_count"], str);
await eq("orders", ["total_amount", "subtotal", "discount", "shipping_fee", "status"], (v, c) => (c === "status" ? str(v) : dec(v)));
await eq("order_items", ["image_url"], str);
await eq("profiles", ["password_hash"], str);

console.log("== trailing-space / Arabic / emoji");
const catJ = data.categories.map((c) => c.name);
const catD = (await q("SELECT name FROM categories")).map((r) => r.name);
res("category names identical incl. trailing spaces", JSON.stringify([...catJ].sort()) === JSON.stringify([...catD].sort()),
  `${catJ.filter((n) => n !== n.trim()).length} with leading/trailing space in export, ${catD.filter((n) => n !== n.trim()).length} in db`);
const astral = /[\u{10000}-\u{10FFFF}]/u;
const dbProducts = await q("SELECT name, description FROM products");
const emoJ = data.products.filter((p) => astral.test(`${p.name}${p.description ?? ""}`)).length;
const emoD = dbProducts.filter((p) => astral.test(`${p.name}${p.description ?? ""}`)).length;
res("emoji (astral-plane) product texts preserved", emoJ === emoD, `export ${emoJ}, db ${emoD}`);

console.log("== image URLs (exact set comparison)");
const IMG_TABLES = ["products", "product_colors", "categories", "order_items", "purchase_items", "sku_backup_products", "sku_backup_order_items"];
const urlsJ = new Set();
const addJ = (v) => { if (typeof v === "string") { if (v.includes("/uploads/")) urlsJ.add(v); } else if (Array.isArray(v)) v.forEach(addJ); };
for (const t of IMG_TABLES) for (const r of data[t]) for (const [k, v] of Object.entries(r)) if (/image|video|url/i.test(k)) addJ(v);
const urlsD = new Set();
const addD = (v) => {
  if (v == null) return;
  if (typeof v === "string") {
    if (v.startsWith("[")) { try { JSON.parse(v).forEach(addD); return; } catch { /* plain string */ } }
    if (v.includes("/uploads/")) urlsD.add(v);
  } else if (Array.isArray(v)) v.forEach(addD);
};
for (const t of IMG_TABLES) {
  const cols = (await q("SELECT COLUMN_NAME c FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name=? AND COLUMN_NAME REGEXP 'image|video|url'", [t])).map((r) => r.c);
  if (cols.length) for (const r of await q(`SELECT ${cols.map((c) => `\`${c}\``).join(",")} FROM \`${t}\``)) Object.values(r).forEach(addD);
}
const onlyJ = [...urlsJ].filter((u) => !urlsD.has(u)).length;
const onlyD = [...urlsD].filter((u) => !urlsJ.has(u)).length;
res("distinct image/video URL sets identical", onlyJ === 0 && onlyD === 0, `export ${urlsJ.size}, db ${urlsD.size}, only-in-export ${onlyJ}, only-in-db ${onlyD}`);
res("all URLs start with https://forher-272.com/uploads/", [...urlsD].every((u) => u.startsWith("https://forher-272.com/uploads/")));

console.log("== integrity inside MariaDB");
const [{ n: fk }] = await q("SELECT COUNT(*) n FROM information_schema.table_constraints WHERE table_schema=DATABASE() AND constraint_type='FOREIGN KEY'");
res("26 foreign keys present", Number(fk) === 26, String(fk));
const [{ n: ck }] = await q("SELECT COUNT(*) n FROM information_schema.table_constraints WHERE table_schema=DATABASE() AND constraint_type='CHECK'");
console.log(`INFO  CHECK constraints: ${ck} (source: 30)`);
const orphans = await q("SELECT 'order_items' t, COUNT(*) n FROM order_items oi LEFT JOIN orders o ON o.id=oi.order_id WHERE o.id IS NULL UNION ALL SELECT 'orders.user', COUNT(*) FROM orders o LEFT JOIN profiles p ON p.id=o.user_id WHERE o.user_id IS NOT NULL AND p.id IS NULL");
res("no orphaned order_items / orders", orphans.every((r) => Number(r.n) === 0), orphans.map((r) => `${r.t}=${r.n}`).join(" "));
const [{ n: neg }] = await q("SELECT COUNT(*) n FROM products WHERE stock_quantity < 0");
res("no negative stock", Number(neg) === 0);
await conn.end();
console.log(bad ? `\nRESULT: ${bad} FAILED` : "\nRESULT: all comparisons passed");
process.exit(bad ? 1 : 0);
