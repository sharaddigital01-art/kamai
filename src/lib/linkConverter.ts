/**
 * Affiliate link engine.
 *
 * Isomorphic on purpose (no Node-only imports) so the browser can use
 * `extractUrl` / `detectStore` for instant feedback while the server runs the
 * authoritative conversion.
 *
 * Pipeline:  paste → extractUrl → validate → (expand short link) → canonicalise
 *            → buildAffiliateUrl(subId) → short code is minted by the caller.
 *
 * Security stance: allow-list only. A URL is accepted only if its hostname IS or
 * is a subdomain of a partner domain. That makes the stored destination safe to
 * redirect to (no open redirect) and keeps short-link expansion from becoming SSRF.
 */

export const MAX_URL_LENGTH = 2048;
export const MAX_SUBID_LENGTH = 32;

export type StoreSlug =
  | "flipkart"
  | "amazon"
  | "myntra"
  | "ajio"
  | "shopsy"
  | "nykaa"
  | "tatacliq"
  | "croma"
  | "jiomart"
  | "samsung"
  | "mamaearth"
  | "dominos"
  | "boat"
  | "puma"
  | "makemytrip"
  | "meesho";

export type LinkErrorCode =
  | "EMPTY_INPUT"
  | "NO_URL_FOUND"
  | "URL_TOO_LONG"
  | "INVALID_URL"
  | "UNSUPPORTED_PROTOCOL"
  | "SUSPICIOUS_URL"
  | "UNSUPPORTED_STORE"
  | "SHORT_LINK_UNRESOLVED"
  | "INVALID_SUBID"
  | "STORE_NOT_CONFIGURED";

export interface LinkError {
  ok: false;
  code: LinkErrorCode;
  message: string;
}

export interface StoreRule {
  slug: StoreSlug;
  name: string;
  /** Registrable domains. Subdomains match too (www., m., dl., ...). */
  domains: readonly string[];
  /** Exact redirector hosts we are allowed to expand. VERIFY against the live shorteners you see. */
  shortDomains: readonly string[];
  canonicalHost: string;
  /** "params": append affiliate params directly. "network": wrap in an affiliate network deeplink. */
  strategy: "params" | "network";
  paramNames?: { affiliateId: string; subId: string };
  /** Query params removed during canonicalisation (on top of GLOBAL_STRIP). */
  stripParams: readonly (string | RegExp)[];
}

export const STORE_RULES: Readonly<Record<StoreSlug, StoreRule>> = {
  flipkart: {
    slug: "flipkart",
    name: "Flipkart",
    domains: ["flipkart.com"],
    shortDomains: ["fkrt.it"],
    canonicalHost: "www.flipkart.com",
    strategy: "params",
    // Verify these names against your Flipkart Affiliate dashboard before launch.
    paramNames: { affiliateId: "affid", subId: "affExtParam1" },
    stripParams: [/^otracker/i, "iid", "ssid", "srno", "fm", "ppt", "ppn", "cid"],
  },
  myntra: {
    slug: "myntra",
    name: "Myntra",
    domains: ["myntra.com"],
    shortDomains: ["myntr.it"],
    canonicalHost: "www.myntra.com",
    strategy: "network",
    stripParams: ["referer", "rf"],
  },
  ajio: {
    slug: "ajio",
    name: "Ajio",
    domains: ["ajio.com"],
    shortDomains: [],
    canonicalHost: "www.ajio.com",
    strategy: "network",
    stripParams: [],
  },
  amazon: {
    slug: "amazon",
    name: "Amazon",
    domains: ["amazon.in", "amazon.com", "amazon.co.uk", "amazon.de", "amazon.fr", "amazon.es", "amazon.it", "amazon.ca", "amazon.com.au", "amazon.co.jp", "amazon.ae"],
    shortDomains: ["amzn.to", "amzn.in", "amazn.lt", "a.co", "amzn.cl", "amzn.eu"],
    canonicalHost: "www.amazon.in",
    strategy: "params",
    paramNames: { affiliateId: "tag", subId: "ascsubtag" },
    stripParams: ["tag", "ascsubtag", "linkCode", "linkId", "ref", "ref_", "keywords", "qid", "sr", "crid", "sprefix", "th", "psc", "smid", "creative", "creativeASIN", "camp", /^pf_rd_/i],
  },
  shopsy: {
    slug: "shopsy",
    name: "Shopsy",
    domains: ["shopsy.in"],
    shortDomains: [],
    canonicalHost: "www.shopsy.in",
    strategy: "network",
    stripParams: [],
  },
  nykaa: {
    slug: "nykaa",
    name: "Nykaa",
    domains: ["nykaa.com"],
    shortDomains: [],
    canonicalHost: "www.nykaa.com",
    strategy: "network",
    stripParams: [],
  },
  tatacliq: {
    slug: "tatacliq",
    name: "Tata CLiQ",
    domains: ["tatacliq.com"],
    shortDomains: [],
    canonicalHost: "www.tatacliq.com",
    strategy: "network",
    stripParams: [],
  },
  croma: {
    slug: "croma",
    name: "Croma",
    domains: ["croma.com"],
    shortDomains: [],
    canonicalHost: "www.croma.com",
    strategy: "network",
    stripParams: [],
  },
  jiomart: {
    slug: "jiomart",
    name: "JioMart",
    domains: ["jiomart.com"],
    shortDomains: [],
    canonicalHost: "www.jiomart.com",
    strategy: "network",
    stripParams: [],
  },
  samsung: {
    slug: "samsung",
    name: "Samsung",
    domains: ["samsung.com"],
    shortDomains: [],
    canonicalHost: "www.samsung.com",
    strategy: "network",
    stripParams: [],
  },
  mamaearth: {
    slug: "mamaearth",
    name: "Mamaearth",
    domains: ["mamaearth.in"],
    shortDomains: [],
    canonicalHost: "mamaearth.in",
    strategy: "network",
    stripParams: [],
  },
  dominos: {
    slug: "dominos",
    name: "Domino's",
    domains: ["dominos.co.in"],
    shortDomains: [],
    canonicalHost: "pizzaonline.dominos.co.in",
    strategy: "network",
    stripParams: [],
  },
  boat: {
    slug: "boat",
    name: "BoAt",
    domains: ["boat-lifestyle.com"],
    shortDomains: [],
    canonicalHost: "www.boat-lifestyle.com",
    strategy: "network",
    stripParams: [],
  },
  puma: {
    slug: "puma",
    name: "Puma",
    domains: ["puma.com"],
    shortDomains: [],
    canonicalHost: "in.puma.com",
    strategy: "network",
    stripParams: [],
  },
  makemytrip: {
    slug: "makemytrip",
    name: "MakeMyTrip",
    domains: ["makemytrip.com"],
    shortDomains: [],
    canonicalHost: "www.makemytrip.com",
    strategy: "network",
    stripParams: [],
  },
  meesho: {
    slug: "meesho",
    name: "Meesho",
    domains: ["meesho.com"],
    shortDomains: [],
    canonicalHost: "www.meesho.com",
    strategy: "network",
    stripParams: [],
  },
};

/** Tracking / foreign-affiliate params removed from every URL so nobody else's tag survives. */
const GLOBAL_STRIP: readonly RegExp[] = [
  /^utm_/i,
  /^(fbclid|gclid|msclkid|dclid|igshid|yclid|mc_cid|mc_eid)$/i,
  /^aff/i, // affid, affExtParam1, affiliate_id, aff_sub ...
  /^(irclickid|ranmid|raneaid|ransiteid|clickid|click_id|subid\d*|sub_id\d*|pub_id|publisher_id|cmpid|chnl_id|tag|tag_id|share_tag|ascsubtag)$/i,
];

const NESTED_TRACKING_PARAM_NAMES = new Set([
  "url",
  "u",
  "dest",
  "destination",
  "target",
  "redirect",
  "redirect_url",
  "link",
]);

const CUELINKS_EXTRA_STRIP_RE =
  /^(?:utm_.*|aff.*|fbclid|gclid|msclkid|dclid|igshid|yclid|mc_cid|mc_eid|irclickid|ranmid|raneaid|ransiteid|clickid|click_id|subid\d*|sub_id\d*|pub_id|publisher_id|cmpid|cid|chnl_id|tag|tag_id|share_tag|ascsubtag|linkcode|linkid|ref|ref_|creative|camp|creativeasin|source|referer|rf|otracker.*|iid|ssid|srno|fm|ppt|ppn|pf_rd_.*)$/i;

/**
 * Unwrap nested affiliate redirectors (e.g. linksredirect.com/?url=..., kamaikaro.in/api/r?url=...)
 * and strip third-party affiliate/tracking parameters before wrapping a merchant URL in Cuelinks.
 */
export function cleanMerchantUrlForCuelinks(rawUrl: string, maxDepth: number = 5): string {
  if (!rawUrl || typeof rawUrl !== "string") return "";
  let cur = rawUrl.trim();
  if (!cur) return "";
  if (!/^https?:\/\//i.test(cur)) {
    cur = `https://${cur}`;
  }

  for (let depth = 0; depth < maxDepth; depth++) {
    try {
      const parsed = new URL(cur);
      let unwrapped: string | null = null;
      for (const [k, v] of parsed.searchParams.entries()) {
        if (!NESTED_TRACKING_PARAM_NAMES.has(k.toLowerCase())) continue;
        let candidate = v.trim();
        try {
          if (candidate.includes("%3A") || candidate.includes("%2F") || candidate.includes("%25")) {
            candidate = decodeURIComponent(candidate).trim();
          }
        } catch {
          // keep raw candidate
        }
        if (/^https?:\/\//i.test(candidate)) {
          unwrapped = candidate;
          break;
        }
      }
      if (unwrapped && unwrapped !== cur) {
        cur = unwrapped;
      } else {
        break;
      }
    } catch {
      break;
    }
  }

  try {
    const parsed = new URL(cur);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return cur;
    for (const key of [...parsed.searchParams.keys()]) {
      if (CUELINKS_EXTRA_STRIP_RE.test(key)) {
        parsed.searchParams.delete(key);
      }
    }
    parsed.pathname = parsed.pathname.replace(/\/ref=[^/?#]+/gi, "");
    return parsed.toString();
  } catch {
    return cur;
  }
}

export function shouldStripParam(name: string, rule: StoreRule): boolean {
  if (GLOBAL_STRIP.some((re) => re.test(name))) return true;
  return rule.stripParams.some((p) => (typeof p === "string" ? p.toLowerCase() === name.toLowerCase() : p.test(name)));
}

// ---------------------------------------------------------------------------
// Extraction
// ---------------------------------------------------------------------------

const URL_RE = /(?:https?:\/\/|www\.)[^\s<>"'`]+/i;
const KNOWN_DOMAINS = Object.values(STORE_RULES)
  .flatMap((r) => [...r.domains, ...r.shortDomains])
  .map((d) => d.replace(/\./g, "\\."))
  .join("|");
const BARE_RE = new RegExp(`\\b(?:[a-z0-9-]+\\.)*(?:${KNOWN_DOMAINS})\\/[^\\s<>"'\`]*`, "i");

const BARE_ASIN_RE = /^B0[A-Z0-9]{8}$/i;

/** Extract a 10-character Amazon ASIN from URL paths, query parameters, or bare ASIN strings. */
export function extractAmazonAsin(input: string): string | null {
  if (!input) return null;
  const trimmed = input.trim();
  if (BARE_ASIN_RE.test(trimmed)) return trimmed.toUpperCase();
  const pathMatch = trimmed.match(
    /\/(?:dp|product|gp\/product|gp\/aw\/d|gp\/offer-listing|exec\/obidos\/ASIN|aw\/d|d|deal|ASIN)\/([A-Z0-9]{10})(?:[/?#&]|$)/i,
  );
  if (pathMatch?.[1]) return pathMatch[1].toUpperCase();
  const paramMatch = trimmed.match(/[?&](?:pd_rd_i|asin|creativeasin)=([A-Z0-9]{10})(?:[&#]|$)/i);
  if (paramMatch?.[1]) return paramMatch[1].toUpperCase();
  const directSegmentMatch = trimmed.match(/\/(B0[A-Z0-9]{8})(?:[/?#&]|$)/i);
  if (directSegmentMatch?.[1]) return directSegmentMatch[1].toUpperCase();
  return null;
}

/** Pull the first URL out of whatever the user pasted ("Great deal!! https://… 🔥"). */
export function extractUrl(text: string): string | null {
  const m = text.match(URL_RE) ?? text.match(BARE_RE);
  if (!m) {
    const trimmed = (text ?? "").trim();
    if (BARE_ASIN_RE.test(trimmed)) {
      return `https://www.amazon.in/dp/${trimmed.toUpperCase()}`;
    }
    return null;
  }
  let u = m[0].replace(/[)\]}>.,;:!?'"]+$/, "");
  if (!/^https?:\/\//i.test(u)) u = `https://${u}`;
  return u;
}

// ---------------------------------------------------------------------------
// Store matching
// ---------------------------------------------------------------------------

const hostMatches = (host: string, domain: string) => host === domain || host.endsWith(`.${domain}`);

export function matchStore(host: string): { rule: StoreRule; short: boolean } | null {
  for (const rule of Object.values(STORE_RULES)) {
    if (rule.domains.some((d) => hostMatches(host, d))) return { rule, short: false };
    if (rule.shortDomains.includes(host)) return { rule, short: true };
  }
  return null;
}

/** UI hint only ("Flipkart link detected"). The server never trusts this. */
export function detectStore(input: string): StoreRule | null {
  const u = extractUrl(input);
  if (!u) return null;
  try {
    return matchStore(new URL(u).hostname.toLowerCase())?.rule ?? null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Parse + canonicalise
// ---------------------------------------------------------------------------

export interface ParsedProductUrl {
  ok: true;
  store: StoreSlug;
  storeName: string;
  originalUrl: string;
  /** https, normalised host, sorted params, no tracking/affiliate params, no fragment. */
  canonicalUrl: string;
}

const err = (code: LinkErrorCode, message: string): LinkError => ({ ok: false, code, message });

function canonicalHostFor(host: string, rule: StoreRule): string {
  if (rule.slug === "amazon") return rule.canonicalHost;
  const apex = rule.canonicalHost.replace(/^www\./, "");
  return host === apex || host === `www.${apex}` || host === `m.${apex}` ? rule.canonicalHost : host;
}

export function parseProductUrl(input: string): ParsedProductUrl | LinkError {
  const raw = (input ?? "").trim();
  if (!raw) return err("EMPTY_INPUT", "Paste a product link to get started.");

  const extracted = extractUrl(raw);
  if (!extracted) return err("NO_URL_FOUND", "We couldn't find a link in that text.");
  if (extracted.length > MAX_URL_LENGTH) return err("URL_TOO_LONG", "That link is too long to convert.");

  let url: URL;
  try {
    url = new URL(extracted);
  } catch {
    return err("INVALID_URL", "That doesn't look like a valid link.");
  }

  if (url.protocol !== "https:" && url.protocol !== "http:") {
    return err("UNSUPPORTED_PROTOCOL", "Only http and https links can be converted.");
  }
  if (url.username || url.password) return err("SUSPICIOUS_URL", "Links with embedded logins aren't allowed.");
  if (url.port && url.port !== "80" && url.port !== "443") return err("SUSPICIOUS_URL", "Links with custom ports aren't allowed.");

  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  // new URL() punycodes IDNs: anything non-ASCII shows up as xn--. Reject look-alike domains outright.
  if (!/^[a-z0-9.-]+$/.test(host) || host.split(".").some((l) => l.startsWith("xn--"))) {
    return err("SUSPICIOUS_URL", "That link's domain looks unusual, so we can't convert it.");
  }

  const match = matchStore(host);
  if (!match) {
    return err(
      "UNSUPPORTED_STORE",
      "Unsupported store domain. Try Amazon, Flipkart, Myntra, Ajio, Nykaa, Croma, Tata CLiQ, Samsung, BoAt, Puma, or another supported partner."
    );
  }
  if (match.short) return err("SHORT_LINK_UNRESOLVED", "Short link needs to be expanded first.");

  const { rule } = match;
  if (rule.slug === "amazon") {
    const asin = extractAmazonAsin(extracted);
    if (asin) {
      return {
        ok: true,
        store: rule.slug,
        storeName: rule.name,
        originalUrl: extracted,
        canonicalUrl: `https://${rule.canonicalHost}/dp/${asin}`,
      };
    }
  }

  const kept = [...url.searchParams.entries()]
    .filter(([k]) => !shouldStripParam(k, rule))
    .sort(([a, av], [b, bv]) => (a === b ? (av < bv ? -1 : av > bv ? 1 : 0) : a < b ? -1 : 1));
  const qs = new URLSearchParams(kept).toString();

  let path = url.pathname.replace(/\/{2,}/g, "/");
  if (path.length > 1) path = path.replace(/\/$/, "");

  return {
    ok: true,
    store: rule.slug,
    storeName: rule.name,
    originalUrl: extracted,
    canonicalUrl: `https://${canonicalHostFor(host, rule)}${path}${qs ? `?${qs}` : ""}`,
  };
}

// ---------------------------------------------------------------------------
// Short-link expansion (SSRF-safe: only ever fetches allow-listed redirector hosts)
// ---------------------------------------------------------------------------

export interface ExpandOptions {
  fetchImpl?: typeof fetch;
  maxHops?: number;
  timeoutMs?: number;
}

export async function parseProductUrlAsync(input: string, opts: ExpandOptions = {}): Promise<ParsedProductUrl | LinkError> {
  const first = parseProductUrl(input);
  if (first.ok || first.code !== "SHORT_LINK_UNRESOLVED") return first;

  const doFetch = opts.fetchImpl ?? fetch;
  const maxHops = opts.maxHops ?? 5;
  const original = extractUrl(input)!;
  const origMatch = matchStore(new URL(original).hostname.toLowerCase());
  const isAmazonShort = origMatch?.rule.slug === "amazon";
  const fallbackAsin = isAmazonShort ? extractAmazonAsin(original) : null;
  let current = original;

  const recoverAmazonAsin = (): ParsedProductUrl | null => {
    if (!fallbackAsin) return null;
    const recovered = parseProductUrl(`https://www.amazon.in/dp/${fallbackAsin}`);
    return recovered.ok ? { ...recovered, originalUrl: original } : null;
  };

  for (let hop = 0; hop < maxHops; hop++) {
    const u = new URL(current);
    const m = matchStore(u.hostname.toLowerCase());
    // Hard stop: never request anything that isn't a known redirector, over https only.
    if (!m?.short || u.protocol !== "https:") return recoverAmazonAsin() ?? err("SHORT_LINK_UNRESOLVED", "We couldn't expand that short link.");

    let res: Response;
    try {
      res = await doFetch(u.toString(), {
        method: "GET",
        redirect: "manual",
        signal: AbortSignal.timeout(opts.timeoutMs ?? 4000),
        headers: { "user-agent": "Mozilla/5.0 (compatible; KamaiLinkBot/1.0)" },
      });
    } catch {
      return recoverAmazonAsin() ?? err("SHORT_LINK_UNRESOLVED", "We couldn't expand that short link.");
    }

    const location = res.headers.get("location");
    if (!location) {
      if (isAmazonShort && res.status >= 200 && res.status < 300) {
        const html = await res.text().catch(() => "");
        const canonMatch =
          html.match(/<link[^>]+rel=["']canonical["'][^>]+href=["'](https?:\/\/[^"']+)["']/i) ||
          html.match(/<meta[^>]+property=["']og:url["'][^>]+content=["'](https?:\/\/[^"']+)["']/i);
        const canonAsin = canonMatch?.[1] ? extractAmazonAsin(canonMatch[1]) : null;
        if (canonAsin) {
          const parsedCanon = parseProductUrl(`https://www.amazon.in/dp/${canonAsin}`);
          if (parsedCanon.ok) return { ...parsedCanon, originalUrl: original };
        }
      } else {
        await res.body?.cancel().catch(() => undefined);
      }
      return recoverAmazonAsin() ?? err("SHORT_LINK_UNRESOLVED", "We couldn't expand that short link.");
    }
    await res.body?.cancel().catch(() => undefined);

    current = new URL(location, u).toString();
    const parsed = parseProductUrl(current);
    if (parsed.ok) {
      // Guard against amzn.to/<ASIN> redirecting to bare root https://www.amazon.com/ without an ASIN
      if (parsed.store === "amazon" && fallbackAsin && !extractAmazonAsin(parsed.canonicalUrl)) {
        return recoverAmazonAsin() ?? { ...parsed, originalUrl: original };
      }
      return { ...parsed, originalUrl: original };
    }
    if (parsed.code !== "SHORT_LINK_UNRESOLVED") return parsed; // e.g. redirected off the allow-list → reject
  }
  return recoverAmazonAsin() ?? err("SHORT_LINK_UNRESOLVED", "That short link redirected too many times.");
}

// ---------------------------------------------------------------------------
// Affiliate URL construction
// ---------------------------------------------------------------------------

export interface StoreCredentials {
  /** strategy "params": your affiliate id */
  affiliateId?: string;
  /** strategy "network": https URL containing {url} and optionally {subid} */
  deeplinkTemplate?: string;
}
export type AffiliateConfig = Partial<Record<StoreSlug, StoreCredentials>>;

export interface AffiliateLink {
  ok: true;
  store: StoreSlug;
  canonicalUrl: string;
  destinationUrl: string;
  subId: string;
}

export function sanitizeSubId(raw: string): string {
  // Preserve underscores so worker-style subids (e.g. "dgu4Ci_tg") survive intact.
  // Hyphens and other non-word chars are stripped so only [A-Za-z0-9_] remain.
  return raw.replace(/[^A-Za-z0-9_]/g, "").slice(0, MAX_SUBID_LENGTH);
}

/** sub-id = user's opaque prefix + link code → resolves to exactly one GeneratedLink (and so one user). */
export function makeSubId(userPrefix: string, linkCode: string): string {
  return sanitizeSubId(`${userPrefix}${linkCode}`);
}

export function buildAffiliateUrl(parsed: ParsedProductUrl, subId: string, config: AffiliateConfig): AffiliateLink | LinkError {
  const rule = STORE_RULES[parsed.store];
  const cleanSub = sanitizeSubId(subId);
  if (!cleanSub) return err("INVALID_SUBID", "Missing tracking id.");
  const creds = config[parsed.store];

  if (parsed.store === "amazon") {
    const asin = extractAmazonAsin(parsed.canonicalUrl);
    const baseCanonical = asin ? `https://www.amazon.in/dp/${asin}` : parsed.canonicalUrl;
    const u = new URL(baseCanonical);
    if (creds?.affiliateId) {
      u.searchParams.set("tag", creds.affiliateId);
    } else {
      const masterTag = (typeof process !== "undefined" && process.env?.AMAZON_ASSOCIATE_TAG) || "kamaikaro02-21";
      u.searchParams.set("tag", masterTag);
      u.searchParams.set("ascsubtag", cleanSub);
    }
    return { ok: true, store: parsed.store, canonicalUrl: baseCanonical, destinationUrl: u.toString(), subId: cleanSub };
  }

  if (rule.strategy === "params") {
    if (!creds?.affiliateId || !rule.paramNames) {
      return err("STORE_NOT_CONFIGURED", `${rule.name} isn't configured yet.`);
    }
    const u = new URL(parsed.canonicalUrl);
    u.searchParams.set(rule.paramNames.affiliateId, creds.affiliateId);
    u.searchParams.set(rule.paramNames.subId, cleanSub);
    return { ok: true, store: parsed.store, canonicalUrl: parsed.canonicalUrl, destinationUrl: u.toString(), subId: cleanSub };
  }

  const tpl = creds?.deeplinkTemplate;
  // If NO template is configured at all, fall back to env-var Cuelinks publisher ID/channel (Finding 3 fix).
  // If a template IS provided but invalid, fail closed — that's misconfiguration, not "unconfigured".
  if (!tpl) {
    const pubId = (typeof process !== "undefined" && (process.env?.CUELINKS_PUB_ID || process.env?.CUELINKS_CID)) || "282274";
    const channelId = (typeof process !== "undefined" && (process.env?.CUELINKS_CHANNEL_ID || process.env?.CUELINKS_CHNL_ID)) || "333519";
    if (pubId && channelId) {
      const destinationUrl =
        `https://linksredirect.com/?cid=${encodeURIComponent(pubId)}` +
        `&chnl_id=${encodeURIComponent(channelId)}` +
        `&subid=${encodeURIComponent(cleanSub)}` +
        `&url=${encodeURIComponent(parsed.canonicalUrl)}`;
      return { ok: true, store: parsed.store, canonicalUrl: parsed.canonicalUrl, destinationUrl, subId: cleanSub };
    }
    return err("STORE_NOT_CONFIGURED", `${rule.name} isn't configured yet.`);
  }
  if (!/^https:\/\//i.test(tpl) || !tpl.includes("{url}")) {
    return err("STORE_NOT_CONFIGURED", `${rule.name}'s link template is invalid.`);
  }
  const destinationUrl = tpl
    .replaceAll("{url}", encodeURIComponent(parsed.canonicalUrl))
    .replaceAll("{subid}", encodeURIComponent(cleanSub));
  try {
    new URL(destinationUrl);
  } catch {
    return err("STORE_NOT_CONFIGURED", `${rule.name}'s link template is invalid.`);
  }
  return { ok: true, store: parsed.store, canonicalUrl: parsed.canonicalUrl, destinationUrl, subId: cleanSub };
}

/** One-shot helper: paste → affiliate link. */
export async function convertLink(
  input: string,
  subId: string,
  config: AffiliateConfig,
  opts?: ExpandOptions,
): Promise<AffiliateLink | LinkError> {
  const parsed = await parseProductUrlAsync(input, opts);
  if (!parsed.ok) return parsed;
  return buildAffiliateUrl(parsed, subId, config);
}
