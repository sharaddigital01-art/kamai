import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { NextRequest } from "next/server";
import * as authMod from "@/lib/auth";
import { buildCuelinksRedirectUrl, convertWithCuelinks } from "@/lib/cuelinks";
import { cleanMerchantUrlForCuelinks, sanitizeSubId, buildAffiliateUrl, parseProductUrl } from "@/lib/linkConverter";
import { POST as convertPost, GET as convertGet } from "@/app/api/convert-link/route";
import { POST as generatePost } from "@/app/api/links/generate/route";
import { GET as rCodeGet } from "@/app/r/[code]/route";
import { createMockUser } from "@/lib/mockData";

describe("Cuelinks Affiliate Audit & Two-User Isolation", () => {
  const origEnv = { ...process.env };

  beforeEach(() => {
    vi.restoreAllMocks();
    process.env = { ...origEnv };
    delete process.env.CUELINKS_PUB_ID;
    delete process.env.CUELINKS_CID;
    delete process.env.CUELINKS_CHANNEL_ID;
    delete process.env.CUELINKS_CHNL_ID;
    delete process.env.CUELINKS_API_KEY;
    process.env.SHORT_URL_BASE = "https://kamaikaro.in";
  });

  afterEach(() => {
    vi.restoreAllMocks();
    process.env = { ...origEnv };
  });

  it("uses aligned fallback cid=282274 and chnl_id=333519 and omits source=api", () => {
    const out = buildCuelinksRedirectUrl("https://www.flipkart.com/shoe/p/itm1?pid=SHOE1", undefined, "usrA_tg");
    const u = new URL(out);
    expect(u.hostname).toBe("linksredirect.com");
    expect(u.searchParams.get("cid")).toBe("282274");
    expect(u.searchParams.get("chnl_id")).toBe("333519");
    expect(u.searchParams.get("subid")).toBe("usrA_tg");
    expect(u.searchParams.get("source")).toBeNull();
    expect(u.searchParams.get("url")).toBe("https://www.flipkart.com/shoe/p/itm1?pid=SHOE1");
  });

  it("respects CUELINKS_CID / CUELINKS_PUB_ID and CUELINKS_CHANNEL_ID / CUELINKS_CHNL_ID env vars", () => {
    process.env.CUELINKS_CID = "998877";
    process.env.CUELINKS_CHNL_ID = "445566";
    const out = buildCuelinksRedirectUrl("https://www.ajio.com/p/123", undefined, "usrB_tg");
    const u = new URL(out);
    expect(u.searchParams.get("cid")).toBe("998877");
    expect(u.searchParams.get("chnl_id")).toBe("445566");
    expect(u.searchParams.get("subid")).toBe("usrB_tg");
  });

  it("includes cid and channel_id in Cuelinks v3 API POST body", async () => {
    process.env.CUELINKS_PUB_ID = "282274";
    process.env.CUELINKS_CHANNEL_ID = "333519";
    process.env.CUELINKS_API_KEY = "test-api-key";

    let capturedBody: any = null;
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementationOnce(async (_url, init) => {
      capturedBody = JSON.parse(String(init?.body || "{}"));
      return new Response(
        JSON.stringify({
          data: {
            tracking_url: "https://linksredirect.com/?cid=282274&chnl_id=333519&subid=sub_1&url=https%3A%2F%2Fwww.ajio.com%2Fp%2F1",
            short_url: "https://clnk.in/mock1",
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    });

    await convertWithCuelinks("https://www.ajio.com/p/1?affid=evil&utm_source=tg&fbclid=fb1", {
      subId: "sub_1",
    });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(capturedBody.cid).toBe(282274);
    expect(capturedBody.channel_id).toBe(333519);
    expect(capturedBody.subid).toBe("sub_1");
    expect(capturedBody.url).toBe("https://www.ajio.com/p/1");
  });

  it("strips third-party affiliate/tracking params and preserves underscores in subid", () => {
    const cleaned = cleanMerchantUrlForCuelinks(
      "https://linksredirect.com/?cid=111111&subid=other_pub&url=https%3A%2F%2Fwww.flipkart.com%2Fp%2Fitm1%3Fpid%3DMOB99%26affid%3Devol%26affExtParam1%3Dx%26utm_source%3Dtg%26tag%3Devil-21%26fbclid%3Dfb9%26gclid%3Dg9%26irclickid%3Dir9"
    );
    expect(cleaned).toBe("https://www.flipkart.com/p/itm1?pid=MOB99");
    expect(sanitizeSubId("dgu4Ci_tg")).toBe("dgu4Ci_tg");

    const parsed = parseProductUrl("https://www.myntra.com/shoes/123/buy?referer=evil&utm_medium=social");
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      const built = buildAffiliateUrl(parsed, "userA_tg", {});
      expect(built.ok).toBe(true);
      if (built.ok) {
        const u = new URL(built.destinationUrl);
        expect(u.searchParams.get("cid")).toBe("282274");
        expect(u.searchParams.get("chnl_id")).toBe("333519");
        expect(u.searchParams.get("subid")).toBe("userA_tg");
        expect(u.searchParams.get("url")).toBe("https://www.myntra.com/shoes/123/buy");
      }
    }
  });

  it("rejects unauthenticated requests with 401 so commissions never bleed into admin/demo subids", async () => {
    vi.spyOn(authMod, "getApiUser").mockResolvedValue(null);

    const reqPost = new Request("http://localhost:3000/api/convert-link", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: "https://www.flipkart.com/product/p/itm1?pid=ABC" }),
    });
    const resPost = await convertPost(reqPost);
    expect(resPost.status).toBe(401);

    const reqGet = new Request(
      "http://localhost:3000/api/convert-link?url=" + encodeURIComponent("https://www.ajio.com/p/123")
    );
    const resGet = await convertGet(reqGet);
    expect(resGet.status).toBe(401);

    const reqGen = new Request("http://localhost:3000/api/links/generate", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: "https://www.flipkart.com/product/p/itm1?pid=ABC" }),
    });
    const resGen = await generatePost(reqGen);
    expect(resGen.status).toBe(401);
  });

  it("Two-User Test: User A and User B get distinct kamaikaro.in links for the same Flipkart & Ajio products redirecting to Cuelinks with their own subids", async () => {
    const userAId = "11111111-1111-4111-8111-11111111111a";
    const userBId = "22222222-2222-4222-8222-22222222222b";

    createMockUser({
      id: userAId,
      email: "usera@kamaikaro.test",
      name: "User A",
      role: "USER",
      referralCode: "REFA11",
      subIdPrefix: "usrA11",
    });
    createMockUser({
      id: userBId,
      email: "userb@kamaikaro.test",
      name: "User B",
      role: "USER",
      referralCode: "REFB22",
      subIdPrefix: "usrB22",
    });

    const stores = [
      "https://www.flipkart.com/apple-iphone/p/itm123?pid=IPH15&affid=competitor1&affExtParam1=bad&utm_source=wa&tag=other-21&fbclid=fb1&gclid=g1&irclickid=ir1",
      "https://www.ajio.com/nike-shoes/p/469999?utm_campaign=leak&tag=evil&subid=hijack",
      "https://www.myntra.com/tshirt/roadster/777/buy?utm_medium=tg&aff_id=bad",
      "https://www.shopsy.in/kurta/p/itm9?pid=SH1&affid=other",
      "https://www.meesho.com/saree/p/555?utm_source=ig&fbclid=fb2",
    ];

    const authSpy = vi.spyOn(authMod, "getApiUser");

    for (const pollutedUrl of stores) {
      // User A tries to spoof subId="admin_tg" -> must be ignored because role is USER
      authSpy.mockResolvedValueOnce({
        id: userAId,
        email: "usera@kamaikaro.test",
        name: "User A",
        role: "USER",
        subIdPrefix: "usrA11",
        referralCode: "REFA11",
      } as any);

      const resA = await convertPost(
        new Request("http://localhost:3000/api/convert-link", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ url: pollutedUrl, subId: "admin_tg" }),
        })
      );
      expect(resA.status).toBe(200);
      const dataA = await resA.json();

      // User B converts the exact same polluted URL via /api/links/generate
      authSpy.mockResolvedValueOnce({
        id: userBId,
        email: "userb@kamaikaro.test",
        name: "User B",
        role: "USER",
        subIdPrefix: "usrB22",
        referralCode: "REFB22",
      } as any);

      const resB = await generatePost(
        new Request("http://localhost:3000/api/links/generate", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ url: pollutedUrl, subId: "admin_tg" }),
        })
      );
      expect(resB.status).toBe(200);
      const dataB = await resB.json();

      // 1. Distinct kamaikaro.in short links & codes
      expect(dataA.code).not.toBe(dataB.code);
      expect(dataA.shortUrl).toBe(`https://kamaikaro.in/r/${dataA.code}`);
      expect(dataB.shortUrl).toBe(`https://kamaikaro.in/r/${dataB.code}`);
      expect(dataA.shortUrl).not.toBe(dataB.shortUrl);

      // 2. Hit /r/<code> redirect routes and inspect actual HTTP Location headers
      const redirA = await rCodeGet(new NextRequest(`https://kamaikaro.in/r/${dataA.code}`), {
        params: Promise.resolve({ code: dataA.code }),
      });
      const redirB = await rCodeGet(new NextRequest(`https://kamaikaro.in/r/${dataB.code}`), {
        params: Promise.resolve({ code: dataB.code }),
      });

      expect(redirA.status).toBe(302);
      expect(redirB.status).toBe(302);

      const locA = new URL(redirA.headers.get("location")!);
      const locB = new URL(redirB.headers.get("location")!);

      // 3. Both redirect to Cuelinks with our configured cid & chnl_id
      expect(locA.hostname).toBe("linksredirect.com");
      expect(locB.hostname).toBe("linksredirect.com");
      expect(locA.searchParams.get("cid")).toBe("282274");
      expect(locA.searchParams.get("chnl_id")).toBe("333519");
      expect(locB.searchParams.get("cid")).toBe("282274");
      expect(locB.searchParams.get("chnl_id")).toBe("333519");

      // 4. Strictly set to each user's own subid (never admin_tg or placeholder)
      const subA = locA.searchParams.get("subid")!;
      const subB = locB.searchParams.get("subid")!;
      expect(subA).toBe(`${userAId}_${dataA.code}`);
      expect(subB).toBe(`${userBId}_${dataB.code}`);
      expect(subA).not.toContain("admin");
      expect(subA).not.toContain("00000000-0000-0000-0000-000000000001");
      expect(subB).not.toContain("admin");
      expect(subA).not.toBe(subB);

      // 5. Third-party affiliate parameters stripped, product query params intact
      const innerA = new URL(locA.searchParams.get("url")!);
      const innerB = new URL(locB.searchParams.get("url")!);
      for (const inner of [innerA, innerB]) {
        expect(inner.searchParams.get("affid")).toBeNull();
        expect(inner.searchParams.get("affExtParam1")).toBeNull();
        expect(inner.searchParams.get("aff_id")).toBeNull();
        expect(inner.searchParams.get("utm_source")).toBeNull();
        expect(inner.searchParams.get("utm_campaign")).toBeNull();
        expect(inner.searchParams.get("utm_medium")).toBeNull();
        expect(inner.searchParams.get("tag")).toBeNull();
        expect(inner.searchParams.get("subid")).toBeNull();
        expect(inner.searchParams.get("fbclid")).toBeNull();
        expect(inner.searchParams.get("gclid")).toBeNull();
        expect(inner.searchParams.get("irclickid")).toBeNull();
      }
      if (pollutedUrl.includes("flipkart.com")) {
        expect(innerA.searchParams.get("pid")).toBe("IPH15");
      }
    }
  });
});
