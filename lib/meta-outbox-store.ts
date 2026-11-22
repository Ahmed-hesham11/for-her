import { db, withTransaction } from "@/lib/db";
import { marks, normalizeRows, toDb } from "@/lib/db/rows";
import { processOutbox, type OrderSnapshot, type OutboxRow, type OutboxStore, type OutboxSummary } from "@/lib/meta-outbox";
import { isMetaConfigured, sendMetaEvent, type OutboxContext } from "@/lib/meta-capi";
import { absoluteUrl } from "@/lib/site";

// MariaDB-backed OutboxStore. Server-only.

// Every state change is conditional on still holding the lease, so a worker
// whose lease expired can't overwrite the result of the worker that took over.
async function finish(row: OutboxRow, patch: { status: string; sent_at?: string | null; next_attempt_at?: string; last_error: string | null }) {
  const sets = ["status = ?", "lease_token = NULL", "locked_until = NULL", "last_error = ?"];
  const params: unknown[] = [patch.status, patch.last_error];
  if (patch.sent_at !== undefined) { sets.push("sent_at = ?"); params.push(patch.sent_at); }
  if (patch.next_attempt_at !== undefined) { sets.push("next_attempt_at = ?"); params.push(patch.next_attempt_at); }
  const res = await db.execute(
    `UPDATE meta_event_outbox SET ${sets.join(", ")} WHERE id = ? AND lease_token = ? AND status = 'processing'`,
    [...params, row.id, row.lease_token],
  );
  return res.affectedRows > 0;
}

export const mariaOutboxStore: OutboxStore = {
  // Port of claim_meta_events: lease of due events and of expired leases, FOR UPDATE SKIP LOCKED.
  // NOTE: the Postgres version used one query with OR + ORDER BY + LIMIT. In InnoDB that shape forces a filesort, which
  // locks EVERY matching row (not just the LIMIT rows), so the first worker starved all others. Two index-ordered queries
  // ((status, next_attempt_at) and (status, locked_until)) stop at the LIMIT and lock only the rows they return.
  async claim(limit, leaseSeconds, orderId) {
    return withTransaction(async (tx) => {
      const want = Math.max(Math.trunc(limit), 1);
      const byOrder = orderId ? " AND order_id = ?" : "";
      const extra = orderId ? [orderId] : [];
      const ids: string[] = (
        await tx.query<{ id: string }>(
          `SELECT id FROM meta_event_outbox WHERE status = 'pending' AND next_attempt_at <= NOW(3)${byOrder} ORDER BY next_attempt_at LIMIT ? FOR UPDATE SKIP LOCKED`,
          [...extra, want],
        )
      ).map((p) => p.id);
      if (ids.length < want) {
        const expired = await tx.query<{ id: string }>(
          `SELECT id FROM meta_event_outbox WHERE status = 'processing' AND locked_until < NOW(3)${byOrder} ORDER BY locked_until LIMIT ? FOR UPDATE SKIP LOCKED`,
          [...extra, want - ids.length],
        );
        ids.push(...expired.map((p) => p.id));
      }
      if (ids.length === 0) return [];
      await tx.execute(
        `UPDATE meta_event_outbox
            SET status = 'processing', lease_token = UUID(), locked_until = NOW(3) + INTERVAL ? SECOND,
                attempts = attempts + 1, last_attempt_at = NOW(3)
          WHERE id IN (${marks(ids.length)})`,
        [Math.trunc(leaseSeconds), ...ids],
      );
      const rows = await tx.query<Record<string, unknown>>(`SELECT * FROM meta_event_outbox WHERE id IN (${marks(ids.length)}) ORDER BY next_attempt_at`, ids);
      return normalizeRows<OutboxRow>(rows);
    });
  },

  async loadOrder(orderId): Promise<OrderSnapshot | null> {
    const order = await db.queryOne<Record<string, unknown>>(
      "SELECT id, user_id, total_amount, customer_name, phone_1, governorate FROM orders WHERE id = ?", [orderId]);
    if (!order) return null;
    // Saved order lines are the source of truth (product id and unit_price snapshot at order time).
    const items = await db.query<Record<string, unknown>>("SELECT product_id, quantity, unit_price FROM order_items WHERE order_id = ?", [orderId]);
    return {
      id: order.id as string,
      user_id: (order.user_id as string | null) ?? null,
      total_amount: Number(order.total_amount),
      customer_name: (order.customer_name as string | null) ?? null,
      phone_1: (order.phone_1 as string | null) ?? null,
      governorate: (order.governorate as string | null) ?? null,
      items: items.map((item) => ({
        product_id: (item.product_id as string | null) ?? null,
        quantity: Number(item.quantity),
        unit_price: Number(item.unit_price),
      })),
    };
  },

  markSent: (row) => finish(row, { status: "sent", sent_at: toDb(Date.now()), last_error: null }),
  markRetry: (row, nextAttemptAt, error) => finish(row, { status: "pending", next_attempt_at: toDb(nextAttemptAt), last_error: error }),
  markFailed: (row, error) => finish(row, { status: "failed", last_error: error }),

  async saveContext(orderId: string, context: OutboxContext) {
    // Only fills an empty context on a still-pending event, so a replayed
    // request can't overwrite it or touch an event already delivered.
    await db.execute(
      "UPDATE meta_event_outbox SET context = ? WHERE order_id = ? AND event_name = 'Purchase' AND status = 'pending' AND context IS NULL",
      [JSON.stringify(context), orderId],
    );
  },
};

// Entry point for the cron endpoint and the post-order fast path.
export async function runMetaOutbox(options: { limit?: number; orderId?: string } = {}): Promise<OutboxSummary | { skipped: string }> {
  // Unconfigured: leave events pending (no attempt consumed) until the token is set.
  if (!isMetaConfigured()) return { skipped: "META_NOT_CONFIGURED" };
  return processOutbox({ store: mariaOutboxStore, send: sendMetaEvent, fallbackSourceUrl: absoluteUrl("/checkout"), ...options });
}
