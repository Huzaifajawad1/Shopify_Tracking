import db from "../db.server";
import { adminGraphql, type ShopifyGraphqlClient } from "./channel-graphql.server";
import { defaultLeadTimeDays, isLowStock, reorderWindowDays, suggestReorder } from "./inventory-stock-watch";
import { isInventoryItemId, isInventoryLocationId } from "./inventory.server";

const pageSize = 20;

interface StockWatchTarget {
  itemId: string;
  locationId: string;
}

interface ShopifyWatchedItem {
  sku: string | null;
  tracked: boolean;
  variants: { nodes: { title: string; product: { title: string } }[] } | null;
  inventoryLevel: {
    location: { name: string; isActive: boolean };
    quantities: { name: string; quantity: number }[];
  } | null;
}

export function readStockWatchForm(form: FormData) {
  const itemId = String(form.get("itemId") ?? "");
  const locationId = String(form.get("locationId") ?? "");
  if (!isInventoryItemId(itemId) || !isInventoryLocationId(locationId)
    || itemId.length > 60 || locationId.length > 60) {
    throw new Error("Select a valid Shopify item and location.");
  }
  const intent = form.get("intent");
  if (intent === "remove") return { intent, itemId, locationId } as const;
  const threshold = String(form.get("threshold") ?? "");
  if (intent !== "save" || !/^\d{1,10}$/.test(threshold) || Number(threshold) > 2_147_483_647) {
    throw new Error("Enter a non-negative whole number for the low-stock threshold.");
  }
  return { intent, itemId, locationId, threshold: Number(threshold) } as const;
}

async function readWatchedStock(admin: ShopifyGraphqlClient, targets: StockWatchTarget[]) {
  if (targets.length === 0) return [];
  const parameters: string[] = [];
  const fields: string[] = [];
  const variables: Record<string, string> = {};
  targets.forEach(({ itemId, locationId }, index) => {
    parameters.push(`$item${index}: ID!, $location${index}: ID!`);
    variables[`item${index}`] = itemId;
    variables[`location${index}`] = locationId;
    fields.push(`
      level${index}: inventoryItem(id: $item${index}) {
        sku tracked
        variants(first: 1) { nodes { title product { title } } }
        inventoryLevel(locationId: $location${index}) {
          location { name isActive }
          quantities(names: ["available"]) { name quantity }
        }
      }`);
  });
  const result = await adminGraphql<Record<string, ShopifyWatchedItem | null>>(
    admin, `query InventoryStockWatch(${parameters.join(", ")}) { ${fields.join("\n")} }`, variables,
  );
  return targets.map((_, index) => {
    const item = result[`level${index}`];
    const level = item?.inventoryLevel;
    if (!item?.tracked || !level?.location.isActive) return null;
    const variant = item.variants?.nodes[0];
    const name = variant && (variant.title === "Default Title"
      ? variant.product.title : `${variant.product.title} · ${variant.title}`);
    return {
      sku: item.sku,
      itemLabel: [name, item.sku].filter(Boolean).join(" · ") || `Inventory item ${targets[index].itemId.split("/").at(-1)}`,
      locationName: level.location.name,
      available: level.quantities.find(({ name }) => name === "available")?.quantity ?? null,
    };
  });
}

export async function saveStockWatch(admin: ShopifyGraphqlClient, shop: string, watch: StockWatchTarget & { threshold: number }) {
  const { itemId, locationId, threshold } = watch;
  const [current] = await readWatchedStock(admin, [watch]);
  if (!current) return false;
  const ids = { shop, itemId, locationId };
  const values = { threshold, itemLabel: current.itemLabel, locationName: current.locationName };
  await db.inventoryStockWatch.upsert({
    where: { shop_itemId_locationId: ids },
    update: values,
    create: { ...ids, ...values },
  });
  return true;
}

export async function removeStockWatch(shop: string, watch: StockWatchTarget) {
  const { itemId, locationId } = watch;
  await db.inventoryStockWatch.deleteMany({ where: { shop, itemId, locationId } });
}

export async function readStockWatchPage(admin: ShopifyGraphqlClient, shop: string, after: string | null) {
  const saved = await db.inventoryStockWatch.findMany({
    where: { shop, ...(after ? { id: { gt: after } } : {}) },
    orderBy: { id: "asc" },
    take: pageSize + 1,
    select: { id: true, itemId: true, itemLabel: true, locationId: true, locationName: true, threshold: true },
  });
  const watches = saved.slice(0, pageSize);
  const next = saved.length > pageSize ? watches.at(-1)!.id : null;
  try {
    const quantities = await readWatchedStock(admin, watches);
    return {
      next,
      watches: watches.map((watch, index) => {
        const current = quantities[index];
        return { ...watch, ...current, available: current?.available ?? null, editable: current !== null };
      }),
      shopifyUnavailable: false,
    };
  } catch (error) {
    if (error instanceof Response) throw error;
    return {
      next,
      watches: watches.map((watch) => ({ ...watch, available: null, editable: false })),
      shopifyUnavailable: true,
    };
  }
}

export async function saveLeadTime(shop: string, itemId: string, locationId: string, form: FormData) {
  const raw = String(form.get("leadTimeDays") ?? "");
  if (!isInventoryItemId(itemId) || !isInventoryLocationId(locationId) || !/^\d{1,3}$/.test(raw) || Number(raw) > 365) {
    throw new Error("Enter a lead time from 0 to 365 days.");
  }
  const leadTimeDays = Number(raw);
  const watch = await db.inventoryStockWatch.findUnique({ where: { shop_itemId_locationId: { shop, itemId, locationId } }, select: { id: true } });
  if (!watch) throw new Error("Watch this item first.");
  await db.stockReorderSetting.upsert({
    where: { shop_itemId_locationId: { shop, itemId, locationId } }, update: { leadTimeDays }, create: { shop, itemId, locationId, leadTimeDays },
  });
}

/** Units sold per SKU over the window, from stored order lines. Cancelled orders do not count. */
export async function unitsSoldBySku(shop: string, skus: string[], now = new Date(), windowDays = reorderWindowDays) {
  if (!skus.length) return new Map<string, number>();
  const since = new Date(now.getTime() - windowDays * 86_400_000);
  const rows = await db.$queryRaw<{ sku: string; units: bigint }[]>`
    SELECT l."sku", SUM(l."quantity") AS "units"
    FROM "MerchantOrderLine" l JOIN "MerchantOrder" o ON o."id" = l."orderId"
    WHERE o."shop" = ${shop} AND o."cancelledAt" IS NULL AND o."orderDate" >= ${since} AND o."orderDate" <= ${now}
      AND l."sku" = ANY(${skus})
    GROUP BY l."sku"`;
  return new Map(rows.map((row) => [row.sku, Number(row.units)]));
}

/** Watched items at or below their threshold, with a suggested reorder quantity. Alerts only: nothing is sent. */
export async function readLowStockAlerts(admin: ShopifyGraphqlClient, shop: string, now = new Date()) {
  const watches = await db.inventoryStockWatch.findMany({
    where: { shop }, orderBy: { id: "asc" }, take: 40,
    select: { id: true, itemId: true, itemLabel: true, locationId: true, locationName: true, threshold: true },
  });
  if (!watches.length) return [];
  const [current, settings] = await Promise.all([
    readWatchedStock(admin, watches),
    db.stockReorderSetting.findMany({ where: { shop, itemId: { in: watches.map((watch) => watch.itemId) } } }),
  ]);
  const lead = new Map(settings.map((row) => [`${row.itemId}|${row.locationId}`, row.leadTimeDays]));
  const low = watches.flatMap((watch, index) => {
    const level = current[index];
    return level && isLowStock(level.available, watch.threshold) ? [{ watch, level }] : [];
  });
  const sold = await unitsSoldBySku(shop, low.flatMap(({ level }) => (level.sku ? [level.sku] : [])), now);
  return low.map(({ watch, level }) => {
    const leadTimeDays = lead.get(`${watch.itemId}|${watch.locationId}`) ?? defaultLeadTimeDays;
    const units = level.sku ? sold.get(level.sku) ?? 0 : 0;
    const suggestion = suggestReorder({ unitsSoldInWindow: units, leadTimeDays, onHand: level.available ?? 0 });
    return {
      id: watch.id, itemId: watch.itemId, locationId: watch.locationId, label: level.itemLabel, locationName: level.locationName,
      available: level.available ?? 0, threshold: watch.threshold, leadTimeDays, unitsSold30: units,
      averageDailySales: suggestion.averageDailySales, suggestedQuantity: suggestion.quantity, salesKnown: Boolean(level.sku),
    };
  });
}
