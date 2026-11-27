import { prisma } from "@/lib/prisma";
import { isDatabaseConfigured } from "@/lib/mockData";

let tablesInitialized = false;

/**
 * Initializes the Postgres tables for OTP and rate limits if they don't already exist.
 * This runs lazily once per process on the first DB operation.
 */
async function ensureDbStoreTables(): Promise<boolean> {
  if (tablesInitialized) return true;
  if (!isDatabaseConfigured()) return false;

  try {
    await prisma.$executeRawUnsafe(`
      CREATE TABLE IF NOT EXISTS "otp_records" (
        "id" TEXT PRIMARY KEY,
        "key" TEXT UNIQUE NOT NULL,
        "code" TEXT NOT NULL,
        "type" TEXT NOT NULL,
        "data" JSONB,
        "attempts" INTEGER NOT NULL DEFAULT 0,
        "expires_at" BIGINT NOT NULL,
        "created_at" BIGINT NOT NULL
      );
    `);

    await prisma.$executeRawUnsafe(`
      CREATE INDEX IF NOT EXISTS "idx_otp_records_key" ON "otp_records" ("key");
    `);

    await prisma.$executeRawUnsafe(`
      CREATE TABLE IF NOT EXISTS "rate_limit_records" (
        "key" TEXT PRIMARY KEY,
        "count" INTEGER NOT NULL DEFAULT 1,
        "reset_at" BIGINT NOT NULL
      );
    `);

    tablesInitialized = true;
    return true;
  } catch (err: any) {
    console.warn("[dbStore] Notice: Postgres table init warning (falling back gracefully):", err?.message || err);
    return false;
  }
}

export interface DbOtpRecord {
  key: string;
  code: string;
  type: string;
  data: any;
  attempts: number;
  expiresAt: number;
  createdAt: number;
}

/**
 * Saves an OTP record to PostgreSQL.
 */
export async function saveDbOtp(key: string, record: {
  code: string;
  type: string;
  data?: any;
  attempts?: number;
  expiresAt: number;
  createdAt: number;
}): Promise<boolean> {
  if (!isDatabaseConfigured()) return false;
  const ready = await ensureDbStoreTables();
  if (!ready) return false;

  const normKey = key.trim().toLowerCase();
  const id = `otp_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const dataJson = record.data ? JSON.stringify(record.data) : null;

  try {
    await prisma.$executeRawUnsafe(`
      INSERT INTO "otp_records" ("id", "key", "code", "type", "data", "attempts", "expires_at", "created_at")
      VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8)
      ON CONFLICT ("key") DO UPDATE SET
        "code" = EXCLUDED."code",
        "type" = EXCLUDED."type",
        "data" = EXCLUDED."data",
        "attempts" = EXCLUDED."attempts",
        "expires_at" = EXCLUDED."expires_at",
        "created_at" = EXCLUDED."created_at";
    `, id, normKey, record.code, record.type, dataJson, record.attempts || 0, BigInt(record.expiresAt), BigInt(record.createdAt));

    return true;
  } catch (err: any) {
    console.warn("[dbStore] Error saving OTP to database:", err?.message || err);
    return false;
  }
}

/**
 * Retrieves an OTP record from PostgreSQL.
 */
export async function getDbOtp(key: string): Promise<DbOtpRecord | null> {
  if (!isDatabaseConfigured()) return null;
  const ready = await ensureDbStoreTables();
  if (!ready) return null;

  const normKey = key.trim().toLowerCase();

  try {
    const rows = await prisma.$queryRawUnsafe<any[]>(`
      SELECT "key", "code", "type", "data", "attempts", "expires_at", "created_at"
      FROM "otp_records"
      WHERE "key" = $1
      LIMIT 1;
    `, normKey);

    if (!rows || rows.length === 0) return null;

    const row = rows[0];
    const expiresAt = Number(row.expires_at);
    const createdAt = Number(row.created_at);

    return {
      key: row.key,
      code: row.code,
      type: row.type,
      data: row.data || null,
      attempts: Number(row.attempts || 0),
      expiresAt,
      createdAt,
    };
  } catch (err: any) {
    console.warn("[dbStore] Error fetching OTP from database:", err?.message || err);
    return null;
  }
}

/**
 * Deletes an OTP record from PostgreSQL.
 */
export async function deleteDbOtp(key: string): Promise<boolean> {
  if (!isDatabaseConfigured()) return false;
  const ready = await ensureDbStoreTables();
  if (!ready) return false;

  const normKey = key.trim().toLowerCase();

  try {
    await prisma.$executeRawUnsafe(`
      DELETE FROM "otp_records" WHERE "key" = $1;
    `, normKey);
    return true;
  } catch (err: any) {
    console.warn("[dbStore] Error deleting OTP from database:", err?.message || err);
    return false;
  }
}

/**
 * Increment attempts count in DB.
 */
export async function incrementDbOtpAttempts(key: string): Promise<void> {
  if (!isDatabaseConfigured()) return;
  const ready = await ensureDbStoreTables();
  if (!ready) return;

  const normKey = key.trim().toLowerCase();

  try {
    await prisma.$executeRawUnsafe(`
      UPDATE "otp_records" SET "attempts" = "attempts" + 1 WHERE "key" = $1;
    `, normKey);
  } catch {
    // ignore
  }
}

const gCleanup = globalThis as unknown as { __lastDbStoreCleanupAt?: number };
const CLEANUP_INTERVAL_MS = 10 * 60 * 1000;

async function cleanupExpiredRecords(): Promise<void> {
  const now = Date.now();
  if (
    gCleanup.__lastDbStoreCleanupAt &&
    now - gCleanup.__lastDbStoreCleanupAt < CLEANUP_INTERVAL_MS
  ) {
    return;
  }
  gCleanup.__lastDbStoreCleanupAt = now;
  try {
    const nowBigInt = BigInt(now);
    await Promise.all([
      prisma.$executeRawUnsafe(
        `DELETE FROM "otp_records" WHERE "expires_at" < $1`,
        nowBigInt
      ),
      prisma.$executeRawUnsafe(
        `DELETE FROM "rate_limit_records" WHERE "reset_at" < $1`,
        nowBigInt
      ),
    ]);
  } catch {
    // Non-critical cleanup
  }
}

/**
 * Atomic rate limiting in PostgreSQL.
 * Returns { ok: boolean, retryAfterSec: number }.
 */
export async function incrementDbRateLimit(
  key: string,
  limit: number,
  windowMs: number
): Promise<{ ok: boolean; retryAfterSec: number }> {
  if (!isDatabaseConfigured()) {
    return { ok: true, retryAfterSec: 0 };
  }
  const ready = await ensureDbStoreTables();
  if (!ready) {
    return { ok: true, retryAfterSec: 0 };
  }

  void cleanupExpiredRecords();

  const now = Date.now();
  const newResetAt = now + windowMs;

  try {
    const rows = await prisma.$queryRawUnsafe<any[]>(`
      INSERT INTO "rate_limit_records" ("key", "count", "reset_at")
      VALUES ($1, 1, $2)
      ON CONFLICT ("key") DO UPDATE SET
        "count" = CASE
          WHEN "rate_limit_records"."reset_at" <= $3 THEN 1
          ELSE "rate_limit_records"."count" + 1
        END,
        "reset_at" = CASE
          WHEN "rate_limit_records"."reset_at" <= $3 THEN $2
          ELSE "rate_limit_records"."reset_at"
        END
      RETURNING "count", "reset_at";
    `, key, BigInt(newResetAt), BigInt(now));

    if (rows && rows.length > 0) {
      const currentCount = Number(rows[0].count);
      const resetAt = Number(rows[0].reset_at);
      const ok = currentCount <= limit;
      const retryAfterSec = Math.max(1, Math.ceil((resetAt - now) / 1000));
      return { ok, retryAfterSec: ok ? 0 : retryAfterSec };
    }

    return { ok: true, retryAfterSec: 0 };
  } catch (err: any) {
    console.warn("[dbStore] Rate limit query notice:", err?.message || err);
    return { ok: true, retryAfterSec: 0 };
  }
}
