import { getAppUrl } from "@/lib/affiliateConfig";

/**
 * Generates clean 2-character word-based initials from a display name,
 * falling back to email prefix or "P".
 * Example: "Sharad Mishra" -> "SM", "Sharad" -> "SH"
 */
export function getInitials(name?: string | null, email?: string | null): string {
  const cleanName = (name || "").trim();
  if (cleanName) {
    const words = cleanName.split(/\s+/).filter(Boolean);
    const first = words[0];
    const second = words[1];
    if (first && second) {
      return `${first.charAt(0)}${second.charAt(0)}`.toUpperCase();
    }
    if (first) {
      return first.slice(0, 2).toUpperCase();
    }
  }

  const cleanEmail = (email || "").trim();
  if (cleanEmail) {
    const localPart = cleanEmail.split("@")[0] || cleanEmail;
    return localPart.slice(0, 2).toUpperCase() || "P";
  }

  return "P";
}

/**
 * Builds canonical shareable signup referral link.
 */
export function getReferralUrl(referralCode: string): string {
  const base = getAppUrl();
  const cleanCode = (referralCode || "").trim();
  return cleanCode
    ? `${base}/signup?ref=${encodeURIComponent(cleanCode)}`
    : `${base}/signup`;
}
