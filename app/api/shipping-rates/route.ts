import { NextResponse } from "next/server";
import { db } from "@/lib/db";

// Public data (active shipping governorates) — no session required.
export async function GET() {
  try {
    const rows = await db.query<{ governorate: string }>("SELECT governorate FROM shipping_rates WHERE is_active = 1 ORDER BY governorate ASC");
    return NextResponse.json({ governorates: rows.map((row) => row.governorate) });
  } catch {
    return NextResponse.json({ governorates: [] });
  }
}
