import { Banner, BlockStack, Card, DataTable, Page, Text } from "@shopify/polaris";
import type { LoaderFunctionArgs } from "react-router";
import { Link, useLoaderData } from "react-router";
import { AnalyticsFilterForm, filterQuery } from "../components/analytics-filter-form";
import { PrivateDownload } from "../components/private-download";
import { displayMinorUnits } from "../services/channel-money";
import { readSalesReport } from "../services/courier-analytics-sales.server";
import { loadReportFilters } from "../services/courier-analytics-loader.server";
import { requireStore } from "../services/store-access.server";
import { hasStorePermission } from "../services/store-roles";

export async function loader({ request }: LoaderFunctionArgs) {
  const { session: { shop }, role } = await requireStore(request, "view");
  const { filters, options, error, values } = await loadReportFilters(shop, new URL(request.url).searchParams);
  const report = await readSalesReport(shop, filters);
  return {
    error, values, options,
    rows: report.rows.map((r) => ({
      provider: r.provider, currency: r.currency, parcels: r.parcels, orders: r.orders, units: r.units,
      revenue: r.revenueMinor.toString(), codBooked: r.codBookedMinor.toString(), codDelivered: r.codDeliveredMinor.toString(),
      courierReported: r.courierReportedMinor.toString(), bankVerified: r.bankVerifiedMinor.toString(),
    })),
    products: [...report.products].map(([provider, list]) => ({ provider, list })),
    canExport: hasStorePermission(role, "operations"), query: filterQuery(values),
  };
}

export default function SalesByCourier() {
  const data = useLoaderData<typeof loader>();
  const providers = [...new Set([...data.options.accounts.map((a) => a.provider), ...data.rows.map((r) => r.provider)])].sort();
  const money = (amount: string, currency: string) => displayMinorUnits(amount, currency);
  return (
    <Page title="Sales by courier" subtitle="Orders and items by courier, Pakistan time" backAction={{ content: "Courier analytics", url: "/app/courier-analytics" }}>
      <BlockStack gap="400">
        {data.error ? <Banner tone="warning">{data.error} The latest 30 days are shown.</Banner> : null}
        <Card><BlockStack gap="300">
          <AnalyticsFilterForm filters={data.values} options={data.options} providers={providers} />
          {data.canExport ? <PrivateDownload url={`/app/courier-analytics/reports-export?report=sales&${data.query}`}
            filename={`sales-by-courier-${data.values.from}-${data.values.to}.csv`} label="Download CSV" /> : null}
          <Link to={`/app/courier-analytics/returns?${data.query}`}>Return analytics</Link>
        </BlockStack></Card>
        <Card><BlockStack gap="300">
          <Text as="h2" variant="headingMd">Courier totals</Text>
          <Text as="p" tone="subdued">
            Revenue is the order total, counted once per courier. An order shipped by two couriers appears under both. Booked, delivered, courier reported and bank verified
            COD are separate states: delivered is not paid, and courier reported is not bank proof.
          </Text>
          <div style={{ overflowX: "auto" }}>
            <DataTable columnContentTypes={["text", "numeric", "numeric", "numeric", "numeric", "numeric", "numeric", "numeric", "numeric"]}
              headings={["Courier", "Parcels", "Orders", "Units", "Revenue", "COD booked", "COD delivered", "Courier reported remitted", "Bank verified"]}
              rows={data.rows.map((r) => [r.provider, r.parcels, r.orders, r.units, money(r.revenue, r.currency), money(r.codBooked, r.currency),
                money(r.codDelivered, r.currency), money(r.courierReported, r.currency), money(r.bankVerified, r.currency)])} />
          </div>
          {data.rows.length ? null : <Text as="p" tone="subdued">No parcels were booked in this period.</Text>}
        </BlockStack></Card>
        <Card><BlockStack gap="300">
          <Text as="h2" variant="headingMd">Top products by units</Text>
          {data.products.length ? data.products.map(({ provider, list }) => (
            <BlockStack key={provider} gap="100">
              <Text as="h3" variant="headingSm">{provider}</Text>
              <DataTable columnContentTypes={["text", "numeric"]} headings={["Product (SKU or title)", "Units"]} rows={list.map((p) => [p.product, p.units])} />
            </BlockStack>
          )) : <Text as="p" tone="subdued">No order lines in this period.</Text>}
        </BlockStack></Card>
      </BlockStack>
    </Page>
  );
}
