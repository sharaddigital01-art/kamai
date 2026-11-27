import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { z } from "zod";
import { getApiUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import {
  isDatabaseConfigured,
  getUserBalances,
  MOCK_PAYOUT,
} from "@/lib/mockData";
import { createWithdrawalOtp } from "@/lib/otp";
import { formatINR } from "@/lib/money";
import {
  validateUpiInput,
  validateBankInput,
  formatBankSummary,
} from "@/lib/payoutUtils";
import { encryptAccountNumber } from "@/lib/payoutCrypto";

export const runtime = "nodejs";

const SendOtpSchema = z.object({
  amountPaise: z.number().int().min(10000, "Minimum withdrawal is ₹100 (10,000 paise)"),
  method: z.enum(["UPI", "BANK"]).optional().default("UPI"),
  upiId: z.string().trim().optional(),
  accountHolder: z.string().trim().optional(),
  bankName: z.string().trim().optional(),
  accountNumber: z.string().trim().optional(),
  confirmAccountNumber: z.string().trim().optional(),
  ifsc: z.string().trim().optional(),
  useSavedBank: z.boolean().optional(),
});

export async function POST(req: Request) {
  try {
    const user = await getApiUser();
    if (!user) {
      return NextResponse.json(
        { error: "Please log in to make a withdrawal request." },
        { status: 401 }
      );
    }

    const json = await req.json();
    const result = SendOtpSchema.safeParse(json);
    if (!result.success) {
      return NextResponse.json(
        { error: result.error.issues[0]?.message || "Invalid withdrawal parameters" },
        { status: 400 }
      );
    }

    const {
      amountPaise,
      method,
      upiId,
      accountHolder,
      bankName,
      accountNumber,
      confirmAccountNumber,
      ifsc,
      useSavedBank,
    } = result.data;

    let resolvedUpiId: string | undefined;
    let resolvedHolder = (accountHolder || user.name || "Kamai Karo Partner").trim();
    let resolvedBankName: string | undefined;
    let resolvedLast4: string | undefined;
    let resolvedIfsc: string | undefined;
    let resolvedEnc: string | undefined;
    let destinationLabel = "";

    if (method === "BANK") {
      if (useSavedBank) {
        let saved: any = null;
        if (isDatabaseConfigured()) {
          saved = await prisma.payoutAccount.findUnique({ where: { userId: user.id } }).catch(() => null);
        } else if (MOCK_PAYOUT.userId === user.id && MOCK_PAYOUT.method === "BANK") {
          saved = MOCK_PAYOUT;
        }

        if (!saved || !saved.accountLast4 || !saved.ifsc || !saved.accountNumberEnc) {
          return NextResponse.json(
            { error: "No saved bank account found. Please enter your bank details below." },
            { status: 400 }
          );
        }
        resolvedHolder = saved.accountHolder || resolvedHolder;
        resolvedBankName = saved.bankName || "Bank";
        resolvedLast4 = saved.accountLast4;
        resolvedIfsc = saved.ifsc;
        resolvedEnc = saved.accountNumberEnc;
      } else {
        const bankCheck = validateBankInput({
          accountHolder: resolvedHolder,
          accountNumber: accountNumber || "",
          confirmAccountNumber: confirmAccountNumber ?? accountNumber ?? "",
          ifsc: ifsc || "",
          bankName: bankName || "",
        });
        if (!bankCheck.ok) {
          return NextResponse.json({ error: bankCheck.error }, { status: 400 });
        }
        resolvedHolder = bankCheck.value.accountHolder;
        resolvedBankName = bankCheck.value.bankName;
        resolvedLast4 = bankCheck.value.accountLast4;
        resolvedIfsc = bankCheck.value.ifsc;
        resolvedEnc = encryptAccountNumber(bankCheck.value.accountNumber);
      }
      destinationLabel = formatBankSummary(resolvedBankName, resolvedLast4, resolvedIfsc);
    } else {
      const upiCheck = validateUpiInput(upiId || "");
      if (!upiCheck.ok) {
        return NextResponse.json({ error: upiCheck.error }, { status: 400 });
      }
      resolvedUpiId = upiCheck.value;
      destinationLabel = `UPI: ${resolvedUpiId}`;
    }

    // Check available balance
    let availablePaise = 0;

    if (isDatabaseConfigured()) {
      try {
        const rows = await prisma.earningsLedger.findMany({
          where: {
            userId: user.id,
            status: "CONFIRMED",
            withdrawalId: null,
            externalItemId: { not: "platform-cut" },
          },
          select: { userAmountPaise: true },
        });
        const confirmedSum = rows.reduce((acc, r) => acc + r.userAmountPaise, 0);

        const inFlight = await prisma.withdrawal.aggregate({
          where: {
            userId: user.id,
            status: { in: ["REQUESTED", "PROCESSING"] },
          },
          _sum: { amountPaise: true },
        });
        const lockedPaise = inFlight._sum.amountPaise || 0;
        availablePaise = Math.max(0, confirmedSum - lockedPaise);
      } catch (dbErr) {
        console.warn("DB balance check in send-otp fallback:", dbErr);
        availablePaise = getUserBalances(user.id).available;
      }
    } else {
      availablePaise = getUserBalances(user.id).available;
    }

    if (amountPaise > availablePaise) {
      return NextResponse.json(
        {
          error: `Requested amount (${formatINR(amountPaise)}) exceeds available balance (${formatINR(
            availablePaise
          )}).`,
        },
        { status: 400 }
      );
    }

    const userEmail = user.email || "partner@kamai.local";

    const otpResult = await createWithdrawalOtp({
      userId: user.id,
      email: userEmail,
      amountPaise,
      method,
      upiId: resolvedUpiId,
      accountHolder: resolvedHolder,
      bankName: resolvedBankName,
      accountLast4: resolvedLast4,
      ifsc: resolvedIfsc,
      accountNumberEnc: resolvedEnc,
    });

    if (!otpResult.ok) {
      return NextResponse.json(
        { error: otpResult.error || "Please wait before requesting another withdrawal OTP." },
        { status: 429 }
      );
    }

    try {
      const store = await cookies();
      if (otpResult.cookieValue) {
        store.set("kamai_pending_otp", otpResult.cookieValue, {
          httpOnly: true,
          secure: process.env.NODE_ENV === "production",
          sameSite: "lax",
          path: "/",
          maxAge: 600,
        });
      }
    } catch {
      // outside request scope
    }

    const isVitest = process.env.NODE_ENV === "test" || Boolean(process.env.VITEST);

    return NextResponse.json({
      success: true,
      message: `A 6-digit confirmation OTP has been sent to ${userEmail}.`,
      destinationLabel,
      resendAfterSeconds: otpResult.resendAfterSeconds || 60,
      demoOtp: isVitest ? otpResult.code : undefined,
    });
  } catch (err: any) {
    console.error("send-withdrawal-otp error:", err);
    return NextResponse.json(
      { error: err?.message || "Internal server error while requesting withdrawal OTP." },
      { status: 500 }
    );
  }
}
