import { adminGraphql, nextShopifyCursor } from "./channel-graphql.server";
import type { ShopifyConnection, ShopifyGraphqlClient } from "./channel-graphql.server";

const catalogQuery = `#graphql
  query CommerceCatalog($after: String, $query: String) {
    productVariants(first: 24, after: $after, query: $query) {
      nodes {
        id title sku inventoryQuantity
        product { id title status }
        inventoryItem { id tracked }
      }
      pageInfo { hasNextPage endCursor }
    }
  }
`;
const locationsQuery = `#graphql
  query CommerceInventoryLocations($id: ID!, $after: String) {
    inventoryItem(id: $id) {
      id sku tracked
      inventoryLevels(first: 50, after: $after) {
        nodes {
          id
          location { id name }
          quantities(names: ["available", "on_hand"]) { name quantity }
        }
        pageInfo { hasNextPage endCursor }
      }
    }
  }
`;
const correctionMutation = `#graphql
  mutation CommerceInventoryCorrection($input: InventorySetQuantitiesInput!, $key: String!) {
    inventorySetQuantities(input: $input) @idempotent(key: $key) {
      inventoryAdjustmentGroup { referenceDocumentUri }
      userErrors { code }
    }
  }
`;

interface CatalogVariant {
  id: string;
  title: string;
  sku: string | null;
  inventoryQuantity: number | null;
  product: { id: string; title: string; status: string };
  inventoryItem: { id: string; tracked: boolean };
}

interface InventoryLevel {
  id: string;
  location: { id: string; name: string };
  quantities: { name: string; quantity: number }[];
}

export function skuFilter(sku: string) {
  const value = sku.trim();
  if (!value) return null;
  if (value.length > 120 || [...value].some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)) {
    throw new Error("Enter a SKU of at most 120 characters.");
  }
  return `sku:"${value.replace(/[\\"]/g, "\\$&")}"`;
}

export function isInventoryItemId(value: string) {
  return /^gid:\/\/shopify\/InventoryItem\/\d+$/.test(value);
}

export function isInventoryLocationId(value: string) {
  return /^gid:\/\/shopify\/Location\/\d+$/.test(value);
}

export async function readShopifyCatalog(admin: ShopifyGraphqlClient, sku: string, after: string | null) {
  const result = await adminGraphql<{ productVariants: ShopifyConnection<CatalogVariant> }>(
    admin, catalogQuery, { query: skuFilter(sku), after },
  );
  const next = nextShopifyCursor(result.productVariants.pageInfo);
  if (next && next === after) throw new Error("Shopify repeated a catalog cursor.");
  return { variants: result.productVariants.nodes, next };
}

export async function readShopifyInventoryItem(admin: ShopifyGraphqlClient, id: string, after: string | null) {
  if (!isInventoryItemId(id)) throw new Error("Invalid Shopify inventory item ID.");
  const result = await adminGraphql<{
    inventoryItem: { id: string; sku: string | null; tracked: boolean; inventoryLevels: ShopifyConnection<InventoryLevel> } | null;
  }>(admin, locationsQuery, { id, after });
  if (!result.inventoryItem) return null;
  const { inventoryLevels, ...item } = result.inventoryItem;
  const next = nextShopifyCursor(inventoryLevels.pageInfo);
  if (next && next === after) throw new Error("Shopify repeated an inventory location cursor.");
  return {
    ...item,
    locations: inventoryLevels.nodes.map((level) => ({
      id: level.id,
      locationId: level.location.id,
      name: level.location.name,
      available: level.quantities.find(({ name }) => name === "available")?.quantity ?? null,
      onHand: level.quantities.find(({ name }) => name === "on_hand")?.quantity ?? null,
    })),
    next,
  };
}

export interface InventoryCorrection {
  operationId: string;
  itemId: string;
  locationId: string;
  expected: number;
  quantity: number;
}

export function readInventoryCorrection(form: FormData): InventoryCorrection {
  const operationId = String(form.get("operationId") ?? "");
  const itemId = String(form.get("itemId") ?? "");
  const locationId = String(form.get("locationId") ?? "");
  const expected = String(form.get("expected") ?? "");
  const quantity = String(form.get("quantity") ?? "");
  if (!/^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i.test(operationId)
    || !isInventoryItemId(itemId) || !isInventoryLocationId(locationId)) {
    throw new Error("Invalid inventory correction. Refresh the inventory page and try again.");
  }
  if (!/^-?\d{1,10}$/.test(expected) || !/^\d{1,10}$/.test(quantity)
    || Number(expected) < -2_147_483_648 || Number(expected) > 2_147_483_647 || Number(quantity) > 2_147_483_647) {
    throw new Error("Enter a non-negative whole number of units.");
  }
  if (Number(expected) === Number(quantity)) throw new Error("The counted quantity matches the current on-hand stock.");
  if (form.get("confirmed") !== "yes") throw new Error("Confirm that you counted the units at this location.");
  return { operationId: operationId.toLowerCase(), itemId, locationId, expected: Number(expected), quantity: Number(quantity) };
}

export async function correctShopifyInventory(admin: ShopifyGraphqlClient, correction: InventoryCorrection) {
  const { operationId, itemId, locationId, expected, quantity } = correction;
  const referenceDocumentUri = `gid://merchant-operations/StockCorrection/${operationId}`;
  const result = await adminGraphql<{
    inventorySetQuantities: {
      inventoryAdjustmentGroup: { referenceDocumentUri: string | null } | null;
      userErrors: { code: string | null }[];
    } | null;
  }>(admin, correctionMutation, {
    key: operationId,
    input: {
      name: "on_hand",
      reason: "correction",
      referenceDocumentUri,
      quantities: [{
        inventoryItemId: itemId,
        locationId,
        quantity,
        compareQuantity: expected,
      }],
    },
  });
  const outcome = result.inventorySetQuantities;
  if (outcome?.userErrors.length) return { applied: false as const, code: outcome.userErrors[0].code ?? "SHOPIFY_REJECTED" };
  if (outcome?.inventoryAdjustmentGroup?.referenceDocumentUri !== referenceDocumentUri) {
    throw new Error("Shopify did not confirm the inventory correction.");
  }
  return { applied: true as const };
}

export function inventoryCorrectionError(code: string | null) {
  switch (code) {
    case "COMPARE_QUANTITY_STALE":
    case "CHANGE_FROM_QUANTITY_STALE":
      return "The Shopify stock level changed. Refresh and confirm the count again.";
    case "IDEMPOTENCY_CONCURRENT_REQUEST":
      return "Shopify is still processing this stock correction. Retry the same form shortly.";
    case "IDEMPOTENCY_PREVIOUS_ATTEMPT_FAILED":
      return "Shopify could not complete this stock correction. Refresh and verify the current stock before trying again.";
    case "INVALID_LOCATION":
    case "ITEM_NOT_STOCKED_AT_LOCATION":
      return "The item is no longer stocked at this location.";
    default:
      return "Shopify rejected the stock correction. Refresh and check Shopify inventory permissions and quantities.";
  }
}
