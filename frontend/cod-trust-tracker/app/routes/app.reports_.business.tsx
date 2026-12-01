import type { LoaderFunctionArgs } from "react-router";
import { Form, Link, useLoaderData } from "react-router";
import { Banner, BlockStack, Button, Card, DataTable, InlineStack, Page, Text } from "@shopify/polaris";
import { TitleBar } from "@shopify/app-bridge-react";
import { PrivateDownload } from "../components/private-download";
import { formatRupees } from "../services/ledger/ledger";
import { pakistanReportPeriod } from "../services/report-period";
import { readCashPosition, readDeadStock, readExpenseReport, readPayables, readReceivables, readStockValuation } from "../services/reports.server";
import { businessReportKinds, parseDeadStockDays } from "../services/reports";
import type { BusinessReportKind } from "../services/reports";
import { requireStore } from "../services/store-access.server";
import { hasStorePermission } from "../services/store-roles";

const titles: Record<BusinessReportKind, string> = {
  receivables: "Receivables", payables: "Payables", cash: "Cash position", expenses: "Expenses", stock: "Stock valuation", "dead-stock": "Dead stock",
};
const rs = (minor: bigint) => formatRupees(minor);

export async function loader({ request }: LoaderFunctionArgs) {
  const { admin, session: { shop }, role } = await requireStore(request, "finance");
  const params = new URL(request.url).searchParams;
  const kind = (businessReportKinds as readonly string[]).includes(params.get("report") ?? "") ? (params.get("report") as BusinessReportKind) : "receivables";
  const period = pakistanReportPeriod(params.get("from"), params.get("to")) ?? pakistanReportPeriod(null, null)!;
  const days = parseDeadStockDays(params.get("days"));
  const base = { kind, from: period.from, to: period.to, days, isOwner: hasStorePermission(role, "owner"), error: null as string | null };
  try {
    if (kind === "receivables") {
      const r = await readReceivables(shop);
      return { ...base, headings: ["Type", "Party", "Balance"], rows: r.rows.map((x) => [x.kind, x.name, rs(x.netMinor)]),
        summary: [`Total receivable ${rs(r.totalMinor)}`, `Customers ${rs(r.customersMinor)}`, `Couriers ${rs(r.couriersMinor)}`] };
    }
    if (kind === "payables") {
      const r = await readPayables(shop);
      return { ...base, headings: ["Supplier", "Billed", "Paid", "Outstanding", "Overdue", "Next due"],
        rows: r.rows.map((x) => [x.name, rs(x.billedMinor), rs(x.paidMinor), rs(x.outstandingMinor), rs(x.overdueMinor), x.nextDueOn ?? "-"]),
        summary: [`Total payable ${rs(r.totalMinor)}`, `Overdue ${rs(r.overdueMinor)}`] };
    }
    if (kind === "cash") {
      const r = await readCashPosition(shop);
      return { ...base, headings: ["Account", "Balance"], rows: Object.entries(r.position).map(([account, minor]) => [account, rs(minor)]), summary: [`Total ${rs(r.totalMinor)}`] };
    }
    if (kind === "expenses") {
      const r = await readExpenseReport(shop, period);
      return { ...base, headings: ["Month", "Category", "Total"], rows: r.lines.map((x) => [x.month, x.category, rs(x.totalMinor)]),
        summary: [`Total ${rs(r.totalMinor)}`, ...r.byCategory.slice(0, 5).map(([name, minor]) => `${name} ${rs(minor)}`)] };
    }
    if (kind === "stock") {
      const r = await readStockValuation(admin, shop);
      return { ...base, headings: ["Item", "SKU", "Units", "Unit cost", "Value"],
        rows: [...r.valued.map((x) => [x.label, x.sku ?? "-", x.quantity, rs(x.unitCostMinor), rs(x.valueMinor)]),
          ...r.unknownCost.map((x) => [x.label, x.sku ?? "-", x.quantity, "Cost unknown", "-"])],
        summary: [`Stock value ${rs(r.totalMinor)} (${r.unitsValued} units)`, `${r.unitsUnknown} units have no known cost and are not valued`,
          ...(r.truncated ? ["Only the first 1,000 inventory items were read."] : [])] };
    }
    const r = await readDeadStock(admin, shop, days);
    return { ...base, headings: ["Item", "SKU", "Units on hand", "Last sold"],
      rows: r.dead.map((x) => [x.label, x.sku ?? "-", x.quantity, x.lastSoldAt ? x.lastSoldAt.toISOString().slice(0, 10) : "Never"]),
      summary: [`${r.units} units in stock with no sale in ${days} days`, ...(r.unmatched.length ? [`${r.unmatched.length} items without a SKU could not be checked`] : []),
        ...(r.truncated ? ["Only the first 1,000 inventory items were read."] : [])] };
  } catch (error) {
    if (error instanceof Response) throw error;
    return { ...base, headings: [] as string[], rows: [] as (string | number)[][], summary: [] as string[], error: "Shopify inventory is unavailable right now. Try again." };
  }
}

export default function BusinessReports() {
  const result = useLoaderData<typeof loader>();
  const query = `report=${result.kind}&from=${result.from}&to=${result.to}&days=${result.days}`;
  return (
    <Page>
      <TitleBar title="Business reports" />
      <BlockStack gap="400">
        <Card>
          <BlockStack gap="300">
            <InlineStack gap="300">
              {businessReportKinds.map((kind) => kind === result.kind
                ? <Text as="span" key={kind} fontWeight="bold">{titles[kind]}</Text>
                : <Link key={kind} to={`/app/reports/business?report=${kind}`}>{titles[kind]}</Link>)}
              <Link to="/app/reports">Operations reports</Link>
            </InlineStack>
            {result.kind === "expenses" && (
              <Form method="get">
                <input type="hidden" name="report" value="expenses" />
                <InlineStack gap="300" blockAlign="end">
                  <label>From <input name="from" type="date" defaultValue={result.from} required /></label>
                  <label>Through <input name="to" type="date" defaultValue={result.to} required /></label>
                  <Button submit>Apply dates</Button>
                </InlineStack>
              </Form>
            )}
            {result.kind === "dead-stock" && (
              <Form method="get">
                <input type="hidden" name="report" value="dead-stock" />
                <InlineStack gap="300" blockAlign="end">
                  <label>No sale in (days) <input name="days" type="number" min={7} max={730} defaultValue={result.days} /></label>
                  <Button submit>Apply</Button>
                </InlineStack>
              </Form>
            )}
            <PrivateDownload url={`/app/reports/business/export?${query}`} filename={`${result.kind}.csv`} label="Download CSV" />
          </BlockStack>
        </Card>
        {result.error && <Banner tone="warning">{result.error}</Banner>}
        <Card>
          <BlockStack gap="300">
            <Text as="h2" variant="headingMd">{titles[result.kind]}</Text>
            {result.summary.map((line) => <Text as="p" key={line}>{line}</Text>)}
            <DataTable columnContentTypes={result.headings.map(() => "text" as const)} headings={result.headings} rows={result.rows} />
          </BlockStack>
        </Card>
        {result.isOwner && (
          <Card>
            <BlockStack gap="200">
              <Text as="h2" variant="headingMd">Full data export</Text>
              <Text as="p">A ZIP of your ledger, cash book, expenses, purchasing and finance imports, with source ids and a manifest of digests. Owner only.</Text>
              <PrivateDownload url="/app/export-all" filename="shop-export.zip" label="Download full export (ZIP)" />
            </BlockStack>
          </Card>
        )}
      </BlockStack>
    </Page>
  );
}
