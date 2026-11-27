import crypto from "node:crypto";

function getEncryptionKey(): Buffer {
  const raw =
    process.env.PAYOUT_ENCRYPTION_KEY ||
    process.env.AUTH_SECRET ||
    process.env.CLICK_HASH_SECRET ||
    "kamai-karo-payout-dev-key-2026";
  return crypto.createHash("sha256").update(raw).digest();
}

/**
 * Encrypts sensitive bank account numbers using AES-256-GCM. (Server-only)
 */
export function encryptAccountNumber(accountNumber: string): string {
  const iv = crypto.randomBytes(12);
  const key = getEncryptionKey();
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(accountNumber, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString("base64url")}.${tag.toString("base64url")}.${encrypted.toString("base64url")}`;
}
