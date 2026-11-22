"use client";

import { uploadMedia } from "@/lib/admin/upload-client";
import { useRouter } from "next/navigation";
import { FormEvent, useState } from "react";
import type { CategoryTreeOption, ProductInput, ProductOption } from "@/lib/admin/products";
import { validateProductOptions } from "@/lib/admin/product-validation";
import { createProductAction, discardUploadsAction, updateProductAction } from "@/lib/admin/actions";
import {
  ImageListField,
  slotsFromMainAndExtras,
  splitMainAndExtras,
  uploadPendingSlots,
  type ImageSlot,
} from "@/components/admin/image-list-field";
import { ProductColorsField, type ColorDraft } from "@/components/admin/product-colors-field";
import { ProductSizesField, newSizeDraft, type SizeDraft } from "@/components/admin/product-sizes-field";
import { ProductSuppliersField } from "@/components/admin/product-suppliers-field";
import { ProductVideoField, type VideoSlot } from "@/components/admin/product-video-field";
import { ProductStockField } from "@/components/admin/product-stock-field";

const INPUT_CLASS = "w-full rounded-full border border-[#e4d4cd] bg-white px-4 py-3 text-sm outline-none focus:border-[#c8a78f]";
const LABEL_CLASS = "text-[0.72rem] text-[#7a6762]";

const DEFAULT_PRODUCT: ProductInput = {
  name: "",
  description: "",
  category_id: "",
  purchase_price: 0,
  selling_price: 0,
  original_price: null,
  image_url: "",
  images: [],
  videos: [],
  is_active: true,
  is_best_seller: false,
  best_seller_order: null,
  has_sizes: false,
  colors: [],
  sizes: [],
  suppliers: [],
};

function validate(fields: ProductInput): string | null {
  if (!fields.name.trim()) return "اسم المنتج مطلوب.";
  if (!fields.category_id) return "الفئة مطلوبة.";
  if (Number.isNaN(fields.purchase_price) || fields.purchase_price < 0) return "يجب أن يكون سعر الشراء 0 أو أكثر.";
  if (Number.isNaN(fields.selling_price) || fields.selling_price < 0) return "يجب أن يكون سعر البيع 0 أو أكثر.";
  if (fields.original_price !== null && (!Number.isFinite(fields.original_price) || fields.original_price <= fields.selling_price)) return "يجب أن يكون السعر الأصلي أكبر من سعر البيع.";
  if (fields.best_seller_order !== null && (!Number.isInteger(fields.best_seller_order) || fields.best_seller_order < 0)) {
    return "يجب أن يكون ترتيب عرض الأكثر مبيعًا رقمًا صحيحًا 0 أو أكثر.";
  }
  return null;
}

// Uploads videos still held as local files and returns slots with real URLs
// (empty ones dropped); new URLs are recorded in `uploaded` for cleanup.
async function uploadVideoSlots(slots: VideoSlot[], uploaded: string[]): Promise<VideoSlot[]> {
  const resolved: VideoSlot[] = [];
  for (const slot of slots) {
    if (slot.file) {
      const { url, error: uploadError } = await uploadMedia(slot.file, "products");
      if (uploadError || !url) throw new Error(uploadError ?? "تعذّر رفع الفيديو الآن.");
      uploaded.push(url);
      resolved.push({ ...slot, url, file: null });
    } else if (slot.url.trim()) {
      resolved.push(slot);
    }
  }
  return resolved;
}

export function ProductForm({
  categories,
  suppliers,
  initialProduct,
  productId,
  currentStock,
  supplierContext,
}: {
  categories: CategoryTreeOption[];
  suppliers: ProductOption[];
  initialProduct?: ProductInput;
  productId?: string;
  currentStock?: number;
  supplierContext?: { supplierId: string; supplierName: string };
}) {
  const router = useRouter();
  const [fields, setFields] = useState<ProductInput>(initialProduct ?? DEFAULT_PRODUCT);
  // The product's own images: the first is the main one (products.image_url),
  // the rest are its additional images (products.images).
  const [imageSlots, setImageSlots] = useState<ImageSlot[]>(() =>
    slotsFromMainAndExtras(initialProduct?.image_url ?? "", initialProduct?.images ?? []),
  );
  const [colorDrafts, setColorDrafts] = useState<ColorDraft[]>(() =>
    (initialProduct?.colors ?? []).map((color) => ({
      key: crypto.randomUUID(),
      id: color.id,
      name: color.name,
      slots: slotsFromMainAndExtras(color.image_url, color.images),
      videoSlots: color.videos.map((url) => ({ key: crypto.randomUUID(), url, file: null, previewUrl: null })),
    })),
  );
  const [hasSizes, setHasSizes] = useState(initialProduct?.has_sizes ?? false);
  const [sizeDrafts, setSizeDrafts] = useState<SizeDraft[]>(() =>
    (initialProduct?.sizes ?? []).map((size) => ({ key: crypto.randomUUID(), id: size.id, label: size.label })),
  );
  // Suppliers are just linked here; an already-linked supplier keeps the
  // purchase price it had (new links start at 0 — costs are entered on purchases).
  const [supplierIds, setSupplierIds] = useState<string[]>(() => {
    const ids = (initialProduct?.suppliers ?? []).map((row) => row.supplier_id);
    return supplierContext && !ids.includes(supplierContext.supplierId) ? [...ids, supplierContext.supplierId] : ids;
  });
  const existingSupplierPrices = new Map((initialProduct?.suppliers ?? []).map((row) => [row.supplier_id, row.purchase_price]));
  const existingSupplierSkus = new Map((initialProduct?.suppliers ?? []).map((row) => [row.supplier_id, row.supplier_sku ?? ""]));
  const [supplierPurchasePrice, setSupplierPurchasePrice] = useState(() =>
    initialProduct?.suppliers?.find((row) => row.supplier_id === supplierContext?.supplierId)?.purchase_price ?? 0,
  );
  const [supplierSku, setSupplierSku] = useState(() =>
    initialProduct?.suppliers?.find((row) => row.supplier_id === supplierContext?.supplierId)?.supplier_sku ?? "",
  );
  const [videoSlots, setVideoSlots] = useState<VideoSlot[]>(() =>
    (initialProduct?.videos ?? []).map((url) => ({ key: crypto.randomUUID(), url, file: null, previewUrl: null })),
  );
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [isSaving, setIsSaving] = useState(false);

  // Category is a two-step pick only when the chosen top-level category has
  // children (currently just Clothes) — every other category still saves
  // products.category_id directly, exactly as before this feature existed.
  const topLevelCategories = categories.filter((category) => !category.parent_id);
  const childrenOf = (parentId: string) => categories.filter((category) => category.parent_id === parentId);
  const [selectedTopId, setSelectedTopId] = useState(() => {
    const current = categories.find((category) => category.id === (initialProduct?.category_id ?? ""));
    if (!current) return "";
    return current.parent_id ?? current.id;
  });
  const subcategories = selectedTopId ? childrenOf(selectedTopId) : [];

  const update = <K extends keyof ProductInput>(key: K, value: ProductInput[K]) =>
    setFields((current) => ({ ...current, [key]: value }));

  const handleTopCategoryChange = (id: string) => {
    setSelectedTopId(id);
    const kids = childrenOf(id);
    // A category with subcategories can't be saved as-is — force an
    // explicit subcategory pick rather than leaving a stale/ambiguous value.
    update("category_id", kids.length > 0 ? "" : id);
  };

  // Builds the colors / sizes / suppliers part of the payload from the draft
  // state, checking it the same way the server will.
  const buildOptions = (): { error: string } | { suppliers: ProductInput["suppliers"] } => {
    for (const color of colorDrafts) {
      if (!color.name.trim()) return { error: "اسم اللون مطلوب لكل لون مضاف." };
      if (color.slots.length === 0) return { error: `أضف صورة واحدة على الأقل للون «${color.name.trim()}».` };
    }

    return {
      suppliers: supplierIds.map((id) => ({
        supplier_id: id,
        purchase_price: id === supplierContext?.supplierId ? supplierPurchasePrice : existingSupplierPrices.get(id) ?? 0,
        supplier_sku: id === supplierContext?.supplierId ? supplierSku : existingSupplierSkus.get(id) ?? null,
      })),
    };
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError("");
    setSuccess("");

    const validationError = validate(fields);
    if (validationError) {
      setError(validationError);
      return;
    }
    const options = buildOptions();
    if ("error" in options) {
      setError(options.error);
      return;
    }
    // An untouched placeholder row (added when "yes" is picked) isn't a size.
    const cleanSizes = sizeDrafts.filter((size) => size.label.trim() !== "");
    const optionsError = validateProductOptions({
      ...fields,
      has_sizes: hasSizes,
      colors: colorDrafts.map((color) => ({ name: color.name, image_url: "", images: [], videos: [] })),
      sizes: cleanSizes.map((size) => ({ label: size.label })),
      suppliers: options.suppliers,
    });
    if (optionsError) {
      setError(optionsError);
      return;
    }

    if (isSaving) return;
    setIsSaving(true);

    // Everything uploaded during this attempt — removed again if the save
    // fails, so a failed save doesn't strand files on the server.
    const uploaded: string[] = [];

    try {
      // Images only actually upload here, on save — not the moment they
      // were picked in the fields above.
      const resolvedImages = await uploadPendingSlots(imageSlots, uploaded);
      // Product videos and every color's images/videos upload in parallel; all
      // are awaited (allSettled) so files from the successful ones are still
      // recorded in `uploaded` for cleanup if one of them fails.
      const settled = await Promise.allSettled([
        uploadVideoSlots(videoSlots, uploaded),
        ...colorDrafts.map(async (color): Promise<ColorDraft> => {
          const [slots, colorVideoSlots] = await Promise.all([
            uploadPendingSlots(color.slots, uploaded),
            uploadVideoSlots(color.videoSlots, uploaded),
          ]);
          return { ...color, name: color.name.trim(), slots, videoSlots: colorVideoSlots };
        }),
      ]);
      const rejected = settled.find((result) => result.status === "rejected");
      if (rejected) throw (rejected as PromiseRejectedResult).reason;
      const [videosResult, ...colorResults] = settled as PromiseFulfilledResult<VideoSlot[] | ColorDraft>[];
      const resolvedVideoSlots = videosResult.value as VideoSlot[];
      const resolvedColors = colorResults.map((result) => result.value as ColorDraft);

      const { image_url, images } = splitMainAndExtras(resolvedImages);
      const submitFields: ProductInput = {
        ...fields,
        image_url,
        images,
        videos: resolvedVideoSlots.map((slot) => slot.url),
        has_sizes: hasSizes,
        colors: resolvedColors.map((color) => ({
          id: color.id,
          name: color.name,
          ...splitMainAndExtras(color.slots),
          videos: color.videoSlots.map((slot) => slot.url),
        })),
        sizes: hasSizes ? cleanSizes.map((size) => ({ id: size.id, label: size.label.trim() })) : [],
        suppliers: options.suppliers,
      };

      if (productId) {
        const result = await updateProductAction(productId, submitFields);
        if (result.error) throw new Error(result.error);
        // Colors/sizes just created now have real ids — keep them so the
        // next save updates them in place rather than recreating them.
        setFields(submitFields);
        setImageSlots(resolvedImages);
        setColorDrafts(resolvedColors.map((color, index) => ({ ...color, id: result.optionIds?.colorIds[index] ?? color.id })));
        setSizeDrafts(hasSizes ? cleanSizes.map((size, index) => ({ ...size, id: result.optionIds?.sizeIds[index] ?? size.id })) : []);
        setVideoSlots(resolvedVideoSlots);
        setSuccess("تم تحديث المنتج.");
        router.refresh();
      } else {
        const { id, error: createError } = await createProductAction(submitFields);
        if (createError || !id) throw new Error(createError ?? "تعذّر إنشاء المنتج.");
        router.push(supplierContext ? `/admin/suppliers/${supplierContext.supplierId}` : `/admin/products/${id}`);
      }
    } catch (submitError) {
      if (uploaded.length > 0) await discardUploadsAction(uploaded).catch(() => {});
      setError(submitError instanceof Error ? submitError.message : "تعذّر حفظ هذا المنتج الآن.");
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-5 rounded-[20px] border border-[#eadfd7] bg-[#fbf8f5] p-4 sm:p-6">
      <label className="block space-y-1.5 text-sm text-[#4e4442]">
        <span className={LABEL_CLASS}>اسم المنتج</span>
        <input value={fields.name} onChange={(event) => update("name", event.target.value)} className={INPUT_CLASS} required />
      </label>

      <label className="block space-y-1.5 text-sm text-[#4e4442]">
        <span className={LABEL_CLASS}>الوصف</span>
        <textarea rows={3} value={fields.description} onChange={(event) => update("description", event.target.value)} className="w-full rounded-[18px] border border-[#e4d4cd] bg-white px-4 py-3 text-sm outline-none focus:border-[#c8a78f]" />
      </label>

      <label className="block space-y-1.5 text-sm text-[#4e4442]">
        <span className={LABEL_CLASS}>الفئة</span>
        <select value={selectedTopId} onChange={(event) => handleTopCategoryChange(event.target.value)} className={INPUT_CLASS} required>
          <option value="">اختر فئة</option>
          {topLevelCategories.map((category) => (
            <option key={category.id} value={category.id}>{category.name}</option>
          ))}
        </select>
      </label>

      {subcategories.length > 0 ? (
        <label className="block space-y-1.5 text-sm text-[#4e4442]">
          <span className={LABEL_CLASS}>فئة فرعية للملابس</span>
          <select value={fields.category_id} onChange={(event) => update("category_id", event.target.value)} className={INPUT_CLASS} required>
            <option value="">اختر فئة فرعية</option>
            {subcategories.map((sub) => (
              <option key={sub.id} value={sub.id}>{sub.name}</option>
            ))}
          </select>
        </label>
      ) : null}

      <div className="grid gap-4 md:grid-cols-2">
        <label className="space-y-1.5 text-sm text-[#4e4442]">
          <span className={LABEL_CLASS}>سعر البيع</span>
          <input type="number" min="0" step="0.01" value={fields.selling_price} onChange={(event) => update("selling_price", Number(event.target.value))} className={INPUT_CLASS} required />
        </label>
        <label className="space-y-1.5 text-sm text-[#4e4442]">
          <span className={LABEL_CLASS}>السعر الأصلي (العرض)</span>
          <input type="number" min="0" step="0.01" value={fields.original_price ?? ""} onChange={(event) => update("original_price", event.target.value === "" ? null : Number(event.target.value))} placeholder="اتركه فارغًا إذا لم يكن ضمن عرض" className={INPUT_CLASS} />
        </label>
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        {productId ? (
          <ProductStockField productId={productId} currentStock={currentStock ?? 0} />
        ) : (
          <div className="space-y-1.5 text-sm text-[#4e4442]">
            <span className={LABEL_CLASS}>كمية المخزون</span>
            <div className="flex items-center rounded-full border border-[#e4d4cd] bg-[#f3ece6] px-4 py-3 text-sm text-[#5c524e]">
              0 في المخزون
            </div>
            <p className="text-xs text-[#8a7c78]">تبدأ المنتجات الجديدة من 0 — أضف المخزون عبر المشتريات بعد إنشاء هذا المنتج.</p>
          </div>
        )}
        <label className="space-y-1.5 text-sm text-[#4e4442]">
          <span className={LABEL_CLASS}>سعر الشراء الحالي</span>
          <input type="number" min="0" step="0.01" value={fields.purchase_price} onChange={(event) => update("purchase_price", Number(event.target.value))} className={INPUT_CLASS} required />
          <p className="text-xs text-[#8a7c78]">يتحدّث أيضًا تلقائيًا من آخر عملية شراء مستلمة لهذا المنتج عبر المشتريات.</p>
        </label>
      </div>

      {supplierContext ? (
        <section className="space-y-4 rounded-[16px] border border-[#eadfd7] bg-white/70 p-4">
          <div>
            <h2 className="text-sm font-semibold text-[#2b201d]">بيانات المورد</h2>
            <p className="mt-1 text-xs text-[#8a7c78]">سعر المورد منفصل عن سعر التكلفة الحالي للمنتج وسعر البيع للعميل.</p>
          </div>
          <div className="grid gap-4 md:grid-cols-2">
            <div className="space-y-1.5 text-sm text-[#4e4442]">
              <span className={LABEL_CLASS}>المورد</span>
              <div className="rounded-full border border-[#e4d4cd] bg-[#f3ece6] px-4 py-3">{supplierContext.supplierName}</div>
            </div>
            <label className="space-y-1.5 text-sm text-[#4e4442]">
              <span className={LABEL_CLASS}>سعر الشراء من هذا المورد (ج.م)</span>
              <input
                type="number"
                min="0"
                step="0.01"
                value={supplierPurchasePrice}
                onChange={(event) => setSupplierPurchasePrice(Number(event.target.value))}
                className={INPUT_CLASS}
                required
              />
            </label>
          </div>
          <label className="block space-y-1.5 text-sm text-[#4e4442]">
            <span className={LABEL_CLASS}>رمز المنتج لدى المورد (اختياري)</span>
            <input
              value={supplierSku}
              onChange={(event) => setSupplierSku(event.target.value)}
              maxLength={100}
              className={INPUT_CLASS}
            />
          </label>
          <ProductSuppliersField suppliers={suppliers} selectedIds={supplierIds} onChange={setSupplierIds} disabled />
        </section>
      ) : (
        <ProductSuppliersField suppliers={suppliers} selectedIds={supplierIds} onChange={setSupplierIds} disabled={isSaving} />
      )}

      <ImageListField
        label="صور المنتج"
        hint="أول صورة هي الصورة الرئيسية، ويمكنك إعادة ترتيب الصور أو استبدالها أو حذفها."
        slots={imageSlots}
        onChange={setImageSlots}
        disabled={isSaving}
      />

      <ProductColorsField colors={colorDrafts} onChange={setColorDrafts} disabled={isSaving} />

      <ProductSizesField
        hasSizes={hasSizes}
        onHasSizesChange={(value) => {
          setHasSizes(value);
          if (value && sizeDrafts.length === 0) setSizeDrafts([newSizeDraft()]);
        }}
        sizes={sizeDrafts}
        onChange={setSizeDrafts}
        disabled={isSaving}
      />

      <ProductVideoField slots={videoSlots} onChange={setVideoSlots} />

      <label className="flex items-center gap-3 text-sm text-[#524947]">
        <input type="checkbox" checked={fields.is_active} onChange={(event) => update("is_active", event.target.checked)} className="h-4 w-4 accent-[#1d1a19]" />
        <span>نشط (مرئي للعملاء)</span>
      </label>

      <div className="grid gap-4 rounded-[16px] border border-[#eadfd7] bg-white p-4 md:grid-cols-2 md:items-end">
        <label className="flex items-center gap-3 text-sm text-[#524947]">
          <input type="checkbox" checked={fields.is_best_seller} onChange={(event) => update("is_best_seller", event.target.checked)} className="h-4 w-4 accent-[#1d1a19]" />
          <span>الأكثر مبيعًا (يظهر في الصفحة الرئيسية)</span>
        </label>
        <label className="space-y-1.5 text-sm text-[#4e4442]">
          <span className={LABEL_CLASS}>ترتيب العرض (اختياري)</span>
          <input
            type="number"
            min="0"
            step="1"
            value={fields.best_seller_order ?? ""}
            onChange={(event) => update("best_seller_order", event.target.value === "" ? null : Number(event.target.value))}
            placeholder="الأقل يظهر أولاً"
            disabled={!fields.is_best_seller}
            className={`${INPUT_CLASS} disabled:cursor-not-allowed disabled:opacity-50`}
          />
        </label>
      </div>

      {error ? <p role="alert" className="rounded-2xl border border-[#f1c9c0] bg-[#fff5f3] px-3 py-2 text-sm text-[#7a3a32]">{error}</p> : null}
      {success ? <p className="rounded-2xl border border-[#cbe6d5] bg-[#eefaf3] px-3 py-2 text-sm text-[#1e5b3d]">{success}</p> : null}

      <button
        type="submit"
        disabled={isSaving}
        className="rounded-full bg-[#1d1a19] px-6 py-3 text-[0.72rem] font-semibold uppercase tracking-[0.18em] text-white transition hover:bg-[#332d2b] disabled:cursor-not-allowed disabled:opacity-70"
      >
        {isSaving ? "جارٍ الحفظ..." : productId ? "حفظ التغييرات" : "إضافة منتج"}
      </button>
    </form>
  );
}
