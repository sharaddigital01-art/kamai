import { formatINR } from "@/lib/money";

/**
 * Resolves an attributed short URL for the currently signed-in user via /api/convert-link.
 * Returns null with { unauthenticated: true } if the visitor is not signed in yet.
 */
export async function resolveAttributedDealLink(
  originalUrl: string
): Promise<{ shortUrl: string | null; unauthenticated?: boolean; error?: string }> {
  try {
    const res = await fetch("/api/convert-link", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: originalUrl }),
      cache: "no-store",
    });

    if (res.status === 401) {
      return { shortUrl: null, unauthenticated: true };
    }

    const data = await res.json().catch(() => null);
    if (res.ok && data?.shortUrl) {
      return { shortUrl: String(data.shortUrl) };
    }

    return { shortUrl: null, error: data?.error || "Could not generate link" };
  } catch {
    return { shortUrl: null, error: "Network error" };
  }
}

/**
 * Builds clean shopper-facing WhatsApp share message with safe UTF-8 emojis.
 * Never leaks internal affiliate profit percentages or partner commission amounts.
 */
export function buildCleanDealShareMessage(params: {
  storeName?: string;
  title: string;
  pricePaise: number;
  mrpPaise?: number;
  discountPct?: number;
  shareUrl: string;
  isFlash?: boolean;
}): string {
  const header = params.isFlash
    ? "🔥 *FLASH DEAL ALERT* 🔥"
    : `🔥 *${params.storeName || "Top"} Deal* 🔥`;

  const mrpPart =
    params.mrpPaise && params.mrpPaise > params.pricePaise
      ? ` (MRP ~${formatINR(params.mrpPaise)}~${
          params.discountPct && params.discountPct > 0
            ? ` • *${params.discountPct}% OFF*`
            : ""
        })`
      : params.discountPct && params.discountPct > 0
      ? ` (*${params.discountPct}% OFF*)`
      : "";

  return [
    header,
    `*${params.title}*`,
    "",
    `💥 *Offer Price:* ${formatINR(params.pricePaise)}${mrpPart}`,
    "",
    `👉 *Shop Now:* ${params.shareUrl}`,
  ].join("\n");
}
