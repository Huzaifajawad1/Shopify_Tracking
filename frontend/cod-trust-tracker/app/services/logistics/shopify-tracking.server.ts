import db from "../../db.server";
import { adminGraphql, type ShopifyGraphqlClient } from "../channel-graphql.server";
import { classifyShopifyError, logShopifyFailure } from "../shopify-errors";
import { courierProvider } from "../couriers/courier.interface";
import { LogisticsInputError } from "./inputs";
import { logisticsTransaction } from "./shipments.server";

export { fulfillmentScope as trackingWriteScope } from "../couriers/scopes";

const pendingSource = "SHOPIFY_TRACKING_PENDING";
const verifiedSource = "SHOPIFY_TRACKING_VERIFIED";
const declinedSource = "SHOPIFY_TRACKING_DECLINED";
const unresolvedSources = [pendingSource, verifiedSource];

const orderFulfillments = `#graphql
  query ShipmentFulfillments($orderId: ID!) {
    order(id: $orderId) {
      id
      cancelledAt
      fulfillments(first: 100) {
        id
        name
        status
        requiresShipping
        totalQuantity
        trackingInfo { number }
      }
    }
  }
`;

// https://shopify.dev/docs/api/admin-graphql/2026-01/mutations/fulfillmentTrackingInfoUpdate
const trackingUpdate = `#graphql
  mutation UpdateExistingFulfillmentTracking(
    $fulfillmentId: ID!, $trackingInfo: FulfillmentTrackingInput!
  ) {
    fulfillmentTrackingInfoUpdate(
      fulfillmentId: $fulfillmentId, trackingInfoInput: $trackingInfo, notifyCustomer: false
    ) {
      fulfillment {
        id
        trackingInfo { number }
      }
      userErrors { message }
    }
  }
`;

type TrackingClient = ShopifyGraphqlClient & {
  graphql(query: string, options: { variables: Record<string, unknown>; tries?: number }): Promise<Response>;
};

export type ExistingFulfillment = {
  id: string;
  name: string;
  status: string;
  requiresShipping: boolean;
  totalQuantity: number;
  trackingInfo: { number: string | null }[];
};

export function trackingDisposition(fulfillment: ExistingFulfillment, trackingNumber: string) {
  if (fulfillment.status !== "SUCCESS" || !fulfillment.requiresShipping) return "ineligible";
  if (!Array.isArray(fulfillment.trackingInfo)) return "ineligible";
  if (fulfillment.trackingInfo.some((entry) => entry?.number?.trim().toUpperCase() === trackingNumber)) return "present";
  if (fulfillment.trackingInfo.length) return "occupied";
  return "available";
}

export async function readOrderFulfillments(admin: ShopifyGraphqlClient, orderId: string) {
  if (!/^gid:\/\/shopify\/Order\/\d+$/.test(orderId)) {
    throw new LogisticsInputError("This shipment is not linked to a Shopify order.");
  }
  let result: { order: { id: string; cancelledAt: string | null; fulfillments: ExistingFulfillment[] } | null };
  try {
    result = await adminGraphql(admin, orderFulfillments, { orderId });
  } catch (error) {
    if (error instanceof Response) throw error;
    logShopifyFailure("Reading order fulfillments from Shopify failed.", error);
    throw new LogisticsInputError(classifyShopifyError(error) === "permission"
      ? "Shopify has not granted this app access to read this order's fulfillments. Ask the store owner to approve the fulfilment permission."
      : "Shopify could not read the order's fulfillments right now. Try again.");
  }
  if (!result.order || result.order.id !== orderId || !Array.isArray(result.order.fulfillments)) {
    throw new LogisticsInputError("The Shopify order and its fulfillments are unavailable to this staff account.");
  }
  if (result.order.cancelledAt) throw new LogisticsInputError("The Shopify order was cancelled.");
  if (result.order.fulfillments.length >= 100) {
    throw new LogisticsInputError("This order has too many fulfillment records for the app. Set tracking in Shopify.");
  }
  return result.order.fulfillments;
}

async function trackingTarget(shop: string, shipmentId: string) {
  const shipment = await db.shipment.findFirst({
    where: { shop, id: shipmentId },
    select: {
      id: true, accountId: true, provider: true, status: true, trackingNumber: true,
      order: { select: { id: true, externalId: true, name: true, cancelledAt: true } },
      account: { select: { label: true } },
    },
  });
  if (!shipment) throw new LogisticsInputError("Choose a shipment from this store.");
  if (shipment.order.cancelledAt || ["VOIDED", "RETURNED", "RETURN_IN_TRANSIT"].includes(shipment.status)) {
    throw new LogisticsInputError("Choose an active outbound shipment on an order that is not cancelled.");
  }
  if (!/^gid:\/\/shopify\/Order\/\d+$/.test(shipment.order.externalId)) {
    throw new LogisticsInputError("This shipment is not linked to a Shopify order.");
  }
  return shipment;
}

export async function loadFulfillmentTrackingOptions(admin: ShopifyGraphqlClient, shop: string, shipmentId: string) {
  const shipment = await trackingTarget(shop, shipmentId);
  const [fulfillments, claims] = await Promise.all([
    readOrderFulfillments(admin, shipment.order.externalId),
    db.shipmentEvent.findMany({
      where: { shop, source: { in: unresolvedSources }, shipment: { orderId: shipment.order.id } },
      select: { shipmentId: true, sourceReference: true, source: true },
    }),
  ]);
  const alreadyOn = fulfillments.find((entry) => trackingDisposition(entry, shipment.trackingNumber) === "present")?.id;
  const ownClaim = claims.find((entry) => entry.shipmentId === shipmentId);
  const options = fulfillments
    .map((entry) => ({ ...entry, disposition: trackingDisposition(entry, shipment.trackingNumber) }))
    .filter((entry) => entry.disposition === "present" || (
      entry.disposition === "available"
      && (!alreadyOn || entry.id === alreadyOn)
      && (!ownClaim || entry.id === ownClaim.sourceReference)
      && !claims.some((claim) => claim.shipmentId !== shipmentId && claim.sourceReference === entry.id)
    ))
    .map((entry) => ({
      id: entry.id, name: entry.name, totalQuantity: entry.totalQuantity,
      linked: entry.disposition === "present",
      pending: entry.id === ownClaim?.sourceReference && ownClaim?.source === pendingSource,
      removed: entry.id === ownClaim?.sourceReference && ownClaim?.source === verifiedSource && entry.disposition === "available",
    }));
  return {
    shipment: { id: shipment.id, number: shipment.trackingNumber, orderName: shipment.order.name, accountLabel: shipment.account.label },
    options,
  };
}

function selectFulfillment(fulfillments: ExistingFulfillment[], fulfillmentId: string, trackingNumber: string) {
  const selected = fulfillments.find((entry) => entry.id === fulfillmentId);
  if (!selected) throw new LogisticsInputError("Choose an existing fulfillment on this Shopify order.");
  const disposition = trackingDisposition(selected, trackingNumber);
  if (disposition === "ineligible") {
    throw new LogisticsInputError("Choose a completed Shopify fulfillment for physical shipment.");
  }
  if (disposition === "occupied") {
    throw new LogisticsInputError("The selected fulfillment already has tracking details. Review it in Shopify.");
  }
  if (fulfillments.some((entry) => entry.id !== selected.id && trackingDisposition(entry, trackingNumber) === "present")) {
    throw new LogisticsInputError("This tracking number already appears on another fulfillment for the order.");
  }
  return disposition;
}

async function updateTracking(admin: TrackingClient, fulfillmentId: string, trackingNumber: string, carrier: string) {
  const response = await admin.graphql(trackingUpdate, {
    variables: { fulfillmentId, trackingInfo: { number: trackingNumber, company: carrier } },
    tries: 1,
  });
  if (!response.ok) return "unknown";
  const payload: {
    errors?: unknown[];
    data?: {
      fulfillmentTrackingInfoUpdate?: {
        fulfillment?: { id: string; trackingInfo: { number: string | null }[] } | null;
        userErrors?: { message: string }[];
      };
    };
  } = await response.json();
  const result = payload.data?.fulfillmentTrackingInfoUpdate;
  if (payload.errors?.length || !result || !Array.isArray(result.userErrors)) return "unknown";
  if (result.userErrors.length && !result.fulfillment) return "declined";
  if (!result.userErrors.length && result.fulfillment?.id === fulfillmentId
    && result.fulfillment.trackingInfo?.some((entry) => entry?.number?.trim().toUpperCase() === trackingNumber)) {
    return "verified";
  }
  return "unknown";
}

export async function attachTrackingToFulfillment(
  admin: TrackingClient, shop: string, actorId: string, shipmentId: string, fulfillmentId: string,
) {
  if (!/^gid:\/\/shopify\/Fulfillment\/\d+$/.test(fulfillmentId)) {
    throw new LogisticsInputError("Choose an existing Shopify fulfillment.");
  }
  const shipment = await trackingTarget(shop, shipmentId);
  const orderId = shipment.order.externalId;
  const getDisposition = async () => selectFulfillment(
    await readOrderFulfillments(admin, orderId), fulfillmentId, shipment.trackingNumber,
  );
  if (await getDisposition() === "present") {
    await db.shipmentEvent.updateMany({
      where: { shop, shipmentId, sourceReference: fulfillmentId, source: pendingSource },
      data: { source: verifiedSource, note: "Confirmed this parcel's tracking in Shopify." },
    });
    return "This tracking number is already on the fulfillment.";
  }

  // Reserve one writer for this fulfillment and parcel. Commit before Shopify is called.
  // A lost response keeps the reservation, so following requests can verify without repeating the write.
  const attempt = await logisticsTransaction(async (tx) => {
    const current = await tx.shipment.findFirst({
      where: {
        shop, id: shipmentId, orderId: shipment.order.id, trackingNumber: shipment.trackingNumber,
        status: { notIn: ["VOIDED", "RETURNED", "RETURN_IN_TRANSIT"] }, order: { cancelledAt: null },
      },
      select: { id: true, status: true, accountId: true },
    });
    if (!current) throw new LogisticsInputError("The shipment changed. Reload it and review the order.");
    const existing = await tx.shipmentEvent.findFirst({
      where: {
        shop, source: { in: unresolvedSources }, shipment: { orderId: shipment.order.id },
        OR: [{ shipmentId }, { sourceReference: fulfillmentId }],
      },
      select: { source: true, shipmentId: true, sourceReference: true },
    });
    if (existing?.shipmentId === shipmentId && existing.sourceReference === fulfillmentId && existing.source === pendingSource) {
      throw new LogisticsInputError("An update is pending or its result is unclear. Check the fulfillment in Shopify and finish the update there if needed.");
    }
    if (existing) {
      throw new LogisticsInputError("This shipment or fulfillment is already linked to a tracking update. Review it in Shopify.");
    }
    const event = await tx.shipmentEvent.create({
      data: {
        shop, shipmentId, accountId: current.accountId, eventKey: crypto.randomUUID(),
        source: pendingSource, sourceReference: fulfillmentId, status: current.status,
        occurredAt: new Date(), actorId, applied: false, note: "Requested a tracking update in Shopify.",
      },
      select: { id: true },
    });
    return event.id;
  });

  function finish(source: string, note: string) {
    return db.shipmentEvent.updateMany({
      where: { shop, shipmentId, id: attempt, source: pendingSource },
      data: { source, note },
    });
  }

  let disposition: "available" | "present";
  try {
    disposition = await getDisposition();
  } catch (error) {
    await finish(declinedSource, "Shopify could not verify that the fulfillment was ready for the update.");
    throw error;
  }
  if (disposition === "present") {
    await finish(verifiedSource, "Confirmed this parcel's tracking in Shopify.");
    return "This tracking number is already on the fulfillment.";
  }

  let outcome: Awaited<ReturnType<typeof updateTracking>> = "unknown";
  try {
    outcome = await updateTracking(
      admin, fulfillmentId, shipment.trackingNumber, courierProvider(shipment.provider).name,
    );
  } catch (error) {
    // A refusal (ACCESS_DENIED / 401 / 403) means Shopify did not apply the update. Anything else may have committed.
    logShopifyFailure("Shopify tracking update call failed.", error);
    if (classifyShopifyError(error) === "permission") outcome = "declined";
  }
  if (outcome === "declined") {
    await finish(declinedSource, "Shopify declined the tracking update.");
    throw new LogisticsInputError("Shopify declined the update. Check the staff fulfillment permission and confirm the fulfillment is managed by the merchant.");
  }
  if (outcome !== "verified") {
    try {
      outcome = await getDisposition() === "present" ? "verified" : "unknown";
    } catch {
      // The reservation remains until a later authenticated read verifies the result.
    }
  }
  if (outcome !== "verified") {
    throw new LogisticsInputError("Shopify did not confirm the update. Review the fulfillment in Shopify and finish the update there if needed.");
  }
  await finish(verifiedSource, "Confirmed this parcel's tracking in Shopify.");
  return "Tracking added to the Shopify fulfillment.";
}
