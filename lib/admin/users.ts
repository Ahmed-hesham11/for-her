import { BusinessError, db, withTransaction } from "@/lib/db";
import { likeTerm, normalizeRow, normalizeRows } from "@/lib/db/rows";

export type AdminUserRole = "customer" | "admin" | "super_admin";

export type AdminUser = {
  id: string;
  full_name: string;
  email: string | null;
  phone_1: string | null;
  role: AdminUserRole;
  created_at: string;
};

export type UserListParams = {
  search?: string;
  role?: string;
  page?: number;
  pageSize?: number;
};

export type UserListResult = {
  users: AdminUser[];
  total: number;
  page: number;
  pageSize: number;
  error: string | null;
};

export async function getAdminUsers(params: UserListParams = {}): Promise<UserListResult> {
  const page = Math.max(1, params.page ?? 1);
  const pageSize = Math.max(params.pageSize ?? 20, 1);

  try {
    const where: string[] = [];
    const values: unknown[] = [];
    if (params.role && params.role.trim()) { where.push("role = ?"); values.push(params.role); }
    const search = params.search?.trim();
    if (search) {
      where.push("(full_name LIKE ? OR email LIKE ? OR phone_1 LIKE ?)");
      const like = likeTerm(search);
      values.push(like, like, like);
    }
    const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const [rows, total] = await Promise.all([
      db.query<Record<string, unknown>>(
        `SELECT id, full_name, email, phone_1, role, created_at FROM profiles ${clause} ORDER BY created_at DESC, id LIMIT ? OFFSET ?`,
        [...values, pageSize, (page - 1) * pageSize]),
      db.queryOne<{ n: string | number }>(`SELECT COUNT(*) AS n FROM profiles ${clause}`, values),
    ]);
    return { users: normalizeRows<AdminUser>(rows), total: Number(total?.n ?? 0), page, pageSize, error: null };
  } catch (error) {
    return { users: [], total: 0, page, pageSize, error: error instanceof Error ? error.message : "DB_ERROR" };
  }
}

export async function getAdminUserById(id: string): Promise<AdminUser | null> {
  try {
    const row = await db.queryOne<Record<string, unknown>>("SELECT id, full_name, email, phone_1, role, created_at FROM profiles WHERE id = ?", [id]);
    return row ? normalizeRow<AdminUser>(row) : null;
  } catch {
    return null;
  }
}

// admin_set_user_role raises these as plain exception messages (see
// the former admin_set_user_role RPC) — map them to
// Arabic here so the dashboard doesn't surface a raw error code.
const ROLE_ERROR_MESSAGES: Record<string, string> = {
  INVALID_ROLE: "دور غير صالح.",
  SUPER_ADMIN_ONLY: "هذا الإجراء متاح للسوبر أدمن فقط.",
  CANNOT_CHANGE_OWN_ROLE: "لا يمكنك تغيير دورك الخاص.",
  USER_NOT_FOUND: "المستخدم غير موجود.",
  CANNOT_MODIFY_SUPER_ADMIN: "لا يمكن تغيير دور سوبر أدمن من هنا — غيّره يدويًا من قاعدة البيانات لو لازم.",
};

function mapRoleError(message: string): string {
  return ROLE_ERROR_MESSAGES[message] ?? "تعذّر تحديث الدور الآن.";
}

export async function setUserRole(
  actorId: string,
  targetId: string,
  newRole: "customer" | "admin",
): Promise<{ error: string | null }> {
  try {
    // Port of admin_set_user_role (same checks, same order, same error codes).
    await withTransaction(async (tx) => {
      if (!["customer", "admin"].includes(newRole)) throw new BusinessError("INVALID_ROLE");
      const actor = await tx.queryOne<{ role: string }>("SELECT role FROM profiles WHERE id = ?", [actorId]);
      if (actor?.role !== "super_admin") throw new BusinessError("SUPER_ADMIN_ONLY");
      if (actorId === targetId) throw new BusinessError("CANNOT_CHANGE_OWN_ROLE");
      const target = await tx.queryOne<{ role: string }>("SELECT role FROM profiles WHERE id = ? FOR UPDATE", [targetId]);
      if (!target) throw new BusinessError("USER_NOT_FOUND");
      if (target.role === "super_admin") throw new BusinessError("CANNOT_MODIFY_SUPER_ADMIN");
      await tx.execute("UPDATE profiles SET role = ?, updated_at = CURRENT_TIMESTAMP(3) WHERE id = ?", [newRole, targetId]);
    });
    return { error: null };
  } catch (error) {
    return { error: mapRoleError(error instanceof Error ? error.message : "") };
  }
}
