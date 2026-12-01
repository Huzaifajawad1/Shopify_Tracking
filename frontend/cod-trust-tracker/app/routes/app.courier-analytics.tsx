import { useEffect, useState } from "react";
import { Banner, BlockStack, Button, Card, DataTable, InlineStack, Page, Text } from "@shopify/polaris";
import type { LoaderFunctionArgs } from "react-router";
import { Form, Link, useLoaderData } from "react-router";
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { PrivateDownload } from "../components/private-download";
import { displayMinorUnits } from "../services/channel-money";
import {
  agingBuckets, formatRatio, moneyKey, parseAnalyticsFilters, shipmentStatuses,
} from "../services/courier-analytics";
import {
  readCourierAnalytics, readFilterOptions, type CourierMoney,
} from "../services/courier-analytics.server";
import { requireStore } from "../services/store-access.server";
import { hasStorePermission } from "../services/store-roles";

export async function loader({ request }: LoaderFunctionArgs) {
  const { session: { shop }, role } = await requireStore(request, "view");
  const url = new URL(request.url);
  const parsed = parseAnalyticsFilters(url.searchParams);
  const fallback = parseAnalyticsFilters(new URLSearchParams());
  if (!fallback.ok) throw new Error("Default analytics period is invalid.");
  const filters = parsed.ok ? parsed.filters : fallback.filters;
  const [report, options] = await Promise.all([readCourierAnalytics(shop, filters), readFilterOptions(shop)]);
  const serialize = (map: typeof report.money) => Object.fromEntries([...map].map(([key, rows]) => [
    key, rows.map((row) => Object.fromEntries(Object.entries(row).map(([name, value]) => [name, typeof value === "bigint" ? value.toString() : value]))),
  ]));
  return {
    error: parsed.ok ? null : parsed.error,
    filters: {
      from: filters.from, to: filters.to, provider: filters.provider ?? "", accountId: filters.accountId ?? "",
      city: filters.city ?? "", paymentMethod: filters.paymentMethod ?? "", status: filters.status ?? "",
      source: filters.source ?? "", minSample: filters.minSample,
    },
    couriers: report.couriers, courierCities: report.courierCities, best: report.best, stuck: report.stuck,
    money: serialize(report.money) as Record<string, Record<string, string>[]>,
    cityMoney: serialize(report.cityMoney) as Record<string, Record<string, string>[]>,
    truncated: report.truncated, options, canExport: hasStorePermission(role, "operations"),
    query: new URLSearchParams(Object.entries({
      from: filters.from, to: filters.to, provider: filters.provider ?? "", accountId: filters.accountId ?? "",
      city: filters.city ?? "", paymentMethod: filters.paymentMethod ?? "", status: filters.status ?? "",
      source: filters.source ?? "", minSample: String(filters.minSample),
    }).filter(([, value]) => value)).toString(),
  };
}

const days = (value: number | null) => (value === null ? "—" : value.toFixed(1));

function moneyCells(entries: Record<string, string>[] | undefined, field: keyof CourierMoney) {
  if (!entries?.length) return "—";
  return entries.map((entry) => displayMinorUnits(entry[field], entry.currency)).join(", ");
}

function Charts({ rows }: { rows: ReturnType<typeof useLoaderData<typeof loader>>["couriers"] }) {
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  if (!mounted || !rows.length) return null;
  const ratio = rows.filter((row) => row.ratio !== null).map((row) => ({ name: row.provider, ratio: Math.round(row.ratio! * 1000) / 10 }));
  const stacked = rows.map((row) => ({
    name: row.provider, Delivered: row.delivered, Returned: row.returned, "Delivery failed": row.deliveryFailed, "In flight": row.inFlight,
  }));
  return <InlineStack gap="400" wrap>
    <div style={{ flex: "1 1 320px", height: 260 }} role="img" aria-label="Delivery ratio by courier">
      <Text as="h3" variant="headingSm">Delivery ratio by courier (%)</Text>
      {ratio.length ? <ResponsiveContainer width="100%" height="90%">
        <BarChart data={ratio}><CartesianGrid strokeDasharray="3 3" /><XAxis dataKey="name" /><YAxis domain={[0, 100]} />
          <Tooltip /><Bar dataKey="ratio" name="Delivery ratio %" fill="#2c6e49" /></BarChart>
      </ResponsiveContainer> : <Text as="p" tone="subdued">No courier has enough delivered or returned parcels yet.</Text>}
    </div>
    <div style={{ flex: "1 1 320px", height: 260 }} role="img" aria-label="Shipment status by courier">
      <Text as="h3" variant="headingSm">Shipment status by courier</Text>
      <ResponsiveContainer width="100%" height="90%">
        <BarChart data={stacked}><CartesianGrid strokeDasharray="3 3" /><XAxis dataKey="name" /><YAxis allowDecimals={false} />
          <Tooltip /><Legend />
          <Bar dataKey="Delivered" stackId="s" fill="#2c6e49" /><Bar dataKey="In flight" stackId="s" fill="#4a7fb5" />
          <Bar dataKey="Delivery failed" stackId="s" fill="#d9a441" /><Bar dataKey="Returned" stackId="s" fill="#b5483a" />
        </BarChart>
      </ResponsiveContainer>
    </div>
  </InlineStack>;
}

export default function CourierAnalytics() {
  const data = useLoaderData<typeof loader>();
  const { filters, options } = data;
  const providers = [...new Set([...options.accounts.map((account) => account.provider), ...data.couriers.map((row) => row.provider)])].sort();
  const exportUrl = `/app/courier-analytics/export?${data.query}`;
  const row = (r: (typeof data.couriers)[number], moneyMap: typeof data.money, withCity: boolean) => [
    r.provider, ...(withCity ? [r.city ?? "Unspecified"] : []), r.booked, r.delivered, r.returned, r.deliveryFailed, r.inFlight,
    formatRatio(r.ratio), days(r.medianDays), days(r.p90Days),
    moneyCells(moneyMap[moneyKey(r.provider, r.city)], "codBookedMinor"),
    moneyCells(moneyMap[moneyKey(r.provider, r.city)], "codDeliveredMinor"),
    moneyCells(moneyMap[moneyKey(r.provider, r.city)], "courierReportedMinor"),
    moneyCells(moneyMap[moneyKey(r.provider, r.city)], "pendingMinor"),
    moneyCells(moneyMap[moneyKey(r.provider, r.city)], "bankVerifiedMinor"),
    moneyCells(moneyMap[moneyKey(r.provider, r.city)], "returnFreightMinor"),
  ];
  const cols = (n: number) => Array.from({ length: n }, (_, i) => (i === 0 || (n > 16 && i === 1) ? "text" : "numeric")) as ("text" | "numeric")[];
  const metricHeadings = ["Booked", "Delivered", "Returned", "Failed", "In flight", "Delivery ratio", "Median days", "P90 days",
    "COD booked", "COD delivered", "Courier reported remitted", "Not yet reported", "Bank verified", "Return freight"];
  return (
    <Page title="Courier analytics" subtitle="Parcels grouped by booking date, Pakistan time">
      <BlockStack gap="400">
        {data.error ? <Banner tone="warning">{data.error} The latest 30 days are shown.</Banner> : null}
        <Card>
          <Form method="get"><BlockStack gap="300">
            <InlineStack gap="300" blockAlign="end" wrap>
              <label>Booked from <input name="from" type="date" defaultValue={filters.from} required /></label>
              <label>Through <input name="to" type="date" defaultValue={filters.to} required /></label>
              <label>Courier <select name="provider" defaultValue={filters.provider}><option value="">All</option>
                {providers.map((p) => <option key={p} value={p}>{p}</option>)}</select></label>
              <label>Account <select name="accountId" defaultValue={filters.accountId}><option value="">All</option>
                {options.accounts.map((a) => <option key={a.id} value={a.id}>{a.label} ({a.provider})</option>)}</select></label>
              <label>City <select name="city" defaultValue={filters.city}><option value="">All</option>
                {options.cities.map((c) => <option key={c} value={c}>{c}</option>)}</select></label>
              <label>Payment <select name="paymentMethod" defaultValue={filters.paymentMethod}><option value="">All</option>
                <option value="COD">COD</option><option value="PREPAID">Prepaid</option></select></label>
              <label>Status <select name="status" defaultValue={filters.status}><option value="">All</option>
                {shipmentStatuses.map((s) => <option key={s} value={s}>{s}</option>)}</select></label>
              <label>Channel <select name="source" defaultValue={filters.source}><option value="">All</option>
                {options.sources.map((s) => <option key={s} value={s}>{s}</option>)}</select></label>
              <label>Minimum sample <input name="minSample" type="number" min={1} max={1000} defaultValue={filters.minSample} style={{ width: 70 }} /></label>
              <Button submit variant="primary">Apply filters</Button>
            </InlineStack>
            <InlineStack gap="400"><Link to={`/app/courier-analytics/sales?${data.query}`}>Sales by courier</Link><Link to={`/app/courier-analytics/returns?${data.query}`}>Return analytics</Link></InlineStack>
            {data.canExport ? <PrivateDownload url={exportUrl} filename={`courier-analytics-${filters.from}-${filters.to}.csv`} label="Download CSV" /> : null}
          </BlockStack></Form>
        </Card>
        <Card><BlockStack gap="300">
          <Text as="h2" variant="headingMd">Courier performance</Text>
          <Text as="p" tone="subdued">
            Delivery ratio is delivered divided by delivered plus returned. It is hidden until a courier has at least {filters.minSample} of those parcels.
            Days run from handoff (or booking) to the first recorded delivery event. Courier reported means the courier said it paid or listed the parcel on an
            imported statement. Bank verified means that statement is matched to bank credits.
          </Text>
          <Charts rows={data.couriers} />
          <div style={{ overflowX: "auto" }}>
            <DataTable columnContentTypes={cols(15)} headings={["Courier", ...metricHeadings]}
              rows={data.couriers.map((r) => row(r, data.money, false))} />
          </div>
        </BlockStack></Card>
        <Card><BlockStack gap="300">
          <Text as="h2" variant="headingMd">Best courier per city</Text>
          {data.best.length ? <DataTable columnContentTypes={["text", "text", "numeric", "numeric", "numeric"]}
            headings={["City", "Best courier", "Delivery ratio", "Delivered + returned", "Couriers compared"]}
            rows={data.best.map((b) => [b.city, b.provider, formatRatio(b.ratio), b.sample, b.compared])} />
            : <Text as="p" tone="subdued">No city has a courier with {filters.minSample} or more delivered or returned parcels.</Text>}
        </BlockStack></Card>
        <Card><BlockStack gap="300">
          <Text as="h2" variant="headingMd">Courier by city</Text>
          {data.truncated ? <Banner tone="info">Showing the 300 largest courier and city combinations. Narrow the filters to see others.</Banner> : null}
          <div style={{ overflowX: "auto" }}>
            <DataTable columnContentTypes={cols(16)} headings={["Courier", "City", ...metricHeadings]}
              rows={data.courierCities.map((r) => row(r, data.cityMoney, true))} />
          </div>
        </BlockStack></Card>
        <Card><BlockStack gap="300">
          <Text as="h2" variant="headingMd">Stuck shipments</Text>
          <Text as="p" tone="subdued">Parcels that stayed in one status longer than expected (for example in transit over 5 days). Oldest first, up to 100.</Text>
          {agingBuckets.map((bucket) => {
            const rows = data.stuck.filter((s) => s.bucket === bucket);
            return <BlockStack key={bucket} gap="100">
              <Text as="h3" variant="headingSm">{bucket} ({rows.length})</Text>
              {rows.length ? <DataTable columnContentTypes={["text", "text", "text", "text", "numeric", "text"]}
                headings={["Order", "Courier", "Tracking number", "Status", "Days in status", "Shipment"]}
                rows={rows.map((s) => [s.orderName, s.provider, s.trackingNumber, s.status, s.ageDays,
                  <Link key={s.id} to={`/app/shipments?shipment=${encodeURIComponent(s.id)}`}>Open</Link>])} />
                : <Text as="p" tone="subdued">None.</Text>}
            </BlockStack>;
          })}
        </BlockStack></Card>
      </BlockStack>
    </Page>
  );
}
