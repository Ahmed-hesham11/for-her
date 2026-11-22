import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { appDbEnabled, appDbSkip, IDS, resetAppDb, TEST_URL } from "./helpers/app-db";

// REAL MariaDB tests for lib/meta-outbox-store.ts (port of claim_meta_events + the outbox trigger/constraints).
// Equivalent of tests/meta-outbox-sql.test.ts, which validated the Postgres migration.

type Store = typeof import("../lib/meta-outbox-store");
type Dbm = typeof import("../lib/db");
let store: Store;
let dbm: Dbm;

async function newOrder(userId: string | null = IDS.userA): Promise<string> {
  const id = crypto.randomUUID();
  await dbm.db.execute(
    "INSERT INTO orders (id, user_id, customer_name, phone_1, governorate, address, total_amount, subtotal) VALUES (?, ?, 'N', '1', 'Cairo', 'a', 100, 100)", [id, userId]);
  // Without the optional trigger (002_triggers.sql) the application enqueues the event itself; mirror that SQL for raw inserts.
  if (process.env.TEST_NO_TRIGGERS === "1" && userId) {
    await dbm.db.execute("INSERT IGNORE INTO meta_event_outbox (id, order_id, event_name, event_id, event_time) SELECT UUID(), id, 'Purchase', id, created_at FROM orders WHERE id = ?", [id]);
  }
  return id;
}
const row = (orderId: string) => dbm.db.queryOne<Record<string, unknown>>("SELECT * FROM meta_event_outbox WHERE order_id = ?", [orderId]);
const age = (orderId: string, col: "next_attempt_at" | "locked_until", seconds: number) =>
  dbm.db.execute(`UPDATE meta_event_outbox SET ${col} = ${col} - INTERVAL ? SECOND WHERE order_id = ?`, [seconds, orderId]);

describe("Meta outbox store on real MariaDB", { skip: appDbSkip }, () => {
  before(async () => {
    process.env.DATABASE_URL = TEST_URL;
    process.env.DB_POOL_SIZE = "12";
    await resetAppDb();
    dbm = await import("../lib/db");
    store = await import("../lib/meta-outbox-store");
  });
  after(async () => { if (appDbEnabled) await dbm.closePool(); });
  beforeEach(async () => {
    await dbm.db.execute("DELETE FROM meta_event_outbox");
    await dbm.db.execute("DELETE FROM orders");
  });

  test("a storefront order creates exactly one outbox row: event_id = order id, event_time = created_at, pending", async () => {
    const id = await newOrder();
    const r = await row(id);
    const o = await dbm.db.queryOne<{ created_at: string }>("SELECT created_at FROM orders WHERE id = ?", [id]);
    assert.equal(r?.event_name, "Purchase");
    assert.equal(r?.event_id, id);
    assert.equal(r?.status, "pending");
    assert.equal(r?.event_time, o?.created_at);
    assert.equal((await dbm.db.query("SELECT id FROM meta_event_outbox")).length, 1);
  });

  test("manual/social orders without a user are not enqueued", async () => {
    const id = await newOrder(null);
    assert.equal(await row(id), null);
  });

  test("a rolled-back order leaves no outbox row (trigger runs inside the order's transaction)", async () => {
    const id = crypto.randomUUID();
    await assert.rejects(dbm.withTransaction(async (tx) => {
      await tx.execute("INSERT INTO orders (id, user_id, customer_name, phone_1, governorate, address) VALUES (?, ?, 'N', '1', 'Cairo', 'a')", [id, IDS.userA]);
      throw new Error("boom");
    }), (e: Error) => (e.cause as Error)?.message === "boom"); // withTransaction wraps non-business errors; the original is kept in .cause
    assert.equal(await row(id), null);
  });

  test("duplicates are impossible: UNIQUE(order_id, event_name)", async () => {
    const id = await newOrder();
    await assert.rejects(dbm.db.execute("INSERT INTO meta_event_outbox (id, order_id, event_name, event_id, event_time) VALUES (UUID(), ?, 'Purchase', 'x', NOW(3))", [id]), /DB_DUPLICATE_ENTRY/);
  });

  test("claim leases each due event once; a second worker gets nothing; attempts/lease/locked_until are set", async () => {
    const id = await newOrder();
    const first = await store.mariaOutboxStore.claim(10, 180, id);
    assert.equal(first.length, 1);
    assert.equal(first[0].attempts, 1);
    assert.match(String(first[0].lease_token), /^[0-9a-f-]{36}$/);
    assert.equal((await store.mariaOutboxStore.claim(10, 180, id)).length, 0);
    const r = await row(id);
    assert.equal(r?.status, "processing");
    assert.ok(r?.locked_until && r.last_attempt_at);
    assert.ok(typeof first[0].event_time === "string" && first[0].event_time.endsWith("Z"), "event_time is ISO UTC for the Meta payload");
  });

  test("SKIP LOCKED: 8 concurrent workers over 20 due events claim every event exactly once (no overlap, none lost)", async () => {
    for (let i = 0; i < 20; i++) await newOrder();
    const results = await Promise.all(Array.from({ length: 8 }, () => store.mariaOutboxStore.claim(5, 180)));
    const ids = results.flat().map((r) => r.id);
    assert.equal(ids.length, 20);
    assert.equal(new Set(ids).size, 20, "an event was handed to two workers");
    const tokens = new Set(results.flat().map((r) => r.lease_token));
    assert.equal(tokens.size, 20, "each claim has its own lease token");
  });

  test("a crashed worker's expired lease is reclaimed with a NEW token; the stale worker cannot overwrite it", async () => {
    const id = await newOrder();
    const [stale] = await store.mariaOutboxStore.claim(10, 180, id);
    assert.equal((await store.mariaOutboxStore.claim(10, 180, id)).length, 0, "lease still held");
    await age(id, "locked_until", 181);
    const [fresh] = await store.mariaOutboxStore.claim(10, 180, id);
    assert.notEqual(fresh.lease_token, stale.lease_token);
    assert.equal(fresh.attempts, 2);
    assert.equal(await store.mariaOutboxStore.markFailed(stale, "LATE"), false);
    assert.equal(await store.mariaOutboxStore.markSent(stale), false);
    assert.equal((await row(id))?.status, "processing", "the newer lease is untouched");
    assert.equal(await store.mariaOutboxStore.markSent(fresh), true);
    const r = await row(id);
    assert.equal(r?.status, "sent");
    assert.ok(r?.sent_at);
    assert.equal(r?.lease_token, null);
    assert.equal(r?.locked_until, null);
  });

  test("retries wait for next_attempt_at; sent/failed are never claimed; the orderId filter is honoured", async () => {
    const a = await newOrder(); const b = await newOrder(); const c = await newOrder();
    const [ra] = await store.mariaOutboxStore.claim(10, 180, a);
    assert.equal(await store.mariaOutboxStore.markRetry(ra, new Date(Date.now() + 120_000), "HTTP_500"), true);
    assert.equal((await store.mariaOutboxStore.claim(10, 180, a)).length, 0, "not due yet");
    await age(a, "next_attempt_at", 121);
    assert.equal((await store.mariaOutboxStore.claim(10, 180, a)).length, 1, "due after the delay");

    const [rb] = await store.mariaOutboxStore.claim(10, 180, b);
    await store.mariaOutboxStore.markFailed(rb, "HTTP_400_CODE_100");
    assert.equal((await row(b))?.status, "failed");
    assert.equal((await row(b))?.last_error, "HTTP_400_CODE_100");
    const all = await store.mariaOutboxStore.claim(10, 180);
    assert.deepEqual(all.map((r) => r.order_id), [c], "only the untouched pending event is claimable");
  });

  test("saveContext only fills an EMPTY context on a still-pending event (JSON round-trip incl. Arabic)", async () => {
    const id = await newOrder();
    await store.mariaOutboxStore.saveContext(id, { source_url: "https://shop/checkout", client_ip: "1.2.3.4", em: "اختبار" } as never);
    const r1 = await row(id);
    assert.deepEqual(JSON.parse(String(r1?.context)), { source_url: "https://shop/checkout", client_ip: "1.2.3.4", em: "اختبار" });
    await store.mariaOutboxStore.saveContext(id, { source_url: "https://evil" } as never);
    assert.equal(JSON.parse(String((await row(id))?.context)).source_url, "https://shop/checkout", "a replay must not overwrite");
    const [claimed] = await store.mariaOutboxStore.claim(10, 180, id);
    assert.deepEqual(claimed.context, { source_url: "https://shop/checkout", client_ip: "1.2.3.4", em: "اختبار" }, "claim returns the context parsed as an object");
    await store.mariaOutboxStore.saveContext(id, { source_url: "https://late" } as never);
    assert.equal(JSON.parse(String((await row(id))?.context)).source_url, "https://shop/checkout", "no change once processing");
  });

  test("loadOrder returns the saved snapshot (exact numbers) from orders + order_items", async () => {
    const id = await newOrder();
    await dbm.db.execute("UPDATE orders SET total_amount = 540.50 WHERE id = ?", [id]);
    await dbm.db.execute("INSERT INTO order_items (id, order_id, product_id, product_name, quantity, unit_price, total_price) VALUES (UUID(), ?, ?, 'P', 3, 180.17, 540.51)", [id, IDS.prodPlain]);
    const snap = await store.mariaOutboxStore.loadOrder(id);
    assert.equal(snap?.total_amount, 540.5);
    assert.deepEqual(snap?.items, [{ product_id: IDS.prodPlain, quantity: 3, unit_price: 180.17 }]);
    assert.equal(await store.mariaOutboxStore.loadOrder(crypto.randomUUID()), null);
  });

  test("runMetaOutbox leaves events untouched while Meta is not configured", async () => {
    const id = await newOrder();
    const saved = process.env.META_CAPI_ACCESS_TOKEN; delete process.env.META_CAPI_ACCESS_TOKEN;
    try {
      assert.deepEqual(await store.runMetaOutbox({ orderId: id }), { skipped: "META_NOT_CONFIGURED" });
    } finally { if (saved) process.env.META_CAPI_ACCESS_TOKEN = saved; }
    const r = await row(id);
    assert.equal(r?.status, "pending");
    assert.equal(Number(r?.attempts), 0);
  });
});
