import { describe, expect, it, beforeEach } from "vitest";
import {
  isAmazonUrl,
  extractAmazonAsin,
  cleanAmazonUrl,
  resolveAmazonUrlAsync,
  sanitizeLegacyAmazonShortUrl,
  generateClickRefId,
  formatAmazonAffiliateUrl,
  createAmazonAffiliateLink,
} from "./amazon";
import { getMockLinkByClickRefId } from "@/lib/mockData";

describe("Native Amazon Associates Engine", () => {
  const originalTag = process.env.AMAZON_ASSOCIATE_TAG;

  beforeEach(() => {
    process.env.AMAZON_ASSOCIATE_TAG = "kamaikaro-21";
  });

  describe("isAmazonUrl", () => {
    it("recognizes Amazon India and global URLs", () => {
      expect(isAmazonUrl("https://www.amazon.in/dp/B08N5WRWNW")).toBe(true);
      expect(isAmazonUrl("http://amazon.com/gp/product/B09XYZ1234")).toBe(true);
      expect(isAmazonUrl("amazon.in/echo-dot")).toBe(true);
      expect(isAmazonUrl("https://amzn.to/3xyz123")).toBe(true);
      expect(isAmazonUrl("https://amzn.in/d/4abc123")).toBe(true);
    });

    it("rejects non-Amazon URLs", () => {
      expect(isAmazonUrl("https://www.flipkart.com/item/123")).toBe(false);
      expect(isAmazonUrl("https://myntra.com/tshirts/123")).toBe(false);
      expect(isAmazonUrl("https://example.com/amazon-review")).toBe(false);
    });
  });

  describe("cleanAmazonUrl", () => {
    it("strips third-party tracking tags, ascsubtags, and search queries", () => {
      const dirtyUrl =
        "https://www.amazon.in/Apple-iPhone-15-128-GB/dp/B0CHX1W1XY?tag=foreignaff-21&ascsubtag=oldtag123&ref=sr_1_1&keywords=iphone&qid=1700000000";
      const cleaned = cleanAmazonUrl(dirtyUrl);

      expect(cleaned).toBe("https://www.amazon.in/dp/B0CHX1W1XY");
      expect(cleaned).not.toContain("tag=foreignaff-21");
      expect(cleaned).not.toContain("ascsubtag=");
      expect(cleaned).not.toContain("keywords=");
    });

    it("handles short amazon product links and normalizes to standard product URL", () => {
      const productUrl = "https://www.amazon.in/gp/product/B08L5WHFT9/ref=as_li_ss_tl";
      const cleaned = cleanAmazonUrl(productUrl);
      expect(cleaned).toBe("https://www.amazon.in/dp/B08L5WHFT9");
    });
  });

  describe("generateClickRefId", () => {
    it("generates unique click reference ID containing user identifier", () => {
      const userId = "c1a2b3c4-0000-0000-0000-000000000001";
      const clickRefId = generateClickRefId(userId, "testcode");
      expect(clickRefId).toContain("amz_");
      expect(clickRefId).toContain("testcode");
    });
  });

  describe("formatAmazonAffiliateUrl", () => {
    it("formats destination URL strictly using Master Amazon Tag and ascsubtag tracking parameter", () => {
      const cleanedUrl = "https://www.amazon.in/dp/B0CHX1W1XY";
      const clickRefId = "amz_user123_click456";
      const result = formatAmazonAffiliateUrl(cleanedUrl, clickRefId);

      // Expected format: `${cleanedUrl}?tag=${process.env.AMAZON_ASSOCIATE_TAG}&ascsubtag=${clickRefId}`
      expect(result).toBe("https://www.amazon.in/dp/B0CHX1W1XY?tag=kamaikaro-21&ascsubtag=amz_user123_click456");
      expect(result).toContain("tag=kamaikaro-21");
      expect(result).toContain("ascsubtag=amz_user123_click456");
    });
  });

  describe("createAmazonAffiliateLink", () => {
    it("creates an Amazon direct affiliate link and saves in link registry with provider amazon_direct", async () => {
      const userId = "11111111-2222-3333-4444-555555555555";
      const rawUrl = "https://www.amazon.in/dp/B08N5WRWNW?tag=other-21";

      const result = await createAmazonAffiliateLink(rawUrl, userId);

      expect(result.success).toBe(true);
      expect(result.provider).toBe("amazon_direct");
      expect(result.destinationUrl).toContain("tag=kamaikaro-21");
      expect(result.destinationUrl).toContain(`ascsubtag=${result.clickRefId}`);
      expect(result.store.slug).toBe("amazon");

      // Verify link can be retrieved by clickRefId
      const savedLink = getMockLinkByClickRefId(result.clickRefId);
      expect(savedLink).toBeDefined();
      expect(savedLink?.userId).toBe(userId);
      expect(savedLink?.provider).toBe("amazon_direct");
    });

    it("never prepends amzn.to to ASIN B0FM3MJCF3 and forces canonical amazon.in URL", async () => {
      const userId = "non-uuid-user-test";
      const fromBrokenAmznTo = await createAmazonAffiliateLink("https://amzn.to/B0FM3MJCF3", userId, {
        fetchImpl: (async () => new Response(null, { status: 302, headers: { location: "https://www.amazon.com/" } })) as unknown as typeof fetch,
      });
      expect(fromBrokenAmznTo.destinationUrl).toMatch(/^https:\/\/www\.amazon\.in\/dp\/B0FM3MJCF3\?tag=kamaikaro-21&ascsubtag=/);
      expect(fromBrokenAmznTo.destinationUrl).not.toContain("amzn.to");
      expect(fromBrokenAmznTo.destinationUrl).not.toContain("amazon.com");

      const fromBareAsin = await createAmazonAffiliateLink("B0FM3MJCF3", userId, { customTag: "custom-21" });
      expect(fromBareAsin.destinationUrl).toBe("https://www.amazon.in/dp/B0FM3MJCF3?tag=custom-21");
    });
  });

  describe("Indian Storefront Canonicalization & amzn.to Expansion", () => {
    it("extracts ASIN from dp, gp/product, query, amzn.to/<ASIN>, and bare ASIN", () => {
      expect(extractAmazonAsin("B0FM3MJCF3")).toBe("B0FM3MJCF3");
      expect(extractAmazonAsin("https://amzn.to/B0FM3MJCF3")).toBe("B0FM3MJCF3");
      expect(extractAmazonAsin("https://www.amazon.com/dp/B0FM3MJCF3?tag=old-20")).toBe("B0FM3MJCF3");
      expect(extractAmazonAsin("https://www.amazon.in/gp/aw/d/B0FM3MJCF3")).toBe("B0FM3MJCF3");
    });

    it("normalizes amazon.com and amzn.to/<ASIN> to https://www.amazon.in/dp/<ASIN>", () => {
      expect(cleanAmazonUrl("https://www.amazon.com/dp/B0FM3MJCF3?tag=us-20")).toBe("https://www.amazon.in/dp/B0FM3MJCF3");
      expect(cleanAmazonUrl("https://amzn.to/B0FM3MJCF3")).toBe("https://www.amazon.in/dp/B0FM3MJCF3");
      expect(cleanAmazonUrl("B0FM3MJCF3")).toBe("https://www.amazon.in/dp/B0FM3MJCF3");
    });

    it("expands a real amzn.to short link to final amazon.in/dp/<ASIN> and strips old tags", async () => {
      const fakeFetch = (async (url: string) => {
        if (url === "https://amzn.to/3xyz123") {
          return new Response(null, {
            status: 301,
            headers: { location: "https://www.amazon.com/Some-Product/dp/B0FM3MJCF3?tag=old-21&ref=sr" },
          });
        }
        return new Response(null, { status: 404 });
      }) as unknown as typeof fetch;

      const resolved = await resolveAmazonUrlAsync("https://amzn.to/3xyz123", { fetchImpl: fakeFetch });
      expect(resolved).toBe("https://www.amazon.in/dp/B0FM3MJCF3");
    });

    it("repairs legacy stored amzn.to/<ASIN> links on redirect while keeping real short codes intact", () => {
      expect(sanitizeLegacyAmazonShortUrl("https://amzn.to/B0FM3MJCF3?tag=kamaikaro02-21&ascsubtag=u_tg")).toBe(
        "https://www.amazon.in/dp/B0FM3MJCF3?tag=kamaikaro02-21&ascsubtag=u_tg"
      );
      expect(sanitizeLegacyAmazonShortUrl("https://amzn.to/3xyz123")).toBe("https://amzn.to/3xyz123");
    });
  });
});
