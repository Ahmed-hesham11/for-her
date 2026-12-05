"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useLiveSearch } from "@/components/use-live-search";
import { ORDER_STATUSES, PAYMENT_STATUSES } from "@/lib/admin/order-constants";
import { ProductFilterPicker } from "@/components/admin/product-filter-picker";
import type { CategoryTreeOption, ProductImageOption } from "@/lib/admin/products";
import { ORDER_STATUS_LABELS_AR, PAYMENT_STATUS_LABELS_AR } from "@/lib/admin/status-labels-ar";

const SELECT_CLASS = "rounded-full border border-[#e4d4cd] bg-white px-4 py-2 text-sm text-[#2f2725] outline-none focus:border-[#c8a78f]";

// Local calendar date, not UTC — toISOString() would roll over a day early
// for anyone west of UTC, letting "today" slip into the disabled range.
function todayIso(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

export function OrderFilters({ categories, products }: { categories: CategoryTreeOption[]; products: ProductImageOption[] }) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { value: search, setValue: setSearch, flush } = useLiveSearch();
  const from = searchParams.get("from") ?? "";
  const to = searchParams.get("to") ?? "";
  const today = todayIso();

  function updateParam(key: string, value: string) {
    const params = new URLSearchParams(searchParams.toString());
    if (value) params.set(key, value);
    else params.delete(key);
    params.delete("page");
    router.push(`${pathname}?${params.toString()}`);
  }

  // Picking a product and typing a free product-name search are mutually exclusive.
  function setProductFilter(productId: string, productText: string) {
    const params = new URLSearchParams(searchParams.toString());
    if (productId) params.set("product", productId); else params.delete("product");
    if (productText) params.set("product_q", productText); else params.delete("product_q");
    params.delete("page");
    router.push(`${pathname}?${params.toString()}`);
  }

  return (
    <div className="grid gap-3 sm:flex sm:flex-wrap sm:items-center">
      <form
        className="min-w-0 sm:min-w-[200px] sm:flex-1"
        onSubmit={(event) => {
          event.preventDefault();
          flush();
        }}
      >
        <input
          type="search"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder="ابحث برقم الطلب، اسم العميل، أو الهاتف..."
          className="w-full rounded-full border border-[#e4d4cd] bg-white px-4 py-2 text-sm outline-none placeholder:text-[#a89690] focus:border-[#c8a78f]"
        />
      </form>

      <select className={`${SELECT_CLASS} w-full sm:w-auto`} defaultValue={searchParams.get("status") ?? ""} onChange={(event) => updateParam("status", event.target.value)}>
        <option value="">كل الحالات</option>
        {ORDER_STATUSES.map((status) => (
          <option key={status} value={status}>{ORDER_STATUS_LABELS_AR[status] ?? status}</option>
        ))}
      </select>

      <select className={`${SELECT_CLASS} w-full sm:w-auto`} defaultValue={searchParams.get("category") ?? ""} onChange={(event) => updateParam("category", event.target.value)}>
        <option value="">كل الفئات</option>
        {categories.map((category) => (
          <option key={category.id} value={category.id}>{category.name}</option>
        ))}
      </select>

      <ProductFilterPicker products={products} value={searchParams.get("product") ?? ""} text={searchParams.get("product_q") ?? ""} onChange={(id, text) => setProductFilter(id, text)} />

      <select className={`${SELECT_CLASS} w-full sm:w-auto`} defaultValue={searchParams.get("payment") ?? ""} onChange={(event) => updateParam("payment", event.target.value)}>
        <option value="">كل طرق الدفع</option>
        {PAYMENT_STATUSES.map((status) => (
          <option key={status} value={status}>{PAYMENT_STATUS_LABELS_AR[status] ?? status}</option>
        ))}
      </select>

      <input
        type="date"
        defaultValue={from}
        max={to || today}
        onChange={(event) => updateParam("from", event.target.value)}
        className={`${SELECT_CLASS} w-full sm:w-auto`}
        aria-label="من تاريخ"
      />
      <input
        type="date"
        defaultValue={to}
        min={from || undefined}
        max={today}
        onChange={(event) => updateParam("to", event.target.value)}
        className={`${SELECT_CLASS} w-full sm:w-auto`}
        aria-label="إلى تاريخ"
      />
    </div>
  );
}
