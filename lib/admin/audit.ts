import { db } from "@/lib/db";
import { newId, normalizeRows } from "@/lib/db/rows";

// Arabic display labels for admin_audit_log.entity_type — the stored value
// is never translated, only what's shown in the Users detail page is.
export const AUDIT_ENTITY_LABELS_AR: Record<string, string> = {
  product: "منتج",
  category: "فئة",
  coupon: "كوبون",
  supplier: "مورد",
  purchase: "عملية شراء",
  shipping_rate: "سعر شحن",
  order: "طلب",
  user: "مستخدم",
  image: "صورة",
  video: "فيديو",
};

export type AuditLogEntry = {
  id: string;
  action: string;
  entity_type: string;
  entity_id: string | null;
  summary: string;
  created_at: string;
};

// Called from lib/admin/actions.ts right after a write succeeds — never
// before, so a logging failure cannot be mistaken for the write itself
// failing. A logging failure here is swallowed (logged to the server console) rather than thrown, since losing
// one audit row is far less disruptive than failing the admin action that triggered it.
export async function logAdminAction(
  actor: { id: string; full_name: string; role: string },
  entry: { action: string; entity_type: string; entity_id: string | null; summary: string },
): Promise<void> {
  // Fire-and-forget: the audit row is written in the background so every admin
  // action returns one round trip sooner instead of waiting on a log insert.
  void db
    .execute(
      "INSERT INTO admin_audit_log (id, actor_id, actor_name, actor_role, action, entity_type, entity_id, summary) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      [newId(), actor.id, actor.full_name || "—", actor.role, entry.action, entry.entity_type, entry.entity_id, entry.summary],
    )
    .catch((error: unknown) => console.error("admin_audit_log insert failed:", error instanceof Error ? error.message : error));
}

export async function getAdminAuditLog(
  params: { actorId: string; page?: number; pageSize?: number },
): Promise<{ entries: AuditLogEntry[]; total: number; page: number; pageSize: number; error: string | null }> {
  const page = Math.max(1, params.page ?? 1);
  const pageSize = params.pageSize ?? 30;
  const offset = (page - 1) * pageSize;

  try {
    const [rows, totals] = await Promise.all([
      db.query<Record<string, unknown>>(
        "SELECT id, action, entity_type, entity_id, summary, created_at FROM admin_audit_log WHERE actor_id = ? ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?",
        [params.actorId, pageSize, offset]),
      db.queryOne<{ n: string | number }>("SELECT COUNT(*) AS n FROM admin_audit_log WHERE actor_id = ?", [params.actorId]),
    ]);
    return { entries: normalizeRows<AuditLogEntry>(rows), total: Number(totals?.n ?? 0), page, pageSize, error: null };
  } catch (error) {
    return { entries: [], total: 0, page, pageSize, error: error instanceof Error ? error.message : "DB_ERROR" };
  }
}
