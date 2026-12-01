import { CourierInvoiceError, parseRupeesToMinor } from "./courier-invoices";

/**
 * Expected courier freight from a merchant-entered rate card. All money is integer minor units (BigInt).
 *
 * Rules, applied per invoice line:
 *  - Freight is the slab with the smallest `upToGrams` that is at least the parcel weight (a weight equal to a
 *    slab limit uses that slab). A weight above the largest slab cannot be priced and is left unchecked.
 *  - COD fee is `round(cod * codFeeBps / 10000)`, raised to `codFeeMinMinor`, and only when the parcel collects cash.
 *  - Fuel surcharge is `round(freight * fuelSurchargeBps / 10000)`. It applies to freight only, not to the COD fee.
 *  - Every division rounds half up, per line, before lines are added. Amounts are never negative, so half up
 *    equals (numerator * 2 + denominator) / (denominator * 2) in integers.
 *  - Expected = freight + COD fee + fuel surcharge. It is compared with the line's delivery charge, which
 *    excludes tax and return charges. A line is flagged only when the gap is greater than the tolerance.
 */

export const RATE_ZONES = ["ALL", "SAME_CITY", "OTHER_CITY"] as const;
export type RateZone = (typeof RATE_ZONES)[number];
export const DEFAULT_TOLERANCE_MINOR = 1000n; // Rs 10
export const MAX_SLABS_PER_ZONE = 50;
const MAX_GRAMS = 999_999;

export type RateSlab = { zone: RateZone; upToGrams: number; freightMinor: bigint };
export type RateCard = {
  codFeeBps: number;
  codFeeMinMinor: bigint;
  fuelSurchargeBps: number;
  toleranceMinor: bigint;
  slabs: readonly RateSlab[];
};

/** Non-negative integer division that rounds halves up. */
export function roundHalfUp(numerator: bigint, denominator: bigint) {
  if (numerator < 0n || denominator <= 0n) throw new CourierInvoiceError("Rounding needs a non-negative amount.");
  return (numerator * 2n + denominator) / (denominator * 2n);
}

export const normalizeCity = (value: string | null | undefined) => (value ?? "").trim().toLowerCase().replace(/\s+/g, " ");

/** True or false when both cities are known; null when either is missing. */
export function isSameCity(origin: string | null | undefined, destination: string | null | undefined) {
  const from = normalizeCity(origin);
  const to = normalizeCity(destination);
  return from && to ? from === to : null;
}

export type FreightInput = { weightGrams: number; codMinor: bigint; sameCity: boolean | null };
export type FreightEstimate =
  | { ok: true; zone: RateZone; slabUpToGrams: number; freightMinor: bigint; codFeeMinor: bigint; fuelMinor: bigint; expectedMinor: bigint }
  | { ok: false; reason: string };

export function expectedFreight(card: RateCard, input: FreightInput): FreightEstimate {
  const zones: RateZone[] = input.sameCity === true ? ["SAME_CITY", "ALL"] : input.sameCity === false ? ["OTHER_CITY", "ALL"] : ["ALL"];
  const zone = zones.find((candidate) => card.slabs.some((slab) => slab.zone === candidate));
  if (!zone) {
    return { ok: false, reason: input.sameCity === null ? "The shipment city is unknown and the rate card has no all-cities table." : "The rate card has no table for this city pair." };
  }
  if (!Number.isInteger(input.weightGrams) || input.weightGrams <= 0) return { ok: false, reason: "The parcel weight is unknown." };
  const slab = card.slabs.filter((item) => item.zone === zone && item.upToGrams >= input.weightGrams)
    .sort((a, b) => a.upToGrams - b.upToGrams)[0];
  if (!slab) return { ok: false, reason: `The parcel is heavier than the largest slab in the ${zone} table.` };
  let codFeeMinor = 0n;
  if (input.codMinor > 0n) {
    codFeeMinor = roundHalfUp(input.codMinor * BigInt(card.codFeeBps), 10_000n);
    if (card.codFeeBps > 0 || card.codFeeMinMinor > 0n) codFeeMinor = codFeeMinor > card.codFeeMinMinor ? codFeeMinor : card.codFeeMinMinor;
  }
  const fuelMinor = roundHalfUp(slab.freightMinor * BigInt(card.fuelSurchargeBps), 10_000n);
  return {
    ok: true, zone, slabUpToGrams: slab.upToGrams, freightMinor: slab.freightMinor, codFeeMinor, fuelMinor,
    expectedMinor: slab.freightMinor + codFeeMinor + fuelMinor,
  };
}

export type FreightCheck =
  | { status: "OK" | "OVERCHARGED" | "UNDERCHARGED"; expectedMinor: bigint; differenceMinor: bigint; estimate: Extract<FreightEstimate, { ok: true }> }
  | { status: "UNCHECKED"; reason: string };

/** `differenceMinor` is charged minus expected, so a positive value is an overcharge. */
export function checkFreight(card: RateCard, input: FreightInput, chargedMinor: bigint): FreightCheck {
  const estimate = expectedFreight(card, input);
  if (!estimate.ok) return { status: "UNCHECKED", reason: estimate.reason };
  const differenceMinor = chargedMinor - estimate.expectedMinor;
  const gap = differenceMinor < 0n ? -differenceMinor : differenceMinor;
  const status = gap <= card.toleranceMinor ? "OK" : differenceMinor > 0n ? "OVERCHARGED" : "UNDERCHARGED";
  return { status, expectedMinor: estimate.expectedMinor, differenceMinor, estimate };
}

export type FreightTotals = {
  /** Lines the rate card could price. */
  checkedLines: number;
  uncheckedLines: number;
  flaggedLines: number;
  expectedMinor: bigint;
  /** Charged freight of the checked lines only, so it compares like with like. */
  chargedMinor: bigint;
  differenceMinor: bigint;
};

export function summarizeFreight(lines: readonly { chargedMinor: bigint; check: FreightCheck }[]): FreightTotals {
  const totals: FreightTotals = { checkedLines: 0, uncheckedLines: 0, flaggedLines: 0, expectedMinor: 0n, chargedMinor: 0n, differenceMinor: 0n };
  for (const { chargedMinor, check } of lines) {
    if (check.status === "UNCHECKED") {
      totals.uncheckedLines++;
      continue;
    }
    totals.checkedLines++;
    totals.expectedMinor += check.expectedMinor;
    totals.chargedMinor += chargedMinor;
    if (check.status !== "OK") totals.flaggedLines++;
  }
  totals.differenceMinor = totals.chargedMinor - totals.expectedMinor;
  return totals;
}

/** One slab per line: "500 = 180", "500,180", "500: 180" or "500 180" (grams, then rupees). */
export function parseSlabText(text: string, zone: RateZone): RateSlab[] {
  const slabs: RateSlab[] = [];
  const seen = new Set<number>();
  for (const [index, raw] of text.split(/\r?\n/).entries()) {
    const line = raw.trim();
    if (!line) continue;
    const match = /^(\d{1,6})\s*(?:=|,|:|\s)\s*(.+)$/.exec(line);
    if (!match) throw new CourierInvoiceError(`Rate line ${index + 1} must look like "500 = 180" (up to grams = rupees).`);
    const upToGrams = Number(match[1]);
    if (upToGrams < 1 || upToGrams > MAX_GRAMS) throw new CourierInvoiceError(`Rate line ${index + 1}: grams must be from 1 to ${MAX_GRAMS}.`);
    if (seen.has(upToGrams)) throw new CourierInvoiceError(`Rate line ${index + 1}: ${upToGrams} g appears twice.`);
    seen.add(upToGrams);
    slabs.push({ zone, upToGrams, freightMinor: parseRupeesToMinor(match[2], `Rate line ${index + 1} freight`) });
  }
  if (slabs.length > MAX_SLABS_PER_ZONE) throw new CourierInvoiceError(`Use at most ${MAX_SLABS_PER_ZONE} slabs per table.`);
  return slabs.sort((a, b) => a.upToGrams - b.upToGrams);
}

export function slabsToText(slabs: readonly RateSlab[], zone: RateZone) {
  return slabs.filter((slab) => slab.zone === zone).sort((a, b) => a.upToGrams - b.upToGrams)
    .map((slab) => `${slab.upToGrams} = ${minorToRupeeText(slab.freightMinor)}`).join("\n");
}

export function minorToRupeeText(minor: bigint) {
  const whole = minor / 100n;
  const paisa = minor % 100n;
  return paisa === 0n ? whole.toString() : `${whole}.${paisa.toString().padStart(2, "0")}`;
}

/** "2.5" or "2.5%" becomes 250 basis points. At most two decimals, 0 to 100 percent. */
export function parsePercentToBps(input: string, label: string) {
  const text = input.trim().replace(/%$/, "").trim();
  if (text === "") return 0;
  const match = /^(\d{1,3})(?:\.(\d{1,2}))?$/.exec(text);
  if (!match) throw new CourierInvoiceError(`${label} must be a percentage such as 2.5 (at most 2 decimals).`);
  const bps = Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0") || 0);
  if (bps > 10_000) throw new CourierInvoiceError(`${label} cannot be above 100%.`);
  return bps;
}

export function bpsToPercentText(bps: number) {
  const whole = Math.floor(bps / 100);
  const rest = bps % 100;
  return rest === 0 ? String(whole) : `${whole}.${String(rest).padStart(2, "0").replace(/0$/, "")}`;
}
