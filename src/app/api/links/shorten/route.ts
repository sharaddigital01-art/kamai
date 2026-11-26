import { NextResponse } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { generateShortSlug } from "@/lib/shortcode";
import { setCachedShortUrl } from "@/lib/linkCache";
import {
  isDatabaseConfigured,
  saveMockShortLink,
  getMockShortLinkBySlug,
  getMockTelegramConfigByUserId,
} from "@/lib/mockData";
import { RESERVED_SLUGS } from "@/lib/reservedSlugs";
import { isAmazonUrl, resolveAmazonUrlAsync } from "@/lib/affiliate/amazon";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;

const ShortenSchema = z.object({
  originalUrl: z.string().trim().min(1, "originalUrl is required"),
  userId: z.string().trim().optional(),
  subId: z.string().trim().optional(),
  slug: z.string().trim().min(3).max(32).optional(),
});

function normalizeTargetUrl(input: string): string {
  const trimmed = input.trim();
  if (/^B0[A-Z0-9]{8}$/i.test(trimmed)) {
    return `https://www.amazon.in/dp/${trimmed.toUpperCase()}`;
  }
  let url = trimmed;
  if (!/^https?:\/\//i.test(url)) {
    url = `https://${url}`;
  }
  return url;
}

export async function POST(req: Request) {
  try {
    const json = await req.json().catch(() => ({}));
    const parseResult = ShortenSchema.safeParse(json);

    if (!parseResult.success) {
      return NextResponse.json(
        { error: parseResult.error.issues[0]?.message || "Invalid payload" },
        { status: 400 }
      );
    }

    const { originalUrl: rawUrl, userId: directUserId, subId: directSubId, slug: customSlug } = parseResult.data;
    let originalUrl = normalizeTargetUrl(rawUrl);

    // Validate URL syntax
    try {
      new URL(originalUrl);
    } catch {
      return NextResponse.json(
        { error: "Invalid URL format. Please provide a valid web URL." },
        { status: 400 }
      );
    }

    // Check reserved slug names
    if (customSlug && RESERVED_SLUGS.has(customSlug.toLowerCase().trim())) {
      return NextResponse.json(
        { error: `The custom slug '${customSlug}' is reserved by the system. Please choose a different slug.` },
        { status: 400 }
      );
    }

    // Resolve userId strictly: enforce ownership to prevent link hijacking (H7)
    const sessionUser = await getApiUser().catch(() => null);
    let candidateUserId: string | null = null;
    const workerSecret = req.headers.get("x-worker-secret")?.trim();
    const expectedSecret = process.env.TELEGRAM_WORKER_SECRET?.trim() || process.env.WORKER_SECRET?.trim();
    const isWorkerRequest = Boolean(workerSecret && expectedSecret && workerSecret === expectedSecret);

    if (sessionUser) {
      // Authenticated users can only create links for themselves (unless ADMIN)
      if (sessionUser.role === "ADMIN" && directUserId) {
        candidateUserId = directUserId;
      } else {
        candidateUserId = sessionUser.id;
      }
    } else if (directUserId && isWorkerRequest) {
      // Unauthenticated callers may only specify a directUserId if authenticated as an internal worker
      candidateUserId = directUserId;
    }

    // Check if candidateUserId is a valid UUID and exists in DB
    let validUserId: string | null = null;
    if (candidateUserId && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(candidateUserId)) {
      if (isDatabaseConfigured()) {
        try {
          const userExists = await prisma.user.findUnique({
            where: { id: candidateUserId },
            select: { id: true },
          });
          if (userExists) validUserId = userExists.id;
        } catch {}
      } else {
        validUserId = candidateUserId;
      }
    }

    // Generate or use custom 6-character slug
    let slug = customSlug || "";
    if (!slug) {
      // Generate unique 6-character slug
      for (let attempt = 0; attempt < 5; attempt++) {
        const candidate = generateShortSlug(6);
        let exists = false;

        if (isDatabaseConfigured()) {
          try {
            const found = await prisma.shortLink.findUnique({
              where: { slug: candidate },
              select: { id: true },
            });
            if (found) exists = true;
          } catch {
            // DB fallback
          }
        }

        if (!exists && getMockShortLinkBySlug(candidate)) {
          exists = true;
        }

        if (!exists) {
          slug = candidate;
          break;
        }
      }

      if (!slug) {
        slug = generateShortSlug(7);
      }
    }

    let userSubId: string | null = (directSubId || "").trim() || null;
    if (!userSubId && validUserId && isDatabaseConfigured()) {
      try {
        const u = await prisma.user.findUnique({
          where: { id: validUserId },
          select: { subIdPrefix: true, referralCode: true },
        });
        if (u) userSubId = u.subIdPrefix || u.referralCode || `${validUserId.slice(0, 6)}_short`;
      } catch {}
    }
    if (!userSubId && validUserId) {
      const mockU = (globalThis as any).mockUsers?.get(validUserId);
      if (mockU) userSubId = mockU.subIdPrefix || mockU.referralCode;
    }

    // Enforce canonical Indian Amazon storefront + clean tag injection for any Amazon link / amzn.to / ASIN
    if (isAmazonUrl(originalUrl)) {
      const canonicalAmazon = await resolveAmazonUrlAsync(originalUrl);
      let customAmazonTag: string | null = null;

      if (validUserId && isDatabaseConfigured()) {
        try {
          const cfg = await prisma.telegramChannelConfig.findUnique({
            where: { userId: validUserId },
            select: { amazonTag: true },
          });
          if (cfg?.amazonTag?.trim()) customAmazonTag = cfg.amazonTag.trim();
        } catch {}
      }
      if (!customAmazonTag && validUserId) {
        try {
          const mockCfg = getMockTelegramConfigByUserId(validUserId);
          if (mockCfg?.amazonTag?.trim()) customAmazonTag = mockCfg.amazonTag.trim();
        } catch {}
      }

      const masterTag = process.env.AMAZON_ASSOCIATE_TAG?.trim() || "kamaikaro02-21";
      // If internal worker already normalized to amazon.in with a custom tag, preserve it when DB lookup didn't override
      if (!customAmazonTag && isWorkerRequest) {
        try {
          const origParsed = new URL(originalUrl);
          const incomingTag = origParsed.searchParams.get("tag")?.trim();
          if (origParsed.hostname.endsWith("amazon.in") && incomingTag && incomingTag !== masterTag) {
            customAmazonTag = incomingTag;
          }
        } catch {}
      }

      const sep = canonicalAmazon.includes("?") ? "&" : "?";
      if (customAmazonTag) {
        originalUrl = `${canonicalAmazon}${sep}tag=${encodeURIComponent(customAmazonTag)}`;
      } else if (userSubId) {
        originalUrl = `${canonicalAmazon}${sep}tag=${encodeURIComponent(masterTag)}&ascsubtag=${encodeURIComponent(userSubId)}`;
      } else {
        originalUrl = `${canonicalAmazon}${sep}tag=${encodeURIComponent(masterTag)}`;
      }
    }

    let savedRecord: any = null;

    if (isDatabaseConfigured()) {
      try {
        savedRecord = await prisma.shortLink.create({
          data: {
            slug,
            originalUrl,
            targetUrl: originalUrl,
            userId: validUserId,
            subId: userSubId,
          },
        });
      } catch (dbErr: any) {
        // If unique constraint violated on custom slug
        if (dbErr?.code === "P2002") {
          return NextResponse.json(
            { error: `Slug '${slug}' is already in use. Please choose another or omit to generate automatically.` },
            { status: 409 }
          );
        }
        console.warn("Database error saving short link, falling back to in-memory store:", dbErr);
      }
    }

    if (!savedRecord) {
      savedRecord = saveMockShortLink({
        slug,
        originalUrl,
        targetUrl: originalUrl,
        userId: validUserId,
        subId: userSubId,
      });
    }

    // Pre-populate fast memory cache
    setCachedShortUrl(slug, originalUrl);

    const shortUrl = `https://kamaikaro.in/${slug}`;

    return NextResponse.json(
      {
        success: true,
        shortUrl,
        slug,
        originalUrl,
        targetUrl: originalUrl,
        userId: validUserId,
        id: savedRecord.id,
      },
      { status: 201 }
    );
  } catch (err: any) {
    console.error("Shorten API error:", err);
    return NextResponse.json(
      { error: err?.message || "Internal server error shortening URL." },
      { status: 500 }
    );
  }
}

export async function GET(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const slug = searchParams.get("slug")?.trim();
    const userId = searchParams.get("userId")?.trim();

    if (slug) {
      let found: any = null;
      if (isDatabaseConfigured()) {
        try {
          found = await prisma.shortLink.findUnique({ where: { slug } });
        } catch {
          // fallback
        }
      }
      if (!found) {
        found = getMockShortLinkBySlug(slug);
      }

      if (!found) {
        return NextResponse.json({ error: "Short link not found" }, { status: 404 });
      }

      return NextResponse.json({
        success: true,
        slug: found.slug,
        targetUrl: found.targetUrl,
        shortUrl: `https://kamaikaro.in/${found.slug}`,
        clickCount: found.clickCount,
        createdAt: found.createdAt,
      });
    }

    return NextResponse.json({
      success: true,
      message: "POST /api/links/shorten with { originalUrl, userId? } to create short links.",
    });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || "Error" }, { status: 500 });
  }
}
