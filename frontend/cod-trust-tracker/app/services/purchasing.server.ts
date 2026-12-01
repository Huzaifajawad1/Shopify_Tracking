import db from "../db.server";
import { adminGraphql } from "./channel-graphql.server";
import type { ShopifyGraphqlClient } from "./channel-graphql.server";
import { isInventoryItemId, skuFilter } from "./inventory.server";
import { applyReceiptCounts } from "./purchasing";
import { createReceiptPayable } from "./purchasing-payables.server";
import type { ReceiptCount } from "./purchasing";

interface Location { id: string; name: string; isActive: boolean; isFulfillmentService: boolean }
const locationsQuery = `#graphql
  query PurchaseLocations {
    locations(first: 100) { nodes { id name isActive isFulfillmentService } }
  }
`;
const orderItemsQuery = `#graphql
  query PurchaseStockingItems($ids: [ID!]!, $locationId: ID!) {
    location(id: $locationId) { id name isActive isFulfillmentService }
    nodes(ids: $ids) {
      ... on InventoryItem {
        id tracked sku
        inventoryLevel(locationId: $locationId) { id }
        variants(first: 1) { nodes { displayName } }
      }
    }
  }
`;
const skusQuery = `#graphql
  query PurchaseInventorySKUs($query: String!) {
    inventoryItems(first: 100, query: $query) {
      nodes { id sku }
      pageInfo { hasNextPage }
    }
  }
`;

export async function readPurchaseLocations(admin: ShopifyGraphqlClient) {
  const data = await adminGraphql<{ locations: { nodes: Location[] } }>(admin, locationsQuery);
  return data.locations.nodes.filter((location) => location.isActive && !location.isFulfillmentService);
}

export async function readPurchaseStockingItems(admin: ShopifyGraphqlClient, ids: string[], locationId: string) {
  const data = await adminGraphql<{
    location: Location | null;
    nodes: ({ id: string; tracked: boolean; sku: string | null; inventoryLevel: { id: string } | null;
      variants: { nodes: { displayName: string }[] } | null } | null)[];
  }>(admin, orderItemsQuery, { ids, locationId });
  if (!data.location?.isActive || data.location.isFulfillmentService) {
    return { error: "Choose an active Shopify location managed by your store." };
  }
  const labels = new Map<string, string>();
  const skus = new Map<string, string>();
  for (const item of data.nodes) {
    if (item?.tracked && item.inventoryLevel) {
      labels.set(item.id, item.variants?.nodes[0]?.displayName ?? item.sku ?? item.id);
      if (item.sku) skus.set(item.id, item.sku);
    }
  }
  if (ids.some((id) => !labels.has(id))) {
    return { error: "Every purchase item must be tracked and stocked at the chosen Shopify location." };
  }
  return { location: data.location, labels, skus };
}

export async function resolvePurchaseItems(admin: ShopifyGraphqlClient, requested: ReceiptCount[]) {
  const skus = requested.filter((line) => !isInventoryItemId(line.id)).map(({ id }) => id);
  if (!skus.length) return { lines: requested };
  const query = skus.map(skuFilter).join(" OR ");
  const { inventoryItems } = await adminGraphql<{
    inventoryItems: { nodes: { id: string; sku: string | null }[]; pageInfo: { hasNextPage: boolean } };
  }>(admin, skusQuery, { query });
  if (inventoryItems.pageInfo.hasNextPage) {
    return { error: "Too many items match those SKUs. Enter Shopify inventory item IDs for the affected lines." };
  }
  const lines: ReceiptCount[] = [];
  for (const { id, quantity } of requested) {
    if (isInventoryItemId(id)) {
      lines.push({ id, quantity });
      continue;
    }
    const matches = inventoryItems.nodes.filter((item) => item.sku === id);
    if (matches.length !== 1) return { error: `SKU ${id} must match exactly one Shopify inventory item.` };
    lines.push({ id: matches[0].id, quantity });
  }
  if (new Set(lines.map((line) => line.id)).size !== lines.length) return { error: "Use each item only once on a purchase order." };
  return { lines };
}

export async function addSupplier(shop: string, rawName: string) {
  const name = rawName.trim().replace(/\s+/g, " ");
  if (!name || name.length > 120) return { error: "Enter a supplier name of at most 120 characters." };
  const result = await db.supplier.createMany({
    data: [{ shop, name, nameKey: name.toLowerCase() }],
    skipDuplicates: true,
  });
  return result.count ? { message: "Supplier added." } : { error: "A supplier with this name already exists." };
}

export async function createPurchaseOrder(
  admin: ShopifyGraphqlClient,
  shop: string,
  actorId: string,
  input: {
    supplierId: string; reference: string; locationId: string; lines: ReceiptCount[];
    unitCostsMinor?: (bigint | null)[]; paymentTermsDays?: number | null;
  },
) {
  const supplier = await db.supplier.findUnique({
    where: { shop_id: { shop, id: input.supplierId } }, select: { id: true },
  });
  if (!supplier) return { error: "Supplier is unavailable." };
  if (!/^gid:\/\/shopify\/Location\/\d+$/.test(input.locationId)) return { error: "Choose a valid warehouse location." };
  const resolved = await resolvePurchaseItems(admin, input.lines);
  if (!resolved.lines) return { error: resolved.error };
  const lines = resolved.lines;
  const stock = await readPurchaseStockingItems(admin, lines.map(({ id }) => id), input.locationId);
  if (stock.error) return { error: stock.error };
  if (!stock.location || !stock.labels) return { error: "Shopify could not verify the purchase items." };
  const location = stock.location;
  const labels = stock.labels;
  const skus = stock.skus ?? new Map<string, string>();
  const costs = input.unitCostsMinor ?? [];
  if (costs.length && costs.length !== lines.length) return { error: "Enter a unit cost (or leave it blank) for every line." };

  return db.$transaction(async (tx) => {
    const [order] = await tx.purchaseOrder.createManyAndReturn({
      data: [{
        shop, supplierId: supplier.id, reference: input.reference, locationId: location.id,
        locationName: location.name, createdBy: actorId, paymentTermsDays: input.paymentTermsDays ?? null,
      }],
      select: { id: true },
      skipDuplicates: true,
    });
    if (!order) return { error: "This purchase order reference already exists." };
    await tx.purchaseOrderLine.createMany({
      data: lines.map(({ id, quantity }, index) => ({
        shop, purchaseOrderId: order.id, itemId: id, itemLabel: labels.get(id) ?? id, ordered: quantity,
        unitCostMinor: costs[index] ?? null, sku: skus.get(id) ?? null,
      })),
    });
    return { message: "Purchase order recorded." };
  });
}

export async function recordPurchaseReceipt(
  shop: string,
  actorId: string,
  orderId: string,
  reference: string,
  receipt: ReceiptCount[],
) {
  return db.$transaction(async (tx) => {
    const [order] = await tx.$queryRaw<Array<{ id: string; supplierId: string; paymentTermsDays: number | null; status: "OPEN" | "PARTIAL" | "RECEIVED" | "CANCELLED" }>>`
      SELECT id, "supplierId", "paymentTermsDays", status FROM "PurchaseOrder" WHERE shop = ${shop} AND id = ${orderId} FOR UPDATE
    `;
    if (!order) return { error: "Purchase order is unavailable." };
    const existing = await tx.purchaseReceipt.findUnique({
      where: { shop_purchaseOrderId_reference: { shop, purchaseOrderId: orderId, reference } },
      include: { lines: { select: { orderLineId: true, quantity: true } } },
    });
    if (existing) {
      const counts = new Map(existing.lines.map((line) => [line.orderLineId, line.quantity]));
      return counts.size === receipt.length && receipt.every((line) => counts.get(line.id) === line.quantity)
        ? { message: "This purchase receipt is already recorded." }
        : { error: "This receipt reference already has different quantities." };
    }
    if (order.status !== "OPEN" && order.status !== "PARTIAL") return { error: "This purchase order is closed." };
    const lines = await tx.purchaseOrderLine.findMany({ where: { shop, purchaseOrderId: orderId } });
    let next;
    try {
      next = applyReceiptCounts(lines, receipt);
    } catch (error) {
      return { error: error instanceof Error ? error.message : "Could not validate the receipt." };
    }
    const added = await tx.purchaseReceipt.create({
      data: { shop, purchaseOrderId: orderId, reference, receivedBy: actorId },
      select: { id: true, receivedAt: true },
    });
    await tx.purchaseReceiptLine.createMany({
      data: receipt.map(({ id, quantity }) => ({
        shop, purchaseOrderId: orderId, receiptId: added.id, orderLineId: id, quantity,
      })),
    });
    for (const line of receipt) {
      await tx.purchaseOrderLine.update({
        where: { shop_purchaseOrderId_id: { shop, purchaseOrderId: orderId, id: line.id } },
        data: { received: { increment: line.quantity } },
      });
    }
    await tx.purchaseOrder.update({ where: { shop_id: { shop, id: orderId } }, data: { status: next.status } });
    const payable = await createReceiptPayable(tx, {
      shop, supplierId: order.supplierId, purchaseOrderId: orderId, receiptId: added.id, receivedAt: added.receivedAt,
      termsDays: order.paymentTermsDays,
      lines: receipt.map(({ id, quantity }) => ({ quantity, unitCostMinor: lines.find((line) => line.id === id)?.unitCostMinor ?? null })),
    });
    return {
      message: payable.created
        ? "Physical receipt recorded and the supplier payable added. Shopify inventory can be reconciled from Inventory."
        : "Physical receipt recorded. Shopify inventory can be reconciled from Inventory.",
    };
  });
}

export async function cancelPurchaseOrder(shop: string, orderId: string) {
  const result = await db.purchaseOrder.updateMany({
    where: { shop, id: orderId, status: "OPEN" },
    data: { status: "CANCELLED" },
  });
  return result.count ? { message: "Purchase order cancelled." } : { error: "Only an open order with no receipts can be cancelled." };
}
