import { createHash, randomUUID } from "node:crypto";
import { storableCourierMessage, type ConsigneeText } from "./stored-message";
import { Prisma } from "@prisma/client";
import db from "../../db.server";
import { adminGraphql, type ShopifyGraphqlClient } from "../channel-graphql.server";
import { classifyShopifyError, logShopifyFailure, protectedDataMessage } from "../shopify-errors";
import {
  LogisticsInputError, bookingWorksheetLimit, trackingReference,
} from "../logistics/inputs";
import { logisticsTransaction, prepareApiBooking, recordShipment } from "../logistics/shipments.server";
import { CourierRequestError } from "./http.server";
import { enqueueCourierJob } from "./job-queue.server";
import { courierProvider, hasCapability, trackingLink } from "./providers";
import { resolveDestinationCity } from "./automation/city-cache.server";
import { writeBookingLog } from "./automation/log.server";
import { tagBookedOrder, tagOrdersEnabled } from "./automation/tags.server";
import { accountSettings, connectorFor } from "./registry.server";
import { getFulfilmentSetting } from "./booking-preferences.server";
import type { CourierBookingRequest, CourierConnector } from "./types";

import { maxApiBookingOrders } from "./limits";

export { maxApiBookingOrders };
const reviewAfterMs = 10 * 60_000;
const defaultWeightGrams = 500;

type AccountRow = {
  id: string; shop: string; provider: string; status: string; tokenCiphertext: string | null;
  settings: unknown; directBookingEnabled: boolean;
};

export type BookingDeps = {
  // Also used by the CITY_REFRESH job.
  connectorFor?: (account: AccountRow) => CourierConnector;
  admin?: (shop: string) => Promise<ShopifyGraphqlClient>;
};

async function defaultAdmin(shop: string) {
  const { unauthenticated } = await import("../../shopify.server");
  return (await unauthenticated.admin(shop)).admin;
}

/** Queue a BOOK job. The worker re-validates every order and the account before calling the courier. */
export async function bookOrdersViaApi(
  shop: string, actorId: string, accountId: string, orderIds: string[], options: { batchToken?: string } = {},
) {
  const ids = [...new Set(orderIds)];
  if (ids.length < 1 || ids.length > Math.min(maxApiBookingOrders, bookingWorksheetLimit)) {
    throw new LogisticsInputError(`Select between 1 and ${maxApiBookingOrders} orders to book.`);
  }
  const account = await db.courierAccount.findFirst({ where: { shop, id: accountId } });
  if (!account || account.status !== "ACTIVE") throw new LogisticsInputError("Choose an active courier account from this store.");
  if (!hasCapability(account.provider, "book") || !account.directBookingEnabled) {
    throw new LogisticsInputError("Direct booking is not enabled for this account. Use the portal batch.");
  }
  const found = await db.merchantOrder.count({ where: { shop, id: { in: ids } } });
  if (found !== ids.length) throw new LogisticsInputError("Select orders from this store.");
  const batchToken = options.batchToken ?? randomUUID();
  await enqueueCourierJob(shop, "BOOK", { accountId, orderIds: ids, actorId, batchToken });
  return { queued: ids.length, batchToken };
}

function attemptKey(shop: string, accountId: string, orderId: string, batchToken: string) {
  return createHash("sha256").update(JSON.stringify(["book-v1", shop, accountId, orderId, batchToken])).digest("hex");
}

const consigneeQuery = `#graphql
  query BookingConsignee($id: ID!) {
    order(id: $id) {
      name
      phone
      totalWeight
      cancelledAt
      shippingAddress { name phone address1 address2 city province }
      lineItems(first: 20) { nodes { title quantity } }
    }
  }
`;

type ConsigneeOrder = {
  name: string; phone: string | null; totalWeight: number | string | null; cancelledAt: string | null;
  shippingAddress: {
    name: string | null; phone: string | null; address1: string | null; address2: string | null;
    city: string | null; province: string | null;
  } | null;
  lineItems: { nodes: { title: string; quantity: number }[] };
};

/** Read buyer details from Shopify for this call only. Nothing here is stored. */
async function readConsignee(admin: ShopifyGraphqlClient, externalId: string) {
  if (!/^gid:\/\/shopify\/Order\/\d+$/.test(externalId)) {
    throw new LogisticsInputError("This order is not linked to a Shopify order.");
  }
  let result: { order: ConsigneeOrder | null };
  try {
    result = await adminGraphql(admin, consigneeQuery, { id: externalId });
  } catch (error) {
    logShopifyFailure("Booking could not read the consignee from Shopify.", error);
    throw new LogisticsInputError(classifyShopifyError(error) === "permission"
      ? protectedDataMessage
      : "Shopify could not return the shipping details right now. Try again.");
  }
  const order = result.order;
  if (!order || order.cancelledAt) throw new LogisticsInputError("The Shopify order is unavailable or was cancelled.");
  const address = order.shippingAddress;
  const phone = (address?.phone || order.phone || "").trim();
  if (!address?.name?.trim() || !address.address1?.trim() || !address.city?.trim() || !phone) {
    throw new LogisticsInputError("The order is missing a shipping name, address, city or phone number.");
  }
  return {
    consignee: {
      name: address.name.trim(), phone, address1: address.address1.trim(), address2: address.address2?.trim() ?? "",
      city: address.city.trim(), province: address.province?.trim() || undefined,
    },
    weightGrams: Number(order.totalWeight ?? 0),
    description: order.lineItems.nodes.map((line) => `${line.quantity} x ${line.title}`).join("; ").slice(0, 200),
  };
}

async function settle(
  shop: string, id: string, state: "FAILED" | "REVIEW", errorMessage: string, trackingNumber?: string,
  consignee?: ConsigneeText,
) {
  await db.courierBookingAttempt.updateMany({
    where: { shop, id, state: "PENDING" },
    data: { state, errorMessage: storableCourierMessage(errorMessage, 240, consignee), ...(trackingNumber ? { trackingNumber } : {}) },
  });
}

async function recordFailedAttempt(
  shop: string, actorId: string, accountId: string, orderId: string, key: string, message: string,
) {
  await db.courierBookingAttempt.createMany({
    data: [{
      shop, accountId, orderId, idempotencyKey: key, requestChecksum: "", state: "FAILED",
      errorMessage: storableCourierMessage(message), createdBy: actorId,
    }],
    skipDuplicates: true,
  });
}

function requestChecksum(parts: unknown[]) {
  return createHash("sha256").update(JSON.stringify(parts, (_, v) => typeof v === "bigint" ? v.toString() : v)).digest("hex");
}

async function bookOne(
  account: AccountRow, actorId: string, orderId: string, batchToken: string, deps: BookingDeps,
) {
  const { shop } = account;
  const key = attemptKey(shop, account.id, orderId, batchToken);
  if (await db.courierBookingAttempt.findUnique({ where: { shop_idempotencyKey: { shop, idempotencyKey: key } }, select: { id: true } })) {
    return; // A retry of this job never repeats a courier call.
  }
  const settings = accountSettings(account.settings);
  const profile = settings.shipperProfileId
    ? await db.shipperProfile.findFirst({ where: { shop, id: settings.shipperProfileId } }) : null;

  // Step 1: validate and write the PENDING attempt in one transaction, before any courier call.
  let prepared: Awaited<ReturnType<typeof prepareApiBooking>>;
  let attemptId: string;
  try {
    if (!profile || !settings.originCity) {
      throw new LogisticsInputError("Choose a shipper profile and origin city in the courier account settings.");
    }
    const weightSetting = settings.defaultWeightGrams ?? defaultWeightGrams;
    ({ prepared, attemptId } = await logisticsTransaction(async (tx) => {
      const ready = await prepareApiBooking(tx, shop, account.id, orderId);
      const attempt = await tx.courierBookingAttempt.create({
        data: {
          shop, accountId: account.id, orderId, idempotencyKey: key, state: "PENDING", createdBy: actorId,
          requestChecksum: requestChecksum([
            shop, account.id, orderId, ready.codMinor, ready.order.currency, ready.preference?.serviceType ?? settings.serviceType,
            ready.preference?.weightGrams ?? weightSetting, ready.preference?.pieces ?? 1, profile.id,
          ]),
        },
        select: { id: true },
      });
      return { prepared: ready, attemptId: attempt.id };
    }));
  } catch (error) {
    if (error instanceof LogisticsInputError) {
      await recordFailedAttempt(shop, actorId, account.id, orderId, key, error.message);
      return;
    }
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      await recordFailedAttempt(shop, actorId, account.id, orderId, key, "This order already has a booking that is pending, booked or awaiting review.");
      return;
    }
    throw error;
  }
  const { order, codMinor, preference } = prepared;
  const pieces = preference?.pieces ?? 1;

  // Step 2: read the consignee from Shopify. A failure here happens before the courier is called.
  let request: CourierBookingRequest;
  try {
    const admin = await (deps.admin ?? defaultAdmin)(shop);
    const read = await readConsignee(admin, order.externalId);
    // With a cached courier city list the Shopify city must match it. Without a list the city is sent as typed.
    const destination = await resolveDestinationCity(shop, account.id, read.consignee.city);
    if (destination.status === "unmatched") throw new LogisticsInputError(destination.message);
    request = {
      orderReference: order.name, idempotencyKey: key, consignee: read.consignee,
      destinationCity: destination.status === "matched" ? destination.city : { name: read.consignee.city }, codMinor, currency: order.currency, pieces,
      weightGrams: preference?.weightGrams ?? (read.weightGrams > 0 ? read.weightGrams : settings.defaultWeightGrams ?? defaultWeightGrams),
      productDescription: read.description, specialInstructions: "",
      shipper: {
        businessName: profile!.businessName, contactName: profile!.contactName, contactPhone: profile!.contactPhone,
        pickupAddress: profile!.pickupAddress, originCity: settings.originCity!,
      },
      serviceType: preference?.serviceType ?? settings.serviceType ?? "",
    };
  } catch (error) {
    await settle(shop, attemptId, "FAILED", error instanceof LogisticsInputError ? error.message : "Shopify could not return the shipping details.");
    return;
  }

  // Step 3: the courier call. Only a definite rejection is FAILED. Anything unclear goes to REVIEW.
  let trackingNumber: string;
  try {
    const connector = (deps.connectorFor ?? ((a) => connectorFor(a)))(account);
    if (!connector.book) throw new LogisticsInputError("This courier does not support booking through the app.");
    trackingNumber = trackingReference((await connector.book(request)).trackingNumber);
  } catch (error) {
    if (error instanceof CourierRequestError && !error.ambiguous) {
      await settle(shop, attemptId, "FAILED", error.message, undefined, request.consignee);
    } else if (error instanceof CourierRequestError || error instanceof LogisticsInputError) {
      await settle(shop, attemptId, "REVIEW", `${error.message} Check the courier portal before booking this order again.`, undefined, request.consignee);
    } else {
      await settle(shop, attemptId, "REVIEW", "The courier call did not finish. Check the courier portal before booking this order again.");
    }
    return;
  }

  // Step 4: record the shipment and mark the attempt BOOKED atomically.
  try {
    await logisticsTransaction(async (tx) => {
      const claimed = await tx.courierBookingAttempt.updateMany({
        where: { shop, id: attemptId, state: "PENDING" },
        data: { state: "BOOKED", trackingNumber, errorMessage: null },
      });
      if (!claimed.count) throw new LogisticsInputError("The booking attempt changed while the courier call ran.");
      await recordShipment(tx, shop, actorId, { id: account.id, provider: account.provider }, {
        orderId: order.id, currency: order.currency, statusAt: order.orderDate, trackingNumber, codMinor, pieces,
      }, "API");
    });
  } catch {
    await settle(shop, attemptId, "REVIEW", `The courier issued ${trackingNumber} but the app could not record it. Register it from the Shipments page.`, trackingNumber);
    return;
  }
  // Fulfilment and tags run after the booking is saved. A failure of either is recorded and never undoes it.
  const notes: string[] = [];
  const logBase = { shop, orderId: order.id, accountId: account.id, trackingNumber, actorId };
  const fulfilment = await getFulfilmentSetting(shop, account.id);
  if (settings.autoFulfill && fulfilment.fulfilMode === "MANUAL") {
    await writeBookingLog({ ...logBase, kind: "FULFIL", outcome: "OK", message: "Left for manual fulfilment in Shopify, as set for this courier account." });
  } else if (settings.autoFulfill) {
    try {
      const admin = await (deps.admin ?? defaultAdmin)(shop);
      await autoFulfillOrder(admin, order.externalId, trackingNumber, account.provider, { notifyCustomer: fulfilment.notifyCustomer });
      await writeBookingLog({ ...logBase, kind: "FULFIL", outcome: "OK", message: "Shopify order fulfilled with the tracking number." });
    } catch (error) {
      const message = error instanceof LogisticsInputError ? error.message : "Shopify fulfilment could not be completed.";
      notes.push(`Shopify fulfilment was not completed: ${message}`);
      await writeBookingLog({ ...logBase, kind: "FULFIL", outcome: "FAILED", message });
    }
  }
  try {
    if (await tagOrdersEnabled(shop, account.id, account.settings)) {
      const admin = await (deps.admin ?? defaultAdmin)(shop);
      const failure = await tagBookedOrder(admin, order.externalId, account.provider, trackingNumber);
      if (failure) notes.push(failure);
      await writeBookingLog({ ...logBase, kind: "TAG", outcome: failure ? "FAILED" : "OK", message: failure ?? "Added the courier and tracking tags to the Shopify order." });
    }
  } catch {
    notes.push("Order tags could not be added.");
    await writeBookingLog({ ...logBase, kind: "TAG", outcome: "FAILED", message: "Order tags could not be added." });
  }
  if (notes.length) {
    await db.courierBookingAttempt.updateMany({
      where: { shop, id: attemptId, state: "BOOKED" },
      data: { errorMessage: `Booked. ${notes.join(" ")}`.slice(0, 500) },
    });
  }
}

const fulfillmentOrdersQuery = `#graphql
  query FulfillmentOrdersForBooking($id: ID!) {
    order(id: $id) { fulfillmentOrders(first: 20) { nodes { id status } } }
  }
`;

// https://shopify.dev/docs/api/admin-graphql/2026-01/mutations/fulfillmentCreate
const fulfillmentCreate = `#graphql
  mutation BookingFulfillment($fulfillment: FulfillmentInput!) {
    fulfillmentCreate(fulfillment: $fulfillment) {
      fulfillment { id }
      userErrors { message }
    }
  }
`;

const fulfilmentDeniedMessage = "Shopify has not granted this app the fulfilment permission (write_merchant_managed_fulfillment_orders). Ask the store owner to approve it.";

/** Needs the optional write_merchant_managed_fulfillment_orders scope. Failure never undoes the booking. */
export async function autoFulfillOrder(
  admin: ShopifyGraphqlClient, orderGid: string, trackingNumber: string, provider: string, options: { notifyCustomer?: boolean } = {},
) {
  const data = await adminGraphql<{ order: { fulfillmentOrders: { nodes: { id: string; status: string }[] } } | null }>(
    admin, fulfillmentOrdersQuery, { id: orderGid },
  ).catch((error) => {
    logShopifyFailure("Auto-fulfilment could not read fulfilment orders.", error);
    throw new LogisticsInputError(classifyShopifyError(error) === "permission" ? fulfilmentDeniedMessage : "Shopify could not read the order's fulfillment orders.");
  });
  const open = data.order?.fulfillmentOrders.nodes.filter((node) => node.status === "OPEN") ?? [];
  if (!open.length) throw new LogisticsInputError("No open fulfillment order was found.");
  const url = trackingLink(provider, trackingNumber);
  const result = await adminGraphql<{ fulfillmentCreate: { fulfillment: { id: string } | null; userErrors: { message: string }[] } }>(
    admin, fulfillmentCreate, {
      fulfillment: {
        // Shopify's default is false, so the flag is always sent explicitly.
        notifyCustomer: options.notifyCustomer ?? true,
        trackingInfo: { number: trackingNumber, company: courierProvider(provider).name, ...(url ? { url } : {}) },
        lineItemsByFulfillmentOrder: open.map((node) => ({ fulfillmentOrderId: node.id })),
      },
    },
  ).catch((error) => {
    logShopifyFailure("Auto-fulfilment was refused or failed.", error);
    throw new LogisticsInputError(classifyShopifyError(error) === "permission"
      ? fulfilmentDeniedMessage
      : "Shopify could not complete the fulfilment right now. Check the order in Shopify before trying again.");
  });
  if (result.fulfillmentCreate.userErrors.length || !result.fulfillmentCreate.fulfillment) {
    throw new LogisticsInputError("Shopify declined the fulfilment.");
  }
}

export async function processBookJob(shop: string, payload: unknown, deps: BookingDeps = {}) {
  const input = payload as { accountId?: unknown; orderIds?: unknown; actorId?: unknown; batchToken?: unknown };
  if (typeof input?.accountId !== "string" || typeof input.actorId !== "string" || typeof input.batchToken !== "string"
    || !Array.isArray(input.orderIds) || !input.orderIds.every((id) => typeof id === "string")) {
    throw new LogisticsInputError("The booking job is malformed.");
  }
  for (const orderId of input.orderIds as string[]) {
    // Re-verify the account for every order so pausing it stops a running job.
    const live = await db.courierAccount.findFirst({ where: { shop, id: input.accountId } });
    if (!live || live.status !== "ACTIVE" || !live.directBookingEnabled || !hasCapability(live.provider, "book")) {
      await recordFailedAttempt(shop, input.actorId, input.accountId, orderId, attemptKey(shop, input.accountId, orderId, input.batchToken),
        "Direct booking was switched off or the account was paused before this order was booked.");
      continue;
    }
    await bookOne(live, input.actorId, orderId, input.batchToken, deps);
  }
}

/** PENDING attempts older than the timeout may exist at the courier. Hold them for manual review, never retry. */
export async function sweepStaleBookingAttempts(now = new Date(), scope: { shops?: string[] } = {}) {
  // `scope.shops` limits the pass to those shops (tests sharing a database); the worker passes none and covers every shop.
  const swept = await db.courierBookingAttempt.updateMany({
    where: { state: "PENDING", updatedAt: { lt: new Date(now.getTime() - reviewAfterMs) }, ...(scope.shops ? { shop: { in: scope.shops } } : {}) },
    data: {
      state: "REVIEW",
      errorMessage: "The booking did not finish. Check the courier portal before booking this order again.",
    },
  });
  return swept.count;
}

export function listBookingAttempts(shop: string) {
  return db.courierBookingAttempt.findMany({
    where: { shop }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 30,
    select: { id: true, accountId: true, orderId: true, state: true, trackingNumber: true, errorMessage: true, createdAt: true, idempotencyKey: true },
  });
}

/**
 * Ask the courier whether it already holds a booking for this order reference. Only providers flagged
 * `duplicateLookup` are asked (Leopards). Anything unclear leaves the attempt in REVIEW.
 */
async function lookupExistingBooking(
  shop: string, attempt: { accountId: string; orderId: string }, deps: BookingDeps,
): Promise<string | null> {
  const account = await db.courierAccount.findFirst({ where: { shop, id: attempt.accountId } });
  if (!account || !courierProvider(account.provider).duplicateLookup) return null;
  const order = await db.merchantOrder.findFirst({ where: { shop, id: attempt.orderId }, select: { name: true } });
  if (!order) throw new LogisticsInputError("The order no longer exists.");
  const stays = "The attempt stays in review. Check the courier portal, then enter the tracking number if one exists.";
  try {
    const connector = (deps.connectorFor ?? ((a) => connectorFor(a)))(account);
    if (!connector.findBookingByReference) return null;
    const found = await connector.findBookingByReference(order.name);
    return found ? trackingReference(found.trackingNumber) : null;
  } catch (error) {
    const reason = error instanceof CourierRequestError || error instanceof LogisticsInputError
      ? error.message : "The courier lookup did not finish.";
    throw new LogisticsInputError(`${courierProvider(account.provider).name} could not confirm whether this order is already booked. ${reason} ${stays}`);
  }
}

/**
 * Resolve a REVIEW attempt: record the tracking number found in the courier portal, or release the order.
 * Before a release, a courier with a documented lookup by order reference is asked first; a booking found
 * there is adopted instead of being booked again, and an unclear answer keeps the attempt in REVIEW.
 */
export async function resolveReviewAttempt(
  shop: string, actorId: string, attemptId: string, trackingNumberInput: string, deps: BookingDeps = {},
) {
  const attempt = await db.courierBookingAttempt.findFirst({ where: { shop, id: attemptId, state: "REVIEW" } });
  if (!attempt) throw new LogisticsInputError("Choose a booking attempt that is awaiting review.");
  let adopted = false;
  if (!trackingNumberInput) {
    const existing = await lookupExistingBooking(shop, attempt, deps);
    if (existing) {
      trackingNumberInput = existing;
      adopted = true;
    }
  }
  if (!trackingNumberInput) {
    const released = await db.courierBookingAttempt.updateMany({
      where: { shop, id: attemptId, state: "REVIEW" },
      data: { state: "FAILED", errorMessage: "Released after a manual check showed no courier booking." },
    });
    return released.count ? "Order released. It can be booked again." : "This attempt was already resolved.";
  }
  const trackingNumber = trackingReference(trackingNumberInput);
  const account = await db.courierAccount.findFirst({ where: { shop, id: attempt.accountId }, select: { id: true, provider: true } });
  if (!account) throw new LogisticsInputError("The courier account no longer exists.");
  await logisticsTransaction(async (tx) => {
    const claimed = await tx.courierBookingAttempt.updateMany({
      where: { shop, id: attemptId, state: "REVIEW" },
      data: { state: "BOOKED", trackingNumber, errorMessage: null },
    });
    if (!claimed.count) throw new LogisticsInputError("This attempt was already resolved.");
    const existing = await tx.shipment.findUnique({
      where: { shop_accountId_trackingNumber: { shop, accountId: account.id, trackingNumber } }, select: { orderId: true },
    });
    if (existing) {
      if (existing.orderId !== attempt.orderId) throw new LogisticsInputError("This tracking number belongs to a different order.");
      return;
    }
    const { order, codMinor, preference } = await prepareApiBooking(tx, shop, account.id, attempt.orderId);
    await recordShipment(tx, shop, actorId, account, {
      orderId: order.id, currency: order.currency, statusAt: order.orderDate, trackingNumber, codMinor, pieces: preference?.pieces ?? 1,
    }, "MANUAL");
  });
  return adopted
    ? "The courier already had this order. Its booking was recorded instead of booking again."
    : "Shipment recorded from the courier portal tracking number.";
}

const rebookQueuedWindowMs = 10 * 60_000;

/**
 * Rebook after a courier cancel or a failed booking. Queues a new BOOK job with a new batch token, so the new attempt gets
 * a new idempotency key, and links it to the attempt it replaces. Never runs while a PENDING or REVIEW attempt exists.
 */
export async function rebookOrder(
  shop: string, actorId: string, orderId: string, accountId: string, now = new Date(),
) {
  const order = await db.merchantOrder.findFirst({ where: { shop, id: orderId }, select: { id: true, readiness: true } });
  if (!order) throw new LogisticsInputError("Choose an order from this store.");
  if (order.readiness !== "READY") throw new LogisticsInputError("Mark the order ready before booking it again.");
  // Validate the account first: nothing is changed or linked for an account that cannot take the booking.
  const account = await db.courierAccount.findFirst({ where: { shop, id: accountId } });
  if (!account || account.status !== "ACTIVE") throw new LogisticsInputError("Choose an active courier account from this store.");
  if (!hasCapability(account.provider, "book") || !account.directBookingEnabled) {
    throw new LogisticsInputError("Direct booking is not enabled for this account. Use the portal batch.");
  }
  const attempts = await db.courierBookingAttempt.findMany({
    where: { shop, orderId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 10,
    select: { id: true, state: true, trackingNumber: true, accountId: true },
  });
  if (attempts.some((attempt) => attempt.state === "PENDING" || attempt.state === "REVIEW")) {
    throw new LogisticsInputError("This order has a booking that is pending or awaiting review. Resolve it before booking again.");
  }
  const recent = await db.bookingRebookLink.findFirst({
    where: { shop, orderId, createdAt: { gt: new Date(now.getTime() - rebookQueuedWindowMs) } }, select: { newIdempotencyKey: true },
  });
  if (recent && !await db.courierBookingAttempt.findUnique({
    where: { shop_idempotencyKey: { shop, idempotencyKey: recent.newIdempotencyKey } }, select: { id: true },
  })) {
    throw new LogisticsInputError("A rebooking for this order is already queued.");
  }
  const liveShipment = await db.shipment.findFirst({
    // A returned parcel is back with the merchant, so the order can go out again. A failed delivery may still be in transit.
    where: { shop, orderId, status: { notIn: ["VOIDED", "RETURNED"] } }, select: { id: true, status: true },
  });
  const booked = attempts.find((attempt) => attempt.state === "BOOKED");
  let previous = attempts.find((attempt) => attempt.state === "FAILED") ?? null;
  if (liveShipment) {
    throw new LogisticsInputError(liveShipment.status === "DELIVERY_FAILED"
      ? "The last delivery failed but the parcel may still be in transit. Rebook after it is marked returned, or cancel it at the courier."
      : "This order still has an active shipment. Cancel it at the courier first.");
  }
  if (booked) {
    // A BOOKED attempt with only voided shipments (voided by hand) would block the one-live-attempt index.
    const voided = await db.shipment.findFirst({ where: { shop, orderId, trackingNumber: booked.trackingNumber ?? "" }, select: { id: true } });
    if (!voided) throw new LogisticsInputError("This order has a booking that is not cancelled.");
    await db.courierBookingAttempt.updateMany({
      where: { shop, id: booked.id, state: "BOOKED" },
      data: { state: "FAILED", errorMessage: "Cancelled or returned. Superseded by a rebooking." },
    });
    previous = booked;
  }
  if (!previous) throw new LogisticsInputError("Only a cancelled shipment or a failed booking can be booked again.");

  const batchToken = randomUUID();
  const newIdempotencyKey = attemptKey(shop, accountId, orderId, batchToken);
  // Validates the account and the order's shop before anything is queued.
  try {
    await db.bookingRebookLink.create({
      data: {
        shop, orderId, accountId, previousAttemptId: previous.id, previousTracking: previous.trackingNumber, newIdempotencyKey, actorId,
      },
    });
  } catch (error) {
    if ((error as { code?: string } | null)?.code === "P2002") throw new LogisticsInputError("A rebooking for this order is already queued.");
    throw error;
  }
  try {
    await bookOrdersViaApi(shop, actorId, accountId, [orderId], { batchToken });
  } catch (error) {
    await db.bookingRebookLink.deleteMany({ where: { shop, newIdempotencyKey } });
    throw error;
  }
  return { batchToken, previousAttemptId: previous.id };
}

/** Rebook links by new attempt key, so history shows which attempt replaced which. */
export async function rebookLinksFor(shop: string, orderIds: string[]) {
  if (!orderIds.length) return new Map<string, { previousAttemptId: string | null; previousTracking: string | null }>();
  const rows = await db.bookingRebookLink.findMany({ where: { shop, orderId: { in: orderIds } } });
  return new Map(rows.map((row) => [row.newIdempotencyKey, { previousAttemptId: row.previousAttemptId, previousTracking: row.previousTracking }]));
}
