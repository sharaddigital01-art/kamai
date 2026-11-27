import { cache } from "react";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import type { User, Role } from "@prisma/client";
import { prisma } from "./prisma";
import { randomCode } from "./shortcode";
import { createSupabaseServer } from "./supabase/server";
import {
  isDatabaseConfigured,
  isSupabaseConfigured,
  DEMO_USER,
  findMockUserByEmail,
  createMockUser,
} from "./mockData";
import { verifyAuthPayload, signAuthPayload } from "./session";

export const REF_COOKIE = "kamai_ref";
export const AUTH_COOKIE = "kamai_auth_user";
export { signAuthPayload, verifyAuthPayload };

export function getAdminEmails(): string[] {
  const defaultAdminEmails =
    process.env.NODE_ENV === "production"
      ? "support@kamaikaro.in,admin@kamaikaro.in"
      : "support@kamaikaro.in,admin@kamaikaro.in,admin@earnkaro.com,admin@earnkaro.local";
  const envEmails = process.env.ADMIN_EMAILS || defaultAdminEmails;
  return envEmails
    .toLowerCase()
    .split(",")
    .map((e) => e.trim())
    .filter(Boolean);
}

export function isAdminEmail(email?: string | null): boolean {
  if (!email) return false;
  return getAdminEmails().includes(email.toLowerCase());
}

export function isAdminUser(user?: User | null): boolean {
  if (!user) return false;
  return user.role === "ADMIN" || isAdminEmail(user.email);
}

/**
 * Returns authenticated user from Supabase Auth or verified session cookie.
 * Returns null if not logged in.
 */
export const getAuthUser = cache(async () => {
  const store = await cookies();

  // 1. Try Supabase Auth session via cookies
  if (isSupabaseConfigured()) {
    try {
      const supabase = await createSupabaseServer();
      const { data, error } = await supabase.auth.getUser();
      if (!error && data?.user) {
        return data.user;
      }
    } catch (err) {
      // Continue to check fallback session cookie
    }
  }

  // 2. Check application auth session cookie (signed with HMAC)
  const sessionCookie = store.get(AUTH_COOKIE)?.value;
  if (sessionCookie) {
    const verified = await verifyAuthPayload(sessionCookie);
    if (verified?.payload?.id) {
      const p = verified.payload;

      // For signed tokens, trust the payload directly
      if (verified.isSigned) {
        return {
          id: p.id,
          email: p.email || null,
          phone: p.phone || null,
          user_metadata: { name: p.name || p.email?.split("@")[0] || "Kamai Karo Partner" },
          referralCode: p.referralCode,
          subIdPrefix: p.subIdPrefix,
          role: p.role || "USER",
          aud: "authenticated",
          created_at: p.createdAt || new Date().toISOString(),
        } as any;
      }

      // For legacy unsigned cookies, verify user strictly exists in DB to prevent spoofing
      if (isDatabaseConfigured()) {
        try {
          const dbUser = await prisma.user.findUnique({
            where: { id: p.id },
            select: {
              id: true,
              email: true,
              phone: true,
              name: true,
              role: true,
              referralCode: true,
              subIdPrefix: true,
              createdAt: true,
            },
          });
          if (dbUser && (!p.email || dbUser.email?.toLowerCase() === p.email.toLowerCase())) {
            return {
              id: dbUser.id,
              email: dbUser.email || null,
              phone: dbUser.phone || null,
              user_metadata: { name: dbUser.name || "Kamai Karo Partner" },
              referralCode: dbUser.referralCode,
              subIdPrefix: dbUser.subIdPrefix,
              role: dbUser.role,
              aud: "authenticated",
              created_at: dbUser.createdAt.toISOString(),
            } as any;
          }
        } catch {
          // DB error
        }
      } else {
        const mockU = findMockUserByEmail(p.email || "");
        if (mockU && mockU.id === p.id) {
          return {
            id: mockU.id,
            email: mockU.email,
            phone: null,
            user_metadata: { name: mockU.name },
            referralCode: mockU.referralCode,
            subIdPrefix: mockU.subIdPrefix,
            role: mockU.role,
            aud: "authenticated",
            created_at: mockU.createdAt,
          } as any;
        }
      }
    }
  }

  return null;
});

/**
 * Ensures a profile record exists in the public User table for the authenticated user.
 */
export async function getOrCreateProfile(auth: {
  id: string;
  email?: string | null;
  phone?: string | null;
  user_metadata?: { name?: string };
}): Promise<User> {
  const isAdmin = isAdminEmail(auth.email);
  const targetRole: Role = isAdmin ? "ADMIN" : "USER";

  if (!isDatabaseConfigured()) {
    if (auth.email) {
      const existingMock = findMockUserByEmail(auth.email);
      if (existingMock) {
        return {
          id: existingMock.id,
          email: existingMock.email,
          phone: null,
          name: existingMock.name,
          role: isAdmin ? "ADMIN" : existingMock.role,
          isSuspended: false,
          referralCode: existingMock.referralCode,
          subIdPrefix: existingMock.subIdPrefix,
          referredById: null,
          createdAt: existingMock.createdAt,
          updatedAt: existingMock.createdAt,
        };
      }
    }
    const userName = auth.user_metadata?.name || (auth.email ? auth.email.split("@")[0] : null) || "Kamai Karo Partner";
    const newMock = createMockUser({
      id: auth.id,
      email: auth.email || "partner@kamai.local",
      name: userName,
      role: targetRole,
      referralCode: randomCode(8),
      subIdPrefix: randomCode(6),
    });
    return {
      id: newMock.id,
      email: newMock.email,
      phone: null,
      name: newMock.name,
      role: newMock.role,
      isSuspended: false,
      referralCode: newMock.referralCode,
      subIdPrefix: newMock.subIdPrefix,
      referredById: null,
      createdAt: newMock.createdAt,
      updatedAt: newMock.createdAt,
    };
  }

  try {
    const existing = await prisma.user.findFirst({
      where: {
        OR: [
          { id: auth.id },
          ...(auth.email ? [{ email: auth.email }] : []),
        ],
      },
    });

    if (existing) {
      // If user is listed in ADMIN_EMAILS but role is USER, update role
      if (isAdmin && existing.role !== "ADMIN") {
        return await prisma.user.update({
          where: { id: existing.id },
          data: { role: "ADMIN" },
        });
      }
      return existing;
    }

    const store = await cookies();
    const refCode = store.get(REF_COOKIE)?.value;
    const referrer =
      refCode && /^[0-9a-zA-Z]{6,12}$/.test(refCode)
        ? await prisma.user.findUnique({ where: { referralCode: refCode } })
        : null;

    const userName =
      auth.user_metadata?.name ||
      (auth.email ? auth.email.split("@")[0] : null) ||
      "Kamai Karo Partner";

    const generatedRefCode = (auth as any).referralCode || randomCode(8);
    const generatedSubId = (auth as any).subIdPrefix || randomCode(6);

    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        return await prisma.user.create({
          data: {
            id: auth.id,
            email: auth.email || null,
            phone: auth.phone || null,
            name: userName,
            role: targetRole,
            referralCode: attempt === 0 ? generatedRefCode : randomCode(8),
            subIdPrefix: attempt === 0 ? generatedSubId : randomCode(6),
            referredById: referrer && referrer.id !== auth.id ? referrer.id : null,
          },
        });
      } catch (e) {
        const raced = await prisma.user.findFirst({
          where: {
            OR: [
              { id: auth.id },
              ...(auth.email ? [{ email: auth.email }] : []),
            ],
          },
        });
        if (raced) return raced;
        if ((e as { code?: string }).code !== "P2002") throw e;
      }
    }
  } catch (err) {
    console.warn("Database error in getOrCreateProfile, fallback profile:", err);
  }

  const emailPrefix = auth.email ? (auth.email.split("@")[0] || "").toUpperCase().replace(/[^A-Z0-9]/g, "") : "";

  const fallbackRefCode =
    (auth as any).referralCode && (auth as any).referralCode !== "KAMAIDEMO"
      ? (auth as any).referralCode
      : emailPrefix
      ? emailPrefix.slice(0, 8) || randomCode(8)
      : auth.id.replace(/-/g, "").slice(0, 8).toUpperCase();

  const fallbackSubId =
    (auth as any).subIdPrefix ||
    (emailPrefix
      ? emailPrefix.slice(0, 6) || randomCode(6)
      : auth.id.replace(/-/g, "").slice(0, 6).toUpperCase());

  return {
    ...DEMO_USER,
    id: auth.id,
    email: auth.email || DEMO_USER.email,
    name: auth.user_metadata?.name || DEMO_USER.name,
    role: targetRole,
    referralCode: fallbackRefCode,
    subIdPrefix: fallbackSubId,
  };
}

/** For route handlers: returns null instead of redirecting if not logged in. */
export async function getApiUser(): Promise<User | null> {
  const auth = await getAuthUser();
  return auth ? getOrCreateProfile(auth) : null;
}

/** For pages: redirects to /login when signed out. */
export async function requirePageUser(nextPath: string): Promise<User> {
  const auth = await getAuthUser();
  if (!auth) redirect(`/login?next=${encodeURIComponent(nextPath)}`);
  return getOrCreateProfile(auth);
}

/** For admin pages: requires logged in user with role ADMIN. */
export async function requireAdminUser(nextPath: string = "/admin"): Promise<User> {
  const user = await requirePageUser(nextPath);
  if (!isAdminUser(user)) {
    redirect("/?error=access-denied");
  }
  return user;
}
