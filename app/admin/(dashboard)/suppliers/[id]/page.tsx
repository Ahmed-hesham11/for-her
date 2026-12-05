import { notFound } from "next/navigation";
import Link from "next/link";
import { DashboardSection } from "@/components/admin/dashboard-section";
import { ErrorState } from "@/components/admin/empty-state";
import { SupplierForm } from "@/components/admin/supplier-form";
import { TerminateSupplierButton } from "@/components/admin/terminate-supplier-button";
import { SupplierProductsTable } from "@/components/admin/supplier-products-table";
import { getProductsSuppliedBySupplier } from "@/lib/admin/purchases";
import { getAdminSupplierById } from "@/lib/admin/suppliers";

export default async function EditSupplierPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const supplier = await getAdminSupplierById(id);
  if (!supplier) {
    notFound();
  }

  const suppliedProducts = await getProductsSuppliedBySupplier(id);

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <p className="text-[0.7rem] uppercase tracking-[0.22em] text-[#8a7c78]">التوريد</p>
          <h1 className="brand-serif text-[2.6rem] leading-none text-[#1d1918]">{supplier.name}</h1>
        </div>
        <Link
          href={`/admin/suppliers/${supplier.id}/products/new`}
          className="inline-flex items-center justify-center rounded-full bg-[#1d1a19] px-5 py-3 text-[0.72rem] font-semibold uppercase tracking-[0.18em] text-white transition hover:bg-[#332d2b]"
        >
          إضافة منتج للمورد
        </Link>
      </div>

      <SupplierForm
        supplierId={supplier.id}
        initialSupplier={{
          name: supplier.name,
          phone: supplier.phone ?? "",
          email: supplier.email ?? "",
          address: supplier.address ?? "",
          notes: supplier.notes ?? "",
          is_active: supplier.is_active,
        }}
      />

      <TerminateSupplierButton supplierId={supplier.id} supplierName={supplier.name} isActive={supplier.is_active} />

      {suppliedProducts.error ? (
        <ErrorState message={`تعذّر تحميل منتجات هذا المورد: ${suppliedProducts.error}`} />
      ) : (
        <DashboardSection title={`المنتجات التي يورّدها (${suppliedProducts.products.length})`}>
          <SupplierProductsTable supplierId={supplier.id} products={suppliedProducts.products} />
        </DashboardSection>
      )}
    </div>
  );
}
