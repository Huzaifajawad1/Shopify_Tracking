import db from "../db.server";
import type { ShopifyGraphqlClient } from "./channel-graphql.server";
import { correctShopifyInventory, inventoryCorrectionError } from "./inventory.server";
import type { InventoryCorrection } from "./inventory.server";

export function canRetryStockCorrection(createdAt: Date) {
  return Date.now() - createdAt.getTime() <= 60 * 60 * 1000;
}

export async function saveStockCorrection(
  admin: ShopifyGraphqlClient,
  shop: string,
  actorId: string,
  correction: InventoryCorrection,
) {
  const { operationId, itemId, locationId, expected, quantity } = correction;
  const where = { shop_operationId: { shop, operationId } };
  await db.stockCorrection.createMany({ data: [{ shop, actorId, ...correction }], skipDuplicates: true });
  const record = await db.stockCorrection.findUniqueOrThrow({ where });
  if (record.actorId !== actorId || record.itemId !== itemId || record.locationId !== locationId
    || record.expected !== expected || record.quantity !== quantity) {
    return { error: "This stock correction was already submitted with different details. Refresh inventory to start another." };
  }
  if (record.status === "APPLIED") return { message: "Shopify confirmed this on-hand stock correction." };
  if (record.status === "REJECTED") return { error: inventoryCorrectionError(record.failureCode) };
  if (!canRetryStockCorrection(record.createdAt)) {
    return { error: "This stock correction expired. Verify the current stock in Shopify before making another correction." };
  }

  const result = await correctShopifyInventory(admin, correction);
  if (!result.applied && result.code === "IDEMPOTENCY_CONCURRENT_REQUEST") {
    return { error: inventoryCorrectionError(result.code) };
  }
  const failureCode = result.applied ? null : result.code;
  const status = result.applied ? "APPLIED" : "REJECTED";
  await db.stockCorrection.updateMany({
    where: { shop, operationId, status: "PENDING" },
    data: { status, failureCode, completedAt: new Date() },
  });
  return result.applied
    ? { message: "Shopify confirmed the on-hand stock correction." }
    : { error: inventoryCorrectionError(failureCode) };
}
