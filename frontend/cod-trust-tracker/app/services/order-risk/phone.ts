export type PhoneKind = "mobile" | "landline" | "fake" | "invalid" | "missing";

export interface PhoneAssessment {
  kind: PhoneKind;
  /** E.164 style +923XXXXXXXXX for mobile numbers, otherwise null. */
  normalized: string | null;
  /** National digits (e.g. 0300...) for landlines, used only to report the kind. */
  reasons: string[];
}

/** Extract national digits starting with 0 (e.g. 03001234567), or null. */
function nationalDigits(raw: string): string | null {
  let digits = raw.replace(/[^\d+]/g, "");
  if (digits.startsWith("+")) {
    if (!digits.startsWith("+92")) return null;
    digits = digits.slice(1);
  }
  digits = digits.replace(/\D/g, "");
  if (digits.startsWith("0092")) digits = digits.slice(4);
  else if (digits.startsWith("92") && digits.length >= 11) digits = digits.slice(2);
  else if (digits.startsWith("0")) return digits;
  if (!digits) return null;
  // "(0)" after a country code, e.g. +92 (0) 300 ...
  return digits.startsWith("0") ? digits : `0${digits}`;
}

function longestRun(digits: string, step: 0 | 1 | -1) {
  let best = 1;
  let run = 1;
  for (let i = 1; i < digits.length; i += 1) {
    const diff = Number(digits[i]) - Number(digits[i - 1]);
    run = diff === step ? run + 1 : 1;
    best = Math.max(best, run);
  }
  return best;
}

/** Subscriber digits (after 03XX) that look made up. */
export function looksFakePhone(national: string): boolean {
  const subscriber = national.slice(4);
  if (new Set(subscriber).size <= 2) return true;
  if (longestRun(subscriber, 0) >= 5) return true;
  if (longestRun(subscriber, 1) >= 6 || longestRun(subscriber, -1) >= 6) return true;
  return false;
}

export function assessPhone(raw: string | null | undefined): PhoneAssessment {
  if (!raw || !raw.trim()) return { kind: "missing", normalized: null, reasons: ["PHONE_MISSING"] };
  const national = nationalDigits(raw);
  if (!national) return { kind: "invalid", normalized: null, reasons: ["PHONE_INVALID"] };
  if (/^03[0-9]\d{8}$/.test(national)) {
    if (looksFakePhone(national)) return { kind: "fake", normalized: `+92${national.slice(1)}`, reasons: ["PHONE_FAKE"] };
    return { kind: "mobile", normalized: `+92${national.slice(1)}`, reasons: [] };
  }
  // Landline: area code 2-4 digits after 0 plus 5-8 digit subscriber, 9-11 digits total.
  if (/^0[1-9]\d{7,9}$/.test(national) && !national.startsWith("03")) {
    return { kind: "landline", normalized: null, reasons: ["PHONE_LANDLINE"] };
  }
  return { kind: "invalid", normalized: null, reasons: ["PHONE_INVALID"] };
}

/** Normalized mobile number for COD confirmation, or null when it is not a usable mobile. */
export function normalizeMobile(raw: string | null | undefined): string | null {
  const result = assessPhone(raw);
  return result.kind === "mobile" || result.kind === "fake" ? result.normalized : null;
}

/** Masked hint such as "••••••••45" showing only the last two digits. */
export function phoneHint(normalized: string): string {
  return `${"•".repeat(8)}${normalized.slice(-2)}`;
}
