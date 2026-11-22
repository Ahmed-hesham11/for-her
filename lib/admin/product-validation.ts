// Client-safe product-form validation (imported by the "use client" product form AND re-checked server-side).
import type { ProductInput } from "@/lib/admin/products";

export const MAX_PURCHASE_PRICE = 9_999_999.99;

export const OPTION_ERROR_MESSAGES: Record<string, string> = {
  INVALID_PRODUCT: "المنتج غير موجود.",
  INVALID_COLOR_NAME: "اسم اللون مطلوب (حتى 60 حرفًا).",
  DUPLICATE_COLOR_NAME: "لا يمكن تكرار اسم اللون لنفس المنتج.",
  INVALID_SIZE_LABEL: "اسم المقاس مطلوب (حتى 30 حرفًا).",
  DUPLICATE_SIZE_LABEL: "لا يمكن تكرار المقاس لنفس المنتج.",
  SIZES_REQUIRED: "أضف مقاسًا واحدًا على الأقل أو اختر «لا» لخيار المقاسات.",
  INVALID_SUPPLIER: "أحد الموردين المحددين غير موجود.",
  DUPLICATE_SUPPLIER: "لا يمكن ربط نفس المورد بالمنتج أكثر من مرة.",
  INVALID_PURCHASE_PRICE: "سعر الشراء من المورد غير صالح.",
  INVALID_SUPPLIER_SKU: "Supplier SKU must be 100 characters or fewer.",
};

export function optionErrorMessage(message: string): string {
  return OPTION_ERROR_MESSAGES[message.split(":", 1)[0]] ?? message;
}

// Server-side check of the colors / sizes / suppliers part of a product. The
// form validates the same rules for fast feedback, but this is the one that
// counts — the browser is never trusted.
export function validateProductOptions(input: ProductInput): string | null {
  const colorNames = new Set<string>();
  for (const color of input.colors) {
    const name = color.name.trim();
    if (!name || name.length > 60) return OPTION_ERROR_MESSAGES.INVALID_COLOR_NAME;
    if (colorNames.has(name.toLowerCase())) return OPTION_ERROR_MESSAGES.DUPLICATE_COLOR_NAME;
    colorNames.add(name.toLowerCase());
  }

  if (input.has_sizes) {
    if (input.sizes.length === 0) return OPTION_ERROR_MESSAGES.SIZES_REQUIRED;
    const labels = new Set<string>();
    for (const size of input.sizes) {
      const label = size.label.trim();
      if (!label || label.length > 30) return OPTION_ERROR_MESSAGES.INVALID_SIZE_LABEL;
      if (labels.has(label.toLowerCase())) return OPTION_ERROR_MESSAGES.DUPLICATE_SIZE_LABEL;
      labels.add(label.toLowerCase());
    }
  }

  const supplierIds = new Set<string>();
  for (const supplier of input.suppliers) {
    if (!supplier.supplier_id) return OPTION_ERROR_MESSAGES.INVALID_SUPPLIER;
    if (supplierIds.has(supplier.supplier_id)) return OPTION_ERROR_MESSAGES.DUPLICATE_SUPPLIER;
    supplierIds.add(supplier.supplier_id);
    if (!Number.isFinite(supplier.purchase_price) || supplier.purchase_price < 0 || supplier.purchase_price > MAX_PURCHASE_PRICE) {
      return OPTION_ERROR_MESSAGES.INVALID_PURCHASE_PRICE;
    }
    if ((supplier.supplier_sku?.trim().length ?? 0) > 100) return OPTION_ERROR_MESSAGES.INVALID_SUPPLIER_SKU;
  }

  return null;
}
