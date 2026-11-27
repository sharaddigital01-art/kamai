import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth";
import { shortUrlFor } from "@/lib/affiliateConfig";
import { convertWithCuelinks } from "@/lib/cuelinks";
import { extractUrl, detectStore, cleanMerchantUrlForCuelinks } from "@/lib/linkConverter";
import { isAmazonUrl, createAmazonAffiliateLink } from "@/lib/affiliate/amazon";
import { prisma } from "@/lib/prisma";
import { randomCode } from "@/lib/shortcode";
import { estimateProfitPaise } from "@/lib/profit";
import {
  isDatabaseConfigured,
  MOCK_STORES,
  MOCK_DEALS,
  saveMockLink,
  getMockLinks,
  type MockLink,
} from "@/lib/mockData";

export const runtime = "nodejs";

const Body = z.object({
  url: z.string().min(1).max(4000),
  dealId: z.string().optional(),
  subId: z.string().optional(),
});

function slugifyStore(name: string): string {
  const lower = name.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (lower.includes("flipkart")) return "flipkart";
  if (lower.includes("amazon")) return "amazon";
  if (lower.includes("myntra")) return "myntra";
  if (lower.includes("ajio")) return "ajio";
  if (lower.includes("shopsy")) return "shopsy";
  if (lower.includes("meesho")) return "meesho";
  if (lower.includes("nykaa")) return "nykaa";
  if (lower.includes("tatacliq")) return "tatacliq";
  if (lower.includes("croma")) return "croma";
  if (lower.includes("jiomart")) return "jiomart";
  return lower.slice(0, 20) || "general";
}

export async function POST(req: Request) {
  let body: z.infer<typeof Body>;
  try {
    body = Body.parse(await req.json());
  } catch {
    return NextResponse.json(
      { error: "Invalid request. Please provide JSON with { url: string }" },
      { status: 400 }
    );
  }

  const rawUrl = body.url.trim();
  const extracted = extractUrl(rawUrl);
  if (!extracted) {
    return NextResponse.json(
      { error: "No valid product link detected. Please check your URL." },
      { status: 422 }
    );
  }

  // Detect store rule or hostname
  const detected = detectStore(extracted);
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(extracted);
  } catch {
    return NextResponse.json({ error: "Invalid URL format." }, { status: 422 });
  }

  const host = parsedUrl.hostname.toLowerCase().replace(/\.$/, "");
  if (
    (parsedUrl.protocol !== "https:" && parsedUrl.protocol !== "http:") ||
    parsedUrl.username ||
    parsedUrl.password ||
    /^(localhost|127\.|10\.|192\.168\.|169\.254\.|0\.|\[::1\])/i.test(host) ||
    host.split(".").some((label) => label.startsWith("xn--"))
  ) {
    return NextResponse.json(
      {
        error: {
          code: "SUSPICIOUS_URL",
          message: "Links from local, private, or suspicious domains cannot be converted.",
        },
      },
      { status: 422 }
    );
  }

  // Get user context — authentication required; anonymous callers must not bleed into admin subid.
  const user = await getApiUser().catch(() => null);
  if (!user) {
    return NextResponse.json(
      { error: { code: "UNAUTHENTICATED", message: "Authentication required. Please log in to convert links." } },
      { status: 401 }
    );
  }
  const userId = user.id;
  const userPrefix = user.subIdPrefix || "ek";

  // Strict merchant domain allowlist check BEFORE Amazon/Cuelinks/DB operations
  if (!detected) {
    return NextResponse.json(
      {
        error: {
          code: "UNSUPPORTED_STORE",
          message:
            "Unsupported store domain. Please paste a valid product link from Amazon, Flipkart, Myntra, Ajio, Nykaa, Croma, Tata CLiQ, JioMart, Samsung, BoAt, Puma, or another supported partner.",
        },
      },
      { status: 422 }
    );
  }

  // Check if link is Amazon -> use Native Amazon Associates Engine
  if (isAmazonUrl(extracted)) {
    const amazonRes = await createAmazonAffiliateLink(extracted, userId, {
      dealId: body.dealId,
      subId: body.subId,
    });

    return NextResponse.json({
      success: true,
      cuelinksUrl: amazonRes.destinationUrl,
      shortUrl: amazonRes.shortUrl,
      appShortUrl: amazonRes.appShortUrl,
      code: amazonRes.code,
      campaign: "Amazon",
      store: amazonRes.store,
      source: "amazon_direct",
      provider: "amazon_direct",
      clickRefId: amazonRes.clickRefId,
      link: {
        code: amazonRes.code,
        shortUrl: amazonRes.shortUrl,
        appShortUrl: amazonRes.appShortUrl,
        cuelinksUrl: amazonRes.destinationUrl,
        destinationUrl: amazonRes.destinationUrl,
        canonicalUrl: amazonRes.canonicalUrl,
        createdAt: new Date().toISOString(),
        clickCount: 0,
        provider: "amazon_direct",
        clickRefId: amazonRes.clickRefId,
        store: amazonRes.store,
      },
      estimatedProfitPaise: null,
    });
  }

  const code = randomCode(8);
  // Strip any existing third-party affiliate/tracking parameters before Cuelinks conversion
  const cleanedMerchantUrl = cleanMerchantUrlForCuelinks(extracted) || extracted;
  // Strictly bind subid to the authenticated user (only ADMIN may pass an explicit override)
  const requestedSubId = user.role === "ADMIN" ? body.subId?.trim() : undefined;
  const trackingSubId = (requestedSubId || `${userId}_${code}`)
    .replace(/[^A-Za-z0-9_-]/g, "")
    .slice(0, 50);

  // Call Cuelinks API / redirect builder with stripped merchant URL and strict per-user subid
  const cuelinksResult = await convertWithCuelinks(cleanedMerchantUrl, {
    subId: trackingSubId,
  });

  const campaignName = cuelinksResult.campaignName || detected?.name || parsedUrl.hostname.replace(/^www\./, "");
  const storeSlug = detected?.slug || slugifyStore(campaignName);

  // Profit calculation if deal is linked
  let estimatedProfitPaise: number | null = null;
  const mockStore = MOCK_STORES.find((s) => s.slug === storeSlug) || MOCK_STORES[0]!;
  if (body.dealId) {
    const mockDeal = MOCK_DEALS.find((d) => d.id === body.dealId);
    if (mockDeal) {
      estimatedProfitPaise = estimateProfitPaise(mockDeal.pricePaise, mockStore);
    }
  }

  const urlHash = createHash("sha256").update(cleanedMerchantUrl).digest("hex");
  const appShortUrl = shortUrlFor(code);
  // Always issue Kamai's trackable short link (/r/<code> -> Cuelinks trackingUrl), never a raw linksredirect URL
  const finalShortUrl = appShortUrl;

  // Persist link in database if configured
  if (isDatabaseConfigured()) {
    try {
      // Ensure user exists for foreign key constraint
      await prisma.user.upsert({
        where: { id: userId },
        update: {},
        create: {
          id: userId,
          email: "partner@kamaikaro.local",
          name: "Kamai Karo Partner",
          referralCode: "EK" + code.slice(0, 6).toUpperCase(),
          subIdPrefix: userPrefix,
        },
      });

      let storeRecord = await prisma.partnerStore.findUnique({ where: { slug: storeSlug } });
      if (!storeRecord) {
        storeRecord = await prisma.partnerStore.create({
          data: {
            slug: storeSlug,
            name: campaignName,
            commissionRateBps: 400,
            userShareBps: 6000,
          },
        });
      }

      const link = await prisma.generatedLink.create({
        data: {
          userId,
          storeId: storeRecord.id,
          dealId: body.dealId || null,
          code,
          subId: trackingSubId,
          originalUrl: extracted,
          canonicalUrl: cleanedMerchantUrl,
          urlHash: `${urlHash}-${Date.now()}`,
          destinationUrl: cuelinksResult.trackingUrl,
        },
      });

      return NextResponse.json({
        success: true,
        cuelinksUrl: cuelinksResult.trackingUrl,
        cuelinksShortUrl: cuelinksResult.shortUrl,
        shortUrl: finalShortUrl,
        appShortUrl,
        code: link.code,
        subId: trackingSubId,
        campaign: campaignName,
        store: { name: storeRecord.name, slug: storeRecord.slug },
        source: cuelinksResult.source,
        link: {
          code: link.code,
          shortUrl: finalShortUrl,
          appShortUrl,
          cuelinksUrl: cuelinksResult.trackingUrl,
          destinationUrl: cuelinksResult.trackingUrl,
          canonicalUrl: cleanedMerchantUrl,
          subId: trackingSubId,
          createdAt: link.createdAt.toISOString(),
          clickCount: 0,
          store: { name: storeRecord.name, slug: storeRecord.slug },
        },
        estimatedProfitPaise,
      });
    } catch (dbErr) {
      console.warn("DB save error in convert-link, saving mock link:", dbErr);
    }
  }

  // Fallback in-memory save with valid UUID
  const mockLinkId = typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : "00000000-0000-4000-8000-" + Date.now().toString(16).padStart(12, "0");

  const mockLink: MockLink = {
    id: mockLinkId,
    userId,
    storeId: mockStore.id,
    dealId: body.dealId || null,
    code,
    subId: trackingSubId,
    originalUrl: extracted,
    canonicalUrl: cleanedMerchantUrl,
    urlHash,
    destinationUrl: cuelinksResult.trackingUrl,
    clickCount: 0,
    lastClickedAt: null,
    createdAt: new Date(),
    store: { name: campaignName, slug: storeSlug },
    deal: null,
  };
  saveMockLink(mockLink);

  return NextResponse.json({
    success: true,
    cuelinksUrl: cuelinksResult.trackingUrl,
    cuelinksShortUrl: cuelinksResult.shortUrl,
    shortUrl: finalShortUrl,
    appShortUrl,
    code,
    subId: trackingSubId,
    campaign: campaignName,
    store: { name: campaignName, slug: storeSlug },
    source: cuelinksResult.source,
    link: {
      code,
      shortUrl: finalShortUrl,
      appShortUrl,
      cuelinksUrl: cuelinksResult.trackingUrl,
      destinationUrl: cuelinksResult.trackingUrl,
      canonicalUrl: cleanedMerchantUrl,
      subId: trackingSubId,
      createdAt: mockLink.createdAt.toISOString(),
      clickCount: 0,
      store: { name: campaignName, slug: storeSlug },
    },
    estimatedProfitPaise,
  });
}

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const url = searchParams.get("url");
  if (!url) {
    return NextResponse.json({
      service: "Cuelinks Conversion API",
      status: "active",
      usage: "POST /api/convert-link with { url: 'https://...' }",
    });
  }

  const user = await getApiUser().catch(() => null);
  if (!user) {
    return NextResponse.json(
      { error: { code: "UNAUTHENTICATED", message: "Authentication required. Please log in to convert links." } },
      { status: 401 }
    );
  }

  const extracted = extractUrl(url);
  if (!extracted) {
    return NextResponse.json(
      { error: { code: "INVALID_URL", message: "No valid product link detected." } },
      { status: 422 }
    );
  }

  const code = randomCode(8);
  const requestedSubId = user.role === "ADMIN" ? searchParams.get("subid")?.trim() : undefined;
  const trackingSubId = (requestedSubId || `${user.id}_${code}`)
    .replace(/[^A-Za-z0-9_-]/g, "")
    .slice(0, 50);
  const cleanedUrl = cleanMerchantUrlForCuelinks(extracted) || extracted;

  const result = await convertWithCuelinks(cleanedUrl, {
    subId: trackingSubId,
  });
  return NextResponse.json({ ...result, subId: trackingSubId });
}
