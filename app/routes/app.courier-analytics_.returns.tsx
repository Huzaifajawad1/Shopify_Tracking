import { Banner, BlockStack, Card, DataTable, Page, Text } from "@shopify/polaris";
import type { LoaderFunctionArgs } from "react-router";
import { Link, useLoaderData } from "react-router";
import { AnalyticsFilterForm, filterQuery } from "../components/analytics-filter-form";
import { PrivateDownload } from "../components/private-download";
import { formatPercent } from "../services/courier-analytics-reports";
import { readReturnAnalytics } from "../services/courier-analytics-returns.server";
import { loadReportFilters } from "../services/courier-analytics-loader.server";
import { requireStore } from "../services/store-access.server";
import { hasStorePermission } from "../services/store-roles";

export async function loader({ request }: LoaderFunctionArgs) {
  const { session: { shop }, role } = await requireStore(request, "view");
  const { filters, options, error, values } = await loadReportFilters(shop, new URL(request.url).searchParams);
  const report = await readReturnAnalytics(shop, filters);
  return { error, values, options, ...report, canExport: hasStorePermission(role, "operations"), query: filterQuery(values) };
}

type Group = ReturnType<typeof useLoaderData<typeof loader>>["byCourier"];

function GroupTable({ title, label, rows, minSample }: { title: string; label: string; rows: Group; minSample: number }) {
  return <Card><BlockStack gap="300">
    <Text as="h2" variant="headingMd">{title}</Text>
    {rows.length ? <div style={{ overflowX: "auto" }}>
      <DataTable columnContentTypes={["text", "numeric", "numeric", "numeric", "numeric", "numeric"]}
        headings={[label, "Booked", "Delivered", "Returned", "Failed", "Return rate"]}
        rows={rows.map((r) => [r.key, r.booked, r.delivered, r.returned, r.deliveryFailed, formatPercent(r.rate)])} />
    </div> : <Text as="p" tone="subdued">No data in this period.</Text>}
    <Text as="p" tone="subdued">Return rate is returned divided by delivered plus returned. It is hidden below {minSample} of those parcels.</Text>
  </BlockStack></Card>;
}

export default function ReturnAnalytics() {
  const data = useLoaderData<typeof loader>();
  const providers = [...new Set([...data.options.accounts.map((a) => a.provider), ...data.byCourier.map((r) => r.key)])].sort();
  return (
    <Page title="Return analytics" subtitle="Returns by courier, city and product" backAction={{ content: "Courier analytics", url: "/app/courier-analytics" }}>
      <BlockStack gap="400">
        {data.error ? <Banner tone="warning">{data.error} The latest 30 days are shown.</Banner> : null}
        <Card><BlockStack gap="300">
          <AnalyticsFilterForm filters={data.values} options={data.options} providers={providers} />
          {data.canExport ? <PrivateDownload url={`/app/courier-analytics/reports-export?report=returns&${data.query}`}
            filename={`return-analytics-${data.values.from}-${data.values.to}.csv`} label="Download CSV" /> : null}
          <Link to={`/app/courier-analytics/sales?${data.query}`}>Sales by courier</Link>
        </BlockStack></Card>
        <GroupTable title="By courier" label="Courier" rows={data.byCourier} minSample={data.values.minSample} />
        <GroupTable title="By city" label="City" rows={data.byCity} minSample={data.values.minSample} />
        <GroupTable title="By product (units)" label="Product" rows={data.byProduct} minSample={data.values.minSample} />
        <Card><BlockStack gap="300">
          <Text as="h2" variant="headingMd">Why parcels failed or came back</Text>
          <Text as="p" tone="subdued">
            Courier status is the text the courier reported. Rider reasons are the codes riders chose on their delivery page. Parcels with no recorded reason are not listed.
          </Text>
          {data.reasons.length ? <DataTable columnContentTypes={["text", "text", "text", "numeric"]} headings={["Source", "Courier", "Reason", "Parcels"]}
            rows={data.reasons.map((r) => [r.source, r.courier, r.reason, r.count])} />
            : <Text as="p" tone="subdued">No reasons recorded in this period.</Text>}
        </BlockStack></Card>
        <Card><BlockStack gap="300">
          <Text as="h2" variant="headingMd">Return records</Text>
          {data.intakes.length ? <DataTable columnContentTypes={["text", "text", "numeric"]} headings={["Courier", "Kind", "Returns"]}
            rows={data.intakes.map((i) => [i.courier, i.kind === "CUSTOMER_RETURN" ? "After delivery" : "Return to origin", i.count])} />
            : <Text as="p" tone="subdued">No return intake records for these parcels.</Text>}
        </BlockStack></Card>
      </BlockStack>
    </Page>
  );
}
