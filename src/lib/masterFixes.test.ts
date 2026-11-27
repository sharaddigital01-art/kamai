import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { getAppUrl, shortUrlFor } from "./affiliateConfig";
import { verifyUnifiedOtp } from "./otp";
import { detectStore } from "./linkConverter";
import { getInitials, getReferralUrl } from "./userUtils";
import {
  validateUpiInput,
  validateBankInput,
} from "./payoutUtils";
import { encryptAccountNumber } from "./payoutCrypto";
import { buildCleanDealShareMessage } from "./dealShare";
import * as authMod from "./auth";
import { POST as convertLinkHandler } from "../app/api/convert-link/route";
import robots from "../app/robots";
import sitemap from "../app/sitemap";

describe("Master Production Hardening & Feature Verification", () => {
  const envSnapshot = { ...process.env };

  beforeEach(() => {
    vi.restoreAllMocks();
    process.env = { ...envSnapshot };
  });

  afterEach(() => {
    vi.restoreAllMocks();
    process.env = { ...envSnapshot };
  });

  it("getAppUrl() never returns localhost in production and honors configured hosts", () => {
    delete process.env.SHORT_URL_BASE;
    delete process.env.NEXT_PUBLIC_APP_URL;
    delete process.env.APP_URL;

    (process.env as any).NODE_ENV = "production";
    expect(getAppUrl()).toBe("https://www.kamaikaro.in");
    expect(shortUrlFor("abc123")).toBe("https://www.kamaikaro.in/r/abc123");

    // Stale localhost URL in production must be ignored
    process.env.NEXT_PUBLIC_APP_URL = "http://localhost:3000";
    expect(getAppUrl()).toBe("https://www.kamaikaro.in");

    // Explicit prod host works without trailing slash
    process.env.SHORT_URL_BASE = "https://kamaikaro.in/";
    expect(getAppUrl()).toBe("https://kamaikaro.in");

    // Development fallback only in NODE_ENV=development
    delete process.env.SHORT_URL_BASE;
    delete process.env.NEXT_PUBLIC_APP_URL;
    (process.env as any).NODE_ENV = "development";
    expect(getAppUrl()).toBe("http://localhost:3000");
  });

  it("strictly disables 123456 test OTP bypass outside test environments", () => {
    const prevNodeEnv = process.env.NODE_ENV;
    const prevVitest = process.env.VITEST;
    try {
      (process.env as any).NODE_ENV = "production";
      delete (process.env as any).VITEST;

      const prodAttempt = verifyUnifiedOtp({
        email: "attacker@example.com",
        otp: "123456",
      });
      expect(prodAttempt.ok).toBe(false);

      (process.env as any).NODE_ENV = "development";
      const devAttempt = verifyUnifiedOtp({
        email: "browser@example.com",
        otp: "123456",
      });
      expect(devAttempt.ok).toBe(false);
    } finally {
      (process.env as any).NODE_ENV = prevNodeEnv;
      if (prevVitest !== undefined) process.env.VITEST = prevVitest;
    }
  });

  it("enforces domain allowlist on detectStore & /api/convert-link", async () => {
    expect(detectStore("https://example.com/product/123")).toBeNull();
    expect(detectStore("https://www.nykaa.com/lip-gloss/p/123")?.slug).toBe("nykaa");
    expect(detectStore("https://www.samsung.com/in/tv")?.slug).toBe("samsung");
    expect(detectStore("https://www.amazon.in/dp/B08N5WRWNW")?.slug).toBe("amazon");

    // Reject unsupported domain for authenticated user before calling Cuelinks
    vi.spyOn(authMod, "getApiUser").mockResolvedValue({
      id: "00000000-0000-0000-0000-000000000999",
      email: "tester@kamaikaro.in",
      phone: null,
      name: "Test Partner",
      role: "USER",
      isSuspended: false,
      referralCode: "TEST999",
      subIdPrefix: "t99",
      referredById: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const badReq = new Request("https://www.kamaikaro.in/api/convert-link", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ url: "https://example.com/item" }),
    });
    const badRes = await convertLinkHandler(badReq);
    const badData = await badRes.json();
    expect(badRes.status).toBe(422);
    expect(badData.error?.code).toBe("UNSUPPORTED_STORE");

    const ssrfReq = new Request("https://www.kamaikaro.in/api/convert-link", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ url: "http://127.0.0.1:8080/internal" }),
    });
    const ssrfRes = await convertLinkHandler(ssrfReq);
    expect(ssrfRes.status).toBe(422);
  });

  it("generates uniform multi-word initials and canonical referral share URLs", () => {
    expect(getInitials("Sharad Mishra", "sharad@example.com")).toBe("SM");
    expect(getInitials("Rahul", "rahul@example.com")).toBe("RA");
    expect(getInitials(null, "vikas@example.com")).toBe("VI");
    expect(getInitials(null, null)).toBe("P");

    delete process.env.SHORT_URL_BASE;
    delete process.env.NEXT_PUBLIC_APP_URL;
    expect(getReferralUrl("KAMAI77")).toBe("https://www.kamaikaro.in/signup?ref=KAMAI77");
  });

  it("validates UPI & Bank Transfer payout inputs and encrypts account numbers", () => {
    expect(validateUpiInput("rahul@oksbi").ok).toBe(true);
    expect(validateUpiInput("invalid-upi").ok).toBe(false);

    const validBank = validateBankInput({
      accountHolder: "Rahul Sharma",
      accountNumber: "123456789012",
      confirmAccountNumber: "123456789012",
      ifsc: "hdfc0001234",
      bankName: "HDFC Bank",
    });
    expect(validBank.ok).toBe(true);
    if (validBank.ok) {
      expect(validBank.value.ifsc).toBe("HDFC0001234");
      expect(validBank.value.accountLast4).toBe("9012");
    }

    expect(
      validateBankInput({
        accountHolder: "Rahul Sharma",
        accountNumber: "123456789012",
        confirmAccountNumber: "999999999999",
        ifsc: "HDFC0001234",
        bankName: "HDFC Bank",
      }).ok
    ).toBe(false);

    expect(
      validateBankInput({
        accountHolder: "Rahul Sharma",
        accountNumber: "123456789012",
        confirmAccountNumber: "123456789012",
        ifsc: "BADIFSC",
        bankName: "HDFC Bank",
      }).ok
    ).toBe(false);

    const enc = encryptAccountNumber("123456789012");
    expect(enc).not.toContain("123456789012");
    expect(enc.split(".").length).toBe(3);
  });

  it("builds clean shopper share copy without exposing affiliate profit", () => {
    const msg = buildCleanDealShareMessage({
      storeName: "Flipkart",
      title: "boAt Airdopes 141",
      pricePaise: 129900,
      mrpPaise: 449000,
      discountPct: 71,
      shareUrl: "https://www.kamaikaro.in/r/abc123",
    });
    expect(msg).toContain("https://www.kamaikaro.in/r/abc123");
    expect(msg).not.toMatch(/You Also Earn|Profit Link|% Profit/i);
  });

  it("exports production-safe robots.txt and sitemap.xml", () => {
    delete process.env.SHORT_URL_BASE;
    delete process.env.NEXT_PUBLIC_APP_URL;

    const r = robots();
    expect(r.sitemap).toBe("https://www.kamaikaro.in/sitemap.xml");
    const rule = Array.isArray(r.rules) ? r.rules[0] : r.rules;
    expect(rule?.disallow).toContain("/admin");

    const sm = sitemap();
    const urls = sm.map((entry) => entry.url);
    expect(urls).toContain("https://www.kamaikaro.in");
    expect(urls).toContain("https://www.kamaikaro.in/partners");
    expect(urls.some((u) => u.includes("localhost:3000"))).toBe(false);
  });
});
