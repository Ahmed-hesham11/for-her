import { db } from "@/lib/db";
import { newId, toDb } from "@/lib/db/rows";

// Node-only (mysql2). middleware.ts must NOT import this module: it runs on the Edge runtime, which cannot open
// TCP connections, so the middleware is only a cookie-presence gate and every admin page/action/API route
// re-verifies the session against MariaDB through requireAdmin()/getCurrentUser().

import { SESSION_COOKIE } from "@/lib/auth/cookie";
export { SESSION_COOKIE };
const SESSION_DURATION_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
// Sliding expiration: only bump expires_at when at least this much of the
// session's life has already elapsed, so an active user doesn't cause a
// database write on every single request.
const SESSION_REFRESH_THRESHOLD_MS = 24 * 60 * 60 * 1000; // 1 day

export type SessionProfile = {
  id: string;
  full_name: string;
  email: string | null;
  role: string;
};

export function sessionCookieOptions(maxAgeSeconds: number) {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax" as const,
    path: "/",
    maxAge: maxAgeSeconds,
  };
}

// Buffer isn't guaranteed available on the Edge runtime (middleware.ts runs
// there), so encoding uses only Web APIs (Uint8Array/btoa/TextEncoder).
function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function generateToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return toBase64Url(bytes);
}

async function hashToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return toHex(new Uint8Array(digest));
}

// Returns the raw token to set as the cookie value — only the hash is ever
// persisted, so a leaked database row can't be replayed as a session.
export async function createSession(userId: string): Promise<string> {
  const token = generateToken();
  const tokenHash = await hashToken(token);
  const expiresAt = toDb(Date.now() + SESSION_DURATION_MS);
  await db.execute("INSERT INTO sessions (id, user_id, token_hash, expires_at) VALUES (?, ?, ?, ?)", [newId(), userId, tokenHash, expiresAt]);
  return token;
}

type SessionRow = { session_id: string; expires_at: string; id: string; full_name: string; email: string | null; role: string };

export async function getSessionUser(token: string | undefined): Promise<SessionProfile | null> {
  if (!token) return null;
  const tokenHash = await hashToken(token);

  // One round-trip: session + profile. expires_at is compared in JS (UTC) so behaviour is identical to before.
  const row = await db.queryOne<SessionRow>(
    `SELECT s.id AS session_id, s.expires_at, p.id, p.full_name, p.email, p.role
       FROM sessions s JOIN profiles p ON p.id = s.user_id
      WHERE s.token_hash = ?`,
    [tokenHash],
  );
  if (!row) return null;

  const expiresMs = new Date(String(row.expires_at).replace(" ", "T") + "Z").getTime();
  if (expiresMs <= Date.now()) {
    await db.execute("DELETE FROM sessions WHERE id = ?", [row.session_id]);
    return null;
  }

  const now = Date.now();
  if (expiresMs - now < SESSION_DURATION_MS - SESSION_REFRESH_THRESHOLD_MS) {
    await db.execute("UPDATE sessions SET expires_at = ?, last_used_at = ? WHERE id = ?", [toDb(now + SESSION_DURATION_MS), toDb(now), row.session_id]);
  }
  return { id: row.id, full_name: row.full_name, email: row.email, role: row.role };
}

export async function revokeSession(token: string | undefined): Promise<void> {
  if (!token) return;
  const tokenHash = await hashToken(token);
  await db.execute("DELETE FROM sessions WHERE token_hash = ?", [tokenHash]);
}
