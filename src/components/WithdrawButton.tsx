"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import dynamic from "next/dynamic";
import { ShieldCheck } from "lucide-react";
import { MIN_WITHDRAWAL_PAISE } from "@/lib/constants";
import { formatINR } from "@/lib/money";
import type { PayoutMethodType } from "@/lib/payoutUtils";

const WithdrawModal = dynamic(
  () => import("./WithdrawModal").then((m) => m.WithdrawModal),
  { ssr: false }
);

interface WithdrawButtonProps {
  availablePaise: number;
  hasPayout: boolean;
  inProgress: boolean;
  userEmail?: string;
  userName?: string;
  defaultMethod?: PayoutMethodType;
  defaultUpiId?: string;
  defaultAccountHolder?: string;
  defaultBankName?: string;
  defaultAccountLast4?: string;
  defaultIfsc?: string;
}

export function WithdrawButton({
  availablePaise,
  inProgress,
  userEmail = "",
  userName,
  defaultMethod = "UPI",
  defaultUpiId,
  defaultAccountHolder,
  defaultBankName,
  defaultAccountLast4,
  defaultIfsc,
}: WithdrawButtonProps) {
  const router = useRouter();
  const [modalOpen, setModalOpen] = useState(false);

  const blocked = inProgress
    ? "A withdrawal is already being processed."
    : availablePaise < MIN_WITHDRAWAL_PAISE
      ? `Minimum withdrawal is ${formatINR(MIN_WITHDRAWAL_PAISE)}.`
      : null;

  return (
    <div>
      <button
        type="button"
        onClick={() => setModalOpen(true)}
        disabled={blocked !== null}
        className="inline-flex items-center gap-2 rounded-full bg-saffron-500 px-6 py-3 text-sm font-bold text-ink transition hover:bg-saffron-400 disabled:cursor-not-allowed disabled:opacity-50 shadow-sm active:scale-95"
      >
        <ShieldCheck className="h-4 w-4 text-ink" />
        <span>Withdraw with Email OTP ({formatINR(availablePaise)})</span>
      </button>

      {blocked && (
        <p role="status" className="mt-2 text-xs text-ink-soft">
          {blocked}
        </p>
      )}

      <WithdrawModal
        isOpen={modalOpen}
        onClose={() => setModalOpen(false)}
        availablePaise={availablePaise}
        userEmail={userEmail}
        userName={userName}
        defaultMethod={defaultMethod}
        defaultUpiId={defaultUpiId}
        defaultAccountHolder={defaultAccountHolder}
        defaultBankName={defaultBankName}
        defaultAccountLast4={defaultAccountLast4}
        defaultIfsc={defaultIfsc}
        onSuccess={() => {
          router.refresh();
        }}
      />
    </div>
  );
}
