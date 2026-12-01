import { formatPkr } from "../i18n/locale";

function fractionDigits(currency: string) {
  if (!/^[A-Z]{3}$/.test(currency)) throw new Error("Shopify returned an invalid currency code.");
  // Persist PKR in paisa even when ICU displays rupees without fractional digits.
  if (currency === "PKR") return 2;
  return new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? 2;
}

export function toMinorUnits(amount: string, currency: string) {
  const digits = fractionDigits(currency);
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(amount);
  if (!match) throw new Error("Shopify returned an invalid monetary amount.");
  const [, sign, whole, fraction = ""] = match;
  if (/[^0]/.test(fraction.slice(digits))) {
    throw new Error("Shopify returned a monetary amount with unsupported precision.");
  }
  const unsigned = BigInt(whole + fraction.slice(0, digits).padEnd(digits, "0"));
  return sign ? -unsigned : unsigned;
}

export function formatMinorUnits(amount: string, currency: string) {
  const digits = fractionDigits(currency);
  const negative = amount.startsWith("-");
  const unsigned = negative ? amount.slice(1) : amount;
  const digitsWithPadding = unsigned.padStart(digits + 1, "0");
  const decimal = digits > 0
    ? `${digitsWithPadding.slice(0, -digits)}.${digitsWithPadding.slice(-digits)}`
    : digitsWithPadding;
  return `${currency} ${negative ? "-" : ""}${decimal}`;
}

/** On-screen amount from integer minor units. PKR uses the app-wide display format (thousands separators, paisa only when present). */
export function displayMinorUnits(amount: string, currency: string) {
  return currency === "PKR" ? formatPkr(BigInt(amount)) : formatMinorUnits(amount, currency);
}
