import { clearStaleCodOverride } from "./couriers/booking-preferences.server";
import type { Prisma } from "@prisma/client";
import db from "../db.server";
import { classifyPaymentMethod } from "./channel-payment";
import { collectionFor, unconfirmedMessage } from "./cod-amount";
import type { PaymentAliases } from "./channel-payment";
import type { ShopifyGraphqlClient } from "./channel-graphql.server";
import { canReviewOrder, codConfirmationChannels, codConfirmationOutcomes, needsFreshCodConfirmation } from "./orders-readiness";
import { readShopifyOrder, readShopifyOrders } from "./orders-shopify.server";
import type { ShopifyOrderSnapshot } from "./orders-shopify.server";
import { postPosCash } from "./pos.server";
import { protectedReference } from "./secrets.server";
import { shopifyOrderPrefix } from "./shopify-event";

const day = 24 * 60 * 60 * 1000;
const overlap = 5 * 60 * 1000;

export async function ensureCommerceSettings(shop: string) {
  await db.commerceSettings.createMany({ data: [{ shop }], skipDuplicates: true });
}

export async function lockCommerceSettings(tx: Prisma.TransactionClient, shop: string) {
  // Serialize writes from webhook sync, backfill, and alias edits for this shop.
  const rows = await tx.$queryRaw<Array<{ shop: string }>>`
    SELECT "shop" FROM "CommerceSettings" WHERE "shop" = ${shop} FOR UPDATE
  `;
  if (!rows.length) throw new Error("Commerce settings were removed during sync.");
  return tx.commerceSettings.findUniqueOrThrow({ where: { shop } });
}

async function writeOrder(
  tx: Prisma.TransactionClient,
  shop: string,
  snapshot: ShopifyOrderSnapshot,
  aliases: PaymentAliases,
) {
  const { lines, ...data } = snapshot;
  const orderKey = { shop, externalId: data.externalId };
  const redacted = await tx.redactedOrder.findUnique({
    where: { shop_externalId: { shop, externalId: protectedReference(data.externalId, `redacted-order:${shop}`) } },
    select: { externalId: true },
  });
  if (redacted) return null;
  const saved = await tx.merchantOrder.findUnique({ where: { shop_externalId: orderKey } });
  if (saved && saved.sourceUpdatedAt > data.sourceUpdatedAt) return saved.id;

  // A merchant decision on an unclassifiable gateway survives every re-sync.
  const paymentMethod = saved?.paymentMethodOverride ?? classifyPaymentMethod(data.gatewayNames, aliases);
  const previousLines = saved ? await tx.merchantOrderLine.findMany({ where: { orderId: saved.id } }) : [];
  const priorById = new Map(previousLines.map((line) => [line.externalId, line]));
  const changedLines = lines.filter((line) => {
    const before = priorById.get(line.externalId);
    return !before || before.variantId !== line.variantId || before.title !== line.title
      || before.sku !== line.sku || before.quantity !== line.quantity
      || before.currentQuantity !== line.currentQuantity || before.unitPriceMinor !== line.unitPriceMinor;
  });
  const currentLineIds = new Set(lines.map((line) => line.externalId));
  const removedLineIds = previousLines.filter((line) => !currentLineIds.has(line.externalId)).map((line) => line.id);

  const confirmationChanged = Boolean(saved && (
    saved.totalMinor !== data.totalMinor || saved.outstandingMinor !== (data.outstandingMinor ?? null) || saved.currency !== data.currency || saved.city !== data.city
    || saved.paymentMethod !== paymentMethod || Boolean(saved.cancelledAt) !== Boolean(data.cancelledAt)
    || (saved.paymentMethod === "COD" && saved.paymentStatus !== data.paymentStatus)
    || changedLines.length || removedLineIds.length
  ));
  let readiness = saved?.readiness ?? "PENDING";
  if (data.cancelledAt) readiness = "HOLD";
  else if (saved?.readiness === "READY" && (
    (paymentMethod === "COD" && confirmationChanged)
    || saved.totalMinor !== data.totalMinor
    || saved.outstandingMinor !== (data.outstandingMinor ?? null)
    || saved.currency !== data.currency
    || saved.city !== data.city
    || saved.paymentMethod !== paymentMethod
    || (paymentMethod === "PREPAID" && saved.paymentStatus !== data.paymentStatus)
  )) readiness = "REVIEW";
  if (readiness === "READY" && (
    removedLineIds.length || changedLines.some((line) => {
      const before = priorById.get(line.externalId);
      return !before || before.currentQuantity !== line.currentQuantity || before.variantId !== line.variantId;
    })
  )) readiness = "REVIEW";

  if (saved && saved.sourceUpdatedAt.getTime() === data.sourceUpdatedAt.getTime()
    && saved.name === data.name && saved.source === data.source && saved.currency === data.currency
    && saved.totalMinor === data.totalMinor && saved.outstandingMinor === (data.outstandingMinor ?? null) && saved.paymentMethod === paymentMethod && saved.paymentStatus === data.paymentStatus
    && saved.readiness === readiness && saved.city === data.city && saved.fulfillmentStatus === data.fulfillmentStatus
    && saved.orderDate.getTime() === data.orderDate.getTime()
    && saved.channel === data.channel && saved.appName === data.appName && saved.locationId === data.locationId
    && saved.locationName === data.locationName && saved.refundedMinor === data.refundedMinor
    && saved.cancelledAt?.getTime() === data.cancelledAt?.getTime()
    && saved.gatewayNames.length === data.gatewayNames.length
    && saved.gatewayNames.every((gateway, index) => gateway === data.gatewayNames[index])
    && changedLines.length === 0 && removedLineIds.length === 0) {
    return saved.id;
  }

  const order = await tx.merchantOrder.upsert({
    where: { shop_externalId: orderKey },
    create: { shop, ...data, paymentMethod, readiness },
    update: { ...data, paymentMethod, readiness, ...(confirmationChanged ? { confirmationRevision: { increment: 1 } } : {}) },
    select: { id: true },
  });
  if (confirmationChanged) await clearStaleCodOverride(tx, shop, order.id);
  // Cash sales at a POS location post to the cash book only when the owner turned that location on.
  await postPosCash(tx, { id: order.id, shop, ...data });
  if (removedLineIds.length) {
    await tx.merchantOrderLine.deleteMany({ where: { orderId: order.id, id: { in: removedLineIds } } });
  }
  const newLines = changedLines.filter((line) => !priorById.has(line.externalId));
  if (newLines.length) {
    await tx.merchantOrderLine.createMany({ data: newLines.map((line) => ({ ...line, orderId: order.id })) });
  }
  for (const line of changedLines) {
    const before = priorById.get(line.externalId);
    if (before) {
      await tx.merchantOrderLine.update({ where: { id: before.id }, data: line });
    }
  }
  return order.id;
}

/** Refresh one order from an authenticated Shopify Admin client for the supplied shop. */
export async function syncShopifyOrder(admin: ShopifyGraphqlClient, shop: string, gid: string) {
  const snapshot = await readShopifyOrder(admin, gid);
  if (!snapshot) return null;
  await ensureCommerceSettings(shop);
  return db.$transaction(async (tx) => {
    const settings = await lockCommerceSettings(tx, shop);
    return writeOrder(tx, shop, snapshot, settings);
  });
}

/** Import one resumable page. Call again while hasMore is true. */
export async function syncShopifyOrders(admin: ShopifyGraphqlClient, shop: string) {
  await ensureCommerceSettings(shop);
  const window = await db.$transaction(async (tx) => {
    const settings = await lockCommerceSettings(tx, shop);
    if (settings.syncWindowStart && settings.syncWindowEnd) {
      return { start: settings.syncWindowStart, end: settings.syncWindowEnd, after: settings.syncCursor };
    }
    const end = new Date();
    const earliest = end.getTime() - 59 * day;
    const start = new Date(Math.max(earliest, (settings.lastSyncedAt?.getTime() ?? earliest) - overlap));
    await tx.commerceSettings.update({
      where: { shop },
      data: { syncCursor: null, syncWindowStart: start, syncWindowEnd: end },
    });
    return { start, end, after: null };
  });

  const page = await readShopifyOrders(admin, window.start, window.end, window.after);
  return db.$transaction(async (tx) => {
    const settings = await lockCommerceSettings(tx, shop);
    if (settings.syncCursor !== window.after
      || settings.syncWindowStart?.getTime() !== window.start.getTime()
      || settings.syncWindowEnd?.getTime() !== window.end.getTime()) {
      return { imported: 0, hasMore: settings.syncWindowEnd !== null };
    }
    let imported = 0;
    for (const order of page.orders) {
      if (await writeOrder(tx, shop, order, settings)) imported++;
    }
    await tx.commerceSettings.update({
      where: { shop },
      data: page.nextCursor
        ? { syncCursor: page.nextCursor }
        : { syncCursor: null, syncWindowStart: null, syncWindowEnd: null, lastSyncedAt: window.end },
    });
    return { imported, hasMore: page.nextCursor !== null };
  }, { timeout: 20_000 });
}

export async function saveOrderPaymentAliases(shop: string, aliases: PaymentAliases) {
  await ensureCommerceSettings(shop);
  return db.$transaction(async (tx) => {
    await lockCommerceSettings(tx, shop);
    await tx.commerceSettings.update({ where: { shop }, data: aliases });
    let after: string | undefined;
    for (;;) {
      const orders = await tx.merchantOrder.findMany({
        where: { shop, externalId: { startsWith: shopifyOrderPrefix }, ...(after ? { id: { gt: after } } : {}) },
        orderBy: { id: "asc" },
        take: 500,
        select: { id: true, gatewayNames: true, paymentMethod: true, paymentMethodOverride: true },
      });
      const byMethod = new Map<string, string[]>();
      for (const order of orders) {
        if (order.paymentMethodOverride) continue;
        const method = classifyPaymentMethod(order.gatewayNames, aliases);
        if (method !== order.paymentMethod) {
          const ids = byMethod.get(method) ?? [];
          ids.push(order.id);
          byMethod.set(method, ids);
        }
      }
      for (const [paymentMethod, ids] of byMethod) {
        const where = { shop, id: { in: ids } };
        await tx.merchantOrder.updateMany({ where: { ...where, readiness: "READY" }, data: { readiness: "REVIEW" } });
        await tx.merchantOrder.updateMany({ where, data: { paymentMethod, confirmationRevision: { increment: 1 } } });
      }
      if (orders.length < 500) break;
      after = orders.at(-1)?.id;
    }
  }, { timeout: 20_000 });
}

export async function reviewOrder(
  shop: string,
  id: string,
  expected: string,
  version: string,
  next: string,
  actorId: string,
) {
  await ensureCommerceSettings(shop);
  return db.$transaction(async (tx) => {
    await lockCommerceSettings(tx, shop);
    const order = await tx.merchantOrder.findUnique({ where: { shop_id: { shop, id } } });
    if (!order) return "Order is unavailable.";
    if (order.readiness !== expected || order.updatedAt.toISOString() !== version) {
      return "The order changed. Reload it before updating its review status.";
    }
    if (!canReviewOrder(order.readiness, next, Boolean(order.cancelledAt))) {
      return "This order cannot move to that review status.";
    }
    if (next === "READY" && collectionFor(order).kind === "UNCONFIRMED") return unconfirmedMessage(order.name);
    if (next === "READY" && order.paymentMethod === "COD") {
      const confirmation = await tx.codConfirmation.findFirst({ where: { shop, orderId: id }, orderBy: { id: "desc" } });
      if (needsFreshCodConfirmation(confirmation, order.confirmationRevision)) {
        return "Record a current buyer confirmation before marking this order ready.";
      }
    }
    await tx.merchantOrder.update({ where: { shop_id: { shop, id } }, data: { readiness: next } });
    await tx.orderReviewEvent.create({ data: { shop, orderId: id, actorId, previous: expected, next } });
    return null;
  });
}

export async function recordCodConfirmation(shop: string, actorId: string, input: {
  orderId: string;
  revision: number;
  previousId: number;
  channel: string;
  outcome: string;
}) {
  const { orderId, revision, previousId, channel, outcome } = input;
  if (!Object.hasOwn(codConfirmationOutcomes, outcome) || !Object.hasOwn(codConfirmationChannels, channel)
    || !Number.isSafeInteger(revision) || revision < 0 || !Number.isSafeInteger(previousId) || previousId < 0) {
    return "Choose a valid confirmation result and contact channel.";
  }
  await ensureCommerceSettings(shop);
  return db.$transaction(async (tx) => {
    await lockCommerceSettings(tx, shop);
    const order = await tx.merchantOrder.findUnique({ where: { shop_id: { shop, id: orderId } } });
    if (!order || order.cancelledAt || order.paymentMethod !== "COD") return "Choose an active COD order.";
    const latest = await tx.codConfirmation.findFirst({ where: { shop, orderId }, orderBy: { id: "desc" } });
    if (order.confirmationRevision !== revision || (latest?.id ?? 0) !== previousId) {
      return "The order or its confirmation changed. Reload before recording the outcome.";
    }
    await tx.codConfirmation.create({ data: { shop, orderId, revision, channel, outcome, actorId } });
    const next = outcome === "DECLINED" ? "HOLD"
      : outcome === "UNREACHABLE" && order.readiness !== "HOLD" ? "REVIEW"
      : order.readiness;
    if (next !== order.readiness) {
      await tx.merchantOrder.update({ where: { shop_id: { shop, id: orderId } }, data: { readiness: next } });
      await tx.orderReviewEvent.create({ data: { shop, orderId, actorId, previous: order.readiness, next } });
    }
    return null;
  });
}

/** Settles an order whose gateway could not be classified. Never changes the Shopify record; re-sync keeps it. */
export async function setPaymentMethodOverride(shop: string, actorId: string, id: string, method: string) {
  if (method !== "COD" && method !== "PREPAID") return "Choose COD or prepaid.";
  await ensureCommerceSettings(shop);
  return db.$transaction(async (tx) => {
    await lockCommerceSettings(tx, shop);
    const order = await tx.merchantOrder.findUnique({ where: { shop_id: { shop, id } } });
    if (!order || order.cancelledAt) return "Choose an active order.";
    if (order.paymentMethodOverride === method) return null;
    // A changed method needs a fresh review and, for COD, a fresh buyer confirmation.
    const next = order.readiness === "READY" ? "REVIEW" : order.readiness;
    await tx.merchantOrder.update({
      where: { shop_id: { shop, id } },
      data: { paymentMethodOverride: method, paymentMethod: method, readiness: next, confirmationRevision: { increment: 1 } },
    });
    await tx.orderReviewEvent.create({ data: { shop, orderId: id, actorId, previous: order.readiness, next: `${next}:PAYMENT_${method}` } });
    return null;
  });
}
