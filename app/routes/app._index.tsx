import { Badge, BlockStack, Card, InlineGrid, InlineStack, Page, Text } from "@shopify/polaris";
import type { LoaderFunctionArgs } from "react-router";
import { Link, useLoaderData } from "react-router";
import db from "../db.server";
import { Ltr, useI18n } from "../i18n/react";
import { StockAlertBanner } from "../components/stock-alert-banner";
import { readLowStockAlerts } from "../services/inventory-stock-watch.server";
import { shopifyOrderPrefix } from "../services/shopify-event";
import { requireStore } from "../services/store-access.server";
import { hasStorePermission } from "../services/store-roles";

export async function loader({ request }: LoaderFunctionArgs) {
  const { session: { shop }, role, admin } = await requireStore(request);
  const financeAccess = hasStorePermission(role, "finance");
  const stockAccess = hasStorePermission(role, "warehouse");
  const [
    workspace, orders, ready, shipments, returns, couriers, lastSync, failedSync, firstShopifyOrder, firstDispatch, firstAllocation, stockAlerts,
  ] = await Promise.all([
    db.storeWorkspace.findUnique({ where: { shop }, select: { displayName: true, locale: true } }),
    db.merchantOrder.count({ where: { shop } }),
    db.merchantOrder.count({ where: { shop, readiness: "READY", cancelledAt: null } }),
    db.shipment.count({ where: { shop } }),
    db.returnIntake.count({ where: { shop, status: { not: "CLOSED" } } }),
    db.courierAccount.count({ where: { shop, status: "ACTIVE" } }),
    db.commerceSettings.findUnique({ where: { shop }, select: { lastSyncedAt: true } }),
    db.shopifyJob.count({ where: { shop, status: "FAILED" } }),
    db.merchantOrder.findFirst({ where: { shop, externalId: { startsWith: shopifyOrderPrefix } }, select: { id: true } }),
    db.shipment.findFirst({ where: { shop, dispatchedAt: { not: null } }, select: { id: true } }),
    financeAccess
      ? db.financeAllocation.findFirst({ where: { shop, reversedAt: null }, select: { id: true } })
      : null,
    stockAccess ? readLowStockAlerts(admin, shop).catch(() => []) : [],
  ]);

  return {
    workspace, orders, ready, shipments, returns, couriers, failedSync,
    lastSync: lastSync?.lastSyncedAt?.toISOString() ?? null,
    hasShopifyOrder: Boolean(firstShopifyOrder),
    hasDispatch: Boolean(firstDispatch),
    hasBankAllocation: Boolean(firstAllocation),
    financeAccess, stockAlerts,
    supportAccess: hasStorePermission(role, "support"),
    ownerAccess: hasStorePermission(role, "owner"),
  };
}

export default function Overview() {
  const result = useLoaderData<typeof loader>();
  const { t, integer, dateTime } = useI18n();
  const setup = [
    { label: t("home.stepImport"), href: "/app/orders", complete: result.hasShopifyOrder },
    { label: t("home.stepCourier"), href: "/app/couriers", complete: result.couriers > 0 },
    { label: t("home.stepHandoff"), href: "/app/shipments", complete: result.hasDispatch },
    ...(result.financeAccess ? [{ label: t("home.stepPayout"), href: "/app/finance", complete: result.hasBankAllocation }] : []),
  ];
  return (
    <Page title={result.workspace?.displayName || t("home.defaultTitle")} subtitle={t("home.subtitle")}>
      <BlockStack gap="500">
        <StockAlertBanner alerts={result.stockAlerts} />
        <InlineGrid columns={{ xs: 1, sm: 2, md: 4 }} gap="400">
          {[
            { label: t("home.importedOrders"), value: result.orders, href: "/app/orders" },
            { label: t("home.readyOrders"), value: result.ready, href: "/app/orders?status=READY" },
            { label: t("home.trackedShipments"), value: result.shipments, href: "/app/shipments" },
            { label: t("home.openReturns"), value: result.returns, href: "/app/returns" },
          ].map(({ label, value, href }) => (
            <Card key={href}>
              <BlockStack gap="200">
                <Text as="h2" variant="headingMd">{label}</Text>
                <Text as="p" variant="headingXl"><Ltr>{integer(value)}</Ltr></Text>
                <Link to={href}>{t("common.open")}</Link>
              </BlockStack>
            </Card>
          ))}
        </InlineGrid>
        <InlineGrid columns={{ xs: 1, md: 2 }} gap="400">
          <Card>
            <BlockStack gap="300">
              <InlineStack align="space-between" blockAlign="center">
                <Text as="h2" variant="headingMd">{t("home.shopifySync")}</Text>
                <Badge tone={result.failedSync ? "attention" : result.lastSync ? "success" : "info"}>
                  {result.failedSync ? t("home.unresolvedJobs", { n: result.failedSync }) : result.lastSync ? t("home.synced") : t("home.setupNeeded")}
                </Badge>
              </InlineStack>
              <Text as="p">
                {result.lastSync ? t("home.lastSync", { when: dateTime(result.lastSync) }) : t("home.syncHint")}
              </Text>
              {result.lastSync && !result.hasShopifyOrder && (
                <Text as="p" tone="subdued">{t("home.noImported")}</Text>
              )}
              <Link to="/app/orders">{t("home.reviewOrders")}</Link>
            </BlockStack>
          </Card>
          <Card>
            <BlockStack gap="300">
              <Text as="h2" variant="headingMd">{t("home.storeSetup")}</Text>
              <BlockStack gap="200">
                {setup.map(({ label, href, complete }) => (
                  <InlineStack key={href} align="space-between" gap="200" blockAlign="center">
                    <Link to={href}>{label}</Link>
                    <Badge tone={complete ? "success" : undefined}>{complete ? t("home.complete") : t("home.pending")}</Badge>
                  </InlineStack>
                ))}
              </BlockStack>
              <InlineStack gap="300">
                {result.financeAccess ? <Link to="/app/costs">{t("home.skuCosts")}</Link> : null}
                {result.financeAccess ? <Link to="/app/payments">{t("home.prepaidTransactions")}</Link> : null}
                {result.supportAccess ? <Link to="/app/tracking">{t("home.trackingLinks")}</Link> : null}
                {result.ownerAccess ? <Link to="/app/settings">{t("home.teamWorkspace")}</Link> : null}
              </InlineStack>
            </BlockStack>
          </Card>
        </InlineGrid>
      </BlockStack>
    </Page>
  );
}
