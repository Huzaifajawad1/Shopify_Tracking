import { Banner, BlockStack, Button, Card, Page, Text } from "@shopify/polaris";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { data, Form, Link, useActionData, useLoaderData, useNavigation } from "react-router";
import { formatMinorUnits } from "../services/channel-money";
import { pakistanOrderDay, parseSkuUnitCost, SKU_COST_HEADERS } from "../services/costs";
import { importSkuUnitCosts, loadOrderContributionReport, loadSkuCosts, saveSkuUnitCost } from "../services/costs.server";
import { CsvInputError } from "../services/csv";
import { FinanceInputError } from "../services/finance";
import { financeField, readFinanceCsvFile, readFinanceForm } from "../services/finance.server";
import { requireStore } from "../services/store-access.server";
import styles from "../styles/finance.module.css";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await requireStore(request, "finance");
  const params = new URL(request.url).searchParams;
  const now = new Date();
  const today = pakistanOrderDay(now);
  const from = params.get("from")?.slice(0, 10) || pakistanOrderDay(new Date(now.getTime() - 13 * 86_400_000));
  const to = params.get("to")?.slice(0, 10) || today;
  const currency = (params.get("currency") ?? "PKR").slice(0, 3).toUpperCase();
  const page = Number(params.get("page") ?? 1);
  const sku = params.get("sku")?.trim().slice(0, 120) || null;
  const [catalog, results] = await Promise.all([
    loadSkuCosts(session.shop, sku),
    loadOrderContributionReport(session.shop, from, to, currency, page).then(
      (report) => ({ report, reportError: null }),
      (error: unknown) => {
        if (error instanceof FinanceInputError) return { report: null, reportError: error.message };
        throw error;
      },
    ),
  ]);
  return { ...results, catalog, today, from, to, currency, page, sku };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { session, actorId } = await requireStore(request, "finance");
  const actor = { shop: session.shop, actorId };
  try {
    const form = await readFinanceForm(request);
    switch (form.get("intent")) {
      case "recordCost": {
        const input = parseSkuUnitCost(
          financeField(form.get("sku"), "SKU"), financeField(form.get("currency"), "Currency", 3).toUpperCase(),
          financeField(form.get("effective"), "Effective date", 10), financeField(form.get("amount"), "Unit cost", 19),
        );
        const note = form.get("correctionReason");
        const reason = typeof note === "string" && note.trim() ? financeField(note, "Correction reason", 500) : undefined;
        const result = await saveSkuUnitCost(actor, input, reason);
        return { ok: true, message: result === "recorded" ? "SKU unit cost saved." : result === "corrected" ? "SKU unit cost corrected. The previous value is in the audit trail." : "This SKU cost is already recorded." };
      }
      case "importCosts": {
        const result = await importSkuUnitCosts(actor, await readFinanceCsvFile(form.get("file")));
        return { ok: true, message: `Saved ${result.added} SKU cost record(s). ${result.repeated} matching record(s) were already saved.` };
      }
      default:
        throw new FinanceInputError("Choose a SKU cost action.");
    }
  } catch (error) {
    if (error instanceof FinanceInputError || error instanceof CsvInputError) {
      return data({ ok: false, message: error.message }, { status: 400 });
    }
    throw error;
  }
};

function amount(value: string | null, currency: string) {
  return value === null ? "—" : formatMinorUnits(value, currency);
}

export default function Costs() {
  const { report, reportError, catalog, today, from, to, currency, page, sku } = useLoaderData<typeof loader>();
  const feedback = useActionData<typeof action>();
  const busy = useNavigation().state !== "idle";
  const sample = `${SKU_COST_HEADERS.join(",")}\nSKU-001,PKR,${today},125000\n`;
  const pageLink = (value: number) => `?${new URLSearchParams({ from, to, currency, page: String(value), ...(sku ? { sku } : {}) })}`;

  return (
    <Page title="Product costs" subtitle="Maintain unit costs and review order contribution evidence." fullWidth>
      <BlockStack gap="400">
        {feedback && <Banner tone={feedback.ok ? "success" : "critical"}><p>{feedback.message}</p></Banner>}
        <div className={styles.columns}>
          <Card>
            <Text as="h2" variant="headingMd">Record a unit cost</Text>
            <Text as="p">Apply a unit cost from its effective date in Pakistan Standard Time. Use the SKU on the Shopify order line.</Text>
            <Form method="post" className={styles.form}>
              <input name="intent" type="hidden" value="recordCost" />
              <label>SKU <input name="sku" maxLength={120} required /></label>
              <div className={styles.inlineForm}>
                <label>Currency <input name="currency" maxLength={3} pattern="[A-Za-z]{3}" defaultValue="PKR" required /></label>
                <label>Effective date <input name="effective" type="date" defaultValue={today} required /></label>
                <label>Unit cost in minor units <input name="amount" inputMode="numeric" pattern="[0-9]+" maxLength={15} required /></label>
              </div>
              <label>Reason for a same-date correction <input name="correctionReason" maxLength={500} /></label>
              <Button submit disabled={busy}>Save cost</Button>
            </Form>
          </Card>
          <Card>
            <Text as="h2" variant="headingMd">Import costs from CSV</Text>
            <Text as="p">Enter unit costs in minor units, such as 125000 paisa for PKR 1,250.00. Conflicting records require a manual correction.</Text>
            <details className={styles.details}>
              <summary>SKU cost CSV template</summary>
              <a download="sku-cost-template.csv" href={`data:text/csv;charset=utf-8,${encodeURIComponent(sample)}`}>Download sample</a>
              <pre className={styles.sample}>{sample}</pre>
            </details>
            <Form method="post" encType="multipart/form-data" className={styles.form}>
              <input name="intent" type="hidden" value="importCosts" />
              <label>Cost CSV <input name="file" type="file" accept=".csv,text/csv" required /></label>
              <Button submit disabled={busy}>Import costs</Button>
            </Form>
          </Card>
        </div>
        <Card>
          <BlockStack gap="300">
            <Text as="h2" variant="headingMd">Saved SKU costs</Text>
            <Form method="get" className={`${styles.form} ${styles.inlineForm}`}>
              <input name="from" type="hidden" value={from} />
              <input name="to" type="hidden" value={to} />
              <input name="currency" type="hidden" value={currency} />
              <label>Find an exact SKU <input name="sku" maxLength={120} defaultValue={sku ?? ""} /></label>
              <Button submit>Search</Button>
              {sku && <Link to={`?${new URLSearchParams({ from, to, currency })}`}>Clear search</Link>}
            </Form>
            <div className={styles.table}>
              <table>
                <caption>{sku ? `Costs for ${sku}` : "Recently saved costs"}</caption>
                <thead><tr>{["SKU", "Effective date", "Unit cost", "Source"].map((heading) => <th key={heading} scope="col">{heading}</th>)}</tr></thead>
                <tbody>
                  {catalog.length === 0 && <tr><td colSpan={4}>No cost records found.</td></tr>}
                  {catalog.map((cost) => (
                    <tr key={JSON.stringify([cost.sku, cost.currency, cost.effectiveDate])}>
                      <td>{cost.sku}</td><td>{cost.effectiveDate}</td><td>{amount(cost.unitCostMinor, cost.currency)}</td>
                      <td>{cost.source === "CSV" && cost.sourceDigest ? <details className={styles.details}><summary>CSV</summary><p>Source SHA-256 {cost.sourceDigest}</p></details> : "Manual"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </BlockStack>
        </Card>
        <Card>
          <BlockStack gap="300">
            <Text as="h2" variant="headingMd">Order contribution report</Text>
            <Text as="p">The gross item estimate uses original Shopify item prices multiplied by current quantities, less SKU costs effective on the order date. Discounts, tax treatment, payment fees, shipping costs and overhead are outside this estimate. The Shopify total and recorded courier charges appear separately.</Text>
            <Text as="p">Use Finance for cash confirmed by bank deposits. An estimate is unavailable when costs are missing or the records show changed quantities, a cancellation, refund or return.</Text>
            <Form method="get" className={`${styles.form} ${styles.inlineForm}`}>
              {sku && <input name="sku" type="hidden" value={sku} />}
              <label>From <input name="from" type="date" defaultValue={from} required /></label>
              <label>Through <input name="to" type="date" defaultValue={to} required /></label>
              <label>Currency <input name="currency" defaultValue={currency} maxLength={3} pattern="[A-Za-z]{3}" required /></label>
              <Button submit>Show orders</Button>
            </Form>
            {reportError && <Banner tone="critical"><p>{reportError}</p></Banner>}
            {report && (
              <>
                <div className={styles.table}>
                  <table>
                    <caption>Orders in {currency} · Page {page}</caption>
                    <thead><tr>{["Order", "Shopify total", "Gross items", "Known SKU costs", "Estimated gross item contribution", "Courier evidence"].map((heading) => <th key={heading} scope="col">{heading}</th>)}</tr></thead>
                    <tbody>
                      {report.lines.length === 0 && <tr><td colSpan={6}>No orders found in this period.</td></tr>}
                      {report.lines.map((row) => (
                        <tr key={row.id}>
                          <td>{row.name}<br />{row.orderDay}<br />{row.paymentMethod} · {row.paymentStatus}</td>
                          <td>{amount(row.orderTotalMinor, currency)}</td>
                          <td>{amount(row.grossItemsMinor, currency)}</td>
                          <td>
                            {amount(row.knownSkuCostMinor, currency)}<br />{row.costedLines}/{row.activeLines} lines priced
                            {row.costEvidence.length > 0 && <details className={styles.details}>
                              <summary>Cost evidence</summary>
                              <ul>{row.costEvidence.map((line) => <li key={line.id}>{line.sku || "Line without a SKU"} · {line.currentQuantity} unit(s) at {amount(line.unitCostMinor, currency)}{line.effectiveDate ? ` from ${line.effectiveDate}` : ""}</li>)}</ul>
                            </details>}
                          </td>
                          <td>{amount(row.estimatedContributionMinor, currency)}
                            {row.restrictions.length > 0 && <ul>{row.restrictions.map((reason) => <li key={reason}>{reason}</li>)}</ul>}
                            {row.missingSkus.length > 0 && <p>Missing {row.missingSkus.join(", ")}</p>}
                          </td>
                          <td>{row.coveredParcels}/{row.knownParcels} parcels in statements<br />
                            Freight and fees {amount(row.shippingChargesMinor, currency)}<br />
                            Tax lines {amount(row.recordedTaxMinor, currency)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className={styles.inlineForm}>
                  {page > 1 && <Link to={pageLink(page - 1)}>Previous 50 orders</Link>}
                  {report.hasMore && <Link to={pageLink(page + 1)}>Next 50 orders</Link>}
                </div>
              </>
            )}
          </BlockStack>
        </Card>
      </BlockStack>
    </Page>
  );
}
