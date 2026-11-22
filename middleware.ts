import { NextResponse, type NextRequest } from "next/server";
import { SESSION_COOKIE } from "@/lib/auth/cookie";

// Edge runtime: cannot reach MariaDB (mysql2 needs Node TCP sockets), so this is ONLY a cheap cookie-presence
// gate that sends anonymous visitors to /login. It is NOT the security boundary: every admin page, Server
// Action and API route calls requireAdmin()/requireSuperAdmin() (lib/admin/auth.ts), which verifies the
// session and role against the database on every request.
export function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;
  if (pathname === "/admin/unauthorized") return NextResponse.next();

  if (!request.cookies.get(SESSION_COOKIE)?.value) {
    const loginUrl = new URL("/login", request.url);
    loginUrl.searchParams.set("redirect", pathname);
    return NextResponse.redirect(loginUrl);
  }
  return NextResponse.next();
}

export const config = {
  matcher: ["/admin/:path*"],
};
