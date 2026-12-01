import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { Form, Link, useActionData, useLoaderData } from "react-router";
import { Button } from "@shopify/polaris";
import "../styles/print-labels.css";
import { displayMinorUnits } from "../services/channel-money";
import { connectorForAccount } from "../services/logistics/courier-accounts.server";
import { CourierRequestError } from "../services/couriers/http.server";
import { courierProvider, hasCapability } from "../services/couriers/providers";
import { loadsheetDetail } from "../services/dispatch/dispatch.server";
import { loadsheetTotals } from "../services/dispatch/scan";
import { LogisticsInputError, textField } from "../services/logistics/inputs";
import { requireStore } from "../services/store-access.server";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { session } = await requireStore(request, "warehouse");
  const detail = await loadsheetDetail(session.shop, params.id ?? "");
  if (!detail) throw new Response("Loadsheet not found.", { status: 404 });
  const totals = loadsheetTotals(detail.items);
  return {
    number: detail.sheet.number, provider: courierProvider(detail.sheet.provider).name,
    accountLabel: detail.account?.label ?? "",
    createdAt: detail.sheet.createdAt, closedAt: detail.sheet.closedAt, handedOverTo: detail.sheet.handedOverTo, note: detail.sheet.note,
    courierLoadsheet: hasCapability(detail.sheet.provider, "loadsheet") && Boolean(detail.sheet.closedAt),
    items: detail.items.map((item) => ({
      shipmentId: item.shipmentId, trackingNumber: item.trackingNumber, orderName: item.orderName, city: item.city,
      pieces: item.pieces, cod: displayMinorUnits(item.codMinor.toString(), "PKR"),
    })),
    count: totals.count, pieces: totals.pieces, cod: displayMinorUnits(totals.codMinor.toString(), "PKR"),
  };
}

/** Courier-generated loadsheet PDF, for couriers whose connector supports it. */
export async function action({ request, params }: ActionFunctionArgs) {
  const { session } = await requireStore(request, "warehouse");
  const form = await request.formData();
  if (textField(form, "intent") !== "courier_loadsheet") return { error: "Choose a valid action." };
  try {
    const detail = await loadsheetDetail(session.shop, params.id ?? "");
    if (!detail?.account) throw new LogisticsInputError("Loadsheet not found.");
    const connector = connectorForAccount(detail.account, "loadsheet");
    const result = await connector.loadsheet?.(detail.items.map((item) => item.trackingNumber));
    if (!result) throw new LogisticsInputError("This courier does not provide loadsheets through the app.");
    return new Response(result.pdf, {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="${detail.sheet.number}-courier.pdf"`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    if (error instanceof LogisticsInputError || error instanceof CourierRequestError) return { error: error.message };
    throw error;
  }
}

export default function LoadsheetPage() {
  const sheet = useLoaderData<typeof loader>();
  const result = useActionData<typeof action>() as { error?: string } | undefined;
  const stamp = (value: string | Date) => new Intl.DateTimeFormat("en-PK", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Karachi" }).format(new Date(value));
  return (
    <div style={{ maxWidth: "210mm", margin: "0 auto", padding: "1rem", background: "#fff", color: "#000" }}>
      <div className="no-print label-toolbar">
        <Button variant="primary" onClick={() => window.print()}>Print loadsheet</Button>
        {sheet.courierLoadsheet ? (
          <Form method="post" reloadDocument>
            <input type="hidden" name="intent" value="courier_loadsheet" />
            <Button submit>Generate courier loadsheet</Button>
          </Form>
        ) : null}
        <Link to="/app/dispatch">Back to dispatch</Link>
        {result?.error ? <strong role="alert">{result.error}</strong> : null}
      </div>
      <h1>Loadsheet {sheet.number}</h1>
      <p>
        Courier: {sheet.provider}{sheet.accountLabel ? ` (${sheet.accountLabel})` : ""}<br />
        Created: {stamp(sheet.createdAt)}<br />
        {sheet.closedAt ? <>Dispatched: {stamp(sheet.closedAt)}<br /></> : <strong>Open. Not yet dispatched.<br /></strong>}
        {sheet.handedOverTo ? <>Handed over to: {sheet.handedOverTo}<br /></> : null}
        {sheet.note ? <>Note: {sheet.note}</> : null}
      </p>
      <table style={{ width: "100%", borderCollapse: "collapse" }}>
        <thead>
          <tr>{["#", "CN", "Order", "City", "Pieces", "COD"].map((head) => <th key={head} style={{ border: "1px solid #000", padding: "2px 6px", textAlign: "left" }}>{head}</th>)}</tr>
        </thead>
        <tbody>
          {sheet.items.map((item, index) => (
            <tr key={item.shipmentId}>
              {[index + 1, item.trackingNumber, item.orderName, item.city || "", item.pieces, item.cod].map((value, cell) => (
                <td key={cell} style={{ border: "1px solid #000", padding: "2px 6px" }}>{value}</td>
              ))}
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <th colSpan={4} style={{ border: "1px solid #000", padding: "2px 6px", textAlign: "right" }}>Total: {sheet.count} parcels</th>
            <th style={{ border: "1px solid #000", padding: "2px 6px", textAlign: "left" }}>{sheet.pieces}</th>
            <th style={{ border: "1px solid #000", padding: "2px 6px", textAlign: "left" }}>{sheet.cod}</th>
          </tr>
        </tfoot>
      </table>
      <div style={{ display: "flex", justifyContent: "space-between", marginTop: "30mm", gap: "20mm" }}>
        <div style={{ flex: 1, borderTop: "1px solid #000", paddingTop: 4 }}>Courier rider: name, signature, date</div>
        <div style={{ flex: 1, borderTop: "1px solid #000", paddingTop: 4 }}>Merchant: name, signature, date</div>
      </div>
    </div>
  );
}
