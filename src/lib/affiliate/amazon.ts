import { createHash } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { randomCode } from "@/lib/shortcode";
import { shortUrlFor } from "@/lib/affiliateConfig";
import {
  isDatabaseConfigured,
  MOCK_STORES,
  saveMockLink,
  getMockTelegramConfigByUserId,
  type MockLink,
} from "@/lib/mockData";
import { getSupabaseAdmin } from "@/lib/supabase/admin";

/**
 * Domain patterns recognizing Amazon domains & Amazon URL shorteners
 */
const AMAZON_HOST_REGEX =
  /(^|\.)(amazon\.(in|com|co\.uk|de|fr|es|it|ca|com\.au|co\.jp|ae)|amzn\.(to|in|com|cl|eu)|amazn\.lt|a\.co)$/i;

const AMAZON_SHORT_HOSTS = new Set(["amzn.to", "amzn.in", "a.co", "amazn.lt", "amzn.cl", "amzn.eu"]);

const BARE_ASIN_REGEX = /^B0[A-Z0-9]{8}$/i;

/**
 * Extracts canonical 10-character Amazon ASIN from URL paths, query params, or bare ASINs.
 */
export function extractAmazonAsin(input: string): string | null {
  if (!input || typeof input !== "string") return null;
  const trimmed = input.trim();
  if (BARE_ASIN_REGEX.test(trimmed)) {
    return trimmed.toUpperCase();
  }
  const pathMatch = trimmed.match(
    /\/(?:dp|product|gp\/product|gp\/aw\/d|gp\/offer-listing|exec\/obidos\/ASIN|aw\/d|d|deal|ASIN)\/([A-Z0-9]{10})(?:[/?#&]|$)/i
  );
  if (pathMatch?.[1]) {
    return pathMatch[1].toUpperCase();
  }
  const paramMatch = trimmed.match(/[?&](?:pd_rd_i|asin|creativeasin)=([A-Z0-9]{10})(?:[&#]|$)/i);
  if (paramMatch?.[1]) {
    return paramMatch[1].toUpperCase();
  }
  // Catch direct B0-prefixed ASIN segments such as https://amzn.to/B0FM3MJCF3
  const directAsinPathMatch = trimmed.match(/\/(B0[A-Z0-9]{8})(?:[/?#&]|$)/i);
  if (directAsinPathMatch?.[1]) {
    return directAsinPathMatch[1].toUpperCase();
  }
  return null;
}

/**
 * Checks if the given URL or bare ASIN belongs to Amazon.
 */
export function isAmazonUrl(input: string): boolean {
  if (!input || typeof input !== "string") return false;
  const raw = input.trim();
  if (BARE_ASIN_REGEX.test(raw)) return true;
  try {
    const candidate = raw.startsWith("http://") || raw.startsWith("https://") ? raw : `https://${raw}`;
    const parsed = new URL(candidate);
    return AMAZON_HOST_REGEX.test(parsed.hostname);
  } catch {
    return /amazon\.(in|com)|amzn\.(to|in)|amazn\.lt/i.test(raw);
  }
}

/**
 * Normalizes any Amazon product URL, foreign storefront (amazon.com), amzn.to/<ASIN>, or bare ASIN
 * strictly to the canonical Indian store URL (https://www.amazon.in/dp/<ASIN>) with old tags stripped.
 */
export function cleanAmazonUrl(rawUrl: string): string {
  if (!rawUrl) return "";
  try {
    const trimmed = rawUrl.trim();
    const asin = extractAmazonAsin(trimmed);
    if (asin) {
      return `https://www.amazon.in/dp/${asin}`;
    }

    const candidate = trimmed.startsWith("http://") || trimmed.startsWith("https://")
      ? trimmed
      : `https://${trimmed}`;
    const u = new URL(candidate);

    // Force Indian Amazon storefront for any amazon.* domain
    if (/amazon\./i.test(u.hostname)) {
      u.hostname = "www.amazon.in";
    }

    // Strip known affiliate/tracking params
    const stripParams = [
      "tag",
      "ascsubtag",
      "linkCode",
      "linkId",
      "ref",
      "ref_",
      "keywords",
      "qid",
      "sr",
      "crid",
      "sprefix",
      "th",
      "psc",
      "smid",
      "creative",
      "creativeASIN",
      "camp",
      "pf_rd_r",
      "pf_rd_p",
      "pf_rd_m",
      "pf_rd_s",
      "pf_rd_t",
      "pf_rd_i",
    ];

    for (const p of stripParams) {
      u.searchParams.delete(p);
    }
    for (const key of [...u.searchParams.keys()]) {
      if (/^utm_|^aff/i.test(key)) {
        u.searchParams.delete(key);
      }
    }

    const cleanPath = u.pathname.replace(/\/ref=[^/?#]+/i, "") || "/";
    const search = u.searchParams.toString();
    const base = `https://${u.host}${cleanPath}`;
    return search ? `${base}?${search}` : base;
  } catch {
    const asin = extractAmazonAsin(rawUrl);
    if (asin) return `https://www.amazon.in/dp/${asin}`;
    const parts = rawUrl.split("?");
    return (parts[0] || "").replace(/\/ref=.*$/i, "").trim();
  }
}

/**
 * Repairs legacy stored broken Amazon links on redirect (e.g. https://amzn.to/B0FM3MJCF3?tag=...
 * or https://www.amazon.com/dp/B0FM3MJCF3?tag=...) to https://www.amazon.in/dp/<ASIN>?tag=...
 * while preserving the existing tag and ascsubtag query parameters.
 */
export function sanitizeLegacyAmazonShortUrl(urlStr: string): string {
  if (!urlStr) return urlStr;
  try {
    const u = new URL(urlStr);
    const host = u.hostname.toLowerCase().replace(/^www\./, "");
    const directAsinMatch = u.pathname.match(/^\/(B0[A-Z0-9]{8})\/?$/i);
    if ((host === "amzn.to" || host === "amazn.lt" || host === "amzn.in" || host === "a.co") && directAsinMatch?.[1]) {
      return `https://www.amazon.in/dp/${directAsinMatch[1].toUpperCase()}${u.search}`;
    }
    if (/amazon\./i.test(host) && !host.endsWith("amazon.in")) {
      const asin = extractAmazonAsin(urlStr);
      if (asin) {
        return `https://www.amazon.in/dp/${asin}${u.search}`;
      }
    }
    return urlStr;
  } catch {
    return urlStr;
  }
}

export interface ResolveAmazonOptions {
  fetchImpl?: typeof fetch;
  maxHops?: number;
  timeoutMs?: number;
}

/**
 * Expands short Amazon links (amzn.to, amzn.in, a.co, amazn.lt) to locate the final
 * Amazon India product URL/ASIN, falling back safely if an ASIN is already embedded
 * (e.g. https://amzn.to/B0FM3MJCF3 -> https://www.amazon.in/dp/B0FM3MJCF3).
 */
export async function resolveAmazonUrlAsync(
  rawUrl: string,
  opts: ResolveAmazonOptions = {}
): Promise<string> {
  const trimmed = (rawUrl || "").trim();
  if (!trimmed) return "";

  const fallbackAsin = extractAmazonAsin(trimmed);
  if (BARE_ASIN_REGEX.test(trimmed)) {
    return `https://www.amazon.in/dp/${trimmed.toUpperCase()}`;
  }

  let parsed: URL;
  try {
    const candidate = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    parsed = new URL(candidate);
  } catch {
    return cleanAmazonUrl(trimmed);
  }

  const normalizedHost = parsed.hostname.toLowerCase().replace(/^www\./, "");
  if (!AMAZON_SHORT_HOSTS.has(normalizedHost)) {
    return cleanAmazonUrl(trimmed);
  }

  const doFetch = opts.fetchImpl ?? fetch;
  const maxHops = opts.maxHops ?? 5;
  let current = parsed.toString();

  for (let hop = 0; hop < maxHops; hop++) {
    let hopUrl: URL;
    try {
      hopUrl = new URL(current);
    } catch {
      break;
    }

    const hopHost = hopUrl.hostname.toLowerCase().replace(/^www\./, "");
    if (!AMAZON_HOST_REGEX.test(hopUrl.hostname) && !AMAZON_SHORT_HOSTS.has(hopHost) && hopHost !== "bit.ly") {
      break;
    }

    try {
      const res = await doFetch(hopUrl.toString(), {
        method: "GET",
        redirect: "manual",
        signal: AbortSignal.timeout(opts.timeoutMs ?? 4000),
        headers: {
          "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36",
          accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        },
      });

      const location = res.headers.get("location");
      if (location) {
        await res.body?.cancel().catch(() => undefined);
        const nextUrl = new URL(location, hopUrl).toString();
        const nextParsed = new URL(nextUrl);
        // If Bitly/amzn.to falls back to bare root amazon.com/ with no ASIN while we already had one, keep fallback ASIN
        const nextAsin = extractAmazonAsin(nextUrl);
        if (!nextAsin && nextParsed.pathname.replace(/\/+$/, "") === "" && fallbackAsin) {
          return `https://www.amazon.in/dp/${fallbackAsin}`;
        }
        current = nextUrl;
        if (nextAsin) {
          return `https://www.amazon.in/dp/${nextAsin}`;
        }
        continue;
      }

      if (res.status >= 200 && res.status < 300) {
        const html = await res.text().catch(() => "");
        const canonMatch =
          html.match(/<link[^>]+rel=["']canonical["'][^>]+href=["'](https?:\/\/[^"']+)["']/i) ||
          html.match(/<meta[^>]+property=["']og:url["'][^>]+content=["'](https?:\/\/[^"']+)["']/i);
        if (canonMatch?.[1]) {
          const canonAsin = extractAmazonAsin(canonMatch[1]);
          if (canonAsin) return `https://www.amazon.in/dp/${canonAsin}`;
        }
      } else {
        await res.body?.cancel().catch(() => undefined);
      }
      break;
    } catch {
      break;
    }
  }

  const finalAsin = extractAmazonAsin(current) || fallbackAsin;
  if (finalAsin) {
    return `https://www.amazon.in/dp/${finalAsin}`;
  }
  return cleanAmazonUrl(current);
}

/**
 * Generates a unique tracking click reference ID for ascsubtag tracking.
 */
export function generateClickRefId(userId: string, code?: string): string {
  const shortCode = code || randomCode(8);
  const userSegment = (userId || "anon").replace(/[^a-zA-Z0-9]/g, "").slice(0, 8) || "ek";
  return `amz_${userSegment}_${shortCode}`;
}

/**
 * Formats the final destination URL with the Master Amazon Tag and ascsubtag tracking parameter.
 * Always produces canonical Indian store URL (www.amazon.in).
 */
export function formatAmazonAffiliateUrl(
  cleanedUrl: string,
  clickRefId: string,
  customTag?: string
): string {
  const normalized = cleanAmazonUrl(cleanedUrl) || cleanedUrl;
  const sep = normalized.includes("?") ? "&" : "?";
  if (customTag && customTag.trim()) {
    return `${normalized}${sep}tag=${customTag.trim()}`;
  }
  const masterTag =
    (typeof process !== "undefined" && process.env?.AMAZON_ASSOCIATE_TAG) ||
    "kamaikaro02-21";
  return `${normalized}${sep}tag=${masterTag}&ascsubtag=${clickRefId}`;
}

export interface AmazonAffiliateResult {
  success: boolean;
  provider: "amazon_direct";
  clickRefId: string;
  code: string;
  shortUrl: string;
  appShortUrl: string;
  destinationUrl: string;
  originalUrl: string;
  canonicalUrl: string;
  store: { name: string; slug: string };
  estimatedProfitPaise?: number | null;
}

/**
 * Creates and persists a native Amazon Associates link with ascsubtag tracking.
 */
export async function createAmazonAffiliateLink(
  rawUrl: string,
  userId: string,
  options: { dealId?: string; subId?: string; customTag?: string; fetchImpl?: typeof fetch } = {}
): Promise<AmazonAffiliateResult> {
  const cleanedUrl = await resolveAmazonUrlAsync(rawUrl, { fetchImpl: options.fetchImpl });
  const code = randomCode(8);
  const clickRefId = options.subId || generateClickRefId(userId, code);
  const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(userId || "");

  let userCustomTag = options.customTag;
  if (!userCustomTag && isUuid && isDatabaseConfigured()) {
    try {
      const cfg = await prisma.telegramChannelConfig.findUnique({
        where: { userId },
        select: { amazonTag: true },
      });
      if (cfg?.amazonTag) userCustomTag = cfg.amazonTag;
    } catch {}
  }
  if (!userCustomTag && userId) {
    try {
      const mockCfg = getMockTelegramConfigByUserId(userId);
      if (mockCfg?.amazonTag) userCustomTag = mockCfg.amazonTag;
    } catch {}
  }

  const destinationUrl = formatAmazonAffiliateUrl(cleanedUrl, clickRefId, userCustomTag);
  const appShortUrl = shortUrlFor(code);
  const urlHash = createHash("sha256").update(cleanedUrl).digest("hex");

  const storeInfo = { name: "Amazon", slug: "amazon" };

  // 1. Database persistence
  if (isDatabaseConfigured() && isUuid) {
    try {
      // Ensure user exists for foreign key
      await prisma.user.upsert({
        where: { id: userId },
        update: {},
        create: {
          id: userId,
          email: "partner@kamaikaro.local",
          name: "Kamai Karo Partner",
          referralCode: "EK" + code.slice(0, 6).toUpperCase(),
          subIdPrefix: "amz",
        },
      });

      // Ensure Amazon store exists
      let storeRecord = await prisma.partnerStore.findUnique({ where: { slug: "amazon" } });
      if (!storeRecord) {
        storeRecord = await prisma.partnerStore.create({
          data: {
            slug: "amazon",
            name: "Amazon",
            commissionRateBps: 500, // 5% base affiliate rate
            userShareBps: 7000,     // 70% user cut
          },
        });
      }

      await prisma.generatedLink.create({
        data: {
          userId,
          storeId: storeRecord.id,
          dealId: options.dealId || null,
          code,
          subId: clickRefId, // link clickRefId to subId for ascsubtag lookup
          originalUrl: rawUrl,
          canonicalUrl: cleanedUrl,
          urlHash: `${urlHash}-${Date.now()}`,
          destinationUrl,
        },
      });

      // Also persist to Supabase links table if present
      const supabase = getSupabaseAdmin();
      if (supabase) {
        try {
          await (supabase as any).from("links").insert({
            user_id: userId,
            click_ref_id: clickRefId,
            provider: "amazon_direct",
            code,
            original_url: rawUrl,
            destination_url: destinationUrl,
            created_at: new Date().toISOString(),
          });
        } catch {}
      }

      return {
        success: true,
        provider: "amazon_direct",
        clickRefId,
        code,
        shortUrl: appShortUrl,
        appShortUrl,
        destinationUrl,
        originalUrl: rawUrl,
        canonicalUrl: cleanedUrl,
        store: storeInfo,
      };
    } catch (dbErr) {
      console.warn("DB save error in Amazon link generator, saving mock link:", dbErr);
    }
  }

  // 2. In-memory / Mock link fallback
  const mockStore =
    MOCK_STORES.find((s) => s.slug === "amazon") || { id: "store-amazon", name: "Amazon", slug: "amazon" };

  const mockLink: MockLink & { provider?: string; clickRefId?: string } = {
    id: typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID()
      : "00000000-0000-4000-8000-" + Date.now().toString(16).padStart(12, "0"),
    userId,
    storeId: mockStore.id,
    dealId: options.dealId || null,
    code,
    subId: clickRefId,
    clickRefId,
    provider: "amazon_direct",
    originalUrl: rawUrl,
    canonicalUrl: cleanedUrl,
    urlHash,
    destinationUrl,
    clickCount: 0,
    lastClickedAt: null,
    createdAt: new Date(),
    store: storeInfo,
    deal: null,
  };

  saveMockLink(mockLink);

  return {
    success: true,
    provider: "amazon_direct",
    clickRefId,
    code,
    shortUrl: appShortUrl,
    appShortUrl,
    destinationUrl,
    originalUrl: rawUrl,
    canonicalUrl: cleanedUrl,
    store: storeInfo,
  };
}
