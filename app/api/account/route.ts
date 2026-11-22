import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth/current-user";
import { db, isDuplicateEntry } from "@/lib/db";

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ profile: null }, { status: 401 });

  const profile = await db.queryOne("SELECT full_name, phone_1, phone_2, governorate, address FROM profiles WHERE id = ?", [user.id]);

  return NextResponse.json({ profile: profile ?? null });
}

export async function PATCH(request: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Your session has expired. Please log in again." }, { status: 401 });

  const body = await request.json().catch(() => null);
  const fullName = typeof body?.full_name === "string" ? body.full_name : "";
  const phone1 = typeof body?.phone_1 === "string" ? body.phone_1 : "";
  const phone2 = typeof body?.phone_2 === "string" ? body.phone_2 : "";
  const governorate = typeof body?.governorate === "string" ? body.governorate : "";
  const address = typeof body?.address === "string" ? body.address : "";

  // The account form marks name and phone as required. Without this, a malformed/partial request silently overwrote
  // the profile (and phone_1, the login identifier) with empty strings.
  if (!fullName.trim() || !phone1.trim()) {
    return NextResponse.json({ error: "Full name and phone number are required." }, { status: 400 });
  }

  // role is deliberately never accepted from the client here — role changes
  // only ever happen through trusted admin server code.
  try {
    await db.execute(
      "UPDATE profiles SET full_name = ?, phone_1 = ?, phone_2 = ?, governorate = ?, address = ?, updated_at = CURRENT_TIMESTAMP(3) WHERE id = ?",
      [fullName, phone1, phone2 || null, governorate, address, user.id],
    );
  } catch (error) {
    if (isDuplicateEntry(error)) {
      return NextResponse.json({ error: "This phone number is already used by another account." }, { status: 409 });
    }
    return NextResponse.json({ error: "Unable to update your profile right now." }, { status: 500 });
  }
  return NextResponse.json({ ok: true });
}
