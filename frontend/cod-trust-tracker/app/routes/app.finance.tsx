import { randomUUID } from "node:crypto";
import { useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { Badge, Banner, Button, Card, Page, Text, BlockStack } from "@shopify/polaris";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { data, Form, Link, useActionData, useLoaderData, useNavigation } from "react-router";
import { PrivateDownload } from "../components/private-download";
import { requireStore } from "../services/store-access.server";
import { formatMinorUnits as money } from "../services/channel-money";
import { CsvInputError } from "../services/csv";
import { BANK_HEADERS, FinanceInputError, REMITTANCE_HEADERS } from "../services/finance";
import {
  createFinanceClose,
  financeField,
  importBankCredits,
  importRemittances,
  listFinanceCloses,
  loadFinanceWorkspace,
  openFinanceDispute,
  parseAllocationAmount,
  readFinanceCsvFile,
  readFinanceForm,
  resolveFinanceDispute,
  reverseAllocation,
  reviewAllocation,
} from "../services/finance.server";
import styles from "../styles/finance.module.css";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await requireStore(request, "finance");
  const params = new URL(request.url).searchParams;
  const selected = params.get("remittance")?.slice(0, 120) ?? null;
  const reference = params.get("reference")?.trim().slice(0, 120) ?? null;
  const today = new Date();
  const periodStart = new Date(today.getTime() - 29 * 86_400_000);
  const [workspace, closes] = await Promise.all([
    loadFinanceWorkspace(session.shop, selected, reference), listFinanceCloses(session.shop),
  ]);
  return {
    ...workspace, closes, closeRequestKey: randomUUID(),
    reference,
    exportFrom: periodStart.toISOString().slice(0, 10),
    exportTo: today.toISOString().slice(0, 10),
  };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { session, actorId } = await requireStore(request, "finance");
  const actor = { shop: session.shop, actorId };
  try {
    const form = await readFinanceForm(request);
    const field = (name: string, label: string, limit?: number) => financeField(form.get(name), label, limit);
    switch (form.get("intent")) {
      case "importRemittances": {
        const result = await importRemittances(actor, field("accountId", "Courier account"), await readFinanceCsvFile(form.get("file")));
        return { ok: true, message: `Imported ${result.batchCount} batch(es) and ${result.rowCount} statement row(s). ${result.repeatedRows} repeated row(s) were already recorded.` };
      }
      case "importBankCredits": {
        const result = await importBankCredits(actor, field("bankLabel", "Bank account label", 80), await readFinanceCsvFile(form.get("file")));
        return { ok: true, message: `Imported ${result.creditCount} bank credit(s). ${result.repeatedRows} repeated row(s) were already recorded.` };
      }
      case "exactAllocation":
      case "reviewAllocation": {
        const reviewed = form.get("intent") === "reviewAllocation";
        const review = {
          remittanceId: field("remittanceId", "Remittance"), bankCreditId: field("bankCreditId", "Bank credit"),
          requestKey: field("requestKey", "Review request"),
        };
        const saved = await reviewAllocation(actor, reviewed
          ? { ...review, method: "REVIEWED", amountMinor: parseAllocationAmount(form.get("amount")), note: field("note", "Evidence note", 500) }
          : { ...review, method: "EXACT" });
        return { ok: true, message: `Bank credit allocation saved.${saved?.khata ? ` Khata: ${saved.khata}.` : ""}` };
      }
      case "reverseAllocation":
      {
        const undone = await reverseAllocation(actor, field("allocationId", "Allocation"), field("reason", "Reversal reason", 500));
        return { ok: true, message: `Allocation reversed and both remaining balances updated.${undone?.khata ? ` Khata: ${undone.khata}.` : ""}` };
      }
      case "closePeriod":
        await createFinanceClose(actor, {
          requestKey: field("requestKey", "Close request"), from: field("from", "Start date", 10),
          to: field("to", "End date", 10), currency: field("currency", "Currency", 3).toUpperCase(),
          note: field("note", "Reviewer note", 500),
        });
        return { ok: true, message: "Finance close snapshot saved." };
      case "openDispute":
        await openFinanceDispute(actor, field("remittanceId", "Remittance"), field("reference", "Case reference"), field("reason", "Dispute reason", 500));
        return { ok: true, message: "Payout dispute opened." };
      case "resolveDispute":
        await resolveFinanceDispute(actor, field("disputeId", "Dispute"), field("resolution", "Resolution", 500));
        return { ok: true, message: "Dispute resolution recorded." };
      default:
        throw new FinanceInputError("Choose a finance action.");
    }
  } catch (error) {
    if (error instanceof FinanceInputError || error instanceof CsvInputError) {
      return data({ ok: false, message: error.message }, { status: 400 });
    }
    throw error;
  }
};

function FinanceTable({ caption, headings, children }: { caption: string; headings: string[]; children: ReactNode }) {
  return (
    <div className={styles.table}>
      <table>
        <caption>{caption}</caption>
        <thead><tr>{headings.map((heading) => <th key={heading} scope="col">{heading}</th>)}</tr></thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

function CsvTemplate({ title, headers, example }: { title: string; headers: readonly string[]; example: string }) {
  const sample = `${headers.join(",")}\n${example}\n`;
  return (
    <details className={styles.details}>
      <summary>{title} CSV template</summary>
      <a href={`data:text/csv;charset=utf-8,${encodeURIComponent(sample)}`} download={`${title.toLowerCase().replaceAll(" ", "-")}-template.csv`}>
        Download sample
      </a>
      <pre className={styles.sample}>{sample}</pre>
    </details>
  );
}

async function downloadFinanceCsv(query: URLSearchParams, filename: string) {
  const response = await fetch(`/app/finance/export?${query}`, { headers: { Accept: "text/csv" } });
  if (!response.ok || !response.headers.get("content-type")?.startsWith("text/csv")) {
    throw new Error(response.status === 400 ? await response.text() : "The export could not be downloaded. Try again.");
  }
  const url = URL.createObjectURL(await response.blob());
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

function LedgerExport({ from, to }: { from: string; to: string }) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const query = new URLSearchParams({ from: String(form.get("from")), to: String(form.get("to")) });
    setPending(true);
    setError(null);
    try {
      await downloadFinanceCsv(query, `finance-${query.get("from")}-${query.get("to")}.csv`);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "The export could not be downloaded. Try again.");
    } finally {
      setPending(false);
    }
  }

  return (
    <Card>
      <BlockStack gap="200">
        <Text as="h2" variant="headingMd">Finance export</Text>
        <Text as="p">Download remittances, credits, review evidence and open disputes for the selected period.</Text>
        {error && <Banner tone="critical"><p>{error}</p></Banner>}
        <form className={`${styles.form} ${styles.inlineForm}`} onSubmit={submit}>
          <label>From <input type="date" name="from" defaultValue={from} required /></label>
          <label>Through <input type="date" name="to" defaultValue={to} required /></label>
          <Button submit loading={pending}>Export CSV</Button>
        </form>
      </BlockStack>
    </Card>
  );
}

type SavedClose = Awaited<ReturnType<typeof loader>>["closes"][number];

function FinanceCloses({ from, to, requestKey, closes, pending }: {
  from: string; to: string; requestKey: string; closes: SavedClose[]; pending: boolean;
}) {
  const [downloading, setDownloading] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function download(close: SavedClose) {
    setDownloading(close.id);
    setError(null);
    try {
      await downloadFinanceCsv(new URLSearchParams({ close: close.id }), `finance-close-${close.from}-${close.to}-${close.currency}.csv`);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "The close could not be downloaded. Try again.");
    } finally {
      setDownloading(null);
    }
  }

  return (
    <Card>
      <BlockStack gap="300">
        <Text as="h2" variant="headingMd">Period close snapshots</Text>
        <Text as="p">Save reviewed totals for a currency and period. Include any outstanding discrepancies in the reviewer note. Later corrections can be captured in a new snapshot.</Text>
        {error && <Banner tone="critical"><p>{error}</p></Banner>}
        <Form method="post" className={styles.form}>
          <input type="hidden" name="intent" value="closePeriod" />
          <input type="hidden" name="requestKey" value={requestKey} />
          <div className={styles.inlineForm}>
            <label>From <input name="from" type="date" defaultValue={from} required /></label>
            <label>Through <input name="to" type="date" defaultValue={to} required /></label>
            <label>Currency <input name="currency" defaultValue="PKR" maxLength={3} pattern="[A-Za-z]{3}" required /></label>
          </div>
          <label>Reviewer note <input name="note" maxLength={500} required /></label>
          <Button submit disabled={pending}>Save close snapshot</Button>
        </Form>
        {closes.length > 0 && (
          <FinanceTable caption="Saved closes" headings={["Period", "Courier net", "Bank verified", "Open to verify", "Review"]}>
            {closes.map((close) => (
              <tr key={close.id}>
                <td>{close.from} to {close.to}<br />{close.currency}</td>
                <td>{money(close.totals.declaredNetMinor, close.currency)}</td>
                <td>{money(close.totals.bankVerifiedMinor, close.currency)}</td>
                <td>{money(close.totals.openToVerifyMinor, close.currency)}</td>
                <td>
                  <details className={styles.details}>
                    <summary>{close.createdAt.slice(0, 10)} · {close.actorId}</summary>
                    <p>{close.note}</p>
                    <p>Reported collections {money(close.totals.collectedMinor, close.currency)}</p>
                    <p>Recorded deductions {money(close.totals.deductionsMinor, close.currency)}</p>
                    <p>Net adjustments {money(close.totals.adjustmentMinor, close.currency)}</p>
                    <p>Bank credits booked in period {money(close.totals.bankCreditsMinor, close.currency)}</p>
                    <p>Unallocated from those credits {money(close.totals.unallocatedCreditsMinor, close.currency)}</p>
                    <p>Open disputes {close.totals.openDisputes}</p>
                    <p>Snapshot SHA-256 {close.snapshotDigest}</p>
                    <Button onClick={() => void download(close)} loading={downloading === close.id} disabled={downloading !== null && downloading !== close.id}>Download snapshot CSV</Button>
                    <PrivateDownload url={`/app/finance/accountant-export?close=${encodeURIComponent(close.id)}`} filename={`accountant-pack-${close.from}-${close.to}-${close.currency}.zip`} label="Download accountant pack" />
                  </details>
                </td>
              </tr>
            ))}
          </FinanceTable>
        )}
      </BlockStack>
    </Card>
  );
}

function RemittanceReview({ detail, pending }: {
  detail: NonNullable<Awaited<ReturnType<typeof loader>>["detail"]>;
  pending: boolean;
}) {
  const reviewable = BigInt(detail.remainingMinor) > 0n;
  return (
    <Card>
      <BlockStack gap="400">
        <Text as="h2" variant="headingLg">Remittance {detail.batchReference}</Text>
        <Text as="p">
          {detail.accountLabel} · {detail.payoutDate} · Net {money(detail.netMinor, detail.currency)} ·
          Bank verified {money(detail.allocatedMinor, detail.currency)} · Remaining {money(detail.remainingMinor, detail.currency)}
        </Text>
        <Text as="p" tone="subdued" breakWord>
          Source SHA-256 {detail.source.digest} · Imported {detail.source.importedAt.slice(0, 10)} by {detail.source.actorId}
        </Text>
        {detail.exactCredit && (
          <Form method="post" className={styles.form}>
            <input type="hidden" name="intent" value="exactAllocation" />
            <input type="hidden" name="remittanceId" value={detail.id} />
            <input type="hidden" name="bankCreditId" value={detail.exactCredit.id} />
            <input type="hidden" name="requestKey" value={detail.exactKey} />
            <Text as="p">Credit {detail.exactCredit.creditReference} from {detail.exactCredit.bankLabel} has the same payout reference, currency and amount.</Text>
            <Button submit disabled={pending}>Approve exact match</Button>
          </Form>
        )}
        {reviewable && (
          <details className={styles.details} open={!detail.exactCredit}>
            <summary>Review and allocate a credit</summary>
            {detail.usableCredits.length === 0 ? <p>Import a bank credit in {detail.currency}, or search its exact reference to locate an older credit.</p> : (
              <Form method="post" className={styles.form}>
                <input type="hidden" name="intent" value="reviewAllocation" />
                <input type="hidden" name="remittanceId" value={detail.id} />
                <input type="hidden" name="requestKey" value={detail.reviewKey} />
                <label>Bank credit
                  <select name="bankCreditId" defaultValue="" required>
                    <option value="" disabled>Choose a credit</option>
                    {detail.usableCredits.map((credit) => (
                      <option key={credit.id} value={credit.id}>
                        {credit.creditReference} · {credit.bankLabel} · {money(credit.remainingMinor, credit.currency)} available
                      </option>
                    ))}
                  </select>
                </label>
                <label>Amount in minor units <input name="amount" inputMode="numeric" pattern="[1-9][0-9]*" maxLength={19} required /></label>
                <label>Evidence note <input name="note" maxLength={500} required /></label>
                <Button submit disabled={pending}>Save reviewed allocation</Button>
              </Form>
            )}
          </details>
        )}
        <FinanceTable caption="Courier statement rows" headings={["Source record", "Order / parcel", "Expected COD", "Reported collection", "Deductions", "Adjustment", "Net", "Shipment check"]}>
          {detail.rows.map((row) => (
            <tr key={row.id}>
              <td>{row.sourceLine} · {row.rowReference}</td>
              <td>
                {row.orderId && <><Link to={`/app/orders?order=${encodeURIComponent(row.orderId)}`}>{row.order}</Link>{" · "}</>}
                {row.shipmentId ? <Link to={`/app/shipments?shipment=${encodeURIComponent(row.shipmentId)}`}>{row.trackingNumber}</Link> : row.trackingNumber}
              </td>
              <td>{row.expectedMinor !== null && row.shipmentCurrency ? money(row.expectedMinor, row.shipmentCurrency) : "—"}</td>
              <td>{money(row.collectedMinor, detail.currency)}</td>
              <td>{row.deductions.length ? (
                <details className={styles.details}>
                  <summary>{money(row.deductionsMinor, detail.currency)}</summary>
                  <ul>{row.deductions.map(({ label, amountMinor }) => <li key={label}>{label} · {money(amountMinor, detail.currency)}</li>)}</ul>
                </details>
              ) : money(row.deductionsMinor, detail.currency)}</td>
              <td>{money(row.adjustmentMinor, detail.currency)}</td>
              <td>{money(row.netMinor, detail.currency)}</td>
              <td>{row.shipmentStatus === null ? "No matching consignment" : row.diffMinor === null ? "Currency differs" : row.diffMinor !== "0"
                ? `${money(row.diffMinor, detail.currency)} collection difference` : row.shipmentStatus}</td>
            </tr>
          ))}
        </FinanceTable>
        {detail.allocations.length > 0 && (
          <FinanceTable caption="Allocation and reversal history" headings={["Bank source", "Amount", "Review evidence", "Current status"]}>
            {detail.allocations.map((allocation) => (
              <tr key={allocation.id}>
                <td>
                  {allocation.bankLabel} · {allocation.creditReference}
                  <details className={styles.details}><summary>Import evidence</summary><p>Record {allocation.sourceLine} · SHA-256 {allocation.bankDigest}</p></details>
                </td>
                <td>{money(allocation.amountMinor, detail.currency)}</td>
                <td>{allocation.note}<br />{allocation.actorId} · {allocation.createdAt}</td>
                <td>{allocation.reversedAt
                  ? <>Reversed by {allocation.reversedBy} on {allocation.reversedAt}<br />{allocation.reversalReason}</>
                  : <details className={styles.details}>
                    <summary>Active allocation</summary>
                    <Form method="post" className={styles.form}>
                      <input type="hidden" name="intent" value="reverseAllocation" />
                      <input type="hidden" name="allocationId" value={allocation.id} />
                      <label>Reversal reason <input name="reason" maxLength={500} required /></label>
                      <Button submit disabled={pending}>Reverse allocation</Button>
                    </Form>
                  </details>}
                </td>
              </tr>
            ))}
          </FinanceTable>
        )}
        <details className={styles.details}>
          <summary>Open a payout dispute</summary>
          <Form method="post" className={styles.form}>
            <input type="hidden" name="intent" value="openDispute" />
            <input type="hidden" name="remittanceId" value={detail.id} />
            <label>Case reference <input name="reference" maxLength={120} required /></label>
            <label>Dispute reason <input name="reason" maxLength={500} required /></label>
            <Button submit disabled={pending}>Open dispute</Button>
          </Form>
        </details>
        {detail.disputes.length > 0 && (
          <FinanceTable caption="Payout disputes" headings={["Case reference", "Reason", "Status"]}>
            {detail.disputes.map((dispute) => (
              <tr key={dispute.id}>
                <td>{dispute.reference}</td>
                <td>{dispute.reason}<br />Opened {dispute.openedAt.slice(0, 10)} by {dispute.openedBy}</td>
                <td>{dispute.resolvedAt
                  ? <>Resolved {dispute.resolvedAt.slice(0, 10)} by {dispute.resolvedBy}<br />{dispute.resolution}</>
                  : <Form method="post" className={styles.form}>
                    <input type="hidden" name="intent" value="resolveDispute" />
                    <input type="hidden" name="disputeId" value={dispute.id} />
                    <label>Resolution <input name="resolution" maxLength={500} required /></label>
                    <Button submit disabled={pending}>Resolve dispute</Button>
                  </Form>}
                </td>
              </tr>
            ))}
          </FinanceTable>
        )}
      </BlockStack>
    </Card>
  );
}

export default function Finance() {
  const { accounts, batches, credits, detail, reference, exportFrom, exportTo, outstanding, closes, closeRequestKey } = useLoaderData<typeof loader>();
  const result = useActionData<typeof action>();
  const pending = useNavigation().state !== "idle";
  const remitSample = "PAY-2026-001,2026-11-20,TRANSFER-001,PKR,ROW-001,CN-001,125000,9000,1000,2500,2500,1300,0,108700";
  const bankSample = "BANK-001,2026-11-21,TRANSFER-001,PKR,108700";

  return (
    <Page fullWidth title="Finance" subtitle="Verify courier remittances against bank credits and review open differences." secondaryActions={[
      { content: "Courier invoices", url: "/app/courier-invoices" },
      { content: "Khata", url: "/app/khata" },
    ]}>
      <BlockStack gap="400">
        {result && <Banner tone={result.ok ? "success" : "critical"}><p>{result.message}</p></Banner>}
        <div className={styles.columns}>
          <Card>
            <Text as="h2" variant="headingMd">Import courier remittances</Text>
            <Text as="p">Include every row in each payout batch. Enter amounts in minor units and use the courier’s original references.</Text>
            <CsvTemplate title="Courier remittance" headers={REMITTANCE_HEADERS} example={remitSample} />
            <Form method="post" encType="multipart/form-data" className={styles.form}>
              <input type="hidden" name="intent" value="importRemittances" />
              <label>Courier account
                <select name="accountId" defaultValue="" required>
                  <option value="" disabled>Choose a courier account</option>
                  {accounts.map((account) => <option key={account.id} value={account.id}>{account.label} · {account.provider}</option>)}
                </select>
              </label>
              <label>Statement CSV <input name="file" type="file" accept=".csv,text/csv" required /></label>
              <Button submit disabled={pending || accounts.length === 0}>Import statement</Button>
            </Form>
            {accounts.length === 0 && <Text as="p" tone="subdued">Add a courier account before importing a statement.</Text>}
          </Card>
          <Card>
            <Text as="h2" variant="headingMd">Import bank credits</Text>
            <Text as="p">Include only relevant credits. Keep the same label for this account on later imports.</Text>
            <CsvTemplate title="Bank credits" headers={BANK_HEADERS} example={bankSample} />
            <Form method="post" encType="multipart/form-data" className={styles.form}>
              <input type="hidden" name="intent" value="importBankCredits" />
              <label>Bank account label <input name="bankLabel" placeholder="Main PKR account" maxLength={80} required /></label>
              <label>Credits CSV <input name="file" type="file" accept=".csv,text/csv" required /></label>
              <Button submit disabled={pending}>Import credits</Button>
            </Form>
          </Card>
        </div>
        <Card>
          <Form method="get" className={`${styles.form} ${styles.inlineForm}`}>
            {detail && <input type="hidden" name="remittance" value={detail.id} />}
            <label>Search exact batch, payout or bank reference <input name="reference" defaultValue={reference ?? ""} maxLength={120} /></label>
            <Button submit>Search</Button>
            {reference && <Link to={detail ? `?remittance=${encodeURIComponent(detail.id)}` : "/app/finance"}>Clear search</Link>}
          </Form>
          <div className={styles.columns}>
            <FinanceTable caption="Recent courier remittances" headings={["Batch", "Payout date", "Net", "Bank verified", "Status"]}>
              {batches.length === 0 && <tr><td colSpan={5}>No remittances found.</td></tr>}
              {batches.map((batch) => (
                <tr key={batch.id}>
                  <td><Link to={`?${new URLSearchParams({ remittance: batch.id, ...(reference ? { reference } : {}) })}`}>{batch.batchReference}</Link><br />{batch.accountLabel}</td>
                  <td>{batch.payoutDate}</td>
                  <td>{money(batch.netMinor, batch.currency)}</td>
                  <td>{money(batch.allocatedMinor, batch.currency)}</td>
                  <td>{BigInt(batch.netMinor) <= 0n ? <Badge tone="attention">Adjustment</Badge>
                    : batch.remainingMinor === "0" ? <Badge tone="success">Bank verified</Badge>
                    : <Badge tone="attention">{batch.allocatedMinor === "0" ? "Open" : "Partially allocated"}</Badge>}</td>
                </tr>
              ))}
            </FinanceTable>
            <FinanceTable caption="Recent bank credits" headings={["Credit", "Booked date", "Amount", "Available"]}>
              {credits.length === 0 && <tr><td colSpan={4}>No bank credits found.</td></tr>}
              {credits.map((credit) => (
                <tr key={credit.id}>
                  <td>{credit.creditReference}<br />{credit.bankLabel}</td>
                  <td>{credit.bookedDate}</td>
                  <td>{money(credit.amountMinor, credit.currency)}</td>
                  <td>{money(credit.remainingMinor, credit.currency)}</td>
                </tr>
              ))}
            </FinanceTable>
          </div>
        </Card>
        {detail && <RemittanceReview detail={detail} pending={pending} />}
        {outstanding.length > 0 && (
          <Card>
            <FinanceTable caption="Delivered COD parcels without a statement row" headings={["Order / parcel", "Courier account", "Delivery date", "Expected COD"]}>
              {outstanding.map((shipment) => (
                <tr key={shipment.id}>
                  <td>{shipment.orderName} · <Link to={`/app/shipments?shipment=${encodeURIComponent(shipment.id)}`}>{shipment.trackingNumber}</Link></td>
                  <td>{shipment.accountLabel}</td>
                  <td>{shipment.statusAt}</td>
                  <td>{money(shipment.codMinor, shipment.currency)}</td>
                </tr>
              ))}
            </FinanceTable>
          </Card>
        )}
        <FinanceCloses from={exportFrom} to={exportTo} requestKey={closeRequestKey} closes={closes} pending={pending} />
        <LedgerExport from={exportFrom} to={exportTo} />
      </BlockStack>
    </Page>
  );
}
