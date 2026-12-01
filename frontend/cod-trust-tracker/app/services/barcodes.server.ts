import { adminGraphql } from "./channel-graphql.server";
import type { ShopifyGraphqlClient } from "./channel-graphql.server";
import { barcodeSearchQuery, normalizeBarcode, pickVariantMatch } from "./barcodes";
import type { BarcodeLookup, VariantHit, VariantMatch } from "./barcodes";

const query = `#graphql
  query BarcodeVariantLookup($query: String!) {
    productVariants(first: 10, query: $query) {
      nodes { id title sku barcode inventoryItem { id } product { title } }
    }
  }
`;

const ttlMs = 30_000;
const maxEntries = 500;
const cache = new Map<string, { at: number; match: VariantMatch }>();

export function clearBarcodeCache() {
  cache.clear();
}

/** Resolve a scanned code to one variant of this shop. Results (including "none") are cached per shop for 30 seconds. */
export async function lookupBarcode(
  admin: ShopifyGraphqlClient, shop: string, raw: string, now: () => number = Date.now,
): Promise<BarcodeLookup> {
  const normalized = normalizeBarcode(raw);
  if (normalized.error !== undefined) return { status: "invalid", message: normalized.error };
  const code = normalized.code;
  const key = `${shop}\n${code.toLowerCase()}`;
  const hit = cache.get(key);
  if (hit && now() - hit.at < ttlMs) return hit.match;
  const data = await adminGraphql<{
    productVariants: { nodes: { id: string; title: string; sku: string | null; barcode: string | null;
      inventoryItem: { id: string } | null; product: { title: string } }[] };
  }>(admin, query, { query: barcodeSearchQuery(code) });
  const nodes: VariantHit[] = data.productVariants.nodes.map((node) => ({
    id: node.id, title: node.title, sku: node.sku, barcode: node.barcode,
    inventoryItemId: node.inventoryItem?.id ?? null, productTitle: node.product.title,
  }));
  const match = pickVariantMatch(code, nodes);
  if (cache.size >= maxEntries) cache.delete(cache.keys().next().value as string);
  cache.set(key, { at: now(), match });
  return match;
}
