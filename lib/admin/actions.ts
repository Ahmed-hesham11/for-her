"use server";

// Every admin write now goes through this file instead of the browser
// talking to Postgres directly with the anon key. Each action re-checks
// requireAdmin() itself (never trust that the calling page already did),
// then delegates to the lib/admin/*.ts data functions (MariaDB via lib/db).
// There is no row-level security any more: this re-check (and the explicit
// role checks inside each data function) IS the authorization boundary.
//
// Every action also writes one row to admin_audit_log (via logAdminAction)
// right after its write succeeds — this is the single place every admin
// mutation passes through, so it's also the single place to log from. A
// failed write is never logged; a few actions that only have an id to work
// with (e.g. toggling a product by id) fetch a display name first so the
// log reads as a sentence instead of a bare uuid.

import { unlink } from "node:fs/promises";
import { revalidatePath, revalidateTag } from "next/cache";
import { requireAdmin, requireSuperAdmin } from "@/lib/admin/auth";
import { logAdminAction } from "@/lib/admin/audit";
import { createCategory, reorderCategories, updateCategory, type CategoryInput } from "@/lib/admin/categories";
import { createCoupon, updateCoupon, deleteCoupon, type CouponInput } from "@/lib/admin/coupons";
import {
  createManualOrder,
  updateOrderConfirmed,
  updateOrderPrinted,
  updateOrderStatus,
  updatePaymentStatus,
  type ManualOrderInput,
} from "@/lib/admin/orders";
import { createProduct, updateProduct, setProductActive, setProductStock, type ProductInput } from "@/lib/admin/products";
import { createPurchase, type NewPurchaseItem } from "@/lib/admin/purchases";
import { updateShippingRates } from "@/lib/admin/shipping";
import { ORDER_STATUS_LABELS_AR, PAYMENT_STATUS_LABELS_AR } from "@/lib/admin/status-labels-ar";
import { createSupplier, restoreSupplier, terminateSupplier, updateSupplier, type SupplierInput } from "@/lib/admin/suppliers";
import { setUserRole } from "@/lib/admin/users";
import { db } from "@/lib/db";
import { clearMemoCache } from "@/lib/memo-cache";
import { saveShippingMessage } from "@/lib/store-settings";
import { resolveUploadPath, UPLOADS_READ_ONLY } from "@/lib/uploads";

// The storefront caches its catalog for 60s; drop that cache right after an
// admin change so the shop and the admin panel never disagree.
function refreshStorefront() {
  clearMemoCache();
  revalidateTag("storefront-catalog");
  revalidatePath("/", "layout");
}

// Tables the generic ActiveToggle is allowed to touch — an explicit
// allowlist rather than trusting whatever string a caller passes in.
const TOGGLEABLE_TABLES = new Set(["categories", "suppliers"]);
const TOGGLEABLE_TABLE_LABELS_AR: Record<string, string> = { categories: "الفئة", suppliers: "المورد" };
const TOGGLEABLE_TABLE_ENTITY_TYPE: Record<string, string> = { categories: "category", suppliers: "supplier" };

export async function setActiveAction(table: string, id: string, isActive: boolean) {
  const { profile } = await requireAdmin();
  if (!TOGGLEABLE_TABLES.has(table)) throw new Error("Invalid table.");

  // `table` is validated against TOGGLEABLE_TABLES above, so interpolating it is safe.
  const row = await db.queryOne<{ name?: string }>(`SELECT name FROM ${table} WHERE id = ?`, [id]).catch(() => null);
  let error: Error | null = null;
  try {
    await db.execute(`UPDATE ${table} SET is_active = ? WHERE id = ?`, [isActive ? 1 : 0, id]);
  } catch (e) {
    error = e instanceof Error ? e : new Error("DB_ERROR");
  }

  if (!error) {
    const name = row?.name ?? id;
    await logAdminAction(profile, {
      action: isActive ? "activate" : "deactivate",
      entity_type: TOGGLEABLE_TABLE_ENTITY_TYPE[table],
      entity_id: id,
      summary: `${isActive ? "فعّل" : "عطّل"} ${TOGGLEABLE_TABLE_LABELS_AR[table]} "${name}"`,
    });
  }

  if (!error) refreshStorefront();

  return { error: error?.message ?? null };
}

export async function setProductActiveAction(id: string, isActive: boolean) {
  const { profile } = await requireAdmin();
  const row = await db.queryOne<Record<string, string | number>>("SELECT name FROM products WHERE id = ?", [id]).catch(() => null);
  const result = await setProductActive(id, isActive);

  if (!result.error) {
    await logAdminAction(profile, {
      action: isActive ? "activate" : "deactivate",
      entity_type: "product",
      entity_id: id,
      summary: `${isActive ? "فعّل" : "عطّل"} المنتج "${(row as { name?: string } | null)?.name ?? id}"`,
    });
  }

  if (!result.error) refreshStorefront();

  return result;
}

export async function setProductStockAction(id: string, quantity: number) {
  const { profile } = await requireAdmin();
  const row = await db.queryOne<Record<string, string | number>>("SELECT name FROM products WHERE id = ?", [id]).catch(() => null);
  const result = await setProductStock(id, quantity);

  if (!result.error) {
    await logAdminAction(profile, {
      action: "adjust_stock",
      entity_type: "product",
      entity_id: id,
      summary: `عدّل مخزون المنتج "${(row as { name?: string } | null)?.name ?? id}" إلى ${quantity}`,
    });
  }

  if (!result.error) refreshStorefront();

  return result;
}

// Cleans up files a failed product save had already uploaded: the form uploads
// images one by one, so a later failure would otherwise strand the earlier
// ones on disk. Only /uploads/products files that nothing in the database
// references are removed — never an image a product, color or past order uses.
export async function discardUploadsAction(urls: string[]) {
  await requireAdmin();

  for (const url of urls.slice(0, 100)) {
    let pathname: string;
    try {
      pathname = new URL(url, "http://localhost").pathname;
    } catch {
      continue;
    }
    if (!pathname.startsWith("/uploads/products/")) continue;

    // Same "is this file referenced anywhere?" check as before, as SQL. A lookup failure counts as "in use" (never delete on doubt).
    let inUse = true;
    try {
      const row = await db.queryOne<{ n: string | number }>(
        `SELECT (SELECT COUNT(*) FROM products WHERE image_url LIKE ? OR JSON_CONTAINS(images, JSON_QUOTE(?)))
              + (SELECT COUNT(*) FROM product_colors WHERE image_url LIKE ? OR JSON_CONTAINS(images, JSON_QUOTE(?)))
              + (SELECT COUNT(*) FROM order_items WHERE image_url LIKE ?) AS n`,
        [`%${pathname}`, url, `%${pathname}`, url, `%${pathname}`]);
      inUse = Number(row?.n ?? 1) > 0;
    } catch {
      inUse = true;
    }
    if (inUse) continue;

    const target = resolveUploadPath(pathname.replace(/^\/uploads\//, "").split("/"));
    if (target && !UPLOADS_READ_ONLY) await unlink(target).catch(() => {});
  }
}

export async function createProductAction(input: ProductInput) {
  const { profile } = await requireAdmin();
  const result = await createProduct(input);

  if (!result.error && result.id) {
    await logAdminAction(profile, {
      action: "create",
      entity_type: "product",
      entity_id: result.id,
      summary: `أضاف منتج جديد "${input.name}"`,
    });
  }

  if (!result.error) refreshStorefront();

  return result;
}

export async function updateProductAction(id: string, input: ProductInput) {
  const { profile } = await requireAdmin();
  const result = await updateProduct(id, input);

  if (!result.error) {
    await logAdminAction(profile, {
      action: "update",
      entity_type: "product",
      entity_id: id,
      summary: `عدّل المنتج "${input.name}"`,
    });
  }

  if (!result.error) refreshStorefront();

  return result;
}

export async function createCategoryAction(input: CategoryInput) {
  const { profile } = await requireAdmin();
  const result = await createCategory(input);

  if (!result.error && result.id) {
    await logAdminAction(profile, {
      action: "create",
      entity_type: "category",
      entity_id: result.id,
      summary: `أضاف فئة جديدة "${input.name}"`,
    });
  }

  if (!result.error) refreshStorefront();

  return result;
}

export async function updateCategoryAction(id: string, input: CategoryInput) {
  const { profile } = await requireAdmin();
  const result = await updateCategory(id, input);

  if (!result.error) {
    await logAdminAction(profile, {
      action: "update",
      entity_type: "category",
      entity_id: id,
      summary: `عدّل الفئة "${input.name}"`,
    });
  }

  if (!result.error) refreshStorefront();

  return result;
}

export async function reorderCategoriesAction(orderedIds: string[]) {
  const { profile } = await requireAdmin();
  if (orderedIds.length === 0 || orderedIds.length > 200) throw new Error("Invalid category list.");

  const result = await reorderCategories(orderedIds);

  if (!result.error) {
    await logAdminAction(profile, {
      action: "update",
      entity_type: "category",
      entity_id: orderedIds[0],
      summary: "غيّر ترتيب الفئات",
    });
  }

  if (!result.error) refreshStorefront();

  return result;
}

export async function createCouponAction(input: CouponInput) {
  const { profile } = await requireSuperAdmin();
  const result = await createCoupon(input);

  if (!result.error && result.id) {
    await logAdminAction(profile, {
      action: "create",
      entity_type: "coupon",
      entity_id: result.id,
      summary: `أضاف كوبون جديد "${input.code}"`,
    });
  }

  return result;
}

export async function updateCouponAction(id: string, input: CouponInput) {
  const { profile } = await requireSuperAdmin();
  const result = await updateCoupon(id, input);

  if (!result.error) {
    await logAdminAction(profile, {
      action: "update",
      entity_type: "coupon",
      entity_id: id,
      summary: `عدّل الكوبون "${input.code}"`,
    });
  }

  return result;
}

export async function deleteCouponAction(id: string) {
  const { profile } = await requireSuperAdmin();
  const row = await db.queryOne<Record<string, string | number>>("SELECT code FROM coupons WHERE id = ?", [id]).catch(() => null);
  const result = await deleteCoupon(id);

  if (!result.error) {
    await logAdminAction(profile, {
      action: "delete",
      entity_type: "coupon",
      entity_id: id,
      summary: `حذف الكوبون "${(row as { code?: string } | null)?.code ?? id}"`,
    });
  }

  return result;
}

export async function createSupplierAction(input: SupplierInput) {
  const { profile } = await requireAdmin();
  const result = await createSupplier(input);

  if (!result.error && result.id) {
    await logAdminAction(profile, {
      action: "create",
      entity_type: "supplier",
      entity_id: result.id,
      summary: `أضاف مورد جديد "${input.name}"`,
    });
  }

  return result;
}

export async function updateSupplierAction(id: string, input: SupplierInput) {
  const { profile } = await requireAdmin();
  const result = await updateSupplier(id, input);

  if (!result.error) {
    await logAdminAction(profile, {
      action: "update",
      entity_type: "supplier",
      entity_id: id,
      summary: `عدّل المورد "${input.name}"`,
    });
  }

  return result;
}

export async function terminateSupplierAction(id: string) {
  const { profile } = await requireAdmin();
  const row = await db.queryOne<{ name?: string }>("SELECT name FROM suppliers WHERE id = ?", [id]).catch(() => null);
  const result = await terminateSupplier(id);

  if (!result.error) {
    await logAdminAction(profile, {
      action: "deactivate",
      entity_type: "supplier",
      entity_id: id,
      summary: `أنهى التعاقد مع المورد "${row?.name ?? id}" وعطّل ${result.deactivated} منتج (وأبقى ${result.kept} منتج مشترك مع موردين آخرين)`,
    });
    refreshStorefront();
  }

  return result;
}

export async function restoreSupplierAction(id: string) {
  const { profile } = await requireAdmin();
  const row = await db.queryOne<{ name?: string }>("SELECT name FROM suppliers WHERE id = ?", [id]).catch(() => null);
  const result = await restoreSupplier(id);

  if (!result.error) {
    await logAdminAction(profile, {
      action: "activate",
      entity_type: "supplier",
      entity_id: id,
      summary: `أعاد التعاقد مع المورد "${row?.name ?? id}" وفعّل ${result.reactivated} منتج`,
    });
    refreshStorefront();
  }

  return result;
}

export async function createPurchaseAction(input: { supplier_id: string; purchase_date: string; notes: string; items: NewPurchaseItem[] }) {
  const { profile } = await requireAdmin();
  const result = await createPurchase(input);

  if (!result.error && result.id) {
    const supplier = await db.queryOne<Record<string, string | number>>("SELECT name FROM suppliers WHERE id = ?", [input.supplier_id]).catch(() => null);
    await logAdminAction(profile, {
      action: "create",
      entity_type: "purchase",
      entity_id: result.id,
      summary: `سجّل عملية شراء من "${(supplier as { name?: string } | null)?.name ?? input.supplier_id}" بعدد ${input.items.length} صنف`,
    });
  }

  if (!result.error) refreshStorefront();

  return result;
}

export async function updateShippingMessageAction(message: string) {
  const { profile } = await requireAdmin();
  const result = await saveShippingMessage(String(message));

  if (!result.error) {
    await logAdminAction(profile, {
      action: "update",
      entity_type: "shipping_rate",
      entity_id: null,
      summary: String(message).trim() ? "حدّث رسالة الشحن للعملاء" : "أخفى رسالة الشحن للعملاء",
    });
  }

  return result;
}

export async function updateShippingRatesAction(updates: { id: string; shipping_fee: number; is_active: boolean }[]) {
  const { profile } = await requireAdmin();
  const result = await updateShippingRates(updates);

  if (!result.error) {
    await logAdminAction(profile, {
      action: "update",
      entity_type: "shipping_rate",
      entity_id: null,
      summary: `حدّث أسعار الشحن (${updates.length} محافظة)`,
    });
  }

  return result;
}

export async function updateOrderStatusAction(id: string, status: string) {
  const { profile } = await requireAdmin();
  const row = await db.queryOne<Record<string, string | number>>("SELECT order_number FROM orders WHERE id = ?", [id]).catch(() => null);
  const result = await updateOrderStatus(id, status);

  if (!result.error) {
    const orderLabel = (row as { order_number?: number } | null)?.order_number ?? id;
    await logAdminAction(profile, {
      action: "update_status",
      entity_type: "order",
      entity_id: id,
      summary: `غيّر حالة الطلب رقم ${orderLabel} إلى "${ORDER_STATUS_LABELS_AR[status] ?? status}"`,
    });
  }

  return result;
}

export async function updatePaymentStatusAction(id: string, paymentStatus: string) {
  const { profile } = await requireAdmin();
  const row = await db.queryOne<Record<string, string | number>>("SELECT order_number FROM orders WHERE id = ?", [id]).catch(() => null);
  const result = await updatePaymentStatus(id, paymentStatus);

  if (!result.error) {
    const orderLabel = (row as { order_number?: number } | null)?.order_number ?? id;
    await logAdminAction(profile, {
      action: "update_payment_status",
      entity_type: "order",
      entity_id: id,
      summary: `غيّر حالة الدفع للطلب رقم ${orderLabel} إلى "${PAYMENT_STATUS_LABELS_AR[paymentStatus] ?? paymentStatus}"`,
    });
  }

  return result;
}

export async function updateOrderConfirmedAction(id: string, confirmed: boolean) {
  const { profile } = await requireAdmin();
  const row = await db.queryOne<Record<string, string | number>>("SELECT order_number FROM orders WHERE id = ?", [id]).catch(() => null);
  const result = await updateOrderConfirmed(id, confirmed);

  if (!result.error) {
    const orderLabel = (row as { order_number?: number } | null)?.order_number ?? id;
    await logAdminAction(profile, {
      action: "update",
      entity_type: "order",
      entity_id: id,
      summary: `${confirmed ? "أكّد" : "ألغى تأكيد"} الطلب رقم ${orderLabel}`,
    });
  }

  return result;
}

export async function updateOrderPrintedAction(id: string, printed: boolean) {
  const { profile } = await requireAdmin();
  const row = await db.queryOne<Record<string, string | number>>("SELECT order_number FROM orders WHERE id = ?", [id]).catch(() => null);
  const result = await updateOrderPrinted(id, printed);

  if (!result.error) {
    const orderLabel = (row as { order_number?: number } | null)?.order_number ?? id;
    await logAdminAction(profile, {
      action: "update",
      entity_type: "order",
      entity_id: id,
      summary: `${printed ? "وضع علامة مطبوع على" : "ألغى علامة مطبوع عن"} الطلب رقم ${orderLabel}`,
    });
  }

  return result;
}

export async function createManualOrderAction(input: ManualOrderInput) {
  const { profile } = await requireAdmin();
  const result = await createManualOrder(input);

  if (!result.error && result.id) {
    await logAdminAction(profile, {
      action: "create",
      entity_type: "order",
      entity_id: result.id,
      summary: `أنشأ طلبًا يدويًا للعميل "${input.customer_name}"`,
    });
  }

  if (!result.error) refreshStorefront();

  return result;
}

export async function setUserRoleAction(targetId: string, newRole: "customer" | "admin") {
  const { profile } = await requireSuperAdmin();
  const target = await db.queryOne<Record<string, string | number>>("SELECT full_name FROM profiles WHERE id = ?", [targetId]).catch(() => null);
  const result = await setUserRole(profile.id, targetId, newRole);

  if (!result.error) {
    await logAdminAction(profile, {
      action: "set_role",
      entity_type: "user",
      entity_id: targetId,
      summary: `غيّر دور "${(target as { full_name?: string } | null)?.full_name ?? targetId}" إلى ${newRole === "admin" ? "أدمن" : "عميل"}`,
    });
  }

  return result;
}
