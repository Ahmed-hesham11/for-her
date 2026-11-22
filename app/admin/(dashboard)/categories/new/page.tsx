import { CategoryForm } from "@/components/admin/category-form";
import { getTopLevelCategoryOptions } from "@/lib/admin/categories";

export default async function NewCategoryPage() {
  const parentOptions = await getTopLevelCategoryOptions();

  return (
    <div className="space-y-6">
      <div>
        <p className="text-[0.7rem] uppercase tracking-[0.22em] text-[#8a7c78]">الكتالوج</p>
        <h1 className="brand-serif text-[2.6rem] leading-none text-[#1d1918]">إضافة فئة</h1>
      </div>

      <CategoryForm parentOptions={parentOptions} />
    </div>
  );
}
