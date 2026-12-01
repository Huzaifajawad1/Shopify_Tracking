import type { LoaderFunctionArgs } from "react-router";
import { Form, Link as RouteLink, useLoaderData } from "react-router";
import { Badge, BlockStack, Button, Card, InlineStack, Page, Text } from "@shopify/polaris";
import db from "../db.server";
import { Field, TrackingTimestamp } from "../components/logistics";
import "../components/logistics.css";
import { readTimeline } from "../services/couriers/automation/timeline.server";
import { isTimelineType, timelineTypes } from "../services/couriers/automation/timeline";
import { courierProvider } from "../services/couriers/providers";
import { requireStore } from "../services/store-access.server";

export async function loader({ request }: LoaderFunctionArgs) {
  const { session } = await requireStore(request, "operations");
  const { shop } = session;
  const params = new URL(request.url).searchParams;
  const typeParam = params.get("type") || "";
  const type = isTimelineType(typeParam) ? typeParam : undefined;
  const accountId = (params.get("accountId") || "").slice(0, 60);
  const q = (params.get("q") || "").trim().slice(0, 80);
  const failedOnly = params.get("failed") === "1";
  const page = Math.max(1, Number.parseInt(params.get("page") || "1", 10) || 1);
  const [accounts, timeline] = await Promise.all([
    db.courierAccount.findMany({ where: { shop }, select: { id: true, provider: true, label: true }, orderBy: { label: "asc" } }),
    readTimeline(shop, { type, accountId: accountId || undefined, q, failedOnly, page }),
  ]);
  const labels = new Map(accounts.map((account) => [account.id, `${courierProvider(account.provider).name} · ${account.label}`]));
  return {
    accounts, type: type ?? "", accountId, q, failedOnly, page: timeline.page, hasNext: timeline.hasNext,
    rows: timeline.rows.map((row) => ({ ...row, account: row.accountId ? labels.get(row.accountId) ?? null : null })),
  };
}

const tone = { ok: "success", failed: "critical", review: "attention", info: undefined } as const;

export default function ShipmentLog() {
  const { accounts, type, accountId, q, failedOnly, page, hasNext, rows } = useLoaderData<typeof loader>();
  const link = (target: number) => {
    const params = new URLSearchParams();
    if (type) params.set("type", type);
    if (accountId) params.set("accountId", accountId);
    if (q) params.set("q", q);
    if (failedOnly) params.set("failed", "1");
    params.set("page", String(target));
    return `?${params}`;
  };
  return (
    <Page title="Shipment log" subtitle="Bookings, courier jobs, cancels, tags, fulfilment and courier API events" backAction={{ content: "Shipments", url: "/app/shipments" }}>
      <BlockStack gap="400">
        <Card>
          <Form method="get" className="logistics-form-grid">
            <Field label="Type">
              <select name="type" defaultValue={type}>
                <option value="">All types</option>
                {Object.entries(timelineTypes).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </Field>
            <Field label="Courier account">
              <select name="accountId" defaultValue={accountId}>
                <option value="">All accounts</option>
                {accounts.map((account) => <option key={account.id} value={account.id}>{account.label}</option>)}
              </select>
            </Field>
            <Field label="Order or tracking number"><input name="q" defaultValue={q} maxLength={80} /></Field>
            <label><input type="checkbox" name="failed" value="1" defaultChecked={failedOnly} /> Failures and reviews only</label>
            <Button submit>Filter</Button>
          </Form>
        </Card>
        <Card>
          <BlockStack gap="300">
            {rows.length === 0 && <Text as="p">No matching log entries.</Text>}
            {rows.length > 0 && (
              <div className="logistics-table-scroll">
                <table>
                  <thead><tr><th scope="col">When</th><th scope="col">Event</th><th scope="col">Order</th><th scope="col">Tracking</th><th scope="col">Account</th><th scope="col">Detail</th></tr></thead>
                  <tbody>{rows.map((row) => (
                    <tr key={row.id}>
                      <td><TrackingTimestamp value={row.at} /></td>
                      <td><Badge tone={tone[row.outcome]}>{row.title}</Badge></td>
                      <td>{row.orderName ?? ""}</td>
                      <td>{row.trackingNumber ?? ""}</td>
                      <td>{row.account ?? ""}</td>
                      <td>{row.detail}</td>
                    </tr>
                  ))}</tbody>
                </table>
              </div>
            )}
            <InlineStack gap="300">
              {page > 1 && <RouteLink to={link(page - 1)}>Newer</RouteLink>}
              {hasNext && <RouteLink to={link(page + 1)}>Older</RouteLink>}
            </InlineStack>
          </BlockStack>
        </Card>
      </BlockStack>
    </Page>
  );
}
