import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth/current-user";
import { calculateOrderQuote } from "@/lib/services/orders";

type QuoteRequest = {
  items?: { product_id: string; quantity: number; color_id?: string | null; size_id?: string | null }[];
  coupon_code?: string;
  governorate?: string;
};

const messages: Record<string, string> = {
  EMPTY_CART: "Your cart is empty.",
  INVALID_PRODUCT: "One of the products is no longer available.",
  INACTIVE_PRODUCT: "One of the products is no longer available.",
  INVALID_QUANTITY: "Each product quantity must be at least 1.",
  INVALID_COUPON: "This coupon is invalid.",
  EXPIRED_COUPON: "This coupon has expired.",
  MINIMUM_ORDER_NOT_MET: "This order does not meet the coupon minimum.",
  COUPON_USAGE_LIMIT_REACHED: "This coupon has reached its usage limit.",
};

function toPublicError(message: string) {
  const code = message.split(":", 1)[0];
  if (code === "INSUFFICIENT_STOCK") return `Insufficient stock for ${message.slice("INSUFFICIENT_STOCK:".length)}`;
  const known = messages[code];
  if (known) return known;
  return process.env.NODE_ENV !== "production"
    ? `Unable to calculate your order right now. [debug: ${message}]`
    : "Unable to calculate your order right now.";
}

export async function POST(request: Request) {
  try {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "Authentication required" }, { status: 401 });

    const body = await request.json() as QuoteRequest;
    if (!Array.isArray(body.items) || body.items.length === 0) throw new Error("EMPTY_CART");
    if (body.items.some((item) => !item.product_id || !Number.isInteger(item.quantity) || item.quantity < 1)) {
      throw new Error("INVALID_QUANTITY");
    }

    let data;
    try {
      data = await calculateOrderQuote({
        items: body.items.map((item) => ({ product_id: item.product_id, quantity: item.quantity })),
        couponCode: body.coupon_code?.trim() || null,
        governorate: body.governorate?.trim() || null,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      console.error("[api/orders/quote] calculateOrderQuote failed:", message);
      return NextResponse.json({ error: toPublicError(message) }, { status: 400 });
    }
    return NextResponse.json({ quote: data });
  } catch (error) {
    if (error instanceof SyntaxError) return NextResponse.json({ error: "Invalid quote request." }, { status: 400 });
    console.error("[api/orders/quote] unexpected error:", error);
    return NextResponse.json({ error: toPublicError(error instanceof Error ? error.message : "") }, { status: 400 });
  }
}
