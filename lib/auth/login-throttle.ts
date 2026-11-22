// Per-process brute-force throttle for password logins, keyed by normalized phone.
// Only FAILED attempts count; a successful login clears the counter. In-memory on purpose
// (no schema change): with several Node processes the effective limit is MAX_FAILURES x processes.
const MAX_FAILURES = 10;
const WINDOW_MS = 15 * 60 * 1000;
const MAX_KEYS = 10_000;

const failures = new Map<string, { count: number; resetAt: number }>();

export function isLoginBlocked(key: string, now = Date.now()): boolean {
  const entry = failures.get(key);
  if (!entry) return false;
  if (entry.resetAt <= now) {
    failures.delete(key);
    return false;
  }
  return entry.count >= MAX_FAILURES;
}

export function recordLoginFailure(key: string, now = Date.now()): void {
  const entry = failures.get(key);
  if (entry && entry.resetAt > now) {
    entry.count += 1;
    return;
  }
  if (failures.size >= MAX_KEYS) {
    for (const [k, v] of failures) if (v.resetAt <= now) failures.delete(k);
    if (failures.size >= MAX_KEYS) failures.delete(failures.keys().next().value as string);
  }
  failures.set(key, { count: 1, resetAt: now + WINDOW_MS });
}

export function clearLoginFailures(key: string): void {
  failures.delete(key);
}
