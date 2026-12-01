import { Banner, BlockStack, Button, Card, DataTable, InlineStack, Page, Text } from "@shopify/polaris";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { data, Form, Link, useActionData, useLoaderData } from "react-router";
import { PrivateDownload } from "../components/private-download";
import { formatMinorUnits } from "../services/channel-money";
import { readLocationParam, unknownLocation } from "../services/pos";
import { PosInputError, listLocationOptions, listPosLocations, setPosCashPosting } from "../services/pos.server";
import { pakistanReportPeriod } from "../services/report-period";
import { readOperationsReport } from "../services/reports.server";
import { requireStore } from "../services/store-access.server";
import { hasStorePermission } from "../services/store-roles";

export async function loader({ request }: LoaderFunctionArgs) {
  const { session: { shop }, role } = await requireStore(request);
  const params = new URL(request.url).searchParams;
  const fallback = pakistanReportPeriod(null, null)!;
  const period = pakistanReportPeriod(params.get("from"), params.get("to"));
  const { from, to } = period ?? fallback;
  const includeAmounts = hasStorePermission(role, "finance");
  const location = readLocationParam(params.get("location"));
  if (location === undefined) throw new Response("Choose a valid location.", { status: 400 });
  const isOwner = hasStorePermission(role, "owner");
  const [report, locationOptions, posLocations] = await Promise.all([
    readOperationsReport(shop, period ?? fallback, includeAmounts, location),
    listLocationOptions(shop),
    isOwner ? listPosLocations(shop) : Promise.resolve([]),
  ]);
  return { report, from, to, invalid: !period, includeAmounts, location, locationOptions, posLocations, isOwner };
}

export async function action({ request }: ActionFunctionArgs) {
  const { session, actorId } = await requireStore(request, "owner");
  const form = await request.formData();
  try {
    return await setPosCashPosting(session.shop, actorId, String(form.get("locationId") ?? ""), form.get("enabled") === "on");
  } catch (error) {
    if (error instanceof PosInputError) return data({ error: error.message }, { status: 400 });
    throw error;
  }
}

export default function OperationsReports() {
  const { report, from, to, invalid, includeAmounts, location, locationOptions, posLocations, isOwner } = useLoaderData<typeof loader>();
  const result = useActionData<typeof action>();
  const csv = `/app/reports/export?from=${from}&to=${to}${location ? `&location=${encodeURIComponent(location)}` : ""}`;
  return (
    <Page title="Operations reports" subtitle="Pakistan local time">
      <BlockStack gap="400">
        {invalid ? <Banner tone="warning">Enter valid dates spanning one year or less. The latest 30 days are shown.</Banner> : null}
        <Card>
          <InlineStack gap="300" blockAlign="center">
            <Form method="get">
              <InlineStack gap="300" blockAlign="center">
              <label>From <input name="from" type="date" defaultValue={from} required /></label>
              <label>Through <input name="to" type="date" defaultValue={to} required /></label>
              <label>Location <select name="location" defaultValue={location ?? ""}>
                <option value="">All locations</option>
                <option value={unknownLocation}>Unknown location</option>
                {locationOptions.map((place) => <option key={place.id} value={place.id}>{place.name}</option>)}
              </select></label>
              <Button submit>Apply dates</Button>
              </InlineStack>
            </Form>
            {includeAmounts ? <Link to="/app/reports/business">Receivables, payables, cash, expenses and stock reports</Link> : null}
            <PrivateDownload url={csv} filename={`operations-${from}-${to}.csv`} label="Download CSV" />
          </InlineStack>
        </Card>
        <Card><BlockStack gap="200">
          <Text as="h2" variant="headingMd">Orders by location</Text>
          <Text as="p" tone="subdued">
            Shopify reports a location only for point-of-sale orders. Online orders appear under Unknown location. To move stock between locations use
            {" "}<a href="shopify:admin/products/inventory/transfers" target="_top">Shopify transfers</a>.
          </Text>
          <DataTable
            columnContentTypes={includeAmounts ? ["text", "numeric", "numeric", "numeric", "numeric"] : ["text", "numeric", "numeric", "numeric"]}
            headings={["Location", "Orders", "POS orders", "COD orders", ...(includeAmounts ? ["Order value (PKR)"] : [])]}
            rows={report.locations.map(({ name, orders, posOrders, codOrders, amount }) => [
              name, orders, posOrders, codOrders, ...(includeAmounts ? [amount === null ? "—" : formatMinorUnits(amount, "PKR")] : []),
            ])}
          />
        </BlockStack></Card>
        {isOwner && <Card><BlockStack gap="200">
          <Text as="h2" variant="headingMd">POS cash drawer to cash book</Text>
          <Text as="p" tone="subdued">
            Off by default. When on, each POS order paid only in cash posts one Cash book entry, and refunds post a reversal. Turn it on only if you
            do not also enter drawer cash by hand, or sales will be counted twice. It applies to orders synced after you switch it on.
          </Text>
          {result && "error" in result && <Banner tone="critical">{result.error}</Banner>}
          {result && "message" in result && <Banner tone="success">{result.message}</Banner>}
          {posLocations.length === 0 ? <Text as="p">No POS locations have synced yet.</Text> : posLocations.map((place) => (
            <Form method="post" key={place.locationId}>
              <input type="hidden" name="locationId" value={place.locationId} />
              <InlineStack gap="300" blockAlign="center">
                <Text as="span">{place.name} ({place.orders} orders)</Text>
                <label><input type="checkbox" name="enabled" defaultChecked={place.cashPostingEnabled} /> Post cash sales</label>
                <Button submit>Save</Button>
              </InlineStack>
            </Form>
          ))}
        </BlockStack></Card>}
        <Card><BlockStack gap="200">
          <Text as="h2" variant="headingMd">Orders by channel and payment method</Text>
          <DataTable
            columnContentTypes={includeAmounts ? ["text", "text", "text", "numeric", "numeric"] : ["text", "text", "text", "numeric"]}
            headings={["Channel", "Payment method", "Currency", "Orders", ...(includeAmounts ? ["Order value"] : [])]}
            rows={report.orders.map(({ source, paymentMethod, currency, count, amount }) => [
              source, paymentMethod, currency, count, ...(includeAmounts ? [amount === null ? "—" : formatMinorUnits(amount, currency)] : []),
            ])}
          />
        </BlockStack></Card>
        <Card><BlockStack gap="200">
          <Text as="h2" variant="headingMd">Shipments created in this period</Text>
          <DataTable columnContentTypes={["text", "text", "numeric"]} headings={["Courier", "Current status", "Shipments"]}
            rows={report.shipments.map(({ provider, status, count }) => [provider, status, count])} />
        </BlockStack></Card>
        <Card><BlockStack gap="200">
          <Text as="h2" variant="headingMd">Courier performance by city</Text>
          <Text as="p" tone="subdued">Up to 50 courier and city combinations by shipment volume. Delivery time uses parcels with recorded handoff and delivery times.</Text>
          <DataTable
            columnContentTypes={["text", "text", "numeric", "numeric", "numeric", "numeric", "numeric"]}
            headings={["Courier", "City", "Parcels", "Delivered", "Returned", "Needs attention", "Median delivery hours"]}
            rows={report.courierCities.map((row) => [
              row.provider, row.city ?? "Unspecified", row.shipments, row.delivered, row.returned, row.needsAttention, row.medianHours ?? "—",
            ])}
          />
        </BlockStack></Card>
        <Card><BlockStack gap="200">
          <Text as="h2" variant="headingMd">Returns opened in this period</Text>
          <DataTable columnContentTypes={["text", "text", "numeric"]} headings={["Type", "Current stage", "Returns"]}
            rows={report.returns.map(({ kind, status, count }) => [kind, status, count])} />
        </BlockStack></Card>
      </BlockStack>
    </Page>
  );
}
