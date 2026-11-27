import type { AffiliateConfig } from "./linkConverter";

/** Server-only: your affiliate credentials come from env, never from the database or client. */
export function loadAffiliateConfig(env: NodeJS.ProcessEnv = process.env): AffiliateConfig {
  return {
    flipkart: { affiliateId: env.FLIPKART_AFFID || "demo_affid" },
    myntra: { deeplinkTemplate: env.MYNTRA_DEEPLINK_TEMPLATE || "https://myntra.com/deeplink?url={url}&subid={subid}" },
    ajio: { deeplinkTemplate: env.AJIO_DEEPLINK_TEMPLATE || "https://ajio.com/deeplink?url={url}&subid={subid}" },
  };
}

export function getAppUrl(): string {
  const configured =
    process.env.SHORT_URL_BASE ||
    process.env.NEXT_PUBLIC_APP_URL ||
    process.env.APP_URL;

  const trimmed = configured?.trim().replace(/\/+$/, "");
  const isLocalhost = Boolean(
    trimmed && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(trimmed)
  );

  if (trimmed && !(process.env.NODE_ENV === "production" && isLocalhost)) {
    return trimmed;
  }

  if (process.env.NODE_ENV === "development") {
    return "http://localhost:3000";
  }

  return "https://www.kamaikaro.in";
}

export function shortUrlFor(code: string): string {
  const base = getAppUrl();
  return `${base}/r/${code}`;
}
