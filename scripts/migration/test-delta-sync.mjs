// Scenario test for delta-sync.mjs. WRITES to the target, so it only runs on a loopback, NON-production scratch database that was
// restored from a Hostinger dump (it needs real parent/child data). Mutates the target, runs delta-sync under several policies and asserts.
// usage: TARGET_URL=mysql://user:pw@127.0.0.1:3307/<scratch_db> node scripts/migration/test-delta-sync.mjs <export-dir> <out-json>
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import mysql from "mysql2/promise";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const [exportDir, outJson] = process.argv.slice(2);
const url = process.env.TARGET_URL;
if (!exportDir || !outJson || !url) { console.error("usage: TARGET_URL=... node test-delta-sync.mjs <export-dir> <out-json>"); process.exit(2); }
const u = new URL(url); const DB = decodeURIComponent(u.pathname.slice(1));
if (!["127.0.0.1", "localhost"].includes(u.hostname) || DB === "u893466605_for_her") { console.error("REFUSED: loopback non-production scratch DB only"); process.exit(2); }
const results = []; const t0 = Date.now();
const ok = (name, cond, detail) => { results.push({ name, pass: Boolean(cond), detail }); console.log((cond ? "PASS " : "FAIL ") + name + (detail !== undefined ? "  " + JSON.stringify(detail) : "")); };
const c = await mysql.createConnection({ uri: url, dateStrings: true, multipleStatements: false });
await c.query("SET SESSION sql_mode='NO_ENGINE_SUBSTITUTION'"); // permissive on purpose: simulates the non-strict server that created the defects
const q = async (s, p = []) => (await c.query(s, p))[0];
const TABLES = ["profiles", "sessions", "categories", "suppliers", "coupons", "shipping_rates", "products", "product_colors", "product_sizes", "supplier_products", "carts", "cart_items", "wishlists", "orders", "order_items", "purchases", "purchase_items", "admin_audit_log", "meta_event_outbox", "sku_backup_products", "sku_backup_order_items"];
const checksums = async () => { const o = {}; for (const t of TABLES) o[t] = String((await q("CHECKSUM TABLE `" + t + "`"))[0].Checksum); return o; };
const cnt = async (sql, p = []) => Number((await q(sql, p))[0].n);
async function clone(table, whereSql, whereParams, overrides) {
  const cols = (await q("SELECT COLUMN_NAME c FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=? AND EXTRA NOT LIKE '%GENERATED%' ORDER BY ORDINAL_POSITION", [table])).map((r) => r.c);
  const row = (await q("SELECT * FROM `" + table + "` WHERE " + whereSql + " LIMIT 1", whereParams))[0]; if (!row) throw new Error("no template row in " + table);
  Object.assign(row, overrides); await q("INSERT INTO `" + table + "` (" + cols.map((x) => "`" + x + "`").join(",") + ") VALUES (" + cols.map(() => "?").join(",") + ")", cols.map((x) => row[x]));
}
const run = (args, report) => { const r = spawnSync(process.execPath, [path.join(HERE, "delta-sync.mjs"), `--export-dir=${exportDir}`, `--report=${report}`, `--expect-db=${DB}`, ...args], { env: { ...process.env, TARGET_URL: url }, encoding: "utf8" }); return { status: r.status, out: r.stdout + r.stderr, report: fs.existsSync(report) ? JSON.parse(fs.readFileSync(report, "utf8")) : null }; };
const dir = path.dirname(outJson); const rp = (n) => path.join(dir, `delta-test-${n}.json`);
const HELD_KNOWN = new Set(["7488cee4-e701-4d0a-a66b-92c0479e10c3", "ea2abdd8-c210-43b8-8958-717315dd7ed8", "8c4318fd-4f15-4da4-a0d6-177460f74b59", "50428d61-da55-4ae2-9232-aafb64d71829"]);

// ---------- baseline: start from a source-equal state for the rows we will mutate (apply the real delta first, source-wins) ----------
let r = run(["--apply", "--commit", "--allow-delete", "--conflict-policy=source-wins"], rp("00_prepare"));
ok("prepare: real delta applied, target now equals the export (source-wins)", r.status === 0 && /COMMITTED/.test(r.out), r.report?.result);
const prep = run(["--allow-delete"], rp("01_prepare_plan")); ok("prepare: plan is empty (no inserts/repairs/deletes/held)", prep.report && !Object.keys(prep.report.actions.insert).length && !Object.keys(prep.report.actions.repair).length && !prep.report.planPks.deletes.length && prep.report.held.length === 0, prep.report?.actions);

// ---------- mutations ----------
const M = {};
// M1: delete an order with items + outbox (cascade) -> must be re-inserted parent-first
M.order = (await q("SELECT o.id FROM orders o WHERE EXISTS (SELECT 1 FROM order_items i WHERE i.order_id=o.id) AND EXISTS (SELECT 1 FROM meta_event_outbox m WHERE m.order_id=o.id) LIMIT 1"))[0].id;
M.orderItems = await cnt("SELECT COUNT(*) n FROM order_items WHERE order_id=?", [M.order]); M.orderOutbox = await cnt("SELECT COUNT(*) n FROM meta_event_outbox WHERE order_id=?", [M.order]);
await q("DELETE FROM orders WHERE id=?", [M.order]);
// M1b: delete a product that nothing restricts (cascades colours/sizes/supplier_products/wishlists)
M.product = (await q("SELECT p.id FROM products p WHERE NOT EXISTS (SELECT 1 FROM order_items i WHERE i.product_id=p.id) AND NOT EXISTS (SELECT 1 FROM cart_items i WHERE i.product_id=p.id) AND NOT EXISTS (SELECT 1 FROM purchase_items i WHERE i.product_id=p.id) AND EXISTS (SELECT 1 FROM product_colors x WHERE x.product_id=p.id) AND EXISTS (SELECT 1 FROM supplier_products s WHERE s.product_id=p.id) LIMIT 1"))[0].id;
M.productChildren = { colors: await cnt("SELECT COUNT(*) n FROM product_colors WHERE product_id=?", [M.product]), sp: await cnt("SELECT COUNT(*) n FROM supplier_products WHERE product_id=?", [M.product]) };
await q("DELETE FROM products WHERE id=?", [M.product]);
// M2: tampered business values (conflicts) on rows that are not the 4 known ones
const pick = async (sql, p = []) => (await q(sql, p))[0];
M.upProduct = (await pick("SELECT id, selling_price FROM products WHERE id NOT IN (?) LIMIT 1 OFFSET 7", [[...HELD_KNOWN]])); await q("UPDATE products SET selling_price=selling_price+1 WHERE id=?", [M.upProduct.id]);
M.upCoupon = (await pick("SELECT id, used_count FROM coupons WHERE id NOT IN (?) LIMIT 1", [[...HELD_KNOWN]])); await q("UPDATE coupons SET used_count=used_count+1 WHERE id=?", [M.upCoupon.id]);
M.upProfile = (await pick("SELECT id, address FROM profiles WHERE role='customer' LIMIT 1 OFFSET 5")); await q("UPDATE profiles SET address='TAMPERED' WHERE id=?", [M.upProfile.id]);
M.upOrder = (await pick("SELECT id, status FROM orders WHERE status='delivered' LIMIT 1")); await q("UPDATE orders SET status='cancelled' WHERE id=?", [M.upOrder.id]);
// M4: the 148-row defects again: text 'null' and a zero-date
M.defProfile = (await pick("SELECT id FROM profiles WHERE phone_2 IS NULL AND email IS NULL LIMIT 1 OFFSET 20")); await q("UPDATE profiles SET phone_2='null', email='null' WHERE id=?", [M.defProfile.id]);
M.defOutbox = (await pick("SELECT id FROM meta_event_outbox WHERE locked_until IS NULL AND last_error IS NULL LIMIT 1")); await q("UPDATE meta_event_outbox SET last_error='null', locked_until='0000-00-00 00:00:00.000' WHERE id=?", [M.defOutbox.id]);
// M3: extra rows that exist only in the target, with children (delete order matters)
const nid = () => "00000000-0000-4000-8000-" + String(Math.floor(Math.random() * 1e12)).padStart(12, "0");
M.xProfile = nid(); await clone("profiles", "role='customer'", [], { id: M.xProfile, full_name: "EXTRA ONLY IN TARGET", phone_1: "01000000001", phone_2: null, email: null });
M.xCart = nid(); await clone("carts", "1=1", [], { id: M.xCart, user_id: M.xProfile });
M.xCat = nid(); await clone("categories", "parent_id IS NULL", [], { id: M.xCat, name: "EXTRA CAT ONLY IN TARGET", slug: "extra-cat-only-in-target" });
M.xProd = nid(); await clone("products", "1=1", [], { id: M.xProd, name: "EXTRA PRODUCT ONLY IN TARGET", category_id: M.xCat, sku: null });
M.xColor = nid(); await clone("product_colors", "1=1", [], { id: M.xColor, product_id: M.xProd, name: "extra" });
M.xOrder = nid(); await clone("orders", "1=1", [], { id: M.xOrder, user_id: M.xProfile, order_number: 900001, request_id: "extra-test-request", coupon_id: null });
M.xItem = nid(); await clone("order_items", "1=1", [], { id: M.xItem, order_id: M.xOrder, product_id: M.xProd, color_id: M.xColor, size_id: null });
M.xOutbox = nid(); await clone("meta_event_outbox", "1=1", [], { id: M.xOutbox, order_id: M.xOrder, event_id: "extra-test-event" });
M.xWish = nid(); await clone("wishlists", "1=1", [], { id: M.xWish, user_id: M.xProfile, product_id: M.xProd });
// M5: a stray session (excluded table) must survive untouched
const sessBefore = await cnt("SELECT COUNT(*) n FROM sessions");
const before = await checksums();
console.log("mutations applied:", JSON.stringify({ deletedOrder: M.order, deletedProduct: M.product, tampered: 4, defects: 2, extraRows: 9 }));

// ---------- scenario A: policy HOLD (default) must report, never overwrite ----------
r = run(["--allow-delete"], rp("02_hold_plan"));
const heldPks = new Set(r.report.held.map((h) => h.pk));
ok("A1 hold policy: the 4 tampered rows are HELD (reported, not applied)", [M.upProduct.id, M.upCoupon.id, M.upProfile.id, M.upOrder.id].every((k) => heldPks.has(k)), { held: r.report.held.length });
ok("A2 hold policy: missing order+product are planned as inserts; defects as repairs; extras as deletes", r.report.actions.insert.orders === 1 && r.report.actions.insert.products === 1 && r.report.actions.repair.profiles === 1 && r.report.actions.repair.meta_event_outbox === 1 && r.report.planPks.deletes.length === 9, { insert: r.report.actions.insert, repair: r.report.actions.repair, deletes: r.report.planPks.deletes.length });
r = run(["--apply", "--commit", "--allow-delete"], rp("03_hold_apply"));
ok("A3 hold policy apply: verification refuses to commit while conflicts are unresolved? (held rows remain, rest applied)", r.status === 0 && /COMMITTED/.test(r.out), r.report?.result);
const profAfterHold = (await q("SELECT address FROM profiles WHERE id=?", [M.upProfile.id]))[0].address; ok("A4 hold policy: a held business value was NOT overwritten", profAfterHold === "TAMPERED", profAfterHold);
// put the target back into the mutated state for the following scenarios (restore inserts/repairs happened; only tampered + extras need no restore: extras were deleted)
// ---------- scenario B: cap protects against blind overwrite ----------
const cs0 = await checksums();
r = run(["--apply", "--commit", "--allow-delete", "--conflict-policy=source-wins", "--max-conflicts=3"], rp("04_cap"));
ok("B1 source-wins with --max-conflicts below the real conflict count aborts before any write", r.status === 2 && /exceed --max-conflicts/.test(r.out), r.out.split("\n").find((l) => l.startsWith("ABORT")));
ok("B2 abort changed nothing (all 21 table checksums equal)", JSON.stringify(await checksums()) === JSON.stringify(cs0));
// ---------- scenario C: re-inject extras, then deletions only with the flag ----------
M.xProfile2 = nid(); await clone("profiles", "role='customer'", [], { id: M.xProfile2, full_name: "EXTRA2 ONLY IN TARGET", phone_1: "01000000002", phone_2: null, email: null });
M.xCart2 = nid(); await clone("carts", "1=1", [], { id: M.xCart2, user_id: M.xProfile2 });
r = run(["--apply", "--commit", "--conflict-policy=source-wins"], rp("05_nodelete"));
ok("C1 without --allow-delete the extra rows are reported and KEPT", r.status === 0 && (await cnt("SELECT COUNT(*) n FROM profiles WHERE id=?", [M.xProfile2])) === 1 && r.report.notApplied.deletesWithoutAllowDelete.length === 2, r.report?.notApplied?.deletesWithoutAllowDelete?.map((x) => x.t));
ok("C2 source-wins applied the 4 conflicts (complete rows)", (await q("SELECT address FROM profiles WHERE id=?", [M.upProfile.id]))[0].address !== "TAMPERED" && Number((await q("SELECT used_count FROM coupons WHERE id=?", [M.upCoupon.id]))[0].used_count) === Number(M.upCoupon.used_count) && (await q("SELECT status FROM orders WHERE id=?", [M.upOrder.id]))[0].status === M.upOrder.status, r.report?.conflictsResolved?.length);
// ---------- scenario D: full apply with deletes ----------
r = run(["--apply", "--commit", "--allow-delete", "--conflict-policy=source-wins"], rp("06_full"));
ok("D1 full run commits with all 20 verification checks green", r.status === 0 && r.report?.checks?.every((x) => x.ok) && r.report.checks.length >= 20, { checks: r.report?.checks?.length, result: r.report?.result });
ok("D2 extra parents/children removed in dependency order (profile, carts, wishlist, order, items, outbox, product, colour, category)", (await cnt("SELECT (SELECT COUNT(*) FROM profiles WHERE full_name LIKE 'EXTRA%') + (SELECT COUNT(*) FROM categories WHERE name LIKE 'EXTRA%') + (SELECT COUNT(*) FROM products WHERE name LIKE 'EXTRA%') + (SELECT COUNT(*) FROM orders WHERE order_number=900001) + (SELECT COUNT(*) FROM carts WHERE id IN (?,?)) + (SELECT COUNT(*) FROM wishlists WHERE id=?) n", [M.xCart, M.xCart2, M.xWish])) === 0);
ok("D3 deleted order was re-inserted with its items and outbox rows", (await cnt("SELECT COUNT(*) n FROM orders WHERE id=?", [M.order])) === 1 && (await cnt("SELECT COUNT(*) n FROM order_items WHERE order_id=?", [M.order])) === M.orderItems && (await cnt("SELECT COUNT(*) n FROM meta_event_outbox WHERE order_id=?", [M.order])) === M.orderOutbox);
ok("D4 deleted product re-inserted with its colours and supplier products", (await cnt("SELECT COUNT(*) n FROM products WHERE id=?", [M.product])) === 1 && (await cnt("SELECT COUNT(*) n FROM product_colors WHERE product_id=?", [M.product])) === M.productChildren.colors && (await cnt("SELECT COUNT(*) n FROM supplier_products WHERE product_id=?", [M.product])) === M.productChildren.sp);
ok("D5 defects repaired to real NULLs (text 'null' and zero-date gone)", (await cnt("SELECT COUNT(*) n FROM profiles WHERE phone_2='null' OR email='null'")) === 0 && (await cnt("SELECT COUNT(*) n FROM meta_event_outbox WHERE CAST(locked_until AS CHAR) LIKE '0000%' OR last_error='null'")) === 0);
ok("D6 excluded sessions table untouched by every run", (await cnt("SELECT COUNT(*) n FROM sessions")) === sessBefore, { before: sessBefore });
// ---------- scenario E: independent proof + idempotence ----------
const cmp = spawnSync(process.execPath, [path.join(HERE, "compare-supabase-hostinger.mjs"), exportDir, rp("07_compare")], { env: { ...process.env, TARGET_DATABASE_URL: url }, encoding: "utf8" });
const rep = JSON.parse(fs.readFileSync(rp("07_compare"), "utf8")); const dirty = Object.entries(rep.tables).filter(([t, v]) => t !== "sessions" && (v.missingCount || v.extraCount || v.changedCount));
ok("E1 independent comparator: 0 missing / 0 extra / 0 changed in all 20 synced tables", cmp.status === 0 && dirty.length === 0, dirty.map(([t, v]) => [t, v.missingCount, v.extraCount, v.changedCount]));
r = run(["--apply", "--commit", "--allow-delete", "--conflict-policy=source-wins"], rp("08_repeat"));
ok("E2 repeated run is a no-op (0 write statements)", r.status === 0 && r.report.writeStatements === 0, r.report?.writeStatements);
const fkOrphans = await cnt("SELECT (SELECT COUNT(*) FROM carts a LEFT JOIN profiles b ON a.user_id=b.id WHERE b.id IS NULL) + (SELECT COUNT(*) FROM order_items a LEFT JOIN orders b ON a.order_id=b.id WHERE b.id IS NULL) + (SELECT COUNT(*) FROM product_colors a LEFT JOIN products b ON a.product_id=b.id WHERE b.id IS NULL) n");
ok("E3 no foreign-key orphans", fkOrphans === 0);
// ---------- scenario F: never overwrite newer target data / never delete rows created after the export started ----------
M.newerProd = (await pick("SELECT id, selling_price FROM products WHERE id NOT IN (?) LIMIT 1 OFFSET 11", [[...HELD_KNOWN]]));
await q("UPDATE products SET selling_price=selling_price+7, updated_at=NOW(3) + INTERVAL 1 DAY WHERE id=?", [M.newerProd.id]);
M.lateProfile = nid(); await clone("profiles", "role='customer'", [], { id: M.lateProfile, full_name: "LATE TARGET-ONLY", phone_1: "01000000003", phone_2: null, email: null, created_at: new Date(Date.now() + 3600e3).toISOString().slice(0, 23).replace("T", " ") });
r = run(["--apply", "--commit", "--allow-delete", "--conflict-policy=source-wins"], rp("09_protect"));
const heldKinds = (r.report?.held ?? []).map((h) => h.kind);
ok("F1 a target row NEWER than the source is held, not overwritten (even with source-wins)", r.status === 0 && heldKinds.some((k) => /target newer/.test(k)) && Number((await q("SELECT selling_price FROM products WHERE id=?", [M.newerProd.id]))[0].selling_price) === Number(M.newerProd.selling_price) + 7, heldKinds);
ok("F2 a target-only row created after the export started is held, not deleted", heldKinds.some((k) => /created after the export/.test(k)) && (await cnt("SELECT COUNT(*) n FROM profiles WHERE id=?", [M.lateProfile])) === 1);
r = run(["--apply", "--commit", "--allow-delete", "--conflict-policy=source-wins", "--no-protect-newer-target"], rp("10_protect_off"));
ok("F3 with the protection explicitly switched off both are resolved to the source", r.status === 0 && (await cnt("SELECT COUNT(*) n FROM profiles WHERE id=?", [M.lateProfile])) === 0 && Number((await q("SELECT selling_price FROM products WHERE id=?", [M.newerProd.id]))[0].selling_price) === Number(M.newerProd.selling_price));
// ---------- scenario G: production gates (no connection is made: every case must abort before connecting) ----------
const gate = (extraArgs, envUrl) => spawnSync(process.execPath, [path.join(HERE, "delta-sync.mjs"), `--export-dir=${exportDir}`, `--report=${rp("11_gate")}`, ...extraArgs], { env: { ...process.env, TARGET_URL: envUrl }, encoding: "utf8" });
const PURL = "mysql://u893466605_ahmed_hesham:x@srv991.hstgr.io:3306/u893466605_for_her";
const g1 = gate(["--expect-db=u893466605_for_her"], PURL);
const g2 = gate(["--expect-db=u893466605_for_her", "--production", "--allow-remote", "--expect-host=srv991.hstgr.io", "--expect-user=u893466605_ahmed_hesham", "--apply", "--commit"], PURL);
const g3 = gate(["--expect-db=u893466605_for_her", "--production", "--allow-remote", "--expect-host=srv991.hstgr.io", "--expect-user=u893466605_ahmed_hesham", "--apply", "--commit", "--confirm=SYNC INTO u893466605_for_her AS u893466605_ahmed_hesham"], PURL);
const g4 = gate(["--expect-db=u893466605_for_her", "--production", "--allow-remote", "--expect-host=wrong.example", "--expect-user=u893466605_ahmed_hesham"], PURL);
ok("G1 production refused without --production", g1.status === 2 && /refused without --production/.test(g1.stderr));
ok("G2 production --apply refused without the exact --confirm phrase", g2.status === 2 && /--confirm=/.test(g2.stderr));
ok("G3 production --apply refused without a verified fresh backup", g3.status === 2 && /hostinger-backup/.test(g3.stderr));
ok("G4 production refused when the host does not match --expect-host", g4.status === 2 && /expect-host/.test(g4.stderr));
await c.end();
const failed = results.filter((x) => !x.pass).length;
fs.writeFileSync(outJson, JSON.stringify({ target: DB, export: exportDir, seconds: Math.round((Date.now() - t0) / 1000), passed: results.length - failed, failed, results }, null, 1));
console.log(`\n${results.length - failed}/${results.length} scenario checks passed -> ${outJson}`);
process.exit(failed ? 1 : 0);
