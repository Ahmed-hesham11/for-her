import { ProductForm } from "@/components/admin/product-form";
import { getCategoryOptions, getSupplierOptions } from "@/lib/admin/products";

export default async function NewProductPage() {
  const [categories, suppliers] = await Promise.all([getCategoryOptions(), getSupplierOptions()]);

  return (
    <div className="space-y-6">
      <div>
        <p className="text-[0.7rem] uppercase tracking-[0.22em] text-[#8a7c78]">الكتالوج</p>
        <h1 className="brand-serif text-[2.6rem] leading-none text-[#1d1918]">إضافة منتج</h1>
      </div>

      <ProductForm categories={categories} suppliers={suppliers} />
    </div>
  );
}
