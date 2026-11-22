import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { revokeSession, sessionCookieOptions, SESSION_COOKIE } from "@/lib/auth/session";

export async function POST() {
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE)?.value;

  let revoked = true;
  try {
    await revokeSession(token);
  } catch (error) {
    revoked = false;
    console.error("[api/auth/logout] session revoke failed:", error instanceof Error ? `${error.name}: ${error.message}` : "unknown error");
  }

  // The cookie is cleared either way so the browser is signed out; the response says whether the server-side session was revoked.
  const response = NextResponse.json(revoked ? { ok: true } : { ok: false, error: "Signed out on this device; the server session could not be revoked." }, { status: revoked ? 200 : 503 });
  response.cookies.set(SESSION_COOKIE, "", { ...sessionCookieOptions(0), maxAge: 0 });
  return response;
}
