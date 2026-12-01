import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { data, Form, Link, useLoaderData, useRevalidator } from "react-router";
import { TitleBar } from "@shopify/app-bridge-react";
import { Banner, BlockStack, Button, Card, InlineStack, Page, Text } from "@shopify/polaris";
import { StockAlertBanner } from "../components/stock-alert-banner";
import { StockWatchBadge, StockWatchForm } from "../components/inventory-stock-watch";
import { readLowStockAlerts, readStockWatchForm, readStockWatchPage, removeStockWatch, saveLeadTime, saveStockWatch } from "../services/inventory-stock-watch.server";
import db from "../db.server";
import { defaultLeadTimeDays } from "../services/inventory-stock-watch";
import { requireStore } from "../services/store-access.server";
import { hasStorePermission } from "../services/store-roles";

export async function loader({ request }: LoaderFunctionArgs) {
  const { session, admin, role } = await requireStore(request, "view");
  const after = new URL(request.url).searchParams.get("after");
  if (after && !/^[a-z\d]{1,40}$/.test(after)) throw new Response("Invalid stock watch page.", { status: 400 });
  const page = await readStockWatchPage(admin, session.shop, after);
  const [alerts, settings] = await Promise.all([
    readLowStockAlerts(admin, session.shop).catch((error) => {
      if (error instanceof Response) throw error;
      return [];
    }),
    db.stockReorderSetting.findMany({ where: { shop: session.shop, itemId: { in: page.watches.map((watch) => watch.itemId) } } }),
  ]);
  const lead = new Map(settings.map((row) => [`${row.itemId}|${row.locationId}`, row.leadTimeDays]));
  return {
    ...page, alerts, after, canManage: hasStorePermission(role, "warehouse"),
    watches: page.watches.map((watch) => ({ ...watch, leadTimeDays: lead.get(`${watch.itemId}|${watch.locationId}`) ?? defaultLeadTimeDays })),
  };
}

export async function action({ request }: ActionFunctionArgs) {
  const { session, admin } = await requireStore(request, "warehouse");
  let watch;
  const form = await request.formData();
  if (form.get("intent") === "lead") {
    try {
      await saveLeadTime(session.shop, String(form.get("itemId") ?? ""), String(form.get("locationId") ?? ""), form);
      return { message: "Lead time saved." };
    } catch (error) {
      return data({ error: error instanceof Error ? error.message : "Invalid lead time." }, { status: 400 });
    }
  }
  try {
    watch = readStockWatchForm(form);
  } catch (error) {
    return data({ error: error instanceof Error ? error.message : "Invalid stock watch." }, { status: 400 });
  }
  try {
    if (watch.intent === "remove") {
      await removeStockWatch(session.shop, watch);
      return { message: "Removed from the stock watchlist." };
    }
    if (!await saveStockWatch(admin, session.shop, watch)) {
      return data({ error: "Select a tracked item stocked at an active Shopify location." }, { status: 409 });
    }
    return { message: "Low-stock threshold saved." };
  } catch (error) {
    if (error instanceof Response) throw error;
    return data({ error: "Could not update the stock watchlist. Try again." }, { status: 502 });
  }
}

export default function InventoryStockWatch() {
  const { watches, after, next, canManage, shopifyUnavailable, alerts } = useLoaderData<typeof loader>();
  const revalidator = useRevalidator();
  return (
    <Page>
      <TitleBar title="Stock watchlist" />
      <BlockStack gap="400">
        <Card>
          <BlockStack gap="300">
            <Text as="h1" variant="headingLg">Stock watchlist</Text>
            <Text as="p">Available stock comes from Shopify. A location is flagged when its available count reaches the saved threshold.</Text>
            <InlineStack gap="300" blockAlign="center">
              <Link to="/app/inventory">Back to inventory</Link>
              <Button onClick={() => revalidator.revalidate()} loading={revalidator.state === "loading"}>Refresh counts</Button>
            </InlineStack>
          </BlockStack>
        </Card>
        <StockAlertBanner alerts={alerts} />
        {shopifyUnavailable && <Banner tone="warning">Shopify stock counts are temporarily unavailable. Try refreshing.</Banner>}
        {watches.length === 0 && (
          <Card><Text as="p">{after ? "There are no more stock watches." : "Open a tracked item in Inventory and set a low-stock threshold for one of its locations."}</Text></Card>
        )}
        {watches.map((watch) => (
          <Card key={watch.id}>
            <BlockStack gap="200">
              <InlineStack align="space-between" gap="200">
                <Text as="h2" variant="headingSm">{watch.itemLabel}</Text>
                <StockWatchBadge available={watch.available} threshold={watch.threshold} />
              </InlineStack>
              <Text as="p">{watch.locationName} · Available {watch.available ?? "–"} · Threshold {watch.threshold}</Text>
              {canManage && (
                <StockWatchForm itemId={watch.itemId} locationId={watch.locationId} threshold={watch.threshold} editable={watch.editable} />
              )}
              {canManage && (
                <Form method="post">
                  <input type="hidden" name="intent" value="lead" />
                  <input type="hidden" name="itemId" value={watch.itemId} />
                  <input type="hidden" name="locationId" value={watch.locationId} />
                  <InlineStack gap="200" blockAlign="end">
                    <label>Supplier lead time (days) <input name="leadTimeDays" type="number" min={0} max={365} defaultValue={watch.leadTimeDays} /></label>
                    <Button submit>Save lead time</Button>
                  </InlineStack>
                </Form>
              )}
            </BlockStack>
          </Card>
        ))}
        <InlineStack gap="300">
          {after && <Link to="/app/inventory/watch">First page</Link>}
          {next && <Link to={`/app/inventory/watch?after=${encodeURIComponent(next)}`}>Next page</Link>}
        </InlineStack>
      </BlockStack>
    </Page>
  );
}
