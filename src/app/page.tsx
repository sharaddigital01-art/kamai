import { unstable_cache } from "next/cache";
import { HeroBannerCarousel } from "@/components/home/HeroBannerCarousel";
import { LandingGuestHeroBanner } from "@/components/home/LandingGuestHeroBanner";
import { CategoryPills } from "@/components/home/CategoryPills";
import { QuickPromoTiles } from "@/components/home/QuickPromoTiles";
import { TopSellersGrid } from "@/components/home/TopSellersGrid";
import { FlashDealHero } from "@/components/home/FlashDealHero";
import { CategorySectionDeals } from "@/components/home/CategorySectionDeals";
import { DynamicFeaturedDealsSection } from "@/components/home/DynamicFeaturedDealsSection";
import { DealFeed } from "@/components/DealFeed";
import { getDeals, parseDealFilters, type DealFilters } from "@/lib/deals";
import { getBanners, getFeaturedDeals } from "@/app/admin/content/contentStore";

const getCachedPublicBanners = unstable_cache(
  () => getBanners(false).catch(() => []),
  ["home-banners"],
  { revalidate: 300, tags: ["home-catalog"] }
);

const getCachedFeaturedDeals = unstable_cache(
  () => getFeaturedDeals(false).catch(() => []),
  ["home-featured-deals"],
  { revalidate: 300, tags: ["home-catalog"] }
);

const getCachedHomeDeals = unstable_cache(
  (filtersJson: string) => {
    const parsed = JSON.parse(filtersJson) as DealFilters;
    return getDeals({ ...parsed, page: 1, limit: 30 });
  },
  ["home-deals"],
  { revalidate: 300, tags: ["home-catalog"] }
);

export default async function HomePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const sp = await searchParams;
  const filters = parseDealFilters(sp);
  const filtersKey = JSON.stringify({
    q: filters.q ?? "",
    store: filters.store ?? "",
    category: filters.category ?? "",
    sort: filters.sort ?? "",
  });

  // Fetch dynamic CMS banners and featured deals alongside cached catalog deals (5-min ISR)
  const [dynamicBanners, dynamicFeaturedDeals, allDeals] = await Promise.all([
    getCachedPublicBanners(),
    getCachedFeaturedDeals(),
    getCachedHomeDeals(filtersKey),
  ]);
  const items = allDeals.items;

  // Deduplicate deals across homepage sections so each row/grid shows distinct items in balanced 4-card rows
  const usedIds = new Set<string>();
  const takeUnique = (candidates: typeof items, count: number) => {
    const picked: typeof items = [];
    for (const item of candidates) {
      if (picked.length >= count) break;
      if (!usedIds.has(item.id)) {
        usedIds.add(item.id);
        picked.push(item);
      }
    }
    return picked;
  };

  const topSellerDeals = takeUnique(items, 4);
  const flipkartDeals = takeUnique(
    items.filter((d) => d.store.slug === "flipkart"),
    4
  );
  const amazonDeals = takeUnique(
    items.filter((d) => d.store.slug === "amazon"),
    4
  );
  const fashionDeals = takeUnique(
    items.filter(
      (d) =>
        d.category === "fashion" ||
        d.category === "footwear" ||
        d.category === "accessories" ||
        d.store.slug === "myntra" ||
        d.store.slug === "ajio"
    ),
    4
  );

  const hasSpecificFilter = Boolean(filters.q || filters.store || (filters.category && filters.category !== "super-sellers"));

  return (
    <div className="space-y-2 pb-8">
      {sp.error === "access-denied" && (
        <div role="alert" className="mt-3 rounded-2xl bg-red-50 p-4 text-xs font-semibold text-red-800 ring-1 ring-red-200 shadow-sm flex items-center justify-between">
          <div className="flex items-center gap-2">
            <span className="flex h-5 w-5 items-center justify-center rounded-full bg-red-200 text-red-700 font-bold">!</span>
            <span>Access Denied: You must be an authorized administrator to access the Admin Panel.</span>
          </div>
        </div>
      )}

      {sp.link === "not-found" && (
        <div role="status" className="mt-3 rounded-2xl bg-amber-50 p-3 text-xs font-semibold text-amber-800 ring-1 ring-amber-200">
          That short link doesn't exist or has expired.
        </div>
      )}

      {/* Guest Hero Banner (unmounts instantly upon authentication) */}
      <LandingGuestHeroBanner />

      {/* 1. Hero Promotional Banner Carousel (Dynamic CMS + Static Fallback) */}
      <HeroBannerCarousel banners={dynamicBanners} />

      {/* 2. Horizontal Category Pills */}
      <CategoryPills />

      {/* 3. Quick Promo Tiles */}
      <QuickPromoTiles />

      {/* Dynamic Handpicked Featured Deals (from CMS) */}
      <DynamicFeaturedDealsSection deals={dynamicFeaturedDeals} />

      {/* If user searched or applied a filter, show direct filtered feed */}
      {hasSpecificFilter ? (
        <section className="mt-6">
          <div className="flex items-center justify-between mb-3">
            <h2 className="font-display text-lg font-extrabold uppercase tracking-tight text-ink">
              {filters.q ? `Results for "${filters.q}"` : `${filters.store ? filters.store.toUpperCase() : filters.category?.toUpperCase()} DEALS`}
            </h2>
          </div>
          <DealFeed initial={allDeals} filters={filters} />
        </section>
      ) : (
        <>
          {/* 4. Top Sellers Balanced Grid */}
          <TopSellersGrid deals={topSellerDeals} />

          {/* 5. Flash Deals Red Hero with UTC Countdown */}
          <FlashDealHero />

          {/* 6. Flipkart Top Sellers */}
          <CategorySectionDeals
            title="FLIPKART TOP SELLERS"
            storeBadge="Flipkart"
            badgeBg="bg-[#2874F0]"
            storeSlug="flipkart"
            deals={flipkartDeals}
          />

          {/* 7. Amazon Festival */}
          <CategorySectionDeals
            title="AMAZON FESTIVAL"
            storeBadge="Amazon"
            badgeBg="bg-[#FF9900]"
            storeSlug="amazon"
            deals={amazonDeals}
          />

          {/* 8. Best in Fashion */}
          <CategorySectionDeals
            title="BEST IN FASHION"
            storeBadge="Myntra & Ajio"
            badgeBg="bg-[#E5336A]"
            storeSlug="myntra"
            deals={fashionDeals}
          />
        </>
      )}
    </div>
  );
}
