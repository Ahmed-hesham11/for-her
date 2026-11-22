import { NextResponse } from "next/server";
import { hashPassword, isLegacyPasswordHash, verifyAgainstDummyHash, verifyPassword } from "@/lib/auth/password";
import { createSession, sessionCookieOptions, SESSION_COOKIE } from "@/lib/auth/session";
import { clearLoginFailures, isLoginBlocked, recordLoginFailure } from "@/lib/auth/login-throttle";
import { normalizePhone } from "@/lib/auth/validation";
import { db } from "@/lib/db";

const GENERIC_ERROR = "Invalid phone number or password.";
const UNAVAILABLE = "Sign-in is temporarily unavailable. Please try again shortly.";

export async function POST(request: Request) {
  const body = await request.json().catch(() => null);
  const phone = typeof body?.phone_1 === "string" ? normalizePhone(body.phone_1) : "";
  const password = typeof body?.password === "string" ? body.password : "";

  if (!phone || !password) {
    return NextResponse.json({ error: GENERIC_ERROR }, { status: 400 });
  }

  if (isLoginBlocked(phone)) {
    return NextResponse.json({ error: "Too many attempts. Please try again later." }, { status: 429 });
  }

  try {
    const profile = await db.queryOne<{ id: string; full_name: string; email: string | null; role: string; password_hash: string }>(
      "SELECT id, full_name, email, role, password_hash FROM profiles WHERE phone_1 = ?",
      [phone],
    );

    if (!profile) {
      // Run a real verify() against a dummy hash so a nonexistent account
      // takes the same time as a wrong password — no user-enumeration oracle.
      await verifyAgainstDummyHash(password);
      recordLoginFailure(phone);
      return NextResponse.json({ error: GENERIC_ERROR }, { status: 401 });
    }

    const isValid = await verifyPassword(password, profile.password_hash);
    if (!isValid) {
      recordLoginFailure(phone);
      return NextResponse.json({ error: GENERIC_ERROR }, { status: 401 });
    }
    clearLoginFailures(phone);

    if (isLegacyPasswordHash(profile.password_hash)) {
      const passwordHash = await hashPassword(password);
      await db.execute("UPDATE profiles SET password_hash = ? WHERE id = ?", [passwordHash, profile.id]);
    }

    const token = await createSession(profile.id);
    const response = NextResponse.json({
      user: { id: profile.id, full_name: profile.full_name, email: profile.email, role: profile.role },
    });
    response.cookies.set(SESSION_COOKIE, token, sessionCookieOptions(30 * 24 * 60 * 60));
    return response;
  } catch (error) {
    // Database/config failures used to escape as an empty-body 500 (the browser then failed in response.json()).
    // DatabaseError / DbConfigError messages are codes or variable names only, never credentials.
    console.error("[api/auth/login] failed:", error instanceof Error ? `${error.name}: ${error.message}` : "unknown error");
    return NextResponse.json({ error: UNAVAILABLE }, { status: 503 });
  }
}
