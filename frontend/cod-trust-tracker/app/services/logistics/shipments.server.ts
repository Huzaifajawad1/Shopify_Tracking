import { codToCollect } from "../cod-amount";
import { createHash } from "node:crypto";
import type { Prisma, Shipment } from "@prisma/client";
import db from "../../db.server";
import { channelWhere } from "../pos";
import { MAX_CSV_BYTES } from "../csv";
import { serializableTransaction } from "../serializable.server";
import { connectorForAccount } from "./courier-accounts.server";
import { courierProvider } from "../couriers/providers";
import { loadBookingPreferences, withCodOverrides } from "../couriers/booking-preferences.server";
import type { CourierConnector, CourierTrackingResult } from "../couriers/types";
import {
  LogisticsInputError, bookingWorksheetLimit, readShipmentCsv, parseTrackingCsv,
} from "./inputs";
import { shipmentEventCanApply, statusOptions, type ShipmentStatus } from "./shipment-status";

type ShipmentInput = {
  orderRef: string;
  trackingNumber: string;
  codMinor?: bigint;
  pieces: number;
  row?: number;
};

type TrackingInput = {
  trackingNumber: string;
  status: ShipmentStatus;
  occurredAt: Date;
  reference: string;
  row?: number;
};

type Booking = {
  orderId: string;
  currency: string;
  statusAt: Date;
  trackingNumber: string;
  codMinor: bigint;
  pieces: number;
  row?: number;
  reservation?: { batchId: string; accountId: string; bookingReference: string };
};

type BookingResult = { row: number; status: "ready" | "duplicate" } | { row: number; status: "invalid"; error: string };

type EventInput = {
  // "POSTEX" stays accepted for rows written before the connector framework.
  source: "MANUAL" | "CSV" | "POSTEX" | "API";
  status: ShipmentStatus;
  occurredAt: Date;
  reference: string;
  actorId: string;
  rawStatus?: string | null;
  note?: string;
  evidenceChecksum?: string;
};

export function logisticsTransaction<T>(run: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  return serializableTransaction(run, 20_000);
}

async function activeAccount(tx: Prisma.TransactionClient, shop: string, accountId: string) {
  const account = await tx.courierAccount.findFirst({
    where: { shop, id: accountId, status: "ACTIVE" },
    select: { id: true, provider: true },
  });
  if (!account) throw new LogisticsInputError("Choose an active courier account from this store.");
  return account;
}

async function orderForBooking(tx: Prisma.TransactionClient, shop: string, orderRef: string) {
  const fields = {
    id: true, name: true, orderDate: true, currency: true, totalMinor: true,
    paymentMethod: true, paymentStatus: true, cancelledAt: true,
  } as const;
  const order = await tx.merchantOrder.findFirst({
    where: { shop, OR: [{ externalId: orderRef }, { id: orderRef }] }, select: fields,
  });
  if (order) return order;
  const matches = await tx.merchantOrder.findMany({ where: { shop, name: orderRef }, select: fields, take: 2 });
  if (matches.length !== 1) throw new LogisticsInputError("Enter an order ID or a unique order name from this store.");
  return matches[0];
}

type BookableOrder = {
  id: string; paymentMethod: string; paymentStatus: string; totalMinor: bigint; cancelledAt: Date | null;
};

type PendingBookings = { byTracking: Map<string, Booking>; codByOrder: Map<string, bigint>; reservedOrders: Set<string> };

/** Cancel, reservation and COD checks shared by CSV registration and direct API booking. */
async function checkBookable(
  tx: Prisma.TransactionClient,
  shop: string,
  accountId: string,
  order: BookableOrder,
  inputCodMinor: bigint | undefined,
  pending?: PendingBookings,
) {
  if (order.cancelledAt) throw new LogisticsInputError("The order has been cancelled.");
  const reservation = await tx.courierBookingOrder.findUnique({
    where: { shop_reservedOrderId: { shop, reservedOrderId: order.id } },
    select: { batchId: true, accountId: true, bookingReference: true },
  });
  if (reservation && accountId !== reservation.accountId) {
    throw new LogisticsInputError("This order is reserved for another courier account. Verify its booking before switching accounts.");
  }
  if (reservation && pending?.reservedOrders.has(order.id)) {
    throw new LogisticsInputError("Register one waybill per reserved order before recording additional parcels.");
  }
  const paid = ["PAID", "REFUNDED", "VOIDED"].includes(order.paymentStatus);
  const codMinor = inputCodMinor ?? 0n;
  if (inputCodMinor === undefined && order.paymentMethod === "COD" && !paid) {
    throw new LogisticsInputError("Enter the exact COD amount for this parcel, including 0 for no collection.");
  }
  if (codMinor > 0n) {
    if (order.paymentMethod !== "COD" || paid) {
      throw new LogisticsInputError("This order is not open for COD collection.");
    }
    const allocated = await tx.shipment.aggregate({
      where: { shop, orderId: order.id, status: { notIn: ["VOIDED", "RETURNED"] } },
      _sum: { codMinor: true },
    });
    const pendingCodMinor = pending?.codByOrder.get(order.id) ?? 0n;
    if ((allocated._sum.codMinor ?? 0n) + pendingCodMinor + codMinor > order.totalMinor) {
      throw new LogisticsInputError("COD across active parcels cannot exceed the order total.");
    }
  }

  return reservation;
}

async function prepareBooking(
  tx: Prisma.TransactionClient,
  shop: string,
  accountId: string,
  input: ShipmentInput,
  pending?: PendingBookings,
): Promise<Booking | null> {
  const order = await orderForBooking(tx, shop, input.orderRef);
  const existing = pending?.byTracking.get(input.trackingNumber) ?? await tx.shipment.findUnique({
    where: { shop_accountId_trackingNumber: { shop, accountId, trackingNumber: input.trackingNumber } },
    select: { orderId: true, pieces: true, codMinor: true },
  });
  if (existing) {
    if (existing.orderId !== order.id || existing.pieces !== input.pieces
      || (input.codMinor !== undefined && existing.codMinor !== input.codMinor)) {
      throw new LogisticsInputError("This tracking number already belongs to a shipment with different details.");
    }
    return null;
  }
  const reservation = await checkBookable(tx, shop, accountId, order, input.codMinor, pending);
  const codMinor = input.codMinor ?? 0n;
  return {
    orderId: order.id, currency: order.currency, statusAt: order.orderDate,
    trackingNumber: input.trackingNumber, codMinor, pieces: input.pieces, row: input.row,
    reservation: reservation ?? undefined,
  };
}

export async function recordShipment(
  tx: Prisma.TransactionClient,
  shop: string,
  actorId: string,
  account: { id: string; provider: string },
  booking: Booking,
  source: "MANUAL" | "CSV" | "API",
  evidenceChecksum?: string,
) {
  const { row, reservation, ...fields } = booking;
  const shipment = await tx.shipment.create({
    data: {
      ...fields, shop, accountId: account.id, provider: account.provider, status: "BOOKED",
    },
  });
  if (reservation) {
    await tx.courierBookingOrder.update({
      where: { shop_batchId_orderId: { shop, batchId: reservation.batchId, orderId: booking.orderId } },
      data: { reservedOrderId: null, resolvedAt: shipment.createdAt, shipmentId: shipment.id },
    });
  }
  await tx.shipmentEvent.create({
    data: {
      shop, shipmentId: shipment.id, accountId: account.id, eventKey: "register",
      source, status: "BOOKED", occurredAt: shipment.createdAt, actorId, evidenceChecksum,
      sourceReference: [reservation?.bookingReference, row ? `Row ${row}` : undefined].filter(Boolean).join(" · ") || undefined,
      note: source === "API" ? "Booked through the courier API." : "Registered a courier reference created outside this app.",
      applied: true,
    },
  });
}

export function createShipment(shop: string, actorId: string, accountId: string, input: ShipmentInput) {
  return logisticsTransaction(async (tx) => {
    const account = await activeAccount(tx, shop, accountId);
    const booking = await prepareBooking(tx, shop, accountId, input);
    if (!booking) return false;
    await recordShipment(tx, shop, actorId, account, booking, "MANUAL");
    return true;
  });
}

export async function readCsvUpload(form: FormData) {
  const file = form.get("csv");
  if (!file || typeof file === "string" || file.size === 0 || file.size > MAX_CSV_BYTES) {
    throw new LogisticsInputError("Choose a nonempty CSV file of 1 MB or less.");
  }
  return file.text();
}

async function planBookingBatch(
  tx: Prisma.TransactionClient,
  shop: string,
  accountId: string,
  rows: ReturnType<typeof readShipmentCsv>,
) {
  const pending = { byTracking: new Map<string, Booking>(), codByOrder: new Map<string, bigint>(), reservedOrders: new Set<string>() };
  const results: BookingResult[] = [];
  for (const row of rows) {
    if (row.error !== undefined) {
      results.push({ row: row.row, status: "invalid", error: row.error });
      continue;
    }
    try {
      const booking = await prepareBooking(tx, shop, accountId, row, pending);
      if (booking) {
        pending.byTracking.set(booking.trackingNumber, booking);
        pending.codByOrder.set(booking.orderId, (pending.codByOrder.get(booking.orderId) ?? 0n) + booking.codMinor);
        if (booking.reservation) pending.reservedOrders.add(booking.orderId);
      }
      results.push({ row: row.row, status: booking ? "ready" : "duplicate" });
    } catch (error) {
      if (!(error instanceof LogisticsInputError)) throw error;
      results.push({ row: row.row, status: "invalid", error: error.message });
    }
  }
  return { bookings: [...pending.byTracking.values()], results };
}

function shipmentImportRows(csv: string) {
  const rows = readShipmentCsv(csv);
  if (rows.length > bookingWorksheetLimit) {
    throw new LogisticsInputError(`Use at most ${bookingWorksheetLimit} shipment rows per import.`);
  }
  return rows;
}

function shipmentImportChecksum(csv: string) {
  return createHash("sha256").update(csv).digest("hex");
}

export function previewShipmentImport(shop: string, accountId: string, csv: string) {
  const rows = shipmentImportRows(csv);
  return logisticsTransaction(async (tx) => {
    await activeAccount(tx, shop, accountId);
    const { bookings, results } = await planBookingBatch(tx, shop, accountId, rows);
    return { accountId, checksum: shipmentImportChecksum(csv), ready: bookings.length, results };
  });
}

export function importShipments(shop: string, actorId: string, accountId: string, csv: string, previewChecksum?: string) {
  const evidenceChecksum = shipmentImportChecksum(csv);
  if (previewChecksum !== undefined && evidenceChecksum !== previewChecksum) {
    throw new LogisticsInputError("This file changed after the preview. Preview it again before importing.");
  }
  const rows = shipmentImportRows(csv);
  return logisticsTransaction(async (tx) => {
    const account = await activeAccount(tx, shop, accountId);
    const { bookings, results } = await planBookingBatch(tx, shop, accountId, rows);
    const invalid = results.find((result) => result.status === "invalid");
    if (invalid) throw new LogisticsInputError(`Row ${invalid.row}. ${invalid.error}`);
    for (const booking of bookings) {
      await recordShipment(tx, shop, actorId, account, booking, "CSV", evidenceChecksum);
    }
    return { created: bookings.length, duplicate: rows.length - bookings.length };
  });
}

function readyOrderWhere(shop: string) {
  return {
    shop, readiness: "READY", cancelledAt: null,
    OR: [{ fulfillmentStatus: null }, { fulfillmentStatus: "UNFULFILLED" }],
    shipments: { none: { status: { not: "VOIDED" } } },
    courierBookingOrders: { none: { reservedOrderId: { not: null } } },
  } satisfies Prisma.MerchantOrderWhereInput;
}

/** Re-check a ready order inside a transaction and derive the COD to collect. Throws when it is no longer bookable. */
export async function prepareApiBooking(tx: Prisma.TransactionClient, shop: string, accountId: string, orderId: string) {
  const order = await tx.merchantOrder.findFirst({
    where: { ...readyOrderWhere(shop), id: orderId },
    select: {
      id: true, name: true, externalId: true, city: true, orderDate: true, currency: true, totalMinor: true, outstandingMinor: true,
      paymentMethod: true, paymentMethodOverride: true, paymentStatus: true, cancelledAt: true,
    },
  });
  if (!order) throw new LogisticsInputError("The order is no longer ready for booking.");
  const preference = (await loadBookingPreferences(tx, shop, [orderId])).get(orderId) ?? null;
  const due = codToCollect({ ...order, codOverrideMinor: preference?.codOverrideMinor ?? null });
  if ("error" in due) throw new LogisticsInputError(due.error);
  const { codMinor } = due;
  await checkBookable(tx, shop, accountId, order, codMinor);
  return { order, codMinor, preference };
}

/** Ready orders for courier booking. In-store POS orders are hidden unless `includePos` is set; unknown-channel orders stay. */
export async function readyOrdersForBooking(
  shop: string, client: Pick<Prisma.TransactionClient, "merchantOrder" | "bookingPreference"> = db, includePos = false,
) {
  const orders = await client.merchantOrder.findMany({
    where: { AND: [readyOrderWhere(shop), channelWhere(includePos ? "ALL" : "COURIER")] },
    select: {
      id: true, name: true, city: true, currency: true, paymentMethod: true, paymentMethodOverride: true, paymentStatus: true, totalMinor: true, outstandingMinor: true,
    },
    orderBy: [{ orderDate: "asc" }, { id: "asc" }],
    take: bookingWorksheetLimit,
  });
  // Carries the audited COD override so rider assignment and booking batches use the one collection rule.
  return withCodOverrides(client, shop, orders);
}

const bookingWorksheetColumns = {
  orderId: true, orderName: true, destinationCity: true, currency: true,
  orderValueMinor: true, paymentMethod: true, paymentStatus: true, bookingReference: true,
} as const;

function outstandingWorksheet(tx: Prisma.TransactionClient, shop: string, batchId: string) {
  return tx.courierBookingOrder.findMany({
    where: { shop, batchId, reservedOrderId: { not: null } },
    orderBy: { orderId: "asc" },
    select: bookingWorksheetColumns,
  });
}

function validateBatchId(id: string) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) {
    throw new LogisticsInputError("Choose a booking batch.");
  }
}

export async function startBookingBatch(shop: string, actorId: string, accountId: string, batchId: string, includePos = false) {
  validateBatchId(batchId);
  return logisticsTransaction(async (tx) => {
    const account = await activeAccount(tx, shop, accountId);
    const prior = await tx.courierBookingBatch.findFirst({ where: { id: batchId, shop }, select: { accountId: true } });
    if (prior) {
      if (prior.accountId !== account.id) throw new LogisticsInputError("This batch already belongs to another account.");
      return outstandingWorksheet(tx, shop, batchId);
    }
    const orders = await readyOrdersForBooking(shop, tx, includePos);
    if (!orders.length) throw new LogisticsInputError("No unreserved ready orders are available for a new booking batch.");
    const unconfirmed = orders.filter((order) => "error" in codToCollect(order));
    if (unconfirmed.length) {
      throw new LogisticsInputError(`Payment method not confirmed for ${unconfirmed.slice(0, 5).map((order) => order.name).join(", ")}${unconfirmed.length > 5 ? " and others" : ""}. Mark each as COD or prepaid on Orders first.`);
    }
    await tx.courierBookingBatch.create({
      data: { id: batchId, shop, accountId: account.id, provider: account.provider, createdBy: actorId },
    });
    await tx.courierBookingOrder.createMany({
      data: orders.map((order) => ({
        shop, batchId, accountId: account.id, orderId: order.id, reservedOrderId: order.id,
        bookingReference: `PK-${createHash("sha256").update(JSON.stringify([shop, batchId, order.id])).digest("hex").slice(0, 16).toUpperCase()}`,
        orderName: order.name, destinationCity: order.city, currency: order.currency, orderValueMinor: order.totalMinor,
        paymentMethod: order.paymentMethod, paymentStatus: order.paymentStatus,
      })),
    });
    return outstandingWorksheet(tx, shop, batchId);
  });
}

export function readBookingBatch(shop: string, batchId: string) {
  validateBatchId(batchId);
  return outstandingWorksheet(db, shop, batchId);
}

export function listOutstandingBookingBatches(shop: string) {
  const open = { reservedOrderId: { not: null } } as const;
  return db.courierBookingBatch.findMany({
    where: { shop, orders: { some: open } },
    select: { id: true, provider: true, createdAt: true, account: { select: { label: true } }, _count: { select: { orders: { where: open } } } },
    orderBy: { createdAt: "desc" },
    take: 25,
  });
}

export async function releaseBookingBatch(shop: string, actorId: string, batchId: string) {
  validateBatchId(batchId);
  return logisticsTransaction(async (tx) => {
    const now = new Date();
    const released = await tx.courierBookingOrder.updateMany({
      where: { shop, batchId, reservedOrderId: { not: null } },
      data: { reservedOrderId: null, resolvedAt: now },
    });
    if (!released.count) return false;
    await tx.courierBookingBatch.updateMany({
      where: { shop, id: batchId },
      data: { releasedAt: now, releasedBy: actorId, releaseReason: "NO_LIVE_BOOKING_CONFIRMED" },
    });
    return true;
  });
}

async function applyShipmentEvent(tx: Prisma.TransactionClient, shipment: Shipment, event: EventInput) {
  const { id: shipmentId, shop, accountId } = shipment;
  const eventKey = createHash("sha256").update(JSON.stringify([event.source, event.reference])).digest("hex");
  const priorEvent = await tx.shipmentEvent.findUnique({
    where: { shop_shipmentId_eventKey: { shop, shipmentId, eventKey } },
    select: { id: true, status: true, occurredAt: true },
  });
  if (priorEvent) {
    if (event.source === "CSV" && (priorEvent.status !== event.status
      || priorEvent.occurredAt.getTime() !== event.occurredAt.getTime())) {
      throw new LogisticsInputError("This carrier event reference was previously imported with different details.");
    }
    return "duplicate";
  }

  const applied = shipmentEventCanApply(shipment.status, shipment.statusAt, event.status, event.occurredAt);
  await tx.shipmentEvent.create({
    data: {
      shop, shipmentId, accountId, eventKey, source: event.source, status: event.status,
      occurredAt: event.occurredAt, rawStatus: event.rawStatus, note: event.note, actorId: event.actorId, applied,
      sourceReference: event.source === "CSV" || event.source === "API" ? event.reference : undefined, evidenceChecksum: event.evidenceChecksum,
    },
  });
  if (applied) {
    await tx.shipment.updateMany({
      where: { id: shipmentId, shop, accountId },
      data: {
        status: event.status, statusAt: event.occurredAt,
        ...(event.status === "DISPATCHED" ? { dispatchedAt: event.occurredAt } : {}),
      },
    });
  }
  return applied ? "applied" : "recorded";
}

export function importTrackingEvents(shop: string, actorId: string, accountId: string, csv: string) {
  const rows: TrackingInput[] = parseTrackingCsv(csv);
  if (rows.length > 200) throw new LogisticsInputError("Use at most 200 tracking rows per import.");
  const evidenceChecksum = createHash("sha256").update(csv).digest("hex");
  return logisticsTransaction(async (tx) => {
    await activeAccount(tx, shop, accountId);
    const result = { applied: 0, recorded: 0, duplicate: 0 };
    const sorted = rows.sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime());
    for (const row of sorted) {
      const shipment = await tx.shipment.findUnique({
        where: { shop_accountId_trackingNumber: { shop, accountId, trackingNumber: row.trackingNumber } },
      });
      if (!shipment) throw new LogisticsInputError(`Row ${row.row}. Register this shipment in the chosen account first.`);
      try {
        const outcome = await applyShipmentEvent(tx, shipment, { ...row, source: "CSV", actorId, evidenceChecksum });
        result[outcome]++;
      } catch (error) {
        if (!(error instanceof LogisticsInputError)) throw error;
        throw new LogisticsInputError(`Row ${row.row}. ${error.message}`);
      }
    }
    return result;
  });
}

export async function shipmentById(shop: string, shipmentId: string) {
  const shipment = await db.shipment.findFirst({
    where: { shop, id: shipmentId },
    include: { account: true },
  });
  if (!shipment) throw new LogisticsInputError("Choose a shipment from this store.");
  return shipment;
}

export function recordShipmentStatus(
  shop: string, actorId: string, shipmentId: string, expectedStatus: string,
  status: ShipmentStatus, occurredAt: Date, note: string,
) {
  if (note.length > 350) throw new LogisticsInputError("Use an operational note of at most 350 characters.");
  if (status === "DISPATCHED") throw new LogisticsInputError("Record a handoff using the dispatch controls.");
  if (["DELIVERY_FAILED", "REATTEMPT_REQUESTED", "VOIDED"].includes(status) && !note) {
    throw new LogisticsInputError("Add the courier reason, action reference, or void confirmation.");
  }
  return logisticsTransaction(async (tx) => {
    const shipment = await tx.shipment.findFirst({ where: { shop, id: shipmentId } });
    if (!shipment) throw new LogisticsInputError("Choose a shipment from this store.");
    if (shipment.status === status) return "Shipment is already at that status.";
    if (shipment.status !== expectedStatus) throw new LogisticsInputError("Shipment status changed. Reload and review it.");
    if (!shipmentEventCanApply(shipment.status, shipment.statusAt, status, occurredAt)) {
      throw new LogisticsInputError("That status is out of sequence or older than the latest update.");
    }
    await applyShipmentEvent(tx, shipment, {
      source: "MANUAL", status, occurredAt, actorId, note: note || undefined,
      reference: `transition:${shipment.statusAt.toISOString()}:${shipment.status}:${status}`,
    });
    if (status === "REATTEMPT_REQUESTED") return "Courier reattempt request recorded.";
    return `Shipment updated to ${statusOptions[status].toLowerCase()}.`;
  });
}

export function dispatchShipments(shop: string, actorId: string, accountId: string, ids: string[]) {
  const shipmentIds = [...new Set(ids)];
  if (shipmentIds.length < 1 || shipmentIds.length > 100) {
    throw new LogisticsInputError("Select between 1 and 100 shipments for handoff.");
  }
  return logisticsTransaction(async (tx) => {
    await activeAccount(tx, shop, accountId);
    const shipments = await tx.shipment.findMany({
      where: { shop, accountId, id: { in: shipmentIds } },
      include: { order: { select: { readiness: true, cancelledAt: true, name: true } } },
    });
    if (shipments.length !== shipmentIds.length) throw new LogisticsInputError("Select shipments from the same account.");
    let count = 0;
    for (const shipment of shipments) {
      if (shipment.status === "DISPATCHED") continue;
      if (shipment.status !== "BOOKED") throw new LogisticsInputError("Only booked shipments can be handed over.");
      if (shipment.order.readiness !== "READY" || shipment.order.cancelledAt) {
        throw new LogisticsInputError(`Order ${shipment.order.name} must be ready and active before handoff.`);
      }
      const occurredAt = new Date();
      const outcome = await applyShipmentEvent(tx, shipment, {
        source: "MANUAL", status: "DISPATCHED", occurredAt, actorId, reference: "courier-handoff",
      });
      if (outcome !== "applied") throw new LogisticsInputError("The shipment could not be handed over.");
      count++;
    }
    return count;
  });
}

const terminalStatuses = ["DELIVERED", "RETURNED", "VOIDED"] as const;
export const isTerminalShipment = (status: string) => (terminalStatuses as readonly string[]).includes(status);

type TrackedShipment = Awaited<ReturnType<typeof shipmentById>>;

/** Record a connector tracking result on a shipment. Returns whether any event changed its status. */
export async function applyCourierTracking(
  shipment: TrackedShipment, actorId: string, result: CourierTrackingResult, occurredAt: Date,
) {
  const { shop, id: shipmentId } = shipment;
  const name = courierProvider(shipment.provider).name;
  const events = [...(result.events ?? [])]
    .filter((event): event is typeof event & { status: ShipmentStatus } => event.status !== undefined)
    .sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime());
  if (!result.status && !events.length) {
    throw new LogisticsInputError(`${name} returned a status the app cannot map. Check the courier portal.`);
  }
  return logisticsTransaction(async (tx) => {
    const find = () => tx.shipment.findFirst({
      where: { shop, id: shipmentId, account: { status: "ACTIVE", tokenCiphertext: shipment.account.tokenCiphertext } },
    });
    if (!await find()) throw new LogisticsInputError("The shipment or account changed during tracking. Try again.");
    let changed = false;
    for (const event of events) {
      const current = (await find())!;
      const outcome = await applyShipmentEvent(tx, current, {
        source: "API", status: event.status, rawStatus: event.rawStatus, occurredAt: event.occurredAt, actorId,
        reference: `event:${event.reference}`,
      });
      changed ||= outcome === "applied";
    }
    const current = (await find())!;
    if (result.status && result.status !== current.status) {
      const outcome = await applyShipmentEvent(tx, current, {
        source: "API", status: result.status, rawStatus: result.rawStatus, occurredAt, actorId,
        reference: `poll:${current.statusAt.toISOString()}:${current.status}:${result.status}`,
      });
      changed ||= outcome === "applied";
    }
    return changed;
  });
}

export async function refreshCourierTracking(shop: string, actorId: string, shipmentId: string) {
  const shipment = await shipmentById(shop, shipmentId);
  const name = courierProvider(shipment.provider).name;
  const connector = connectorForAccount(shipment.account, "track");
  const occurredAt = new Date();
  const result = await connector.track!(shipment.trackingNumber);
  const changed = await applyCourierTracking(shipment, actorId, result, occurredAt);
  return changed ? `${name} tracking updated.` : `${name} checked. The shipment status is unchanged.`;
}

export async function recordCourierPayment(shipment: TrackedShipment, connector: Pick<CourierConnector, "paymentStatus">) {
  if (shipment.codMinor <= 0n) throw new LogisticsInputError("This shipment has no expected COD.");
  const { shop, id: shipmentId } = shipment;
  const observedAt = new Date();
  const result = await connector.paymentStatus!(shipment.trackingNumber);
  await logisticsTransaction(async (tx) => {
    const current = await tx.shipment.findFirst({
      where: { id: shipmentId, shop, account: { status: "ACTIVE", tokenCiphertext: shipment.account.tokenCiphertext } },
      select: { id: true },
    });
    if (!current) throw new LogisticsInputError("The shipment or account changed during the check. Try again.");
    const identity = { shop, shipmentId, accountId: shipment.accountId };
    const prior = await tx.courierPaymentObservation.findUnique({
      where: { shop_shipmentId_accountId: identity }, select: { observedAt: true },
    });
    if (prior && prior.observedAt > observedAt) return;
    await tx.courierPaymentObservation.upsert({
      where: { shop_shipmentId_accountId: identity },
      create: { ...identity, ...result, observedAt },
      update: { ...result, observedAt },
    });
  });
}

export async function refreshCourierPayment(shop: string, shipmentId: string) {
  const shipment = await shipmentById(shop, shipmentId);
  if (shipment.codMinor <= 0n) throw new LogisticsInputError("This shipment has no expected COD.");
  await recordCourierPayment(shipment, connectorForAccount(shipment.account, "payments"));
  return `${courierProvider(shipment.provider).name} remittance status refreshed. Bank verification is handled in finance.`;
}

// Existing route names, kept for compatibility.
export const refreshPostExTracking = refreshCourierTracking;
export const refreshPostExPayment = refreshCourierPayment;
