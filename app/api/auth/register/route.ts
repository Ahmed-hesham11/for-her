import { NextResponse } from "next/server";
import { hashPassword } from "@/lib/auth/password";
import { createSession, sessionCookieOptions, SESSION_COOKIE } from "@/lib/auth/session";
import { isValidPhone, isValidPassword, normalizePhone, MIN_PASSWORD_LENGTH } from "@/lib/auth/validation";
import { db, isDuplicateEntry } from "@/lib/db";
import { newId } from "@/lib/db/rows";

async function register(request: Request) {
  const body = await request.json().catch(() => null);
  const fullName = typeof body?.full_name === "string" ? body.full_name.trim() : "";
  const phone = typeof body?.phone_1 === "string" ? normalizePhone(body.phone_1) : "";
  const password = typeof body?.password === "string" ? body.password : "";

  if (!fullName) {
    return NextResponse.json({ error: "Full name is required." }, { status: 400 });
  }
  if (!isValidPhone(phone)) {
    return NextResponse.json({ error: "Enter a valid phone number." }, { status: 400 });
  }
  if (!isValidPassword(password)) {
    return NextResponse.json({ error: `Password must be at least ${MIN_PASSWORD_LENGTH} characters.` }, { status: 400 });
  }

  const existing = await db.queryOne("SELECT id FROM profiles WHERE phone_1 = ?", [phone]);
  if (existing) {
    return NextResponse.json({ error: "An account with this phone number already exists." }, { status: 409 });
  }

  const passwordHash = await hashPassword(password);

  // Governorate/address are collected later on the Account page (schema
  // requires them NOT NULL) — empty strings, never invented data. email is
  // no longer collected at signup — phone_1 is the account identifier now.
  const id = newId();
  let profile: { id: string; full_name: string; email: string | null; role: string } | null = null;
  let insertError: unknown = null;
  try {
    await db.execute(
      "INSERT INTO profiles (id, full_name, email, password_hash, phone_1, phone_2, governorate, address, role) VALUES (?, ?, NULL, ?, ?, NULL, '', '', 'customer')",
      [id, fullName, passwordHash, phone],
    );
    profile = { id, full_name: fullName, email: null, role: "customer" };
  } catch (error) {
    insertError = error;
    // Two simultaneous registrations for the same phone: the UNIQUE key decides, same message as the pre-check.
    if (isDuplicateEntry(error)) {
      return NextResponse.json({ error: "An account with this phone number already exists." }, { status: 409 });
    }
  }

  if (insertError || !profile) {
    return NextResponse.json({ error: "Unable to create your account right now." }, { status: 500 });
  }

  const token = await createSession(profile.id);
  const response = NextResponse.json({ user: profile });
  response.cookies.set(SESSION_COOKIE, token, sessionCookieOptions(30 * 24 * 60 * 60));
  return response;
}

export async function POST(request: Request) {
  try {
    return await register(request);
  } catch {
    // Keep infrastructure/configuration failures in the same JSON contract as
    // validation and duplicate-account failures. Never expose driver details.
    return NextResponse.json({ error: "Unable to create your account right now." }, { status: 500 });
  }
}
