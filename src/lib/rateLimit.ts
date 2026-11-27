import { incrementDbRateLimit } from "@/lib/dbStore";
import { isDatabaseConfigured } from "@/lib/mockData";

/**
 * Fixed-window limiter with PostgreSQL atomic synchronization across serverless instances,
 * paired with in-memory caching for zero-latency local checks.
 */
const buckets = new Map<string, { count: number; resetAt: number }>();

export function rateLimit(key: string, limit: number, windowMs: number): { ok: boolean; retryAfterSec: number } {
  const now = Date.now();
  if (buckets.size > 10_000) {
    for (const [k, v] of buckets) {
      if (v.resetAt <= now) buckets.delete(k);
    }
  }

  const b = buckets.get(key);
  if (!b || b.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return { ok: true, retryAfterSec: 0 };
  }
  b.count += 1;
  return { ok: b.count <= limit, retryAfterSec: Math.ceil((b.resetAt - now) / 1000) };
}

/**
 * Serverless-safe async rate limiter backed by PostgreSQL when configured,
 * falling back seamlessly to local in-memory buckets in development/offline mode.
 */
export async function rateLimitAsync(
  key: string,
  limit: number,
  windowMs: number
): Promise<{ ok: boolean; retryAfterSec: number }> {
  // 1. Fast local in-memory check
  const localCheck = rateLimit(key, limit, windowMs);
  if (!localCheck.ok) {
    return localCheck;
  }

  // 2. Multi-instance PostgreSQL check
  if (isDatabaseConfigured()) {
    try {
      const dbResult = await incrementDbRateLimit(key, limit, windowMs);
      if (!dbResult.ok) {
        return dbResult;
      }
    } catch {
      // Return local check on DB error
    }
  }

  return localCheck;
}
