import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { getSessionUser, SESSION_COOKIE } from "@/lib/auth/session";

export async function GET() {
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE)?.value;
  try {
    const user = await getSessionUser(token);
    return NextResponse.json({ user });
  } catch (error) {
    console.error("[api/auth/me] failed:", error instanceof Error ? `${error.name}: ${error.message}` : "unknown error");
    return NextResponse.json({ user: null, error: "Session check is temporarily unavailable." }, { status: 503 });
  }
}
