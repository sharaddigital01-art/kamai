import type { MetadataRoute } from "next";
import { getAppUrl } from "@/lib/affiliateConfig";

export default function robots(): MetadataRoute.Robots {
  const baseUrl = getAppUrl();

  return {
    rules: [
      {
        userAgent: "*",
        allow: ["/", "/partners", "/make-links", "/contact", "/privacy", "/terms"],
        disallow: [
          "/admin",
          "/admin/*",
          "/api/*",
          "/profile",
          "/earnings",
          "/reports",
          "/links",
          "/telegram-bot",
          "/r/*",
        ],
      },
    ],
    sitemap: `${baseUrl}/sitemap.xml`,
  };
}
