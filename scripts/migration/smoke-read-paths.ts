// Smoke-checks the ported read paths against a LOCAL migrated database and compares with the Supabase audit numbers.
// Usage: DATABASE_URL=mysql://root:pw@127.0.0.1:3307/forher_dev npx tsx --tsconfig tests/tsconfig.json scripts/migration/smoke-read-paths.ts
// Prints counts only (no PII).
import { closePool } from "../../lib/db";
import { getAdminKpis, getDashboardOverview, getRevenueProfitByRange } from "../../lib/admin/data";
import { getAdminOrders, getAdminOrderById } from "../../lib/admin/orders";
import { getAdminProducts, getAdminProductById, getAdminProductOptions, getAdminProductCounts } from "../../lib/admin/products";
import { getAdminCategories } from "../../lib/admin/categories";
import { getAdminCustomers } from "../../lib/admin/customers";
import { getAdminUsers } from "../../lib/admin/users";
import { getAdminSuppliers } from "../../lib/admin/suppliers";
import { getAdminCoupons } from "../../lib/admin/coupons";
import { getAdminShippingRates } from "../../lib/admin/shipping";
import { getAdminPurchases } from "../../lib/admin/purchases";
import { getCategories, getProducts, getProductsPage, getBestSellers, getSearchIndex, getActiveProductIds } from "../../lib/storefront-data-server";

const results: [string, unknown][] = [];
const rec = (k: string, v: unknown) => { results.push([k, v]); console.log(k.padEnd(34), JSON.stringify(v)); };

async function main() {
  const kpis = await getAdminKpis();
  rec("kpis (exp orders 286, products 2148, customers 731)", kpis);
  const counts = await getAdminProductCounts();
  rec("product counts (exp 2037/111)", counts);
  const cats = await getAdminCategories();
  rec("admin categories (exp 72)", { n: cats.categories.length, err: cats.error, withProducts: cats.categories.filter((c) => c.product_count > 0).length });
  const prods = await getAdminProducts({ pageSize: 5 });
  rec("admin products (exp total 2148)", { total: prods.total, err: prods.error, first: prods.products[0] && { keys: Object.keys(prods.products[0]).length, imagesIsArray: Array.isArray(prods.products[0].images), priceType: typeof prods.products[0].selling_price, createdAt: prods.products[0].created_at } });
  const low = await getAdminProducts({ stock: "low", pageSize: 5 });
  rec("low stock products", { total: low.total, err: low.error });
  if (prods.products[0]) {
    const one = await getAdminProductById(prods.products[0].id);
    const opts = await getAdminProductOptions(prods.products[0].id);
    rec("product by id/options", { found: !!one, colors: opts.colors.length, sizes: opts.sizes.length, suppliers: opts.suppliers.length });
  }
  const orders = await getAdminOrders({ pageSize: 5 });
  rec("admin orders (exp total 286)", { total: orders.total, err: orders.error, n: orders.orders.length, sample: orders.orders[0] && { created_at: orders.orders[0].created_at, total: typeof orders.orders[0].total_amount, item_count: orders.orders[0].item_count, confirmed: typeof orders.orders[0].confirmed } });
  if (orders.orders[0]) {
    const detail = await getAdminOrderById(orders.orders[0].id);
    rec("order detail", { items: detail?.items.length, hasImage: detail?.items.some((i) => i.image_url) });
  }
  const search = await getAdminOrders({ search: "#323", pageSize: 5 });
  rec("order search #323", { total: search.total, err: search.error });
  const customers = await getAdminCustomers({ pageSize: 5 });
  rec("customers (exp 731)", { total: customers.total, err: customers.error });
  const users = await getAdminUsers({ role: "admin" });
  rec("admin users (exp 13)", { total: users.total, err: users.error });
  rec("suppliers (exp 87)", { n: (await getAdminSuppliers()).suppliers.length });
  rec("suppliers search", { n: (await getAdminSuppliers("a")).suppliers.length });
  rec("coupons (exp 4)", { n: (await getAdminCoupons()).coupons.length });
  rec("shipping (exp 27)", { n: (await getAdminShippingRates()).rates.length });
  rec("purchases (exp 0)", { total: (await getAdminPurchases()).total });
  const dash = await getDashboardOverview({ from: "2026-10-01", to: "2026-11-19" });
  rec("dashboard (exp totalRevenue 297981.25)", { errors: dash.errors, totalRevenue: dash.kpis.totalRevenue, range: dash.rangeTotals, status: dash.orderStatusCounts, top: dash.topSellingProducts.length, low: dash.lowStockProducts.length });
  const profit = await getRevenueProfitByRange("2026-11-19", "2026-11-01");
  rec("profit reversed range (19 days)", { days: profit.length });
  const sCats = await getCategories();
  rec("storefront categories (exp 72)", { n: sCats.length, firstSlug: sCats[0]?.slug });
  const sProds = await getProducts();
  rec("storefront catalog (exp 2037 active)", { n: sProds.length, withColors: sProds.filter((p) => p.colors?.length).length });
  const page = await getProductsPage({ categoryIds: null, sort: "newest", page: 1, pageSize: 24 });
  rec("storefront page 1", { n: page.products.length, total: page.total });
  const far = await getProductsPage({ categoryIds: null, sort: "price_asc", page: 9999, pageSize: 24 });
  rec("storefront page past end", { n: far.products.length, page: far.page });
  rec("best sellers", { n: (await getBestSellers(5)).length });
  rec("search index (exp 2037)", { n: (await getSearchIndex()).length });
  rec("active product ids (exp 2037)", { n: (await getActiveProductIds()).length });
}
main().catch((e) => { console.error("SMOKE FAILED:", e instanceof Error ? e.message : e); process.exitCode = 1; }).finally(() => closePool());
