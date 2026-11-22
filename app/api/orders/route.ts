import { MAX_LINE_QUANTITY } from "@/lib/cart-limits";
import { isValidPhone } from "@/lib/auth/validation";
import { after, NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth/current-user";
import { createSecureOrder } from "@/lib/services/orders";
import { buildContext } from "@/lib/meta-capi";
import { afterOrderCreated } from "@/lib/meta-outbox";
import { runMetaOutbox, mariaOutboxStore } from "@/lib/meta-outbox-store";

type OrderItemInput = { product_id: string; quantity: number; color_id?: string | null; size_id?: string | null };
type OrderRequest = {
  items?: OrderItemInput[];
  coupon_code?: string;
  customer_name?: string;
  phone_1?: string;
  phone_2?: string;
  governorate?: string;
  address?: string;
  payment_method?: "cod" | "card";
  notes?: string;
  request_id?: string;
};

const errorMessages: Record<string, string> = {
  AUTHENTICATION_REQUIRED: "Authentication required",
  EMPTY_CART: "Your cart is empty.",
  INVALID_PRODUCT: "One of the products is no longer available.",
  INACTIVE_PRODUCT: "One of the products is no longer available.",
  INVALID_QUANTITY: "Each product quantity must be at least 1.",
  COLOR_REQUIRED: "Please choose a color for each item that has color options. Remove it from your cart and add it again.",
  INVALID_COLOR: "A selected color is no longer available. Remove that item from your cart and add it again.",
  SIZE_REQUIRED: "Please choose a size for each item that has sizes. Remove it from your cart and add it again.",
  INVALID_SIZE: "A selected size is no longer available. Remove that item from your cart and add it again.",
  INVALID_COUPON: "This coupon is invalid.",
  EXPIRED_COUPON: "This coupon has expired.",
  MINIMUM_ORDER_NOT_MET: "This order does not meet the coupon minimum.",
  COUPON_USAGE_LIMIT_REACHED: "This coupon has reached its usage limit.",
  INVALID_PAYMENT_METHOD: "Select a valid payment method.",
  INVALID_GOVERNORATE: "Please select a valid governorate.",
};

function publicError(message: string) {
  const code = message.split(":", 1)[0];
  if (code === "INSUFFICIENT_STOCK") return `Insufficient stock for ${message.slice("INSUFFICIENT_STOCK:".length)}`;
  const known = errorMessages[code];
  if (known) return known;
  // Outside production, surface the real database error inline instead of
  // the generic fallback — this is the only way this specific failure was
  // ever going to be visible without direct server-log access.
  return process.env.NODE_ENV !== "production"
    ? `Unable to process your order right now. [debug: ${message}]`
    : "Unable to process your order right now.";
}

async function parseRequest(request: Request): Promise<OrderRequest> {
  const body = await request.json() as OrderRequest;
  if (!Array.isArray(body.items) || body.items.length === 0) throw new Error("EMPTY_CART");
  if (body.items.some((item) => !item.product_id || !Number.isInteger(item.quantity) || item.quantity < 1 || item.quantity > MAX_LINE_QUANTITY)) {
    throw new Error("INVALID_QUANTITY");
  }
  return body;
}

export async function POST(request: Request) {
  try {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "Authentication required" }, { status: 401 });

    const body = await parseRequest(request);
    // Same Egyptian-mobile rule registration and the account page enforce (finding F1).
    if (!isValidPhone(body.phone_1?.trim() ?? "") || (body.phone_2?.trim() && !isValidPhone(body.phone_2.trim()))) {
      return NextResponse.json({ error: "Enter a valid phone number." }, { status: 400 });
    }

    let data;
    try {
      data = await createSecureOrder({
        userId: user.id,
        // Forward only the fields the order service reads — prices always come
        // from the products table, never from the client.
        items: (body.items ?? []).map((item) => ({
          product_id: item.product_id,
          quantity: item.quantity,
          color_id: item.color_id || null,
          size_id: item.size_id || null,
        })),
        couponCode: body.coupon_code?.trim() || null,
        customerName: body.customer_name?.trim() || null,
        phone1: body.phone_1?.trim() || null,
        phone2: body.phone_2?.trim() || null,
        governorate: body.governorate?.trim() || null,
        address: body.address?.trim() || null,
        paymentMethod: body.payment_method ?? "cod",
        notes: body.notes?.trim().slice(0, 500) || null,
        requestId: body.request_id?.trim() || null,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      console.error("[api/orders] createSecureOrder failed:", message);
      return NextResponse.json({ error: publicError(message) }, { status: 400 });
    }

    // Meta Purchase: the outbox row was already created by the orders_enqueue_meta_purchase trigger in the
    // order's own transaction. Here we only attach request context and kick off
    // delivery in the background; the response never waits on Meta, and the
    // cron worker retries anything this fast path doesn't finish.
    try {
      const order = data as { order_id?: string } | null;
      if (order?.order_id) {
        await afterOrderCreated({
          orderId: order.order_id,
          context: buildContext({
            email: user.email,
            userId: user.id,
            clientIp: request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || null,
            userAgent: request.headers.get("user-agent"),
            cookieHeader: request.headers.get("cookie"),
            sourceUrl: request.headers.get("referer") ?? new URL("/checkout", request.url).toString(),
          }),
          saveContext: mariaOutboxStore.saveContext,
          deliver: (orderId) => runMetaOutbox({ orderId, limit: 1 }),
          schedule: (task) => after(task),
        });
      }
    } catch (trackingError) {
      console.error("[api/orders] Meta tracking step failed:", trackingError instanceof Error ? trackingError.message : "unknown");
    }

    return NextResponse.json({ order: data });
  } catch (error) {
    if (error instanceof SyntaxError) return NextResponse.json({ error: "Invalid order request." }, { status: 400 });
    const message = error instanceof Error ? error.message : "";
    console.error("[api/orders] unexpected error:", error);
    return NextResponse.json({ error: publicError(message) }, { status: 400 });
  }
}
