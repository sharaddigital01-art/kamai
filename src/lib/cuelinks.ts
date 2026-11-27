/**
 * Cuelinks Monetization API v3 Client
 *
 * Converts plain product URLs into tracked Cuelinks affiliate links.
 *
 * linksredirect.com query format:
 *   cid      = Publisher ID  (CUELINKS_PUB_ID  / CUELINKS_CID)
 *   chnl_id  = Channel ID    (CUELINKS_CHANNEL_ID)
 *   subid    = per-user tracking sub-ID
 *   url      = URL-encoded destination merchant URL
 */

import { cleanMerchantUrlForCuelinks } from "./linkConverter";

export interface CuelinksConvertOptions {
  apiKey?: string;
  pubId?: string;
  channelId?: string;
  subId?: string;
  shorten?: boolean;
}

export interface CuelinksConvertResult {
  ok: boolean;
  trackingUrl: string;
  shortUrl: string;
  originalUrl: string;
  campaignName?: string;
  campaignId?: number;
  affiliated?: boolean;
  source: "cuelinks_api" | "cuelinks_redirect";
  error?: string;
}

/** Resolve the Cuelinks Publisher ID from env (CUELINKS_PUB_ID or CUELINKS_CID). */
function resolvePubId(): string {
  return (process.env.CUELINKS_PUB_ID || process.env.CUELINKS_CID || "282274").trim();
}

/** Resolve the Cuelinks Channel ID from env (CUELINKS_CHANNEL_ID or CUELINKS_CHNL_ID). */
function resolveChannelId(): string {
  return (process.env.CUELINKS_CHANNEL_ID || process.env.CUELINKS_CHNL_ID || "333519").trim();
}

/** Sanitize a tracking subId preserving underscores and hyphens (max 50 chars). */
function sanitizeCuelinksSubId(subId: string): string {
  return (subId || "").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 50);
}

/**
 * Builds a deterministic Cuelinks redirect URL using linksredirect.com.
 * Strips third-party affiliate/tracking params before URL-encoding destinationUrl.
 * Uses correct two-param format: cid=<publisherId> & chnl_id=<channelId>.
 */
export function buildCuelinksRedirectUrl(
  destinationUrl: string,
  channelId: string = resolveChannelId(),
  subId: string = "",
  pubId: string = resolvePubId()
): string {
  const cleanDest = cleanMerchantUrlForCuelinks(destinationUrl) || destinationUrl;
  const cleanSub = sanitizeCuelinksSubId(subId);
  const params = new URLSearchParams({
    cid: pubId,
    chnl_id: channelId,
    ...(cleanSub ? { subid: cleanSub } : {}),
    url: cleanDest,
  });
  return `https://linksredirect.com/?${params.toString()}`;
}

/**
 * Converts a merchant product URL using the Cuelinks API v3.
 * Strips third-party affiliate/tracking parameters first, and falls back
 * to deterministic linksredirect.com if the API call fails or is unconfigured.
 */
export async function convertWithCuelinks(
  url: string,
  opts: CuelinksConvertOptions = {}
): Promise<CuelinksConvertResult> {
  const cleanUrl = cleanMerchantUrlForCuelinks(url) || url;
  const apiKey = opts.apiKey || process.env.CUELINKS_API_KEY || "";
  const pubId = opts.pubId || resolvePubId();
  const channelId = opts.channelId || resolveChannelId();
  const cleanSub = sanitizeCuelinksSubId(opts.subId || "");
  const shorten = opts.shorten !== false;

  const fallbackUrl = buildCuelinksRedirectUrl(cleanUrl, channelId, cleanSub, pubId);

  // If no API key configured, use the direct redirect URL
  if (!apiKey) {
    return {
      ok: true,
      trackingUrl: fallbackUrl,
      shortUrl: fallbackUrl,
      originalUrl: cleanUrl,
      source: "cuelinks_redirect",
    };
  }

  try {
    const res = await fetch("https://developers.cuelinks.com/pub_api/v3/links/convert", {
      method: "POST",
      headers: {
        Authorization: `Token ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        url: cleanUrl,
        cid: Number(pubId) || pubId,
        channel_id: Number(channelId) || channelId,
        subid: cleanSub,
        shorten,
      }),
      signal: AbortSignal.timeout(6000),
    });

    if (res.ok) {
      const json = await res.json();
      const data = json?.data || json;

      const trackingUrl = data.tracking_url || data.affiliate_url || fallbackUrl;
      const shortUrl = data.short_url || data.shorten_url || trackingUrl;

      return {
        ok: true,
        trackingUrl,
        shortUrl,
        originalUrl: data.original_url || cleanUrl,
        campaignName: data.campaign?.name,
        campaignId: data.campaign?.id,
        affiliated: data.affiliated ?? true,
        source: "cuelinks_api",
      };
    }

    console.warn(`Cuelinks API returned status ${res.status}, using redirect URL fallback`);
    return {
      ok: true,
      trackingUrl: fallbackUrl,
      shortUrl: fallbackUrl,
      originalUrl: cleanUrl,
      source: "cuelinks_redirect",
    };
  } catch (err: any) {
    console.warn("Cuelinks API fetch error, using redirect URL fallback:", err?.message);
    return {
      ok: true,
      trackingUrl: fallbackUrl,
      shortUrl: fallbackUrl,
      originalUrl: cleanUrl,
      source: "cuelinks_redirect",
    };
  }
}
