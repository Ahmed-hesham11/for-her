import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getShippingMessage } from "@/lib/store-settings";

// Public data (active shipping governorates + the admin's shipping message) — no session required.
export async function GET() {
  // The message is optional: failing to read it must never empty the governorate list.
  const message = await getShippingMessage().catch(() => "");
  try {
    const rows = await db.query<{ governorate: string }>("SELECT governorate FROM shipping_rates WHERE is_active = 1 ORDER BY governorate ASC");
    return NextResponse.json({ governorates: rows.map((row) => row.governorate), message });
  } catch {
    return NextResponse.json({ governorates: [], message });
  }
}
