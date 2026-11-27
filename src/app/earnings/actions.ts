"use server";

import { revalidatePath } from "next/cache";
import { getApiUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isDatabaseConfigured, MOCK_PAYOUT } from "@/lib/mockData";
import {
  validateUpiInput,
  validateBankInput,
  type PayoutMethodType,
} from "@/lib/payoutUtils";
import { encryptAccountNumber } from "@/lib/payoutCrypto";

export interface PayoutState {
  ok?: boolean;
  error?: string;
  method?: PayoutMethodType;
  accountLast4?: string | null;
}

export async function savePayoutAccount(_prev: PayoutState, formData: FormData): Promise<PayoutState> {
  const user = await getApiUser();
  if (!user) return { error: "Please log in again." };

  const rawMethod = String(formData.get("method") ?? "UPI").trim().toUpperCase();
  const method: PayoutMethodType = rawMethod === "BANK" ? "BANK" : "UPI";

  if (method === "BANK") {
    const validated = validateBankInput({
      accountHolder: String(formData.get("accountHolder") ?? ""),
      accountNumber: String(formData.get("accountNumber") ?? ""),
      confirmAccountNumber: String(formData.get("confirmAccountNumber") ?? ""),
      ifsc: String(formData.get("ifsc") ?? ""),
      bankName: String(formData.get("bankName") ?? ""),
    });

    if (!validated.ok) {
      return { error: validated.error, method: "BANK" };
    }

    const { accountHolder, accountNumber, accountLast4, ifsc, bankName } = validated.value;
    const accountNumberEnc = encryptAccountNumber(accountNumber);

    if (!isDatabaseConfigured()) {
      MOCK_PAYOUT.method = "BANK";
      MOCK_PAYOUT.accountHolder = accountHolder;
      MOCK_PAYOUT.bankName = bankName;
      MOCK_PAYOUT.accountNumberEnc = accountNumberEnc;
      MOCK_PAYOUT.accountLast4 = accountLast4;
      MOCK_PAYOUT.ifsc = ifsc;
      MOCK_PAYOUT.updatedAt = new Date();
      revalidatePath("/earnings");
      return { ok: true, method: "BANK", accountLast4 };
    }

    try {
      await prisma.payoutAccount.upsert({
        where: { userId: user.id },
        create: {
          userId: user.id,
          method: "BANK",
          accountHolder,
          bankName,
          accountNumberEnc,
          accountLast4,
          ifsc,
        },
        update: {
          method: "BANK",
          accountHolder,
          bankName,
          accountNumberEnc,
          accountLast4,
          ifsc,
        },
      });
    } catch (err) {
      console.warn("Database error in savePayoutAccount (BANK), saving to mock payout:", err);
      MOCK_PAYOUT.method = "BANK";
      MOCK_PAYOUT.accountHolder = accountHolder;
      MOCK_PAYOUT.bankName = bankName;
      MOCK_PAYOUT.accountNumberEnc = accountNumberEnc;
      MOCK_PAYOUT.accountLast4 = accountLast4;
      MOCK_PAYOUT.ifsc = ifsc;
    }

    revalidatePath("/earnings");
    return { ok: true, method: "BANK", accountLast4 };
  }

  // Default: Instant UPI
  const upiRes = validateUpiInput(String(formData.get("upiId") ?? ""));
  if (!upiRes.ok) return { error: upiRes.error, method: "UPI" };

  const upiId = upiRes.value;
  const accountHolder = String(formData.get("accountHolder") ?? "").trim().slice(0, 80) || null;

  if (!isDatabaseConfigured()) {
    MOCK_PAYOUT.method = "UPI";
    MOCK_PAYOUT.upiId = upiId;
    MOCK_PAYOUT.accountHolder = accountHolder;
    MOCK_PAYOUT.updatedAt = new Date();
    revalidatePath("/earnings");
    return { ok: true, method: "UPI" };
  }

  try {
    await prisma.payoutAccount.upsert({
      where: { userId: user.id },
      create: { userId: user.id, method: "UPI", upiId, accountHolder },
      update: { method: "UPI", upiId, accountHolder },
    });
  } catch (err) {
    console.warn("Database error in savePayoutAccount (UPI), saving to mock payout:", err);
    MOCK_PAYOUT.method = "UPI";
    MOCK_PAYOUT.upiId = upiId;
    MOCK_PAYOUT.accountHolder = accountHolder;
  }

  revalidatePath("/earnings");
  return { ok: true, method: "UPI" };
}
