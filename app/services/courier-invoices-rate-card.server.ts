import db from "../db.server";
import { loadBookingPreferences } from "./couriers/booking-preferences.server";
import { accountSettings } from "./couriers/registry.server";
import { serializableTransaction } from "./serializable.server";
import { CourierInvoiceError, parseRupeesToMinor } from "./courier-invoices";
import {
  DEFAULT_TOLERANCE_MINOR, checkFreight, isSameCity, parsePercentToBps, parseSlabText, summarizeFreight,
  type RateCard, type RateSlab, type RateZone,
} from "./courier-invoices-rate-card";

/** Weight used when a shipment has no booking preference and the account has no default weight setting. */
export const FALLBACK_WEIGHT_GRAMS = 500;
const MAX_MINOR = 99_999_999n;

export type RateCardForm = {
  accountId: string;
  all: string; sameCity: string; otherCity: string;
  codFeePercent: string; codFeeMinRupees: string; fuelPercent: string; toleranceRupees: string;
};

export async function loadRateCard(shop: string, accountId: string) {
  const card = await db.courierRateCard.findFirst({ where: { shop, accountId }, include: { slabs: true } });
  return card && { ...card, slabs: card.slabs.map((slab): RateSlab => ({ zone: slab.zone as RateZone, upToGrams: slab.upToGrams, freightMinor: slab.freightMinor })) };
}

export async function saveRateCard(actor: { shop: string; actorId: string }, form: RateCardForm) {
  const account = await db.courierAccount.findFirst({ where: { shop: actor.shop, id: form.accountId }, select: { id: true } });
  if (!account) throw new CourierInvoiceError("Choose a courier account from this store.");
  const slabs = [
    ...parseSlabText(form.all, "ALL"), ...parseSlabText(form.sameCity, "SAME_CITY"), ...parseSlabText(form.otherCity, "OTHER_CITY"),
  ];
  if (!slabs.length) throw new CourierInvoiceError("Enter at least one weight slab.");
  for (const slab of slabs) if (slab.freightMinor > MAX_MINOR) throw new CourierInvoiceError("A freight amount is outside the supported range.");
  const money = (text: string, label: string, fallback: bigint) => {
    const value = text.trim() === "" ? fallback : parseRupeesToMinor(text, label);
    if (value > MAX_MINOR) throw new CourierInvoiceError(`${label} is outside the supported range.`);
    return value;
  };
  const data = {
    codFeeBps: parsePercentToBps(form.codFeePercent, "COD fee"),
    codFeeMinMinor: money(form.codFeeMinRupees, "Minimum COD fee", 0n),
    fuelSurchargeBps: parsePercentToBps(form.fuelPercent, "Fuel surcharge"),
    toleranceMinor: money(form.toleranceRupees, "Tolerance", DEFAULT_TOLERANCE_MINOR),
    updatedBy: actor.actorId,
  };
  await serializableTransaction(async (tx) => {
    const card = await tx.courierRateCard.upsert({
      where: { shop_accountId: { shop: actor.shop, accountId: form.accountId } },
      create: { shop: actor.shop, accountId: form.accountId, ...data }, update: data, select: { id: true },
    });
    await tx.courierRateSlab.deleteMany({ where: { shop: actor.shop, cardId: card.id } });
    await tx.courierRateSlab.createMany({
      data: slabs.map((slab) => ({ shop: actor.shop, cardId: card.id, zone: slab.zone, upToGrams: slab.upToGrams, freightMinor: slab.freightMinor })),
    });
  });
  return "Rate card saved. Invoices now show expected freight against it.";
}

type InvoiceLineForFreight = {
  id: string; shipmentId: string | null; codMinor: bigint; deliveryChargeMinor: bigint;
};

export type WeightSource = "booking preference" | "account default weight" | "500 g fallback";
export type LineFreight = {
  status: "OK" | "OVERCHARGED" | "UNDERCHARGED" | "UNCHECKED";
  expectedMinor: string | null; differenceMinor: string | null; reason: string | null;
  weightGrams: number | null; weightSource: WeightSource | null;
};

/**
 * Expected freight for every line of one invoice, or null when the account has no rate card.
 * Weight comes from the order's BookingPreference, then the account's default weight, then 500 g.
 */
export async function freightCheckForInvoice(
  shop: string, accountId: string, currency: string, lines: readonly InvoiceLineForFreight[],
) {
  const stored = await loadRateCard(shop, accountId);
  if (!stored) return null;
  const card: RateCard = stored;
  const account = await db.courierAccount.findFirst({ where: { shop, id: accountId }, select: { settings: true } });
  const settings = accountSettings(account?.settings);
  const shipmentIds = lines.flatMap((line) => (line.shipmentId ? [line.shipmentId] : []));
  const shipments = shipmentIds.length
    ? await db.shipment.findMany({ where: { shop, accountId, id: { in: shipmentIds } }, select: { id: true, orderId: true } }) : [];
  const orderIds = [...new Set(shipments.map((shipment) => shipment.orderId))];
  const [orders, preferences] = await Promise.all([
    orderIds.length ? db.merchantOrder.findMany({ where: { shop, id: { in: orderIds } }, select: { id: true, city: true } }) : [],
    loadBookingPreferences(db, shop, orderIds),
  ]);
  const orderOf = new Map(shipments.map((shipment) => [shipment.id, shipment.orderId]));
  const cityOf = new Map(orders.map((order) => [order.id, order.city]));
  const results = new Map<string, LineFreight>();
  const forTotals: Parameters<typeof summarizeFreight>[0][number][] = [];
  for (const line of lines) {
    const orderId = line.shipmentId ? orderOf.get(line.shipmentId) : undefined;
    const preferred = orderId ? preferences.get(orderId)?.weightGrams ?? null : null;
    const weightGrams = preferred ?? settings.defaultWeightGrams ?? FALLBACK_WEIGHT_GRAMS;
    const weightSource: WeightSource = preferred ? "booking preference" : settings.defaultWeightGrams ? "account default weight" : "500 g fallback";
    const check = stored.currency !== currency
      ? { status: "UNCHECKED" as const, reason: `The rate card is in ${stored.currency} and the invoice is in ${currency}.` }
      : checkFreight(card, {
        weightGrams, codMinor: line.codMinor, sameCity: orderId ? isSameCity(settings.originCity, cityOf.get(orderId)) : null,
      }, line.deliveryChargeMinor);
    forTotals.push({ chargedMinor: line.deliveryChargeMinor, check });
    results.set(line.id, check.status === "UNCHECKED"
      ? { status: "UNCHECKED", expectedMinor: null, differenceMinor: null, reason: check.reason, weightGrams, weightSource }
      : { status: check.status, expectedMinor: check.expectedMinor.toString(), differenceMinor: check.differenceMinor.toString(), reason: null, weightGrams, weightSource });
  }
  const totals = summarizeFreight(forTotals);
  return {
    toleranceMinor: card.toleranceMinor.toString(),
    totals: {
      checkedLines: totals.checkedLines, uncheckedLines: totals.uncheckedLines, flaggedLines: totals.flaggedLines,
      expectedMinor: totals.expectedMinor.toString(), chargedMinor: totals.chargedMinor.toString(), differenceMinor: totals.differenceMinor.toString(),
    },
    lines: results,
  };
}
