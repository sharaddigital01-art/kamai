"use client";

import { useState, useTransition } from "react";
import { Landmark, Smartphone, CheckCircle2, AlertCircle } from "lucide-react";
import { savePayoutAccount, type PayoutState } from "@/app/earnings/actions";
import {
  validateUpiInput,
  validateBankInput,
  formatBankSummary,
  type PayoutMethodType,
} from "@/lib/payoutUtils";

interface PayoutFormProps {
  method?: PayoutMethodType;
  upiId: string | null;
  accountHolder: string | null;
  bankName?: string | null;
  accountLast4?: string | null;
  ifsc?: string | null;
}

export function PayoutForm({
  method: initialMethod = "UPI",
  upiId: initialUpiId,
  accountHolder: initialHolder,
  bankName: initialBankName = null,
  accountLast4: initialLast4 = null,
  ifsc: initialIfsc = null,
}: PayoutFormProps) {
  const [method, setMethod] = useState<PayoutMethodType>(initialMethod === "BANK" ? "BANK" : "UPI");
  const [upiId, setUpiId] = useState<string>(initialUpiId ?? "");
  const [accountHolder, setAccountHolder] = useState<string>(initialHolder ?? "");
  const [bankName, setBankName] = useState<string>(initialBankName ?? "");
  const [accountNumber, setAccountNumber] = useState<string>("");
  const [confirmAccountNumber, setConfirmAccountNumber] = useState<string>("");
  const [ifsc, setIfsc] = useState<string>(initialIfsc ?? "");

  const [savedLast4, setSavedLast4] = useState<string | null>(initialLast4);
  const [state, setState] = useState<PayoutState>({});
  const [pending, startTransition] = useTransition();

  function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setState({});

    if (method === "UPI") {
      const check = validateUpiInput(upiId);
      if (!check.ok) {
        setState({ error: check.error, method: "UPI" });
        return;
      }
    } else {
      const check = validateBankInput({
        accountHolder,
        accountNumber,
        confirmAccountNumber,
        ifsc,
        bankName,
      });
      if (!check.ok) {
        setState({ error: check.error, method: "BANK" });
        return;
      }
    }

    const fd = new FormData();
    fd.set("method", method);
    fd.set("upiId", upiId.trim());
    fd.set("accountHolder", accountHolder.trim());
    fd.set("bankName", bankName.trim());
    fd.set("accountNumber", accountNumber.trim());
    fd.set("confirmAccountNumber", confirmAccountNumber.trim());
    fd.set("ifsc", ifsc.trim().toUpperCase());

    startTransition(async () => {
      const res = await savePayoutAccount(state, fd);
      setState(res);
      if (res.ok && res.method === "BANK" && res.accountLast4) {
        setSavedLast4(res.accountLast4);
        setAccountNumber("");
        setConfirmAccountNumber("");
      }
    });
  }

  return (
    <form onSubmit={handleSubmit} noValidate className="space-y-3.5 rounded-2xl bg-white p-4 ring-1 ring-black/5">
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-display text-lg font-bold">Payout account</h3>
        {method === "BANK" && savedLast4 && (
          <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-bold text-[#134024] ring-1 ring-emerald-200">
            Saved: ••••{savedLast4}
          </span>
        )}
      </div>

      {/* Method Tabs */}
      <div className="grid grid-cols-2 gap-1.5 rounded-xl bg-canvas p-1">
        <button
          type="button"
          onClick={() => {
            setMethod("UPI");
            setState({});
          }}
          className={`flex items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-bold transition ${
            method === "UPI" ? "bg-white text-ink shadow-xs" : "text-ink-soft hover:text-ink"
          }`}
        >
          <Smartphone className="h-3.5 w-3.5 text-[#169443]" />
          <span>Instant UPI</span>
        </button>
        <button
          type="button"
          onClick={() => {
            setMethod("BANK");
            setState({});
          }}
          className={`flex items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-bold transition ${
            method === "BANK" ? "bg-white text-ink shadow-xs" : "text-ink-soft hover:text-ink"
          }`}
        >
          <Landmark className="h-3.5 w-3.5 text-[#169443]" />
          <span>Bank Transfer</span>
        </button>
      </div>

      {method === "UPI" ? (
        <>
          <div>
            <label htmlFor="upiId" className="mb-1 block text-xs font-semibold text-ink-soft">
              UPI ID (VPA)
            </label>
            <input
              id="upiId"
              name="upiId"
              value={upiId}
              onChange={(e) => setUpiId(e.target.value)}
              placeholder="e.g. name@oksbi or 9876543210@upi"
              autoComplete="off"
              className="w-full rounded-xl bg-canvas px-3 py-2.5 text-sm outline-none focus:bg-white focus:ring-2 focus:ring-[#169443] transition"
            />
          </div>
          <div>
            <label htmlFor="accountHolder" className="mb-1 block text-xs font-semibold text-ink-soft">
              Name on account (optional)
            </label>
            <input
              id="accountHolder"
              name="accountHolder"
              value={accountHolder}
              onChange={(e) => setAccountHolder(e.target.value)}
              placeholder="e.g. Rahul Sharma"
              autoComplete="name"
              className="w-full rounded-xl bg-canvas px-3 py-2.5 text-sm outline-none focus:bg-white focus:ring-2 focus:ring-[#169443] transition"
            />
          </div>
        </>
      ) : (
        <>
          {savedLast4 && (
            <div className="rounded-xl bg-emerald-50/80 px-3 py-2 text-[11px] text-[#134024] ring-1 ring-emerald-200">
              Current saved bank: <strong>{formatBankSummary(bankName, savedLast4, ifsc)}</strong>. Enter full account details below to update.
            </div>
          )}
          <div>
            <label htmlFor="bankAccountHolder" className="mb-1 block text-xs font-semibold text-ink-soft">
              Account Holder Name
            </label>
            <input
              id="bankAccountHolder"
              name="accountHolder"
              value={accountHolder}
              onChange={(e) => setAccountHolder(e.target.value)}
              placeholder="Full name as per bank passbook"
              autoComplete="name"
              className="w-full rounded-xl bg-canvas px-3 py-2.5 text-sm outline-none focus:bg-white focus:ring-2 focus:ring-[#169443] transition"
            />
          </div>
          <div>
            <label htmlFor="bankName" className="mb-1 block text-xs font-semibold text-ink-soft">
              Bank Name
            </label>
            <input
              id="bankName"
              name="bankName"
              value={bankName}
              onChange={(e) => setBankName(e.target.value)}
              placeholder="e.g. HDFC Bank, State Bank of India"
              className="w-full rounded-xl bg-canvas px-3 py-2.5 text-sm outline-none focus:bg-white focus:ring-2 focus:ring-[#169443] transition"
            />
          </div>
          <div>
            <label htmlFor="accountNumber" className="mb-1 block text-xs font-semibold text-ink-soft">
              Account Number
            </label>
            <input
              id="accountNumber"
              name="accountNumber"
              type="text"
              inputMode="numeric"
              value={accountNumber}
              onChange={(e) => setAccountNumber(e.target.value.replace(/\D/g, ""))}
              placeholder="Enter 9–18 digit account number"
              autoComplete="off"
              className="w-full rounded-xl bg-canvas px-3 py-2.5 text-sm font-mono outline-none focus:bg-white focus:ring-2 focus:ring-[#169443] transition"
            />
          </div>
          <div>
            <label htmlFor="confirmAccountNumber" className="mb-1 block text-xs font-semibold text-ink-soft">
              Confirm Account Number
            </label>
            <input
              id="confirmAccountNumber"
              name="confirmAccountNumber"
              type="text"
              inputMode="numeric"
              value={confirmAccountNumber}
              onChange={(e) => setConfirmAccountNumber(e.target.value.replace(/\D/g, ""))}
              placeholder="Re-enter account number"
              autoComplete="off"
              className="w-full rounded-xl bg-canvas px-3 py-2.5 text-sm font-mono outline-none focus:bg-white focus:ring-2 focus:ring-[#169443] transition"
            />
          </div>
          <div>
            <label htmlFor="ifsc" className="mb-1 block text-xs font-semibold text-ink-soft">
              IFSC Code (NEFT / IMPS)
            </label>
            <input
              id="ifsc"
              name="ifsc"
              value={ifsc}
              maxLength={11}
              onChange={(e) => setIfsc(e.target.value.toUpperCase())}
              placeholder="e.g. HDFC0001234"
              autoComplete="off"
              className="w-full rounded-xl bg-canvas px-3 py-2.5 text-sm font-mono uppercase outline-none focus:bg-white focus:ring-2 focus:ring-[#169443] transition"
            />
          </div>
        </>
      )}

      <button
        type="submit"
        disabled={pending}
        className="w-full rounded-full bg-ink px-5 py-2.5 text-sm font-semibold text-white hover:bg-ink-soft disabled:opacity-60 transition"
      >
        {pending ? "Saving…" : method === "BANK" ? "Save Bank Account" : "Save UPI ID"}
      </button>

      {state.error && (
        <p role="alert" className="flex items-start gap-1.5 rounded-xl bg-red-50 px-3 py-2 text-xs font-medium text-red-700 ring-1 ring-red-200">
          <AlertCircle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
          <span>{state.error}</span>
        </p>
      )}
      {state.ok && (
        <p role="status" className="flex items-center gap-1.5 rounded-xl bg-emerald-50 px-3 py-2 text-xs font-bold text-[#134024] ring-1 ring-emerald-200">
          <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[#169443]" />
          <span>
            {state.method === "BANK"
              ? "Bank account verified & saved for NEFT/IMPS payouts."
              : "UPI ID saved for instant payouts."}
          </span>
        </p>
      )}
    </form>
  );
}
