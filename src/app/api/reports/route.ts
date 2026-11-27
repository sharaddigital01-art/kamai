import { NextResponse } from "next/server";
import { getApiUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { safePaise, safeCommissionPaise } from "@/lib/money";
import {
  isDatabaseConfigured,
  getUserBalances,
  getLiveLedger,
  getLiveWithdrawals,
  getLiveClicks,
  getLiveTotalClicks,
  getMockConversions,
  findMockUserById,
  DEMO_USER,
} from "@/lib/mockData";
import {
  fetchCuelinksTransactions,
  syncCuelinksTransactions,
  fetchCuelinksClicks,
  syncCuelinksClicks,
} from "@/lib/cuelinksSync";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;

function toLocalDate(date: Date | string, tzOffsetMinutes: number): Date {
  return new Date(new Date(date).getTime() - tzOffsetMinutes * 60_000);
}

function getLocalDateKey(date: Date | string, tzOffsetMinutes: number): string {
  return toLocalDate(date, tzOffsetMinutes).toISOString().slice(0, 10);
}

function getLocalHour(date: Date | string, tzOffsetMinutes: number): number {
  return toLocalDate(date, tzOffsetMinutes).getUTCHours();
}

function buildRangeLabels(queryRange: string, now: Date, tzOffsetMinutes: number): string[] {
  const localNow = toLocalDate(now, tzOffsetMinutes);
  if (queryRange === "today") {
    return ["12 AM", "4 AM", "8 AM", "12 PM", "4 PM", "8 PM", "Now"];
  }
  if (queryRange === "yesterday") {
    return ["12 AM", "4 AM", "8 AM", "12 PM", "4 PM", "8 PM", "11:59 PM"];
  }
  if (queryRange === "30d") {
    const daySteps = [29, 24, 19, 14, 9, 4, 0];
    return daySteps.map((step) => {
      if (step === 0) return "Today";
      const d = new Date(localNow.getTime() - step * 86400000);
      return d.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
    });
  }
  if (queryRange === "all") {
    const out: string[] = [];
    for (let i = 6; i >= 0; i--) {
      const mDate = new Date(Date.UTC(localNow.getUTCFullYear(), localNow.getUTCMonth() - i, 1));
      out.push(
        i === 0
          ? "This Mo"
          : mDate.toLocaleDateString("en-US", { month: "short", year: "2-digit", timeZone: "UTC" })
      );
    }
    return out;
  }
  // Default 7d
  const labels7d: string[] = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date(localNow.getTime() - i * 86400000);
    labels7d.push(
      i === 0 ? "Today" : d.toLocaleDateString("en-US", { weekday: "short", timeZone: "UTC" })
    );
  }
  return labels7d;
}

async function handleReports(req: Request) {
  const reqUrl = new URL(req.url);
  const queryUserId = reqUrl.searchParams.get("userId");
  const querySubId =
    reqUrl.searchParams.get("subid") || reqUrl.searchParams.get("subId");
  const shouldSync = reqUrl.searchParams.get("sync") === "true";
  const queryRange = (
    reqUrl.searchParams.get("range") || "all"
  ).toLowerCase().trim();
  const queryStartDate =
    reqUrl.searchParams.get("startDate") ||
    reqUrl.searchParams.get("start_date");
  const queryEndDate =
    reqUrl.searchParams.get("endDate") || reqUrl.searchParams.get("end_date");
  const rawTz = reqUrl.searchParams.get("tzOffset");
  const parsedTz = rawTz !== null && rawTz.trim() !== "" ? Number(rawTz) : -330; // Default IST (UTC+5:30)
  const tzOffsetMinutes = Number.isFinite(parsedTz) ? Math.max(-840, Math.min(840, parsedTz)) : -330;

  // Determine date boundaries
  const now = new Date();
  const localNow = toLocalDate(now, tzOffsetMinutes);
  const localMidnightUtc = (daysAgo: number, endOfDay = false) => {
    const baseMs = Date.UTC(
      localNow.getUTCFullYear(),
      localNow.getUTCMonth(),
      localNow.getUTCDate() - daysAgo,
      endOfDay ? 23 : 0,
      endOfDay ? 59 : 0,
      endOfDay ? 59 : 0,
      endOfDay ? 999 : 0
    );
    return new Date(baseMs + tzOffsetMinutes * 60_000);
  };

  let rangeStart: Date | null = null;
  let rangeEnd: Date | null = null;

  if (queryRange === "all") {
    rangeStart = null;
    rangeEnd = null;
  } else if (queryStartDate) {
    const s = new Date(queryStartDate);
    rangeStart = isNaN(s.getTime()) ? null : s;
    const e = queryEndDate ? new Date(queryEndDate) : now;
    rangeEnd = isNaN(e.getTime()) ? now : e;
  } else if (queryRange === "today") {
    rangeStart = localMidnightUtc(0, false);
    rangeEnd = now;
  } else if (queryRange === "yesterday") {
    rangeStart = localMidnightUtc(1, false);
    rangeEnd = localMidnightUtc(1, true);
  } else if (queryRange === "7d") {
    rangeStart = localMidnightUtc(6, false);
    rangeEnd = now;
  } else if (queryRange === "30d") {
    rangeStart = localMidnightUtc(29, false);
    rangeEnd = now;
  } else {
    rangeStart = null;
    rangeEnd = null;
  }

  let user = await getApiUser().catch(() => null);

  if (!user && (queryUserId || querySubId)) {
    if (queryUserId && isDatabaseConfigured()) {
      try {
        const u = await prisma.user.findUnique({ where: { id: queryUserId } });
        if (u) user = u as any;
      } catch {}
    }
    if (!user && queryUserId) {
      const mockU = findMockUserById(queryUserId);
      if (mockU) user = mockU as any;
    }
  }

  const emptyDailyStats = buildRangeLabels(queryRange, now, tzOffsetMinutes).map((label) => ({
    date: "",
    label,
    clicks: 0,
    profitPaise: 0,
    orders: 0,
  }));

  // Guest response
  if (!user) {
    const res = NextResponse.json({
      authenticated: false,
      user: null,
      activeSubId: null,
      range: queryRange,
      balances: {
        pending: 0,
        available: 0,
        inWithdrawal: 0,
        paid: 0,
        lifetime: 0,
      },
      stats: {
        totalProfitPaise: 0,
        allTimeProfitPaise: 0,
        availablePaise: 0,
        pendingPaise: 0,
        paidPaise: 0,
        inWithdrawalPaise: 0,
        totalClicks: 0,
        totalTransactions: 0,
        convRate: "0.0%",
        registeredUsersCount: 1,
      },
      dailyStats: emptyDailyStats,
      conversions: [],
      ledger: [],
      withdrawals: [],
      recentClicks: [],
    });
    res.headers.set(
      "Cache-Control",
      "no-store, no-cache, must-revalidate, max-age=0"
    );
    res.headers.set("Pragma", "no-cache");
    return res;
  }

  // Determine user active subId strictly (never a static or master account subId)
  const userPrefix = (
    (user as any).subIdPrefix ||
    user.referralCode ||
    user.id.slice(0, 8)
  ).trim();
  const activeSubId =
    (querySubId || "").trim() || `${userPrefix}_tg` || userPrefix;

  // If sync requested or on refresh: fetch external affiliate stats strictly by active subId
  if (shouldSync && activeSubId) {
    try {
      const [transactions, clicks] = await Promise.all([
        fetchCuelinksTransactions({ subId: activeSubId }).catch(() => []),
        fetchCuelinksClicks({ subId: activeSubId }).catch(() => []),
      ]);
      if (transactions.length > 0) {
        await syncCuelinksTransactions(transactions, {
          filterUserId: user.id,
          targetSubId: activeSubId,
        });
      }
      if (clicks.length > 0) {
        await syncCuelinksClicks(clicks, {
          filterUserId: user.id,
          targetSubId: activeSubId,
        });
      }
    } catch (syncErr) {
      console.warn("Reports active subId sync error:", syncErr);
    }
  }

  let balances = {
    pending: 0,
    available: 0,
    inWithdrawal: 0,
    paid: 0,
    lifetime: 0,
  };

  let ledger: any[] = [];
  let withdrawals: any[] = [];
  let conversions: any[] = [];
  let dailyStats: {
    date: string;
    label: string;
    clicks: number;
    profitPaise: number;
    orders: number;
  }[] = [];
  let totalClicks = 0;
  let totalTxns = 0;
  let periodProfitPaise = 0;

  const rawSubIds = [
    activeSubId,
    userPrefix,
    `${userPrefix}_tg`,
    `${userPrefix}_web`,
    `${userPrefix}_link`,
    user.id,
    user.referralCode,
  ].filter(Boolean) as string[];

  const userSubIds = Array.from(
    new Set([
      ...rawSubIds,
      ...rawSubIds.map((s) => s.toLowerCase()),
      ...rawSubIds.map((s) => s.toUpperCase()),
    ])
  );

  let dbSuccess = false;
  if (isDatabaseConfigured()) {
    try {
      const clickWhere = {
        OR: [
          { userId: user.id },
          { subId: { in: userSubIds, mode: "insensitive" as const } },
          { subId: { startsWith: userPrefix, mode: "insensitive" as const } },
          {
            subId: {
              startsWith: userPrefix.toLowerCase(),
              mode: "insensitive" as const,
            },
          },
        ],
      };

      const dateFilter = rangeStart
        ? {
            createdAt: {
              gte: rangeStart,
              ...(rangeEnd ? { lte: rangeEnd } : {}),
            },
          }
        : undefined;

      // Execute queries concurrently
      const [
        allUserRows,
        locked,
        userWithdrawals,
        periodClicksCount,
        shortAgg,
        genAgg,
        allUserConversions,
        recentClicks,
      ] = await Promise.all([
        prisma.earningsLedger.findMany({
          where: {
            userId: user.id,
            externalItemId: { not: "platform-cut" },
          },
          select: {
            id: true,
            externalOrderId: true,
            orderAmountPaise: true,
            userAmountPaise: true,
            status: true,
            createdAt: true,
            store: { select: { name: true, slug: true } },
          },
          orderBy: { createdAt: "desc" },
        }),
        prisma.withdrawal.aggregate({
          where: {
            userId: user.id,
            status: { in: ["REQUESTED", "PROCESSING"] },
          },
          _sum: { amountPaise: true },
        }),
        prisma.withdrawal.findMany({
          where: { userId: user.id },
          select: {
            id: true,
            userId: true,
            amountPaise: true,
            status: true,
            method: true,
            payoutSnapshot: true,
            requestedAt: true,
          },
          orderBy: { requestedAt: "desc" },
        }),
        prisma.click.count({
          where: {
            ...clickWhere,
            ...(dateFilter || {}),
          },
        }),
        prisma.shortLink.aggregate({
          where: clickWhere,
          _sum: { clickCount: true },
        }),
        prisma.generatedLink.aggregate({
          where: clickWhere,
          _sum: { clickCount: true },
        }),
        prisma.conversion.findMany({
          where: {
            OR: [
              { userId: user.id },
              { subid: { in: userSubIds, mode: "insensitive" as const } },
              {
                subid: {
                  startsWith: userPrefix,
                  mode: "insensitive" as const,
                },
              },
              {
                subid: {
                  startsWith: userPrefix.toLowerCase(),
                  mode: "insensitive" as const,
                },
              },
            ],
          },
          select: {
            id: true,
            transactionId: true,
            storeName: true,
            saleAmount: true,
            commission: true,
            status: true,
            subid: true,
            createdAt: true,
          },
          orderBy: { createdAt: "desc" },
        }),
        prisma.click.findMany({
          where: {
            ...clickWhere,
            ...(rangeStart
              ? {
                  createdAt: {
                    gte: rangeStart,
                    ...(rangeEnd ? { lte: rangeEnd } : {}),
                  },
                }
              : {
                  createdAt: {
                    gte: new Date(Date.now() - 210 * 86400000),
                  },
                }),
          },
          select: { createdAt: true },
        }),
      ]);

      // Calculate lifetime balances across all history with strict deduplication
      const seenLifetimeOrderKeys = new Set<string>();
      for (const row of allUserRows) {
        const key = String(row.externalOrderId || row.id || "").trim();
        if (key) seenLifetimeOrderKeys.add(key);

        if (row.status === "PENDING") balances.pending += row.userAmountPaise;
        else if (row.status === "CONFIRMED")
          balances.available += row.userAmountPaise;
        else if (row.status === "PAID") balances.paid += row.userAmountPaise;
      }

      // Add only non-duplicate conversions
      for (const c of allUserConversions) {
        const key = String(c.transactionId || c.id || "").trim();
        if (key && seenLifetimeOrderKeys.has(key)) continue; // already accounted for in ledger rows

        const st = String(c.status || "").toLowerCase();
        if (st === "paid" || st === "confirmed" || st === "approved") {
          if (key) seenLifetimeOrderKeys.add(key);
          const userCutPaise = Math.round(Number(c.commission || 0) * 70);
          balances.available += userCutPaise;
        } else if (st === "pending" || st === "open") {
          if (key) seenLifetimeOrderKeys.add(key);
          const userCutPaise = Math.round(Number(c.commission || 0) * 70);
          balances.pending += userCutPaise;
        }
      }

      const inWithdrawal = locked._sum.amountPaise ?? 0;
      balances.inWithdrawal = inWithdrawal;
      balances.available = Math.max(0, balances.available - inWithdrawal);
      balances.lifetime =
        balances.pending +
        balances.available +
        balances.inWithdrawal +
        balances.paid;

      // Filter rows and conversions strictly by the requested date range
      const filteredLedgerRows = allUserRows.filter((r) => {
        if (!rangeStart) return true;
        const rTime = r.createdAt ? new Date(r.createdAt).getTime() : 0;
        if (rangeEnd)
          return (
            rTime >= rangeStart.getTime() && rTime <= rangeEnd.getTime()
          );
        return rTime >= rangeStart.getTime();
      });

      const filteredConversions = allUserConversions.filter((c) => {
        if (!rangeStart) return true;
        const cTime = c.createdAt ? new Date(c.createdAt).getTime() : 0;
        if (rangeEnd)
          return (
            cTime >= rangeStart.getTime() && cTime <= rangeEnd.getTime()
          );
        return cTime >= rangeStart.getTime();
      });

      ledger = filteredLedgerRows.map((r) => ({
        id: r.id,
        store: r.store ? { name: r.store.name } : null,
        externalOrderId: r.externalOrderId,
        orderAmountPaise: r.orderAmountPaise,
        userAmountPaise: r.userAmountPaise,
        status: r.status,
        createdAt: r.createdAt,
      }));

      conversions = filteredConversions.map((c) => ({
        id: c.id,
        transactionId: c.transactionId,
        storeName: c.storeName,
        saleAmount: c.saleAmount,
        commission: c.commission,
        status: c.status,
        subid: c.subid,
        createdAt: c.createdAt,
      }));

      withdrawals = userWithdrawals.map((w) => ({
        id: w.id,
        userId: w.userId,
        amountPaise: w.amountPaise,
        status: w.status,
        method: w.method,
        upiId: (w.payoutSnapshot as any)?.upiId || "UPI",
        requestedAt: w.requestedAt,
      }));

      // Calculate total clicks for the period
      const sumShort = shortAgg._sum.clickCount ?? 0;
      const sumGen = genAgg._sum.clickCount ?? 0;
      totalClicks =
        queryRange === "all"
          ? Math.max(periodClicksCount, sumShort + sumGen)
          : periodClicksCount;

      // Count distinct successful orders and profit in the selected range without duplication
      const seenPeriodOrderKeys = new Set<string>();
      let distinctPeriodTxns = 0;
      let calculatedPeriodProfit = 0;

      for (const r of filteredLedgerRows) {
        const st = String(r.status || "").toLowerCase();
        if (st !== "rejected" && st !== "cancelled" && st !== "failed") {
          const key = String(r.externalOrderId || r.id || "").trim();
          if (key) seenPeriodOrderKeys.add(key);
          calculatedPeriodProfit += safePaise(r.userAmountPaise);
          distinctPeriodTxns++;
        }
      }

      for (const c of filteredConversions) {
        const st = String(c.status || "").toLowerCase();
        if (st !== "rejected" && st !== "cancelled" && st !== "failed") {
          const key = String(c.transactionId || c.id || "").trim();
          if (!key || !seenPeriodOrderKeys.has(key)) {
            if (key) seenPeriodOrderKeys.add(key);
            calculatedPeriodProfit += safeCommissionPaise(c.commission);
            distinctPeriodTxns++;
          }
        }
      }

      totalTxns = distinctPeriodTxns;
      periodProfitPaise =
        queryRange === "all" ? balances.lifetime : calculatedPeriodProfit;

      // Construct graph daily/hourly/monthly stats tailored cleanly to requested period and user's local timezone
      if (queryRange === "today" || queryRange === "yesterday") {
        const isYesterday = queryRange === "yesterday";
        const hourBuckets = [
          { label: "12 AM", startHour: 0, endHour: 4 },
          { label: "4 AM", startHour: 4, endHour: 8 },
          { label: "8 AM", startHour: 8, endHour: 12 },
          { label: "12 PM", startHour: 12, endHour: 16 },
          { label: "4 PM", startHour: 16, endHour: 20 },
          { label: "8 PM", startHour: 20, endHour: 22 },
          { label: isYesterday ? "11:59 PM" : "Now", startHour: 22, endHour: 24 },
        ];
        const targetDateStr = getLocalDateKey(
          isYesterday ? new Date(now.getTime() - 86400000) : now,
          tzOffsetMinutes
        );

        for (let bIdx = 0; bIdx < hourBuckets.length; bIdx++) {
          const bucket = hourBuckets[bIdx]!;
          const bClicks = recentClicks.filter((c) => {
            const h = getLocalHour(c.createdAt, tzOffsetMinutes);
            return h >= bucket.startHour && h < bucket.endHour;
          }).length;

          const seenBucketKeys = new Set<string>();
          let bProfit = 0;
          let bOrders = 0;

          for (const r of filteredLedgerRows) {
            const st = String(r.status || "").toLowerCase();
            if (st === "rejected" || st === "cancelled" || st === "failed") continue;
            const h = getLocalHour(r.createdAt, tzOffsetMinutes);
            if (h >= bucket.startHour && h < bucket.endHour) {
              const key = String(r.externalOrderId || r.id || "").trim();
              if (key) seenBucketKeys.add(key);
              bProfit += safePaise(r.userAmountPaise);
              bOrders++;
            }
          }

          for (const c of filteredConversions) {
            const st = String(c.status || "").toLowerCase();
            if (st === "rejected" || st === "cancelled" || st === "failed") continue;
            const h = getLocalHour(c.createdAt, tzOffsetMinutes);
            if (h >= bucket.startHour && h < bucket.endHour) {
              const key = String(c.transactionId || c.id || "").trim();
              if (!key || !seenBucketKeys.has(key)) {
                if (key) seenBucketKeys.add(key);
                bProfit += safeCommissionPaise(c.commission);
                bOrders++;
              }
            }
          }

          dailyStats.push({
            date: targetDateStr,
            label: bucket.label,
            clicks: bClicks,
            profitPaise: bProfit,
            orders: bOrders,
          });
        }
      } else if (queryRange === "30d") {
        // Group all 30 days across 7 contiguous multi-day buckets ending Today so zero orders/clicks are skipped
        const ranges = [
          { startDaysAgo: 29, endDaysAgo: 25 },
          { startDaysAgo: 24, endDaysAgo: 20 },
          { startDaysAgo: 19, endDaysAgo: 15 },
          { startDaysAgo: 14, endDaysAgo: 10 },
          { startDaysAgo: 9, endDaysAgo: 5 },
          { startDaysAgo: 4, endDaysAgo: 1 },
          { startDaysAgo: 0, endDaysAgo: 0 },
        ];

        for (const span of ranges) {
          const endLocal = new Date(localNow.getTime() - span.endDaysAgo * 86400000);
          const dateStr = endLocal.toISOString().slice(0, 10);
          const dayLabel =
            span.endDaysAgo === 0
              ? "Today"
              : endLocal.toLocaleDateString("en-US", {
                  month: "short",
                  day: "numeric",
                  timeZone: "UTC",
                });

          const spanStartMs = localMidnightUtc(span.startDaysAgo, false).getTime();
          const spanEndMs = localMidnightUtc(span.endDaysAgo, true).getTime();

          const dayClicks = recentClicks.filter((c) => {
            const t = new Date(c.createdAt).getTime();
            return t >= spanStartMs && t <= spanEndMs;
          }).length;

          const seenSpanKeys = new Set<string>();
          let spanProfit = 0;
          let spanOrders = 0;

          for (const r of filteredLedgerRows) {
            const st = String(r.status || "").toLowerCase();
            if (st === "rejected" || st === "cancelled" || st === "failed") continue;
            const t = r.createdAt ? new Date(r.createdAt).getTime() : 0;
            if (t >= spanStartMs && t <= spanEndMs) {
              const key = String(r.externalOrderId || r.id || "").trim();
              if (key) seenSpanKeys.add(key);
              spanProfit += safePaise(r.userAmountPaise);
              spanOrders++;
            }
          }

          for (const c of filteredConversions) {
            const st = String(c.status || "").toLowerCase();
            if (st === "rejected" || st === "cancelled" || st === "failed") continue;
            const t = c.createdAt ? new Date(c.createdAt).getTime() : 0;
            if (t >= spanStartMs && t <= spanEndMs) {
              const key = String(c.transactionId || c.id || "").trim();
              if (!key || !seenSpanKeys.has(key)) {
                if (key) seenSpanKeys.add(key);
                spanProfit += safeCommissionPaise(c.commission);
                spanOrders++;
              }
            }
          }

          dailyStats.push({
            date: dateStr,
            label: dayLabel,
            clicks: dayClicks,
            profitPaise: spanProfit,
            orders: spanOrders,
          });
        }
      } else if (queryRange === "all") {
        // All Time: 7 monthly buckets covering the past 6 months + current month
        const labels = buildRangeLabels("all", now, tzOffsetMinutes);
        for (let i = 6; i >= 0; i--) {
          const monthStartLocal = Date.UTC(
            localNow.getUTCFullYear(),
            localNow.getUTCMonth() - i,
            1,
            0,
            0,
            0,
            0
          );
          const monthEndLocal = Date.UTC(
            localNow.getUTCFullYear(),
            localNow.getUTCMonth() - i + 1,
            0,
            23,
            59,
            59,
            999
          );
          const mStartMs = monthStartLocal + tzOffsetMinutes * 60_000;
          const mEndMs = monthEndLocal + tzOffsetMinutes * 60_000;
          const monthKey = new Date(monthStartLocal).toISOString().slice(0, 7);
          const label = labels[6 - i] || monthKey;

          const monthClicks = recentClicks.filter((c) => {
            const t = new Date(c.createdAt).getTime();
            return i === 6 ? t <= mEndMs : t >= mStartMs && t <= mEndMs;
          }).length;

          const seenMonthKeys = new Set<string>();
          let monthProfit = 0;
          let monthOrders = 0;

          for (const r of filteredLedgerRows) {
            const st = String(r.status || "").toLowerCase();
            if (st === "rejected" || st === "cancelled" || st === "failed") continue;
            const t = r.createdAt ? new Date(r.createdAt).getTime() : 0;
            if (i === 6 ? t <= mEndMs : t >= mStartMs && t <= mEndMs) {
              const key = String(r.externalOrderId || r.id || "").trim();
              if (key) seenMonthKeys.add(key);
              monthProfit += safePaise(r.userAmountPaise);
              monthOrders++;
            }
          }

          for (const c of filteredConversions) {
            const st = String(c.status || "").toLowerCase();
            if (st === "rejected" || st === "cancelled" || st === "failed") continue;
            const t = c.createdAt ? new Date(c.createdAt).getTime() : 0;
            if (i === 6 ? t <= mEndMs : t >= mStartMs && t <= mEndMs) {
              const key = String(c.transactionId || c.id || "").trim();
              if (!key || !seenMonthKeys.has(key)) {
                if (key) seenMonthKeys.add(key);
                monthProfit += safeCommissionPaise(c.commission);
                monthOrders++;
              }
            }
          }

          dailyStats.push({
            date: monthKey,
            label,
            clicks: monthClicks,
            profitPaise: monthProfit,
            orders: monthOrders,
          });
        }
      } else {
        // "7d" — 7 calendar days in user's local timezone ending Today
        for (let i = 6; i >= 0; i--) {
          const d = new Date(localNow.getTime() - i * 86400000);
          const dateStr = d.toISOString().slice(0, 10);
          const dayLabel =
            i === 0
              ? "Today"
              : d.toLocaleDateString("en-US", { weekday: "short", timeZone: "UTC" });

          const dayClicks = recentClicks.filter(
            (c) => getLocalDateKey(c.createdAt, tzOffsetMinutes) === dateStr
          ).length;

          const seenDayKeys = new Set<string>();
          let dayProfitPaise = 0;
          let dayOrders = 0;

          for (const r of filteredLedgerRows) {
            const st = String(r.status || "").toLowerCase();
            if (st === "rejected" || st === "cancelled" || st === "failed") continue;
            if (r.createdAt && getLocalDateKey(r.createdAt, tzOffsetMinutes) === dateStr) {
              const key = String(r.externalOrderId || r.id || "").trim();
              if (key) seenDayKeys.add(key);
              dayProfitPaise += safePaise(r.userAmountPaise);
              dayOrders++;
            }
          }

          for (const c of filteredConversions) {
            const st = String(c.status || "").toLowerCase();
            if (st === "rejected" || st === "cancelled" || st === "failed") continue;
            if (c.createdAt && getLocalDateKey(c.createdAt, tzOffsetMinutes) === dateStr) {
              const key = String(c.transactionId || c.id || "").trim();
              if (!key || !seenDayKeys.has(key)) {
                if (key) seenDayKeys.add(key);
                dayProfitPaise += safeCommissionPaise(c.commission);
                dayOrders++;
              }
            }
          }

          dailyStats.push({
            date: dateStr,
            label: dayLabel,
            clicks: dayClicks,
            profitPaise: dayProfitPaise,
            orders: dayOrders,
          });
        }
      }
      dbSuccess = true;
    } catch (e) {
      console.warn("Error calculating user database reports stats, using fallback:", e);
      dbSuccess = false;
    }
  }

  if (!dbSuccess) {
    // Fallback mode (mock store / test environments)
    balances = getUserBalances(user.id);
    const allLedger = getLiveLedger().filter(
      (l) => (l as any).userId === user.id || user.id === DEMO_USER.id
    );
    const allConversions = getMockConversions(user.id);
    const allClicks = getLiveClicks(user.id);

    const filteredLedger = allLedger.filter((l) => {
      if (!rangeStart) return true;
      const lTime = l.createdAt ? new Date(l.createdAt).getTime() : 0;
      if (rangeEnd)
        return (
          lTime >= rangeStart.getTime() && lTime <= rangeEnd.getTime()
        );
      return lTime >= rangeStart.getTime();
    });

    const filteredConversions = allConversions.filter((c) => {
      if (!rangeStart) return true;
      const cTime = c.createdAt ? new Date(c.createdAt).getTime() : 0;
      if (rangeEnd)
        return (
          cTime >= rangeStart.getTime() && cTime <= rangeEnd.getTime()
        );
      return cTime >= rangeStart.getTime();
    });

    const filteredClicks = allClicks.filter((c) => {
      if (!rangeStart) return true;
      const cTime = c.timestamp ? new Date(c.timestamp).getTime() : 0;
      if (rangeEnd)
        return (
          cTime >= rangeStart.getTime() && cTime <= rangeEnd.getTime()
        );
      return cTime >= rangeStart.getTime();
    });

    ledger = filteredLedger;
    conversions = filteredConversions;
    withdrawals = getLiveWithdrawals().filter(
      (w) => w.userId === user.id || user.id === DEMO_USER.id
    );

    totalClicks =
      queryRange === "all"
        ? Math.max(getLiveTotalClicks(user.id), allClicks.length)
        : filteredClicks.length;

    const seenFallbackOrderKeys = new Set<string>();
    let fallbackTxns = 0;
    let fallbackProfit = 0;

    for (const l of filteredLedger) {
      const st = String(l.status || "").toUpperCase();
      if (st !== "REJECTED" && st !== "CANCELLED" && st !== "FAILED") {
        const key = String((l as any).externalOrderId || l.id || "").trim();
        if (key) seenFallbackOrderKeys.add(key);
        fallbackProfit += safePaise(l.userAmountPaise);
        fallbackTxns++;
      }
    }

    for (const c of filteredConversions) {
      const st = String(c.status || "").toLowerCase();
      if (st !== "rejected" && st !== "cancelled" && st !== "failed") {
        const key = String(c.transactionId || c.id || "").trim();
        if (!key || !seenFallbackOrderKeys.has(key)) {
          if (key) seenFallbackOrderKeys.add(key);
          fallbackProfit += safeCommissionPaise(c.commission);
          fallbackTxns++;
        }
      }
    }

    totalTxns = fallbackTxns;
    periodProfitPaise =
      queryRange === "all" ? balances.lifetime : (fallbackProfit ?? 0);

    const labels = buildRangeLabels(queryRange, now, tzOffsetMinutes);

    for (let i = 0; i < labels.length; i++) {
      dailyStats.push({
        date: "",
        label: labels[i]!,
        clicks: 0,
        profitPaise: 0,
        orders: 0,
      });
    }
  }

  // Dynamic conversion rate calculation:
  // Guarded formula: clicks > 0 ? ((orders / clicks) * 100).toFixed(1) + '%' : '0%'
  // Cap display at 100% and clicks guaranteed to reflect true traffic (at least orders).
  const effectiveClicks = Math.max(totalClicks, totalTxns);
  const convPct =
    effectiveClicks > 0
      ? Math.min(100, Math.max(0, (totalTxns / effectiveClicks) * 100))
      : 0;
  const convRate = effectiveClicks > 0 ? `${convPct.toFixed(2)}%` : "0.0%";
  const convRate1 = effectiveClicks > 0 ? `${convPct.toFixed(1)}%` : "0%";

  const res = NextResponse.json({
    authenticated: true,
    activeSubId,
    range: queryRange,
    user: {
      id: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
      referralCode: user.referralCode,
      subIdPrefix: (user as any).subIdPrefix || userPrefix,
    },
    balances,
    stats: {
      totalProfitPaise: periodProfitPaise,
      allTimeProfitPaise: balances.lifetime,
      availablePaise: balances.available,
      pendingPaise: balances.pending,
      paidPaise: balances.paid,
      inWithdrawalPaise: balances.inWithdrawal,
      totalClicks: effectiveClicks,
      totalTransactions: totalTxns,
      convRate,
      conversionRate: convRate1,
      registeredUsersCount: 1,
    },
    dailyStats,
    conversions,
    ledger,
    withdrawals,
    recentClicks: getLiveClicks(user.id).slice(0, 20),
  });

  res.headers.set(
    "Cache-Control",
    "no-store, no-cache, must-revalidate, max-age=0"
  );
  res.headers.set("Pragma", "no-cache");
  return res;
}

export async function GET(req: Request) {
  return handleReports(req);
}

export async function POST(req: Request) {
  return handleReports(req);
}
