import Link from "next/link";
import { notFound } from "next/navigation";
import { ProductForm } from "@/components/admin/product-form";
import { getCategoryOptions, getSupplierOptions } from "@/lib/admin/products";
import { getAdminSupplierById } from "@/lib/admin/suppliers";

export default async function NewSupplierProductPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const [supplier, categories, suppliers] = await Promise.all([
    getAdminSupplierById(id),
    getCategoryOptions(),
    getSupplierOptions(),
  ]);
  if (!supplier) notFound();

  return (
    <div className="space-y-6">
      <div>
        <Link href={`/admin/suppliers/${supplier.id}`} className="text-sm text-[#8a5a49] hover:underline">
          {supplier.name}
        </Link>
        <p className="mt-2 text-[0.7rem] uppercase tracking-[0.22em] text-[#8a7c78]">التوريد</p>
        <h1 className="brand-serif text-[2.6rem] leading-none text-[#1d1918]">إضافة منتج للمورد</h1>
      </div>
      <ProductForm
        categories={categories}
        suppliers={suppliers}
        supplierContext={{ supplierId: supplier.id, supplierName: supplier.name }}
      />
    </div>
  );
}
