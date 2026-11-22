import { db } from "@/lib/db";
import { normalizeRows } from "@/lib/db/rows";
import { memo } from "@/lib/memo-cache";

export type OrderStatus = "pending" | "processing" | "shipped" | "delivered" | "cancelled";

export type AdminKpis = {
  totalRevenue: number;
  totalOrders: number;
  totalCustomers: number;
  totalProducts: number;
  pendingOrders: number;
  lowStockProducts: number;
  outOfStockProducts: number;
  activeProducts: number;
};

export type RevenueSummary = {
  today: number;
  last7Days: number;
  last30Days: number;
};

export type RevenueProfitDay = { day: string; revenue: number; cost: number; profit: number; ordersCount: number };

export type RangeTotals = { revenue: number; cost: number; profit: number; ordersCount: number };

export type RecentOrder = {
  id: string;
  order_number: number | null;
  customer_name: string;
  created_at: string;
  total_amount: number;
  payment_status: string;
  status: string;
};

export type OrderStatusCount = { status: OrderStatus; count: number };

export type LowStockProduct = {
  id: string;
  name: string;
  stock_quantity: number;
};

export type TopSellingProduct = {
  product_id: string;
  product_name: string;
  units_sold: number;
  revenue: number;
};

export type DashboardOverview = {
  kpis: AdminKpis;
  revenueSummary: RevenueSummary;
  revenueProfitByDay: RevenueProfitDay[];
  rangeTotals: RangeTotals;
  range: { from: string; to: string };
  recentOrders: RecentOrder[];
  orderStatusCounts: OrderStatusCount[];
  lowStockProducts: LowStockProduct[];
  topSellingProducts: TopSellingProduct[];
  errors: string[];
};

const ORDER_STATUSES: OrderStatus[] = ["pending", "processing", "shipped", "delivered", "cancelled"];

function trackError(errors: string[] | undefined, context: string, error: unknown) {
  if (!error) return;
  const message = error instanceof Error ? error.message : String(error);
  console.error(`[admin/data] ${context} failed:`, message);
  errors?.push(`${context}: ${message}`);
}

// Runs a query; on failure records the error (dashboard keeps rendering the other widgets) and returns the fallback.
async function safe<T>(errors: string[] | undefined, context: string, fallback: T, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    trackError(errors, context, error);
    return fallback;
  }
}

// Ports of admin_stock_summary + the order/customer counters.
export async function getAdminKpis(errors?: string[]): Promise<AdminKpis> {
  const [stock, orders, customers] = await Promise.all([
    safe(errors, "Stock summary", null, () =>
      db.queryOne<{ total: string | number; active: string | number | null; out_of_stock: string | number | null; low_stock: string | number | null }>(
        `SELECT COUNT(*) AS total, SUM(is_active = 1) AS active, SUM(stock_quantity <= 0) AS out_of_stock,
                SUM(stock_quantity > 0 AND stock_quantity <= 5) AS low_stock FROM products`)),
    safe(errors, "Orders count", null, () =>
      db.queryOne<{ total: string | number; pending: string | number | null }>("SELECT COUNT(*) AS total, SUM(status = 'pending') AS pending FROM orders")),
    safe(errors, "Total customers count", null, () =>
      db.queryOne<{ n: string | number }>("SELECT COUNT(*) AS n FROM profiles WHERE role = 'customer'")),
  ]);

  return {
    totalRevenue: 0,
    totalOrders: Number(orders?.total ?? 0),
    totalCustomers: Number(customers?.n ?? 0),
    totalProducts: Number(stock?.total ?? 0),
    pendingOrders: Number(orders?.pending ?? 0),
    activeProducts: Number(stock?.active ?? 0),
    outOfStockProducts: Number(stock?.out_of_stock ?? 0),
    lowStockProducts: Number(stock?.low_stock ?? 0),
  };
}

// Port of admin_revenue_summary (UTC day boundaries, like the Postgres version).
export async function getRevenueSummary(errors?: string[]): Promise<RevenueSummary> {
  const row = await safe(errors, "Revenue summary", null, () =>
    db.queryOne<{ today: string | null; d7: string | null; d30: string | null }>(
      `SELECT COALESCE(SUM(CASE WHEN created_at >= UTC_DATE() THEN total_amount END), 0) AS today,
              COALESCE(SUM(CASE WHEN created_at >= NOW(3) - INTERVAL 7 DAY THEN total_amount END), 0) AS d7,
              COALESCE(SUM(total_amount), 0) AS d30
         FROM orders WHERE status <> 'cancelled' AND created_at >= NOW(3) - INTERVAL 30 DAY`));
  return { today: Number(row?.today ?? 0), last7Days: Number(row?.d7 ?? 0), last30Days: Number(row?.d30 ?? 0) };
}

function eachDay(from: string, to: string): string[] {
  let start = Date.parse(`${from}T00:00:00Z`);
  let end = Date.parse(`${to}T00:00:00Z`);
  if (Number.isNaN(start) || Number.isNaN(end)) return [];
  if (start > end) [start, end] = [end, start]; // least()/greatest() like the RPC
  const days: string[] = [];
  for (let t = start; t <= end; t += 86_400_000) days.push(new Date(t).toISOString().slice(0, 10));
  return days;
}

// Port of admin_revenue_profit_by_range: one row per day (UTC) in the range, zero-filled.
export async function getRevenueProfitByRange(from: string, to: string, errors?: string[]): Promise<RevenueProfitDay[]> {
  const days = eachDay(from, to);
  if (days.length === 0) return [];
  const rows = await safe(errors, "Revenue & profit by range", [] as { day: string; revenue: string; cost: string | null; orders_count: string | number }[], () =>
    db.query(
      `SELECT DATE_FORMAT(o.created_at, '%Y-%m-%d') AS day, SUM(o.total_amount) AS revenue, COALESCE(SUM(items.cost), 0) AS cost, COUNT(*) AS orders_count
         FROM orders o
         LEFT JOIN (SELECT order_id, SUM(COALESCE(unit_cost, 0) * quantity) AS cost FROM order_items GROUP BY order_id) items ON items.order_id = o.id
        WHERE o.status <> 'cancelled' AND o.created_at >= ? AND o.created_at < ? + INTERVAL 1 DAY
        GROUP BY DATE_FORMAT(o.created_at, '%Y-%m-%d')`,
      [`${days[0]} 00:00:00`, `${days[days.length - 1]} 00:00:00`]));
  const byDay = new Map(rows.map((row) => [row.day, row]));
  return days.map((day) => {
    const row = byDay.get(day);
    const revenue = Number(row?.revenue ?? 0);
    const cost = Number(row?.cost ?? 0);
    return { day, revenue, cost, profit: Math.round((revenue - cost) * 100) / 100, ordersCount: Number(row?.orders_count ?? 0) };
  });
}

export async function getRecentOrders(limit = 8, errors?: string[]): Promise<RecentOrder[]> {
  const rows = await safe(errors, "Recent orders", [] as Record<string, unknown>[], () =>
    db.query<Record<string, unknown>>(
      "SELECT id, order_number, customer_name, created_at, total_amount, payment_status, status FROM orders ORDER BY created_at DESC, id LIMIT ?", [Math.max(1, limit)]));
  return normalizeRows<RecentOrder>(rows);
}

export async function getOrderStatusCounts(errors?: string[]): Promise<OrderStatusCount[]> {
  const rows = await safe(errors, "Order status counts", [] as { status: string; n: string | number }[], () =>
    db.query("SELECT status, COUNT(*) AS n FROM orders GROUP BY status"));
  const counts = new Map(rows.map((row) => [row.status, Number(row.n)]));
  return ORDER_STATUSES.map((status) => ({ status, count: counts.get(status) ?? 0 }));
}

export async function getLowStockProducts(limit = 8, errors?: string[]): Promise<LowStockProduct[]> {
  const rows = await safe(errors, "Low stock products", [] as Record<string, unknown>[], () =>
    db.query<Record<string, unknown>>("SELECT id, name, stock_quantity FROM products WHERE stock_quantity <= 5 ORDER BY stock_quantity ASC, id LIMIT ?", [Math.max(1, limit)]));
  return normalizeRows<LowStockProduct>(rows);
}

export async function getTopSellingProducts(limit = 5, errors?: string[]): Promise<TopSellingProduct[]> {
  const rows = await safe(errors, "Top selling products", [] as Record<string, unknown>[], () =>
    db.query<Record<string, unknown>>(
      `SELECT a.product_id, s.product_name, a.units_sold, a.revenue
         FROM (SELECT oi.product_id, SUM(oi.quantity) AS units_sold, SUM(oi.total_price) AS revenue
                 FROM order_items oi JOIN orders o ON o.id = oi.order_id
                WHERE o.status <> 'cancelled' AND oi.product_id IS NOT NULL GROUP BY oi.product_id) a
         JOIN (SELECT product_id, product_name FROM (
                 SELECT oi.product_id, oi.product_name,
                        ROW_NUMBER() OVER (PARTITION BY oi.product_id ORDER BY o.created_at DESC, oi.id) AS rn
                   FROM order_items oi JOIN orders o ON o.id = oi.order_id
                  WHERE o.status <> 'cancelled' AND oi.product_id IS NOT NULL) r WHERE rn = 1) s ON s.product_id = a.product_id
        ORDER BY a.units_sold DESC, a.product_id LIMIT ?`, [Math.max(1, limit)]));
  return rows.map((row) => ({
    product_id: String(row.product_id),
    product_name: String(row.product_name),
    units_sold: Number(row.units_sold),
    revenue: Number(row.revenue),
  }));
}

function isoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

// Sum of every order ever placed except cancelled ones (exact decimal sum computed by the database).
async function getAllTimeRevenue(errors?: string[]): Promise<number> {
  const row = await safe(errors, "All-time revenue", null, () =>
    db.queryOne<{ total: string | null }>("SELECT COALESCE(SUM(total_amount), 0) AS total FROM orders WHERE status <> 'cancelled'"));
  return Math.round(Number(row?.total ?? 0) * 100) / 100;
}

// Mirrors admin_revenue_profit_by_range's own defaults (today, and 13 days
// before it) so "no filter applied" looks identical to the old fixed
// 14-day chart.
function defaultRange(): { from: string; to: string } {
  const to = new Date();
  const from = new Date(to);
  from.setUTCDate(from.getUTCDate() - 13);
  return { from: isoDate(from), to: isoDate(to) };
}

// The dashboard runs ~8 database queries (some scan every order), so cache the
// result briefly: repeat visits and several admins at once reuse one load
// instead of each hammering the database until the request times out (504).
// Admin writes call clearMemoCache(), so edits still show up immediately.
export function getDashboardOverview(range?: { from?: string; to?: string }): Promise<DashboardOverview> {
  const today = isoDate(new Date());
  return memo(`admin:dashboard:${range?.from ?? ""}:${range?.to ?? ""}:${today}`, 60_000, () => loadDashboardOverview(range));
}

async function loadDashboardOverview(range?: { from?: string; to?: string }): Promise<DashboardOverview> {
  const errors: string[] = [];
  const defaults = defaultRange();
  const resolvedRange = { from: range?.from || defaults.from, to: range?.to || defaults.to };

  const [kpis, allTimeRevenue, revenueSummary, revenueProfitByDay, recentOrders, orderStatusCounts, lowStockProducts, topSellingProducts] = await Promise.all([
    getAdminKpis(errors),
    getAllTimeRevenue(errors),
    getRevenueSummary(errors),
    getRevenueProfitByRange(resolvedRange.from, resolvedRange.to, errors),
    getRecentOrders(8, errors),
    getOrderStatusCounts(errors),
    getLowStockProducts(8, errors),
    getTopSellingProducts(5, errors),
  ]);

  const rangeTotals = revenueProfitByDay.reduce<RangeTotals>(
    (totals, day) => ({
      revenue: totals.revenue + day.revenue,
      cost: totals.cost + day.cost,
      profit: totals.profit + day.profit,
      ordersCount: totals.ordersCount + day.ordersCount,
    }),
    { revenue: 0, cost: 0, profit: 0, ordersCount: 0 },
  );

  return {
    kpis: { ...kpis, totalRevenue: allTimeRevenue },
    revenueSummary,
    revenueProfitByDay,
    rangeTotals,
    range: resolvedRange,
    recentOrders,
    orderStatusCounts,
    lowStockProducts,
    topSellingProducts,
    errors,
  };
}
