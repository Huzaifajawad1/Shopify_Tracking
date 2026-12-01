import { codToCollect, collectionFor } from "../cod-amount";
import { loadBookingPreferences } from "../couriers/booking-preferences.server";
import { Prisma } from "@prisma/client";
import db from "../../db.server";
import { adminGraphql, type ShopifyGraphqlClient } from "../channel-graphql.server";
import { logShopifyFailure } from "../shopify-errors";
import { LogisticsInputError } from "../logistics/inputs";
import {
  createShipment, readyOrdersForBooking, recordShipmentStatus, logisticsTransaction,
} from "../logistics/shipments.server";
import type { ShipmentStatus } from "../logistics/shipment-status";
import {
  RiderInputError, actionStatus, allowedRiderActions, canReassign, checkCollection, failureNote,
  activeStatuses, isActiveParcel, isFailureReason, isRiderAction, karachiDayStart, outstandingCash, parseCollectedRupees,
  phoneHint, requireNonce, riderName, selfTrackingReference, tokenExpiry, tokenIsLive, type RiderAction,
} from "./rules";
import { postCashFromSource } from "../ledger/cashbook.server";
import { karachiToday } from "../ledger/ledger";
import { generateToken, hashToken, isTokenShape, verifyToken } from "./tokens.server";

export { RiderInputError };

export class RiderAccessError extends Error {}

const maxBulk = 50;
const maxBoardParcels = 300;
const maxSettled = 100n * 10_000_000_000n;

type Client = Prisma.TransactionClient | typeof db;

// ---- riders -----------------------------------------------------------------

export async function createRider(shop: string, name: string, phone: string) {
  const row = await db.rider.create({ data: { shop, name: riderName(name), phoneHint: phoneHint(phone) } });
  return row;
}

export async function setRiderActive(shop: string, riderId: string, active: boolean) {
  const result = await db.rider.updateMany({ where: { shop, id: riderId }, data: { active } });
  if (!result.count) throw new RiderInputError("Choose a rider from this store.");
  if (!active) await db.riderAccessToken.updateMany({ where: { shop, riderId, revokedAt: null }, data: { revokedAt: new Date() } });
}

export async function riderCash(shop: string, riderId: string, client: Client = db) {
  const [collected, handed] = await Promise.all([
    client.riderAssignment.aggregate({ where: { shop, riderId, collectedAt: { not: null } }, _sum: { codCollectedMinor: true } }),
    client.riderCashHandover.aggregate({ where: { shop, riderId }, _sum: { amountMinor: true } }),
  ]);
  const collectedMinor = collected._sum.codCollectedMinor ?? 0n;
  const handedMinor = handed._sum.amountMinor ?? 0n;
  return { collectedMinor, handedMinor, outstandingMinor: outstandingCash([collectedMinor], [handedMinor]) };
}

export async function listRiders(shop: string, now = new Date()) {
  const riders = await db.rider.findMany({ where: { shop }, orderBy: [{ active: "desc" }, { name: "asc" }], take: 200 });
  const riderIds = riders.map((rider) => rider.id);
  if (!riderIds.length) return [];
  const dayStart = karachiDayStart(now);
  // Aggregated in SQL: no per-assignment rows are loaded.
  const [collected, handovers, delivered, active] = await Promise.all([
    db.riderAssignment.groupBy({ by: ["riderId"], where: { shop, riderId: { in: riderIds }, collectedAt: { not: null } }, _sum: { codCollectedMinor: true } }),
    db.riderCashHandover.groupBy({ by: ["riderId"], where: { shop, riderId: { in: riderIds } }, _sum: { amountMinor: true } }),
    db.riderAssignment.groupBy({ by: ["riderId"], where: { shop, riderId: { in: riderIds }, deliveredAt: { gte: dayStart } }, _count: { _all: true } }),
    db.$queryRaw<{ riderId: string; count: bigint }[]>`
      SELECT a."riderId" AS "riderId", COUNT(*) AS count
      FROM "RiderAssignment" a
      JOIN "Shipment" s ON s."shop" = a."shop" AND s."id" = a."shipmentId"
      WHERE a."shop" = ${shop} AND a."riderId" IN (${Prisma.join(riderIds)}) AND s."status" IN (${Prisma.join(activeStatuses)})
      GROUP BY a."riderId"`,
  ]);
  const collectedBy = new Map(collected.map((row) => [row.riderId, row._sum.codCollectedMinor ?? 0n]));
  const handedBy = new Map(handovers.map((row) => [row.riderId, row._sum.amountMinor ?? 0n]));
  const deliveredBy = new Map(delivered.map((row) => [row.riderId, row._count._all]));
  const activeBy = new Map(active.map((row) => [row.riderId, Number(row.count)]));
  return riders.map((rider) => ({
    ...rider,
    activeParcels: activeBy.get(rider.id) ?? 0,
    deliveredToday: deliveredBy.get(rider.id) ?? 0,
    outstandingMinor: outstandingCash([collectedBy.get(rider.id) ?? 0n], [handedBy.get(rider.id) ?? 0n]),
  }));
}

// ---- access links ---------------------------------------------------------------

export async function issueRiderToken(shop: string, actorId: string, riderId: string, hours?: number, now = new Date()) {
  const rider = await db.rider.findFirst({ where: { shop, id: riderId, active: true }, select: { id: true } });
  if (!rider) throw new RiderInputError("Choose an active rider from this store.");
  const expiresAt = tokenExpiry(now, hours);
  const token = generateToken();
  await db.riderAccessToken.create({
    data: { shop, riderId, tokenHash: hashToken(token), expiresAt, createdBy: actorId, createdAt: now },
  });
  return { token, expiresAt };
}

export async function revokeRiderToken(shop: string, riderId: string, tokenId: string, now = new Date()) {
  const result = await db.riderAccessToken.updateMany({ where: { shop, riderId, id: tokenId, revokedAt: null }, data: { revokedAt: now } });
  return result.count > 0;
}

export function listRiderTokens(shop: string, riderId: string) {
  return db.riderAccessToken.findMany({
    where: { shop, riderId }, orderBy: { createdAt: "desc" }, take: 20,
    select: { id: true, expiresAt: true, revokedAt: true, createdBy: true, createdAt: true },
  });
}

/** Resolves a presented token to its rider. Throws one generic error for every failure. */
export async function authenticateRider(token: string, now = new Date()) {
  const fail = () => new RiderAccessError("This link is not valid.");
  if (!isTokenShape(token)) throw fail();
  const row = await db.riderAccessToken.findUnique({ where: { tokenHash: hashToken(token) } });
  if (!row || !verifyToken(token, row.tokenHash) || !tokenIsLive(row, now)) throw fail();
  const rider = await db.rider.findFirst({ where: { shop: row.shop, id: row.riderId, active: true } });
  if (!rider) throw fail();
  const store = await db.storeWorkspace.findFirst({ where: { shop: row.shop, uninstalledAt: null }, select: { shop: true } });
  if (!store) throw fail();
  return { shop: row.shop, rider: { id: rider.id, name: rider.name }, expiresAt: row.expiresAt };
}

// ---- assignment ------------------------------------------------------------------

export function selfAccount(shop: string) {
  return db.courierAccount.findFirst({
    where: { shop, provider: "SELF", status: "ACTIVE" }, orderBy: { createdAt: "asc" }, select: { id: true, label: true },
  });
}

async function nextTracking(tx: Prisma.TransactionClient, shop: string) {
  const counter = await tx.riderCounter.upsert({
    where: { shop }, create: { shop, next: 1 }, update: { next: { increment: 1 } }, select: { next: true },
  });
  return selfTrackingReference(counter.next);
}

const reserveTracking = (shop: string) => db.$transaction((tx) => nextTracking(tx, shop));

async function requireActiveRider(shop: string, riderId: string) {
  const rider = await db.rider.findFirst({ where: { shop, id: riderId, active: true }, select: { id: true } });
  if (!rider) throw new RiderInputError("Choose an active rider from this store.");
}

async function writeAssignment(
  shop: string, actorId: string, riderId: string, shipment: { id: string; codMinor: bigint }, kind = "ASSIGNED",
) {
  await db.$transaction(async (tx) => {
    const assignment = await tx.riderAssignment.create({
      data: { shop, shipmentId: shipment.id, riderId, assignedBy: actorId, codExpectedMinor: shipment.codMinor },
    });
    await tx.riderActionLog.create({
      data: { shop, assignmentId: assignment.id, shipmentId: shipment.id, riderId, action: kind, nonce: assignment.id, actor: actorId },
    });
  });
}

export type BulkResult = { assigned: number; failures: { label: string; error: string }[] };

/** Books each ready order on the store's SELF account and hands it to the rider. One failure does not stop the rest. */
export async function assignOrders(shop: string, actorId: string, riderId: string, orderIds: string[], includePos = false): Promise<BulkResult> {
  const ids = [...new Set(orderIds)];
  if (ids.length < 1 || ids.length > maxBulk) throw new RiderInputError(`Select between 1 and ${maxBulk} orders.`);
  const account = await selfAccount(shop);
  if (!account) throw new RiderInputError("Add a Self courier account under Courier accounts first.");
  await requireActiveRider(shop, riderId);
  const ready = new Map((await readyOrdersForBooking(shop, db, includePos)).map((order) => [order.id, order]));
  const result: BulkResult = { assigned: 0, failures: [] };
  for (const id of ids) {
    const order = ready.get(id);
    if (!order) { result.failures.push({ label: id, error: "The order is no longer ready." }); continue; }
    try {
      const due = codToCollect(order);
      if ("error" in due) throw new RiderInputError(due.error);
      const { codMinor } = due;
      const trackingNumber = await reserveTracking(shop);
      await createShipment(shop, actorId, account.id, { orderRef: order.id, trackingNumber, codMinor, pieces: 1 });
      const shipment = await db.shipment.findUniqueOrThrow({
        where: { shop_accountId_trackingNumber: { shop, accountId: account.id, trackingNumber } }, select: { id: true, codMinor: true },
      });
      await writeAssignment(shop, actorId, riderId, shipment);
      result.assigned++;
    } catch (error) {
      if (!(error instanceof LogisticsInputError || error instanceof RiderInputError)) throw error;
      result.failures.push({ label: order.name, error: error.message });
    }
  }
  return result;
}

/** SELF shipments that exist without a rider, for example after an interrupted assignment. */
export async function unassignedSelfShipments(shop: string) {
  const shipments = await db.shipment.findMany({
    where: { shop, provider: "SELF", status: { notIn: ["VOIDED", "RETURNED", "DELIVERED"] } },
    select: { id: true, trackingNumber: true, codMinor: true, order: { select: { name: true } } },
    orderBy: { createdAt: "asc" }, take: 200,
  });
  const taken = await db.riderAssignment.findMany({ where: { shop, shipmentId: { in: shipments.map((row) => row.id) } }, select: { shipmentId: true } });
  const set = new Set(taken.map((row) => row.shipmentId));
  return shipments.filter((row) => !set.has(row.id));
}

export async function assignExistingShipments(shop: string, actorId: string, riderId: string, shipmentIds: string[]) {
  const ids = [...new Set(shipmentIds)];
  if (ids.length < 1 || ids.length > maxBulk) throw new RiderInputError(`Select between 1 and ${maxBulk} parcels.`);
  await requireActiveRider(shop, riderId);
  const open = new Map((await unassignedSelfShipments(shop)).map((row) => [row.id, row]));
  let assigned = 0;
  for (const id of ids) {
    const shipment = open.get(id);
    if (!shipment) continue;
    await writeAssignment(shop, actorId, riderId, shipment);
    assigned++;
  }
  return assigned;
}

/** Moves a parcel to another rider. Only before it is out for delivery. */
export async function reassignShipment(shop: string, actorId: string, shipmentId: string, riderId: string) {
  await requireActiveRider(shop, riderId);
  return logisticsTransaction(async (tx) => {
    const assignment = await tx.riderAssignment.findUnique({ where: { shop_shipmentId: { shop, shipmentId } } });
    if (!assignment) throw new RiderInputError("This parcel is not assigned to a rider.");
    if (assignment.riderId === riderId) return false;
    const shipment = await tx.shipment.findFirst({ where: { shop, id: shipmentId }, select: { status: true } });
    if (!shipment || !canReassign(shipment.status)) {
      throw new RiderInputError("A parcel can only be reassigned before it is out for delivery.");
    }
    await tx.riderAssignment.update({ where: { id: assignment.id }, data: { riderId, assignedBy: actorId, assignedAt: new Date() } });
    await tx.riderActionLog.create({
      data: { shop, assignmentId: assignment.id, shipmentId, riderId, action: "REASSIGNED", nonce: `${assignment.id}:${Date.now()}`, actor: actorId, reason: assignment.riderId },
    });
    return true;
  });
}

// ---- staff views -------------------------------------------------------------------

export async function riderDetail(shop: string, riderId: string) {
  const rider = await db.rider.findFirst({ where: { shop, id: riderId } });
  if (!rider) return null;
  // Newest 100 for history, plus every open parcel so old unfinished work stays visible and reassignable.
  const open = await db.$queryRaw<{ id: string }[]>`
    SELECT a."id" AS id FROM "RiderAssignment" a
    JOIN "Shipment" s ON s."shop" = a."shop" AND s."id" = a."shipmentId"
    WHERE a."shop" = ${shop} AND a."riderId" = ${riderId} AND s."status" IN (${Prisma.join(activeStatuses)})
    ORDER BY a."assignedAt" DESC LIMIT 300`;
  const recent = await db.riderAssignment.findMany({ where: { shop, riderId }, orderBy: { assignedAt: "desc" }, take: 100, select: { id: true } });
  const assignments = await db.riderAssignment.findMany({
    where: { shop, riderId, id: { in: [...new Set([...open, ...recent].map((row) => row.id))] } }, orderBy: { assignedAt: "desc" },
  });
  const shipments = await db.shipment.findMany({
    where: { shop, id: { in: assignments.map((row) => row.shipmentId) } },
    select: { id: true, trackingNumber: true, status: true, statusAt: true, order: { select: { name: true, city: true } } },
  });
  const byId = new Map(shipments.map((row) => [row.id, row]));
  const logs = await db.riderActionLog.findMany({
    where: { shop, assignmentId: { in: assignments.map((row) => row.id) } }, orderBy: { createdAt: "desc" }, take: 300,
  });
  const [tokens, handovers, cash, riders] = await Promise.all([
    listRiderTokens(shop, riderId),
    db.riderCashHandover.findMany({ where: { shop, riderId }, orderBy: { receivedAt: "desc" }, take: 50 }),
    riderCash(shop, riderId),
    db.rider.findMany({ where: { shop, active: true }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
  ]);
  return {
    rider, tokens, handovers, cash, riders,
    assignments: assignments.map((row) => ({
      ...row, shipment: byId.get(row.shipmentId) ?? null,
      timeline: logs.filter((log) => log.assignmentId === row.id).map(({ action, reason, createdAt, actor }) => ({ action, reason, createdAt, actor })),
    })),
  };
}

export async function recordHandover(shop: string, actorId: string, riderId: string, amountMinor: bigint, note: string, nonce: string) {
  if (amountMinor <= 0n || amountMinor > maxSettled) throw new RiderInputError("Enter a positive handover amount.");
  const cleanNote = note.replace(/\s+/g, " ").trim().slice(0, 300);
  const key = requireNonce(nonce);
  return logisticsTransaction(async (tx) => {
    const rider = await tx.rider.findFirst({ where: { shop, id: riderId }, select: { id: true, name: true } });
    if (!rider) throw new RiderInputError("Choose a rider from this store.");
    const prior = await tx.riderCashHandover.findUnique({ where: { shop_nonce: { shop, nonce: key } } });
    if (prior) return { created: false, id: prior.id };
    const { outstandingMinor } = await riderCash(shop, riderId, tx);
    if (amountMinor > outstandingMinor) throw new RiderInputError("The handover is more than the cash this rider still holds.");
    const row = await tx.riderCashHandover.create({ data: { shop, riderId, amountMinor, receivedBy: actorId, note: cleanNote, nonce: key } });
    // Same transaction as the handover row: both exist or neither does. Own-rider cash has its own category so it never mixes with courier remittance.
    await postCashFromSource(tx, {
      shop, sourceType: "RIDER_HANDOVER", sourceId: row.id, account: "CASH", direction: "IN", amountMinor,
      category: "RIDER_HANDOVER", occurredOn: karachiToday(), reference: `Rider handover · ${rider.name}`, createdBy: actorId,
    });
    return { created: true, id: row.id };
  });
}

// ---- rider page ---------------------------------------------------------------------

const consigneeQuery = `#graphql
  query RiderParcels($ids: [ID!]!) {
    nodes(ids: $ids) {
      ... on Order {
        id
        phone
        shippingAddress { name phone address1 address2 city province }
      }
    }
  }
`;

type ConsigneeNode = {
  id?: string; phone: string | null;
  shippingAddress: { name: string | null; phone: string | null; address1: string | null; address2: string | null; city: string | null; province: string | null } | null;
} | null;

export type RiderDeps = { admin?: (shop: string) => Promise<ShopifyGraphqlClient> };

async function defaultAdmin(shop: string) {
  const { unauthenticated } = await import("../../shopify.server");
  return (await unauthenticated.admin(shop)).admin;
}

/** Buyer name, address and phone for this request only. Never stored or logged. */
async function liveConsignees(shop: string, externalIds: string[], deps: RiderDeps) {
  const found = new Map<string, { name: string; phone: string; address: string; city: string }>();
  const ids = externalIds.filter((id) => /^gid:\/\/shopify\/Order\/\d+$/.test(id));
  if (!ids.length) return { found, unavailable: externalIds.length > 0 };
  try {
    const admin = await (deps.admin ?? defaultAdmin)(shop);
    const data = await adminGraphql<{ nodes: ConsigneeNode[] }>(admin, consigneeQuery, { ids });
    for (const node of data.nodes) {
      if (!node?.id) continue;
      const address = node.shippingAddress;
      found.set(node.id, {
        name: address?.name?.trim() ?? "", phone: (address?.phone || node.phone || "").trim(),
        address: [address?.address1, address?.address2, address?.city, address?.province].map((part) => part?.trim()).filter(Boolean).join(", "),
        city: address?.city?.trim() ?? "",
      });
    }
    return { found, unavailable: false };
  } catch (error) {
    // The rider sees one neutral line; the log records whether Shopify refused access (protected customer data) or failed.
    logShopifyFailure("Rider board could not read consignee details from Shopify.", error, { shop });
    return { found, unavailable: true };
  }
}

export async function loadRiderBoard(token: string, deps: RiderDeps = {}, now = new Date()) {
  const { shop, rider, expiresAt } = await authenticateRider(token, now);
  // Select open work in the query itself so closed history can never hide new parcels behind a cap.
  const open = await db.$queryRaw<{ id: string }[]>`
    SELECT a."id" AS id
    FROM "RiderAssignment" a
    JOIN "Shipment" s ON s."shop" = a."shop" AND s."id" = a."shipmentId"
    WHERE a."shop" = ${shop} AND a."riderId" = ${rider.id} AND s."status" IN (${Prisma.join(activeStatuses)})
    ORDER BY a."assignedAt" ASC
    LIMIT ${maxBoardParcels}`;
  const assignments = await db.riderAssignment.findMany({ where: { shop, riderId: rider.id, id: { in: open.map((row) => row.id) } }, orderBy: { assignedAt: "asc" } });
  const shipments = await db.shipment.findMany({
    where: { shop, id: { in: assignments.map((row) => row.shipmentId) } },
    include: { order: { select: { name: true, city: true, externalId: true, paymentStatus: true, paymentMethod: true, paymentMethodOverride: true, totalMinor: true, outstandingMinor: true } } },
  });
  const active = shipments.filter((row) => isActiveParcel(row.status));
  const live = await liveConsignees(shop, active.map((row) => row.order.externalId), deps);
  const expected = new Map(assignments.map((row) => [row.shipmentId, row.codExpectedMinor]));
  const overrides = await loadBookingPreferences(db, shop, active.map((row) => row.orderId));
  const parcels = active
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
    .map((row) => {
      const consignee = live.found.get(row.order.externalId) ?? null;
      return {
        shipmentId: row.id, orderName: row.order.name, status: row.status, pieces: row.pieces,
        codMinor: expected.get(row.id) ?? row.codMinor,
        // Zero cash is only safe when the order is really paid. Anything else must go back to the store.
        paymentConfirmed: (expected.get(row.id) ?? row.codMinor) > 0n || collectionFor({ ...row.order, codOverrideMinor: overrides.get(row.orderId)?.codOverrideMinor ?? null }).kind === "PAID",
        city: consignee?.city || row.order.city || "",
        customerName: consignee?.name ?? "", phone: consignee?.phone ?? "", address: consignee?.address ?? "",
        actions: allowedRiderActions(row.status),
      };
    });
  return { shop, rider, expiresAt, parcels, detailsUnavailable: live.unavailable };
}

export type RiderActionInput = {
  shipmentId: string; action: string; nonce: string; collected?: string; reason?: string; failure?: string; note?: string;
};

export async function performRiderAction(token: string, input: RiderActionInput, now = new Date()) {
  const { shop, rider } = await authenticateRider(token, now);
  if (!isRiderAction(input.action)) throw new RiderInputError("Choose an action.");
  const action: RiderAction = input.action;
  const nonce = requireNonce(input.nonce);
  const key = { shop_shipmentId_action_nonce: { shop, shipmentId: input.shipmentId, action, nonce } };
  const assignment = await db.riderAssignment.findUnique({ where: { shop_shipmentId: { shop, shipmentId: input.shipmentId } } });
  if (!assignment || assignment.riderId !== rider.id) throw new RiderInputError("This parcel is not assigned to you.");
  if (await db.riderActionLog.findUnique({ where: key })) return { message: "Already recorded.", duplicate: true };

  const shipment = await db.shipment.findFirst({ where: { shop, id: input.shipmentId }, select: { status: true } });
  if (!shipment) throw new RiderInputError("This parcel is not assigned to you.");
  const target: ShipmentStatus = actionStatus[action];
  // The status change and the cash record commit separately. If the first committed and the second did not,
  // a retried delivery records the cash against the already delivered parcel.
  const recoveringCollection = action === "DELIVERED" && shipment.status === "DELIVERED" && assignment.collectedAt === null;
  if (!recoveringCollection && !allowedRiderActions(shipment.status).includes(action)) {
    throw new RiderInputError("This parcel changed. Reload the page.");
  }

  let note = `Rider ${rider.name}`;
  let collectedMinor: bigint | null = null;
  let shortfallReason: string | null = null;
  let logReason: string | null = null;
  if (action === "DELIVERED") {
    const text = (input.collected ?? "").trim();
    if (!text && assignment.codExpectedMinor !== 0n) throw new RiderInputError("Enter the cash collected in rupees.");
    collectedMinor = text ? parseCollectedRupees(text) : 0n;
    if (assignment.codExpectedMinor === 0n) {
      const paidOrder = await db.shipment.findFirst({ where: { shop, id: input.shipmentId }, select: { orderId: true, order: { select: { paymentStatus: true, paymentMethod: true, paymentMethodOverride: true, totalMinor: true, outstandingMinor: true } } } });
      const override = paidOrder ? (await loadBookingPreferences(db, shop, [paidOrder.orderId])).get(paidOrder.orderId) : undefined;
      if (!paidOrder || collectionFor({ ...paidOrder.order, codOverrideMinor: override?.codOverrideMinor ?? null }).kind !== "PAID") {
        throw new RiderInputError("Payment is not confirmed for this order. Call the store, and ask them to fix the payment method before delivering.");
      }
    }
    if (assignment.codExpectedMinor === 0n && collectedMinor !== 0n) {
      throw new RiderInputError("This parcel is prepaid. Do not collect cash for it.");
    }
    shortfallReason = checkCollection(assignment.codExpectedMinor, collectedMinor, input.reason ?? "").shortfallReason;
    logReason = shortfallReason;
  } else if (action === "FAILED") {
    if (!input.failure || !isFailureReason(input.failure)) throw new RiderInputError("Choose why the delivery failed.");
    if (input.failure === "OTHER" && !(input.note ?? "").trim()) throw new RiderInputError("Add a short note for Other.");
    note = failureNote(rider.name, input.failure, input.note ?? "");
    logReason = input.failure;
  }

  try {
    if (!recoveringCollection) {
      await recordShipmentStatus(shop, `rider:${rider.id}`, input.shipmentId, shipment.status, target, now, note);
    }
  } catch (error) {
    if (await db.riderActionLog.findUnique({ where: key })) return { message: "Already recorded.", duplicate: true };
    if (error instanceof LogisticsInputError) throw new RiderInputError(error.message);
    throw error;
  }
  // The log row's unique nonce decides which of two concurrent submissions owns the action.
  const logged = await db.$transaction(async (tx) => {
    const created = await tx.riderActionLog.createMany({
      data: [{ shop, assignmentId: assignment.id, shipmentId: input.shipmentId, riderId: rider.id, action, nonce, reason: logReason, actor: `rider:${rider.id}` }],
      skipDuplicates: true,
    });
    if (created.count && action === "DELIVERED") {
      await tx.riderAssignment.updateMany({
        where: { id: assignment.id, shop, collectedAt: null },
        data: { codCollectedMinor: collectedMinor, collectedAt: now, shortfallReason, deliveredAt: now },
      });
    }
    return created.count > 0;
  });
  if (!logged) return { message: "Already recorded.", duplicate: true };
  return { message: action === "DELIVERED" ? "Delivery recorded." : action === "FAILED" ? "Failed attempt recorded." : "Marked out for delivery.", duplicate: false };
}
