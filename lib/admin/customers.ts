import { db } from "@/lib/db";
import { likeTerm, normalizeRow, normalizeRows } from "@/lib/db/rows";

export type AdminCustomer = {
  id: string;
  full_name: string;
  email: string;
  phone_1: string;
  governorate: string;
  created_at: string;
  order_count: number;
  total_spent: number;
};

export type AdminCustomerDetail = Omit<AdminCustomer, "governorate"> & {
  phone_2: string | null;
  governorate: string;
  address: string;
};

export type CustomerOrderSummary = {
  id: string;
  order_number: number | null;
  created_at: string;
  total_amount: number;
  status: string;
  payment_status: string;
};

export async function getAdminCustomers(
  params: { search?: string; page?: number; pageSize?: number } = {},
): Promise<{ customers: AdminCustomer[]; total: number; page: number; pageSize: number; error: string | null }> {
  const page = Math.max(1, params.page ?? 1);
  const pageSize = Math.max(params.pageSize ?? 20, 1);

  try {
    // Port of admin_list_customers: customers only, spend/orders exclude cancelled orders.
    const search = params.search?.trim();
    const where = search ? "AND (p.full_name LIKE ? OR p.email LIKE ?)" : "";
    const searchValues = search ? [likeTerm(search), likeTerm(search)] : [];
    const [rows, total] = await Promise.all([
      db.query<Record<string, unknown>>(
        `SELECT p.id, p.full_name, p.email, p.phone_1, p.governorate, p.created_at,
                COALESCE(s.order_count, 0) AS order_count, COALESCE(s.total_spent, 0) AS total_spent
           FROM profiles p
           LEFT JOIN (SELECT user_id, COUNT(*) AS order_count, SUM(total_amount) AS total_spent FROM orders WHERE status <> 'cancelled' GROUP BY user_id) s ON s.user_id = p.id
          WHERE p.role = 'customer' ${where}
          ORDER BY p.created_at DESC, p.id LIMIT ? OFFSET ?`,
        [...searchValues, pageSize, (page - 1) * pageSize]),
      db.queryOne<{ n: string | number }>(`SELECT COUNT(*) AS n FROM profiles p WHERE p.role = 'customer' ${where}`, searchValues),
    ]);

    return {
      customers: rows.map((row) => {
        const r = normalizeRow<AdminCustomer>(row);
        return { ...r, order_count: Number(row.order_count), total_spent: Number(row.total_spent) };
      }),
      total: Number(total?.n ?? 0),
      page,
      pageSize,
      error: null,
    };
  } catch (error) {
    return { customers: [], total: 0, page, pageSize, error: error instanceof Error ? error.message : "DB_ERROR" };
  }
}

export async function getAdminCustomerDetail(id: string): Promise<AdminCustomerDetail | null> {
  try {
    const row = await db.queryOne<Record<string, unknown>>(
      `SELECT p.id, p.full_name, p.email, p.phone_1, p.phone_2, p.governorate, p.address, p.created_at,
              COALESCE(s.order_count, 0) AS order_count, COALESCE(s.total_spent, 0) AS total_spent
         FROM profiles p
         LEFT JOIN (SELECT user_id, COUNT(*) AS order_count, SUM(total_amount) AS total_spent FROM orders WHERE user_id = ? AND status <> 'cancelled' GROUP BY user_id) s ON s.user_id = p.id
        WHERE p.id = ?`, [id, id]);
    if (!row) return null;
    const r = normalizeRow<AdminCustomerDetail>(row);
    return { ...r, order_count: Number(row.order_count), total_spent: Number(row.total_spent) };
  } catch {
    return null;
  }
}

export async function getCustomerOrders(userId: string): Promise<CustomerOrderSummary[]> {
  try {
    const rows = await db.query<Record<string, unknown>>(
      "SELECT id, order_number, created_at, total_amount, status, payment_status FROM orders WHERE user_id = ? ORDER BY created_at DESC", [userId]);
    return normalizeRows<CustomerOrderSummary>(rows);
  } catch {
    return [];
  }
}
