import { notFound } from "next/navigation";
import { ProductForm } from "@/components/admin/product-form";
import { getAdminProductById, getAdminProductOptions, getCategoryOptions, getSupplierOptions } from "@/lib/admin/products";
import { getAdminSupplierById } from "@/lib/admin/suppliers";

export default async function EditSupplierProductPage({
  params,
}: {
  params: Promise<{ id: string; productId: string }>;
}) {
  const { id: supplierId, productId } = await params;
  const [supplier, product, categories, suppliers, options] = await Promise.all([
    getAdminSupplierById(supplierId),
    getAdminProductById(productId),
    getCategoryOptions(),
    getSupplierOptions(),
    getAdminProductOptions(productId),
  ]);
  if (!supplier || !product) notFound();

  return (
    <div className="space-y-6">
      <div>
        <p className="text-[0.7rem] uppercase tracking-[0.22em] text-[#8a7c78]">{supplier.name}</p>
        <h1 className="brand-serif text-[2.6rem] leading-none text-[#1d1918]">{product.name}</h1>
      </div>
      <ProductForm
        productId={product.id}
        currentStock={product.stock_quantity}
        categories={categories}
        suppliers={suppliers}
        supplierContext={{ supplierId: supplier.id, supplierName: supplier.name }}
        initialProduct={{
          name: product.name,
          description: product.description ?? "",
          category_id: product.category_id,
          purchase_price: product.purchase_price,
          selling_price: product.selling_price,
          original_price: product.original_price,
          image_url: product.image_url ?? "",
          images: product.images,
          videos: product.videos,
          is_active: product.is_active,
          is_best_seller: product.is_best_seller,
          best_seller_order: product.best_seller_order,
          has_sizes: product.has_sizes,
          colors: options.colors,
          sizes: options.sizes,
          suppliers: options.suppliers,
        }}
      />
    </div>
  );
}
