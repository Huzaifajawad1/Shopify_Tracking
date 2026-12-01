import { CourierRequestError } from "./http.server";

// Minor units per major unit. PKR is stored in paisa (100) like the rest of the app.
const exponents: Record<string, number> = { PKR: 2, USD: 2, EUR: 2, GBP: 2, AED: 2, JPY: 0 };

function exponent(currency: string) {
  if (!Object.hasOwn(exponents, currency)) {
    throw new CourierRequestError(`Couriers cannot book amounts in ${currency}.`);
  }
  return exponents[currency];
}

/** 125099n PKR -> "1250.99". Always prints the full number of decimals for the currency. */
export function minorToDecimalString(minor: bigint, currency: string) {
  if (minor < 0n) throw new CourierRequestError("A courier amount cannot be negative.");
  const digits = exponent(currency);
  if (digits === 0) return minor.toString();
  const padded = minor.toString().padStart(digits + 1, "0");
  return `${padded.slice(0, -digits)}.${padded.slice(-digits)}`;
}

/** For couriers that accept only whole rupees. Rejects any paisa instead of rounding it. */
export function minorToWholeRupees(minor: bigint, currency: string) {
  if (minor < 0n) throw new CourierRequestError("A courier amount cannot be negative.");
  const unit = 10n ** BigInt(exponent(currency));
  if (minor % unit !== 0n) {
    throw new CourierRequestError(
      "This courier accepts whole-rupee COD amounts only, and this order total includes paisa. Book it in the courier portal.",
    );
  }
  const whole = minor / unit;
  if (whole > BigInt(Number.MAX_SAFE_INTEGER)) throw new CourierRequestError("The amount is too large for this courier.");
  return Number(whole);
}
