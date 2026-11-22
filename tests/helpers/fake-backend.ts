// In-memory stand-in for the outbox store (`store`, same OutboxStore contract as the MariaDB store in
// lib/meta-outbox-store.ts) and for the Meta Graph API (installed as globalThis.fetch).
// These tests exercise the DELIVERY LOGIC (lib/meta-outbox.ts). The real SQL (claim with SKIP LOCKED, leases,
// conditional updates, trigger) is tested against a real MariaDB in tests/meta-outbox-mariadb.test.ts.

import type { OrderSnapshot, OutboxRow, OutboxStore } from "../../lib/meta-outbox";
import type { OutboxContext } from "../../lib/meta-capi";

export type FakeOutboxRow = {
  id: string; order_id: string; event_name: string; event_id: string; event_time: string; status: string; attempts: number;
  next_attempt_at: string; lease_token: string | null; locked_until: string | null; last_attempt_at: string | null;
  sent_at: string | null; last_error: string | null; context: Record<string, unknown> | null; created_at: string;
};

export type MetaReply = { status: number; body?: unknown } | "timeout" | "network";

export class FakeBackend {
  orders = new Map<string, Record<string, unknown>>();
  orderItems: Record<string, unknown>[] = [];
  outbox: FakeOutboxRow[] = [];
  metaRequests: { url: string; body: { data: Record<string, unknown>[]; access_token?: string; test_event_code?: string } }[] = [];
  metaReplies: MetaReply[] = [];          // consumed in order; empty => 200
  requests: { method: string; url: string }[] = [];
  onMeta: (() => void) | null = null;      // called when a Meta request arrives (before it is answered)
  metaGate: Promise<void> | null = null;   // hold Meta responses until resolved
  clockOffsetMs = 0;                       // simulates time passing for leases / retries
  private seq = 0;

  now() { return Date.now() + this.clockOffsetMs; }
  advance(ms: number) { this.clockOffsetMs += ms; }

  // What the DB trigger + create_secure_order would produce for a storefront order.
  createOrder(opts: { id?: string; total: number; items: { product_id: string | null; quantity: number; unit_price: number }[]; userId?: string | null }) {
    const id = opts.id ?? `00000000-0000-4000-8000-${String(++this.seq).padStart(12, "0")}`;
    const createdAt = new Date(this.now()).toISOString();
    this.orders.set(id, { id, user_id: opts.userId === undefined ? "user-1" : opts.userId, total_amount: opts.total, customer_name: "Sara Ali", phone_1: "01012345678", governorate: "Cairo", created_at: createdAt });
    for (const item of opts.items) this.orderItems.push({ order_id: id, ...item });
    if (opts.userId !== null) this.enqueue(id, createdAt);
    return id;
  }

  enqueue(orderId: string, createdAt: string) {
    if (this.outbox.some((r) => r.order_id === orderId && r.event_name === "Purchase")) return; // unique(order_id,event_name)
    this.outbox.push({ id: `ob-${this.outbox.length + 1}`, order_id: orderId, event_name: "Purchase", event_id: orderId, event_time: createdAt, status: "pending", attempts: 0,
      next_attempt_at: createdAt, lease_token: null, locked_until: null, last_attempt_at: null, sent_at: null, last_error: null, context: null, created_at: createdAt });
  }

  store: OutboxStore = {
    claim: async (limit, leaseSeconds, orderId) => {
      const now = this.now();
      const due = this.outbox
        .filter((r) => (!orderId || r.order_id === orderId) &&
          ((r.status === "pending" && Date.parse(r.next_attempt_at) <= now) || (r.status === "processing" && Date.parse(r.locked_until ?? "") < now)))
        .slice(0, Math.max(limit, 1));
      for (const r of due) {
        r.status = "processing"; r.lease_token = `lease-${++this.seq}`; r.locked_until = new Date(now + leaseSeconds * 1000).toISOString();
        r.attempts += 1; r.last_attempt_at = new Date(now).toISOString();
      }
      return structuredClone(due) as unknown as OutboxRow[];
    },
    loadOrder: async (orderId): Promise<OrderSnapshot | null> => {
      const o = this.orders.get(orderId);
      if (!o) return null;
      return {
        id: o.id as string, user_id: (o.user_id as string | null) ?? null, total_amount: Number(o.total_amount), customer_name: (o.customer_name as string | null) ?? null,
        phone_1: (o.phone_1 as string | null) ?? null, governorate: (o.governorate as string | null) ?? null,
        items: this.orderItems.filter((i) => i.order_id === orderId).map((i) => ({ product_id: (i.product_id as string | null) ?? null, quantity: Number(i.quantity), unit_price: Number(i.unit_price) })),
      };
    },
    markSent: async (row) => this.finish(row, { status: "sent", sent_at: new Date(this.now()).toISOString(), last_error: null }),
    markRetry: async (row, nextAttemptAt, error) => this.finish(row, { status: "pending", next_attempt_at: nextAttemptAt.toISOString(), last_error: error }),
    markFailed: async (row, error) => this.finish(row, { status: "failed", last_error: error }),
    saveContext: async (orderId: string, context: OutboxContext) => {
      for (const r of this.outbox) if (r.order_id === orderId && r.event_name === "Purchase" && r.status === "pending" && r.context === null) r.context = context as unknown as Record<string, unknown>;
    },
  };

  // Conditional on still holding the lease — same rule as the SQL store.
  private finish(row: OutboxRow, patch: Partial<FakeOutboxRow>): boolean {
    const target = this.outbox.find((r) => r.id === row.id && r.lease_token === row.lease_token && r.status === "processing");
    if (!target) return false;
    Object.assign(target, patch, { lease_token: null, locked_until: null });
    return true;
  }

  install() {
    const original = globalThis.fetch;
    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => this.handle(String(input), init ?? {})) as typeof fetch;
    return () => { globalThis.fetch = original; };
  }

  private json(body: unknown, status = 200) {
    return new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  }

  private async handle(rawUrl: string, init: RequestInit): Promise<Response> {
    const method = (init.method ?? "GET").toUpperCase();
    const url = new URL(rawUrl);
    this.requests.push({ method, url: rawUrl });

    if (url.hostname === "graph.facebook.com") return this.handleMeta(rawUrl, init);

    return this.json({ message: `FakeBackend: unhandled ${method} ${rawUrl}` }, 500);
  }

  private async handleMeta(rawUrl: string, init: RequestInit): Promise<Response> {
    this.metaRequests.push({ url: rawUrl, body: JSON.parse(String(init.body)) });
    this.onMeta?.();
    if (this.metaGate) await this.metaGate;
    const reply = this.metaReplies.shift() ?? { status: 200, body: { events_received: 1 } };
    if (reply === "timeout") throw new DOMException("The operation timed out", "TimeoutError");
    if (reply === "network") throw new TypeError("fetch failed");
    return this.json(reply.body ?? {}, reply.status);
  }
}
