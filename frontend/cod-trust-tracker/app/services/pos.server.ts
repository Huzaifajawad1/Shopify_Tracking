import type { Prisma } from "@prisma/client";
import db from "../db.server";
import { postCashFromSource } from "./ledger/cashbook.server";
import { grossCashMinor, isPosCashOrder, karachiDay, refundDeltaMinor, validLocationId } from "./pos";

export const POS_CASH_SOURCE = "POS_CASH";
export const POS_CASH_REFUND_SOURCE = "POS_CASH_REFUND";
const POS_ACTOR = "system:pos-cash";

export class PosInputError extends Error {}

export interface PosCashOrder {
  id: string; shop: string; name: string; channel: string | null; locationId: string | null; gatewayNames: readonly string[];
  paymentStatus: string; currency: string; totalMinor: bigint; refundedMinor: bigint | null; orderDate: Date; cancelledAt?: Date | null;
}

/**
 * Posts one cash book IN for a POS order paid only in cash, and OUT reversals as Shopify reports refunds.
 * Off unless the owner enabled the order's location. An unpaid order never posts. Call inside the transaction that
 * saves the order (order sync holds the per-shop settings lock, so concurrent syncs cannot race the refund total).
 */
export async function postPosCash(tx: Prisma.TransactionClient, order: PosCashOrder) {
  if (!order.locationId || !isPosCashOrder(order)) return { status: "SKIPPED" as const };
  const setting = await tx.posLocationSetting.findUnique({ where: { shop_locationId: { shop: order.shop, locationId: order.locationId } } });
  if (!setting?.cashPostingEnabled) return { status: "OFF" as const };
  const gross = grossCashMinor(order.totalMinor, order.refundedMinor);
  if (gross <= 0n) return { status: "SKIPPED" as const };
  const posted = await tx.cashbookEntry.findFirst({ where: { shop: order.shop, sourceType: POS_CASH_SOURCE, sourceId: order.id }, select: { id: true } });
  const fullyRefunded = (order.refundedMinor ?? 0n) >= gross;
  // An order refunded in full before it was ever posted has nothing to count.
  if (!posted && fullyRefunded) return { status: "SKIPPED" as const };
  const label = `POS cash · ${order.name}${setting.locationName ? ` · ${setting.locationName}` : ""}`;
  const entry = await postCashFromSource(tx, {
    shop: order.shop, sourceType: POS_CASH_SOURCE, sourceId: order.id, account: "CASH", direction: "IN", amountMinor: gross,
    category: "SALES", occurredOn: karachiDay(order.orderDate), reference: label, createdBy: POS_ACTOR,
  });
  const returned = await tx.cashbookEntry.findMany({
    where: { shop: order.shop, sourceType: POS_CASH_REFUND_SOURCE, sourceId: { startsWith: `${order.id}:` } }, select: { amountMinor: true },
  });
  const delta = refundDeltaMinor(gross, order.refundedMinor, returned.reduce((sum, row) => sum + row.amountMinor, 0n));
  let reversed = false;
  if (delta > 0n) {
    const cumulative = (order.refundedMinor ?? 0n) > gross ? gross : (order.refundedMinor ?? 0n);
    reversed = (await postCashFromSource(tx, {
      shop: order.shop, sourceType: POS_CASH_REFUND_SOURCE, sourceId: `${order.id}:${cumulative}`, account: "CASH", direction: "OUT",
      amountMinor: delta, category: "SALES", occurredOn: karachiDay(new Date()), reference: `Refund of ${label}`, createdBy: POS_ACTOR,
    })).created;
  }
  return { status: "POSTED" as const, created: entry.created, reversed };
}

/** Locations seen on POS orders, with the owner's cash posting switch (off when no row exists). */
export async function listPosLocations(shop: string) {
  const [seen, settings] = await Promise.all([
    db.merchantOrder.groupBy({ by: ["locationId", "locationName"], where: { shop, channel: "POS", locationId: { not: null } }, _count: { _all: true } }),
    db.posLocationSetting.findMany({ where: { shop } }),
  ]);
  const byId = new Map(settings.map((row) => [row.locationId, row]));
  const rows = new Map<string, { locationId: string; name: string; orders: number; cashPostingEnabled: boolean }>();
  for (const row of seen) {
    const id = row.locationId!;
    const current = rows.get(id);
    rows.set(id, { locationId: id, name: row.locationName ?? current?.name ?? id, orders: (current?.orders ?? 0) + row._count._all,
      cashPostingEnabled: byId.get(id)?.cashPostingEnabled ?? false });
  }
  for (const row of settings) {
    if (!rows.has(row.locationId)) rows.set(row.locationId, { locationId: row.locationId, name: row.locationName ?? row.locationId, orders: 0, cashPostingEnabled: row.cashPostingEnabled });
  }
  return [...rows.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** Owner only (the route checks). Applies to orders synced after the change; earlier orders are never back-posted. */
export async function setPosCashPosting(shop: string, actorId: string, locationId: string, enabled: boolean) {
  if (!validLocationId(locationId)) throw new PosInputError("Choose a valid Shopify location.");
  const known = await db.merchantOrder.findFirst({ where: { shop, locationId, channel: "POS" }, select: { locationName: true } });
  const existing = await db.posLocationSetting.findUnique({ where: { shop_locationId: { shop, locationId } }, select: { locationId: true } });
  if (!known && !existing) throw new PosInputError("This location has no synced POS orders.");
  await db.posLocationSetting.upsert({
    where: { shop_locationId: { shop, locationId } },
    create: { shop, locationId, locationName: known?.locationName ?? null, cashPostingEnabled: enabled, updatedBy: actorId },
    update: { cashPostingEnabled: enabled, updatedBy: actorId },
  });
  return { message: enabled ? "POS cash sales at this location will post to the cash book." : "POS cash posting is off for this location." };
}

export async function listLocationOptions(shop: string) {
  const rows = await db.merchantOrder.groupBy({ by: ["locationId", "locationName"], where: { shop, locationId: { not: null } } });
  const names = new Map<string, string>();
  for (const row of rows) names.set(row.locationId!, row.locationName ?? names.get(row.locationId!) ?? row.locationId!);
  return [...names].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
}
