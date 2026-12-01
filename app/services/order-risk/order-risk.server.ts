import type { Prisma } from "@prisma/client";
import db from "../../db.server";
import type { ShopifyGraphqlClient } from "../channel-graphql.server";
import { protectedReference } from "../secrets.server";
import { addressMatchKey, assessAddress } from "./address";
import { findDuplicateOrders, lineKey, type DuplicateCandidate } from "./duplicates";
import { summarizeHistory } from "./history";
import { assessName } from "./name";
import { assessPhone, normalizeMobile, phoneHint } from "./phone";
import {
  defaultRiskSettings, evaluateRisk, validateRiskSettings,
  type OrderRiskSettingsValues, type RiskLevel,
} from "./rules";
import { classifyShopifyError, logShopifyFailure, protectedDataMessage } from "../shopify-errors";
import { readOrderRiskSource } from "./shopify.server";

export class OrderRiskInputError extends Error {}

export const phoneContext = (shop: string) => `order-risk-phone:${shop}`;
export const addressContext = (shop: string) => `order-risk-address:${shop}`;
const historyLimit = 500;
const batchLimit = 50;

export async function getRiskSettings(shop: string): Promise<OrderRiskSettingsValues> {
  const row = await db.orderRiskSettings.findUnique({ where: { shop } });
  if (!row) return { ...defaultRiskSettings };
  return {
    duplicateWindowHours: row.duplicateWindowHours,
    highRiskReturnRatio: row.highRiskReturnRatio,
    minOrdersForRatio: row.minOrdersForRatio,
    autoHoldHigh: row.autoHoldHigh,
  };
}

export async function saveRiskSettings(shop: string, input: Record<string, unknown>) {
  let values: OrderRiskSettingsValues;
  try {
    values = validateRiskSettings({
      duplicateWindowHours: input.duplicateWindowHours,
      highRiskReturnRatio: input.highRiskReturnRatio,
      minOrdersForRatio: input.minOrdersForRatio,
      autoHoldHigh: input.autoHoldHigh === "on" || input.autoHoldHigh === true,
    });
  } catch (error) {
    throw new OrderRiskInputError(error instanceof Error ? error.message : "Invalid settings.");
  }
  await db.orderRiskSettings.upsert({ where: { shop }, create: { shop, ...values }, update: values });
  return values;
}

export async function addRiskBlock(shop: string, rawPhone: string, reason: string, createdBy: string) {
  const normalized = normalizeMobile(rawPhone);
  if (!normalized) throw new OrderRiskInputError("Enter a Pakistani mobile number such as 0300 1234567.");
  const note = reason.trim().slice(0, 200) || "Blocked by staff";
  const phoneRef = protectedReference(normalized, phoneContext(shop));
  await db.orderRiskBlock.upsert({
    where: { shop_phoneRef: { shop, phoneRef } },
    create: { shop, phoneRef, phoneHint: phoneHint(normalized), reason: note, createdBy },
    update: { reason: note, createdBy },
  });
}

export async function removeRiskBlock(shop: string, id: string) {
  await db.orderRiskBlock.deleteMany({ where: { shop, id } });
}

export function listRiskBlocks(shop: string) {
  return db.orderRiskBlock.findMany({
    where: { shop },
    orderBy: { createdAt: "desc" },
    take: 200,
    select: { id: true, phoneHint: true, reason: true, createdAt: true },
  });
}

export interface AssessmentOutcome {
  orderId: string;
  score: number;
  level: RiskLevel;
  reasons: string[];
  duplicateOfOrderIds: string[];
  holdRecommended: boolean;
}

/**
 * Assess one order (MerchantOrder id or Shopify order GID). Reads buyer details from Shopify, keeps
 * only HMAC references, and stores the result. Call it from the order sync after the order is saved.
 */
export async function assessOrderRisk(shop: string, admin: ShopifyGraphqlClient, orderId: string): Promise<AssessmentOutcome> {
  const order = await db.merchantOrder.findFirst({
    where: { shop, OR: [{ id: orderId }, { externalId: orderId }] },
    select: {
      id: true, externalId: true, orderDate: true, cancelledAt: true, sourceUpdatedAt: true,
      lines: { select: { variantId: true, sku: true, title: true } },
    },
  });
  if (!order) throw new OrderRiskInputError("Order not found for this store.");
  let source: Awaited<ReturnType<typeof readOrderRiskSource>>;
  try {
    source = await readOrderRiskSource(admin, order.externalId);
  } catch (error) {
    logShopifyFailure("Order risk could not read the order from Shopify.", error, { shop });
    throw new OrderRiskInputError(classifyShopifyError(error) === "permission"
      ? protectedDataMessage
      : "Shopify could not return this order right now. Try again.");
  }
  if (!source) throw new OrderRiskInputError("Shopify did not return this order.");

  const settings = await getRiskSettings(shop);
  const phone = assessPhone(source.phone);
  const phoneRef = phone.normalized ? protectedReference(phone.normalized, phoneContext(shop)) : null;
  const addressKey = addressMatchKey(source);
  const addressRef = addressKey ? protectedReference(addressKey, addressContext(shop)) : null;
  const address = assessAddress(source);
  const name = assessName(source.name);

  const blocked = phoneRef
    ? Boolean(await db.orderRiskBlock.findUnique({ where: { shop_phoneRef: { shop, phoneRef } }, select: { id: true } }))
    : false;

  const related = phoneRef || addressRef
    ? await db.orderRiskAssessment.findMany({
        where: {
          shop,
          orderId: { not: order.id },
          OR: [...(phoneRef ? [{ phoneRef }] : []), ...(addressRef ? [{ addressRef }] : [])],
        },
        orderBy: { assessedAt: "desc" },
        take: historyLimit,
        select: { orderId: true, phoneRef: true, addressRef: true },
      })
    : [];
  const relatedOrders = related.length
    ? await db.merchantOrder.findMany({
        where: { shop, id: { in: related.map((row) => row.orderId) } },
        select: {
          id: true, orderDate: true, cancelledAt: true,
          lines: { select: { variantId: true, sku: true, title: true } },
          shipments: { select: { status: true } },
        },
      })
    : [];
  const byId = new Map(relatedOrders.map((row) => [row.id, row]));

  const current: DuplicateCandidate = {
    orderId: order.id, phoneRef, addressRef, orderDate: order.orderDate, cancelled: Boolean(order.cancelledAt),
    lineKeys: order.lines.map(lineKey),
  };
  const candidates: DuplicateCandidate[] = related.flatMap((row) => {
    const other = byId.get(row.orderId);
    return other
      ? [{
          orderId: other.id, phoneRef: row.phoneRef, addressRef: row.addressRef, orderDate: other.orderDate,
          cancelled: Boolean(other.cancelledAt), lineKeys: other.lines.map(lineKey),
        }]
      : [];
  });
  const duplicates = findDuplicateOrders(current, candidates, settings.duplicateWindowHours);

  const priorOrders = related
    .filter((row) => phoneRef && row.phoneRef === phoneRef)
    .flatMap((row) => {
      const other = byId.get(row.orderId);
      return other ? [{ cancelled: Boolean(other.cancelledAt), shipmentStatuses: other.shipments.map((s) => s.status) }] : [];
    });
  const history = phoneRef ? summarizeHistory(priorOrders) : null;

  const result = evaluateRisk(
    { phone, nameReasons: name.reasons, address, duplicates, history, blocked, customerOrders: source.customerOrders },
    settings,
  );
  const data = {
    score: result.score,
    level: result.level,
    reasons: result.reasons,
    phoneRef,
    addressRef,
    duplicateOfOrderIds: duplicates.map((match) => match.orderId),
    holdRecommended: result.holdRecommended,
    assessedAt: new Date(),
    sourceRevision: order.sourceUpdatedAt.toISOString(),
  };
  await db.orderRiskAssessment.upsert({
    where: { shop_orderId: { shop, orderId: order.id } },
    create: { shop, orderId: order.id, ...data },
    update: data,
  });

  if (phoneRef) {
    const currentShipments = await db.shipment.findMany({ where: { shop, orderId: order.id }, select: { status: true } });
    const totals = summarizeHistory([
      ...priorOrders,
      { cancelled: Boolean(order.cancelledAt), shipmentStatuses: currentShipments.map((s) => s.status) },
    ]);
    await db.orderRiskProfile.upsert({
      where: { shop_phoneRef: { shop, phoneRef } },
      create: { shop, phoneRef, ...totals, lastSeenAt: order.orderDate },
      update: { ...totals, lastSeenAt: order.orderDate },
    });
  }

  return {
    orderId: order.id,
    score: result.score,
    level: result.level,
    reasons: result.reasons,
    duplicateOfOrderIds: data.duplicateOfOrderIds,
    holdRecommended: result.holdRecommended,
  };
}

/** Assess the newest orders that are unassessed or changed since their last assessment. */
export async function assessRecentOrders(shop: string, admin: ShopifyGraphqlClient, limit = 25) {
  const take = Math.max(1, Math.min(Math.trunc(limit) || 1, batchLimit));
  const recent = await db.merchantOrder.findMany({
    where: { shop },
    orderBy: [{ orderDate: "desc" }, { id: "desc" }],
    take: take * 4,
    select: { id: true, sourceUpdatedAt: true },
  });
  const existing = await db.orderRiskAssessment.findMany({
    where: { shop, orderId: { in: recent.map((order) => order.id) } },
    select: { orderId: true, sourceRevision: true },
  });
  const seen = new Map(existing.map((row) => [row.orderId, row.sourceRevision]));
  const pending = recent.filter((order) => seen.get(order.id) !== order.sourceUpdatedAt.toISOString()).slice(0, take).reverse();
  let assessed = 0;
  let failed = 0;
  let denied = 0;
  for (const order of pending) {
    try {
      await assessOrderRisk(shop, admin, order.id);
      assessed += 1;
    } catch (error) {
      failed += 1;
      if (error instanceof OrderRiskInputError && error.message === protectedDataMessage) denied += 1;
    }
  }
  return { assessed, failed, denied, skipped: Math.min(recent.length, take) - pending.length };
}

export async function listAssessments(shop: string, level?: string | null, take = 50) {
  const rows = await db.orderRiskAssessment.findMany({
    where: { shop, ...(level === "LOW" || level === "MEDIUM" || level === "HIGH" ? { level } : {}) },
    orderBy: { assessedAt: "desc" },
    take: Math.max(1, Math.min(take, 200)),
  });
  const orders = await db.merchantOrder.findMany({
    where: { shop, id: { in: rows.map((row) => row.orderId) } },
    select: { id: true, name: true, city: true },
  });
  const names = new Map(orders.map((order) => [order.id, order]));
  return rows.map((row) => ({
    orderId: row.orderId,
    orderName: names.get(row.orderId)?.name ?? "Order",
    city: names.get(row.orderId)?.city ?? null,
    score: row.score,
    level: row.level as RiskLevel,
    reasons: row.reasons,
    duplicateOfOrderIds: row.duplicateOfOrderIds,
    holdRecommended: row.holdRecommended,
    assessedAt: row.assessedAt.toISOString(),
  }));
}

export type ListedAssessment = Awaited<ReturnType<typeof listAssessments>>[number];

export async function getOrderRisk(shop: string, orderId: string) {
  const rows = await listAssessmentsForOrders(shop, [orderId]);
  return rows[0] ?? null;
}

export async function listAssessmentsForOrders(shop: string, orderIds: string[]) {
  const rows = await db.orderRiskAssessment.findMany({ where: { shop, orderId: { in: orderIds } } });
  return rows.map((row) => ({
    orderId: row.orderId,
    score: row.score,
    level: row.level as RiskLevel,
    reasons: row.reasons,
    duplicateOfOrderIds: row.duplicateOfOrderIds,
    holdRecommended: row.holdRecommended,
    assessedAt: row.assessedAt.toISOString(),
  }));
}

/**
 * Privacy redaction. Pass MerchantOrder ids being redacted and, for customer redaction, the raw
 * customer phone (used only to compute the HMAC). Call inside the redaction transaction.
 */
export async function redactOrderRisk(
  tx: Prisma.TransactionClient,
  shop: string,
  target: { orderIds?: string[]; phone?: string | null },
) {
  const phoneRefs = new Set<string>();
  const normalized = target.phone ? normalizeMobile(target.phone) : null;
  if (normalized) phoneRefs.add(protectedReference(normalized, phoneContext(shop)));
  const orderIds = target.orderIds ?? [];
  if (orderIds.length) {
    const rows = await tx.orderRiskAssessment.findMany({ where: { shop, orderId: { in: orderIds } }, select: { phoneRef: true } });
    for (const row of rows) if (row.phoneRef) phoneRefs.add(row.phoneRef);
    await tx.orderRiskAssessment.deleteMany({ where: { shop, orderId: { in: orderIds } } });
  }
  const refs = [...phoneRefs];
  if (!refs.length) return;
  if (normalized) {
    await tx.orderRiskAssessment.deleteMany({ where: { shop, phoneRef: { in: refs } } });
    await tx.orderRiskBlock.deleteMany({ where: { shop, phoneRef: { in: refs } } });
    await tx.orderRiskProfile.deleteMany({ where: { shop, phoneRef: { in: refs } } });
    return;
  }
  for (const phoneRef of refs) {
    const remaining = await tx.orderRiskAssessment.count({ where: { shop, phoneRef } });
    if (!remaining) await tx.orderRiskProfile.deleteMany({ where: { shop, phoneRef } });
  }
}

/** Shop erasure (shop/redact or uninstall cleanup). */
export async function eraseOrderRiskStore(tx: Prisma.TransactionClient, shop: string) {
  await tx.orderRiskAssessment.deleteMany({ where: { shop } });
  await tx.orderRiskProfile.deleteMany({ where: { shop } });
  await tx.orderRiskBlock.deleteMany({ where: { shop } });
  await tx.orderRiskSettings.deleteMany({ where: { shop } });
}
