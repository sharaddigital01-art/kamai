export type PayoutMethodType = "UPI" | "BANK";

export const UPI_REGEX = /^[a-z0-9._-]{2,64}@[a-z][a-z0-9]{1,31}$/i;
export const IFSC_REGEX = /^[A-Z]{4}0[A-Z0-9]{6}$/;
export const BANK_ACCOUNT_REGEX = /^\d{9,18}$/;

export function normalizeUpiId(raw: string): string {
  return (raw || "").trim().toLowerCase();
}

export function normalizeIfsc(raw: string): string {
  return (raw || "").trim().toUpperCase();
}

export function normalizeAccountNumber(raw: string): string {
  return (raw || "").replace(/\s+/g, "").trim();
}

export function validateUpiInput(upiId: string): { ok: true; value: string } | { ok: false; error: string } {
  const clean = normalizeUpiId(upiId);
  if (!UPI_REGEX.test(clean)) {
    return { ok: false, error: "Enter a valid UPI ID, like name@oksbi or 9876543210@upi." };
  }
  return { ok: true, value: clean };
}

export function validateBankInput(input: {
  accountHolder: string;
  accountNumber: string;
  confirmAccountNumber?: string;
  ifsc: string;
  bankName: string;
}):
  | {
      ok: true;
      value: {
        accountHolder: string;
        accountNumber: string;
        accountLast4: string;
        ifsc: string;
        bankName: string;
      };
    }
  | { ok: false; error: string } {
  const accountHolder = (input.accountHolder || "").trim();
  const accountNumber = normalizeAccountNumber(input.accountNumber);
  const confirmNumber =
    input.confirmAccountNumber !== undefined
      ? normalizeAccountNumber(input.confirmAccountNumber)
      : accountNumber;
  const ifsc = normalizeIfsc(input.ifsc);
  const bankName = (input.bankName || "").trim();

  if (accountHolder.length < 2) {
    return { ok: false, error: "Enter the account holder's full name (minimum 2 characters)." };
  }
  if (!BANK_ACCOUNT_REGEX.test(accountNumber)) {
    return { ok: false, error: "Bank account number must be 9 to 18 numeric digits." };
  }
  if (confirmNumber !== accountNumber) {
    return { ok: false, error: "Account number and Confirm Account Number do not match." };
  }
  if (!IFSC_REGEX.test(ifsc)) {
    return { ok: false, error: "Enter a valid 11-character IFSC code (e.g. HDFC0001234)." };
  }
  if (bankName.length < 2) {
    return { ok: false, error: "Enter your bank name (e.g. HDFC Bank, SBI, ICICI)." };
  }

  return {
    ok: true,
    value: {
      accountHolder: accountHolder.slice(0, 80),
      accountNumber,
      accountLast4: accountNumber.slice(-4),
      ifsc,
      bankName: bankName.slice(0, 80),
    },
  };
}

export function formatBankSummary(bankName?: string | null, last4?: string | null, ifsc?: string | null): string {
  const name = (bankName || "Bank").trim();
  const masked = last4 ? `••••${last4}` : "Account";
  return ifsc ? `${name} ${masked} (${ifsc})` : `${name} ${masked}`;
}
