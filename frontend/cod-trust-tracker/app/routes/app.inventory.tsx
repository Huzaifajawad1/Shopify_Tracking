import { randomUUID } from "node:crypto";
import { useState } from "react";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { data, Form, Link, useActionData, useLoaderData, useNavigation, useRevalidator } from "react-router";
import { Badge, Banner, BlockStack, Button, Card, InlineStack, Page, Text, TextField } from "@shopify/polaris";
import { TitleBar } from "@shopify/app-bridge-react";
import { StockWatchBadge, StockWatchForm } from "../components/inventory-stock-watch";
import db from "../db.server";
import { canRetryStockCorrection, saveStockCorrection } from "../services/inventory-adjustments.server";
import {
  isInventoryItemId,
  readInventoryCorrection,
  readShopifyCatalog,
  readShopifyInventoryItem,
  skuFilter,
} from "../services/inventory.server";
import { StockAlertBanner } from "../components/stock-alert-banner";
import { readLowStockAlerts } from "../services/inventory-stock-watch.server";
import { requireStore } from "../services/store-access.server";
import { hasStorePermission } from "../services/store-roles";

export async function loader({ request }: LoaderFunctionArgs) {
  const { session, admin, role, actorId } = await requireStore(request, "view");
  const url = new URL(request.url);
  const sku = url.searchParams.get("sku") ?? "";
  const cursor = url.searchParams.get("after");
  const itemId = url.searchParams.get("item");
  const locationCursor = url.searchParams.get("locationsAfter");
  if ((cursor?.length ?? 0) > 512 || (locationCursor?.length ?? 0) > 512 || (itemId && !isInventoryItemId(itemId))) {
    throw new Response("Invalid inventory filter.", { status: 400 });
  }
  try {
    skuFilter(sku);
  } catch (error) {
    throw new Response(error instanceof Error ? error.message : "Invalid SKU.", { status: 400 });
  }
  const params = { sku, cursor, itemId, shopHandle: session.shop.replace(/\.myshopify\.com$/, "") };
  try {
    const canCorrect = hasStorePermission(role, "warehouse");
    const [catalog, item, history, watches, alerts] = await Promise.all([
      readShopifyCatalog(admin, sku, cursor),
      itemId ? readShopifyInventoryItem(admin, itemId, locationCursor) : null,
      itemId && canCorrect ? db.stockCorrection.findMany({
        where: { shop: session.shop, itemId },
        orderBy: { createdAt: "desc" },
        take: 5,
        select: { operationId: true, expected: true, quantity: true, status: true, locationId: true, actorId: true, createdAt: true },
      }) : [],
      itemId ? db.inventoryStockWatch.findMany({
        where: { shop: session.shop, itemId },
        select: { locationId: true, threshold: true },
      }) : [],
      readLowStockAlerts(admin, session.shop).catch((error) => {
        if (error instanceof Response) throw error;
        return [];
      }),
    ]);
    const thresholds = new Map(watches.map(({ locationId, threshold }) => [locationId, threshold]));
    const selected = item && {
      ...item,
      locations: item.locations.map((location) => ({
        ...location,
        operationId: canCorrect && item.tracked && location.onHand !== null ? randomUUID() : null,
        watchThreshold: thresholds.get(location.locationId) ?? null,
        canWatch: canCorrect && item.tracked,
      })),
    };
    return {
      ...params, catalog, item: selected, alerts,
      history: history.map(({ actorId: submittedBy, createdAt, ...entry }) => ({
        ...entry,
        retryable: entry.status === "PENDING" && submittedBy === actorId && canRetryStockCorrection(createdAt),
      })),
      error: null,
    };
  } catch (error) {
    if (error instanceof Response) throw error;
    return { ...params, catalog: { variants: [], next: null }, item: null, history: [], alerts: [], error: "Shopify inventory is unavailable. Check app access or retry." };
  }
}

export async function action({ request }: ActionFunctionArgs) {
  const { session, admin, actorId } = await requireStore(request, "warehouse");
  let correction;
  try {
    correction = readInventoryCorrection(await request.formData());
  } catch (error) {
    return data({ error: error instanceof Error ? error.message : "Invalid stock correction." }, { status: 400 });
  }
  try {
    const result = await saveStockCorrection(admin, session.shop, actorId, correction);
    return result.error ? data({ error: result.error }, { status: 409 }) : { message: result.message };
  } catch (error) {
    if (error instanceof Response) throw error;
    return data({ error: "Could not confirm the Shopify stock correction. Retry the same form or check the counts in Shopify." }, { status: 502 });
  }
}

function inventoryUrl(sku: string, cursor?: string | null, item?: string | null, locationsAfter?: string) {
  const query = new URLSearchParams();
  if (sku) query.set("sku", sku);
  if (cursor) query.set("after", cursor);
  if (item) query.set("item", item);
  if (locationsAfter) query.set("locationsAfter", locationsAfter);
  return `/app/inventory${query.size ? `?${query}` : ""}`;
}

export default function Inventory() {
  const result = useLoaderData<typeof loader>();
  const actionResult = useActionData<typeof action>();
  const [sku, changeSku] = useState(result.sku);
  const navigation = useNavigation();
  const revalidator = useRevalidator();

  return (
    <Page>
      <TitleBar title="Inventory" />
      <BlockStack gap="400">
        {actionResult && "error" in actionResult && <Banner tone="critical">{actionResult.error}</Banner>}
        {actionResult && "message" in actionResult && <Banner tone="success">{actionResult.message}</Banner>}
        <StockAlertBanner alerts={result.alerts} />
        <Card>
          <BlockStack gap="300">
            <Text as="h2" variant="headingMd">Shopify catalog and stock</Text>
            <Form method="get" action="/app/inventory">
              <InlineStack blockAlign="end" gap="300">
                <TextField label="Search by SKU" name="sku" value={sku} onChange={changeSku} autoComplete="off" />
                <Button submit disabled={navigation.state !== "idle"}>Search</Button>
                {result.sku && <Link to="/app/inventory" onClick={() => changeSku("")}>Clear</Link>}
                <Button onClick={() => revalidator.revalidate()} loading={revalidator.state === "loading"}>Refresh</Button>
                <Link to="/app/inventory/watch">Stock watchlist</Link>
              </InlineStack>
            </Form>
          </BlockStack>
        </Card>
        {result.error && <Banner tone="warning">{result.error}</Banner>}
        {!result.error && result.catalog.variants.length === 0 && <Card><Text as="p">No variants match this view.</Text></Card>}
        {result.catalog.variants.map((variant) => (
          <Card key={variant.id}>
            <InlineStack align="space-between" blockAlign="center" gap="300">
              <BlockStack gap="150">
                <Text as="h3" variant="headingSm">{variant.product.title}{variant.title === "Default Title" ? "" : ` · ${variant.title}`}</Text>
                <Text as="p" tone="subdued">{variant.sku || "No SKU"} · {variant.product.status}</Text>
              </BlockStack>
              <InlineStack blockAlign="center" gap="300">
                <Badge tone={variant.inventoryItem.tracked && variant.inventoryQuantity !== null && variant.inventoryQuantity <= 0 ? "attention" : undefined}>
                  {variant.inventoryItem.tracked ? (variant.inventoryQuantity === null ? "Count unavailable" : `${variant.inventoryQuantity} available`) : "Untracked"}
                </Badge>
                {variant.inventoryItem.tracked && (
                  <Link to={inventoryUrl(result.sku, result.cursor, variant.inventoryItem.id)}>View locations</Link>
                )}
                <Button
                  url={`https://admin.shopify.com/store/${encodeURIComponent(result.shopHandle)}/products/${encodeURIComponent(variant.product.id.split("/").at(-1) ?? "")}`}
                  target="_blank"
                  variant="plain"
                >Manage in Shopify</Button>
              </InlineStack>
            </InlineStack>
          </Card>
        ))}
        <InlineStack gap="400">
          {result.cursor && <Link to={inventoryUrl(result.sku)}>First page</Link>}
          {result.catalog.next && <Link to={inventoryUrl(result.sku, result.catalog.next)}>Next page</Link>}
        </InlineStack>
        {result.item && (
          <Card>
            <BlockStack gap="300">
              <InlineStack align="space-between">
                <Text as="h2" variant="headingMd">Stock by location{result.item.sku ? ` · ${result.item.sku}` : ""}</Text>
                <Link to={inventoryUrl(result.sku, result.cursor)}>Close</Link>
              </InlineStack>
              {result.item.locations.length === 0 && <Text as="p">No stocking locations available.</Text>}
              {result.item.locations.map((location) => (
                <BlockStack key={location.id} gap="100">
                  <InlineStack align="space-between">
                    <Text as="p">{location.name}</Text>
                    <InlineStack gap="200">
                      <Text as="p">Available {location.available ?? "–"} · On hand {location.onHand ?? "–"}</Text>
                      {location.watchThreshold !== null && <StockWatchBadge available={location.available} threshold={location.watchThreshold} />}
                    </InlineStack>
                  </InlineStack>
                  {location.canWatch && result.item && (
                    <StockWatchForm itemId={result.item.id} locationId={location.locationId} threshold={location.watchThreshold} editable />
                  )}
                  {location.operationId && location.onHand !== null && result.item && (
                    <StockCorrectionForm
                      key={location.operationId}
                      operationId={location.operationId}
                      itemId={result.item.id}
                      locationId={location.locationId}
                      previous={location.onHand}
                      busy={navigation.state !== "idle"}
                    />
                  )}
                </BlockStack>
              ))}
              {result.item.next && <Link to={inventoryUrl(result.sku, result.cursor, result.item.id, result.item.next)}>Next locations</Link>}
            </BlockStack>
          </Card>
        )}
        {result.history.length > 0 && (
          <Card>
            <BlockStack gap="200">
              <Text as="h2" variant="headingMd">Recent stock corrections</Text>
              {result.history.map((entry) => (
                <InlineStack key={entry.operationId} align="space-between" gap="200">
                  <Text as="p">
                    {result.item?.locations.find((location) => location.locationId === entry.locationId)?.name
                      ?? `Location ${entry.locationId.split("/").at(-1)}`} · {entry.expected} → {entry.quantity}
                  </Text>
                  <Badge tone={entry.status === "APPLIED" ? "success" : "attention"}>
                    {entry.status === "PENDING" ? "Awaiting confirmation" : entry.status === "APPLIED" ? "Confirmed" : "Declined"}
                  </Badge>
                  {entry.retryable && result.item && (
                    <Form method="post">
                      <input type="hidden" name="operationId" value={entry.operationId} />
                      <input type="hidden" name="itemId" value={result.item.id} />
                      <input type="hidden" name="locationId" value={entry.locationId} />
                      <input type="hidden" name="expected" value={entry.expected} />
                      <input type="hidden" name="quantity" value={entry.quantity} />
                      <input type="hidden" name="confirmed" value="yes" />
                      <Button submit disabled={navigation.state !== "idle"}>Retry confirmation</Button>
                    </Form>
                  )}
                </InlineStack>
              ))}
            </BlockStack>
          </Card>
        )}
        {!result.error && result.itemId && !result.item && <Banner tone="warning">This inventory item is no longer available.</Banner>}
      </BlockStack>
    </Page>
  );
}

function StockCorrectionForm({ operationId, itemId, locationId, previous, busy }: {
  operationId: string;
  itemId: string;
  locationId: string;
  previous: number;
  busy: boolean;
}) {
  const [count, setCount] = useState("");
  return (
    <details>
      <summary>Correct on-hand count</summary>
      <Form method="post">
        <input type="hidden" name="operationId" value={operationId} />
        <input type="hidden" name="itemId" value={itemId} />
        <input type="hidden" name="locationId" value={locationId} />
        <input type="hidden" name="expected" value={previous} />
        <BlockStack gap="200">
          <TextField label="Counted units" type="number" min={0} step={1} name="quantity" value={count} onChange={setCount} autoComplete="off" />
          <label>
            <input type="checkbox" name="confirmed" value="yes" required /> I counted these units at this location and manage its stock in Shopify.
          </label>
          <InlineStack><Button submit disabled={busy || !count}>Apply stock correction</Button></InlineStack>
        </BlockStack>
      </Form>
    </details>
  );
}
