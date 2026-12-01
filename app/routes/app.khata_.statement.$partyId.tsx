import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { Form, useActionData, useLoaderData } from "react-router";
import { PrivateDownload } from "../components/private-download";
import { createStatementShare, listStatementShares, loadStatementPdf, revokeStatementShare } from "../services/documents/statement-share.server";
import { hasStorePermission } from "../services/store-roles";
import { LedgerInputError, balanceLabel, formatMinor } from "../services/ledger/ledger";
import { loadStatement } from "../services/ledger/ledger.server";
import { financeReadPermission } from "../services/http/finance-read";
import { requireStore } from "../services/store-access.server";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { session, role } = await requireStore(request, financeReadPermission);
  const search = new URL(request.url).searchParams;
  if (search.get("format") === "pdf") {
    let pdf;
    try {
      pdf = await loadStatementPdf(session.shop, params.partyId ?? "", search.get("from"), search.get("to"));
    } catch (error) {
      if (error instanceof LedgerInputError) throw new Response(error.message, { status: 400 });
      throw error;
    }
    if (!pdf) throw new Response("Party not found.", { status: 404 });
    return new Response(new Uint8Array(pdf.bytes), { headers: {
      "Cache-Control": "private, no-store", "Content-Type": "application/pdf", "X-Content-Type-Options": "nosniff",
      "Content-Disposition": `attachment; filename="${pdf.filename}"`,
    } });
  }
  let statement;
  try {
    statement = await loadStatement(session.shop, params.partyId ?? "", search.get("from"), search.get("to"));
  } catch (error) {
    if (error instanceof LedgerInputError) throw new Response(error.message, { status: 400 });
    throw error;
  }
  if (!statement) throw new Response("Party not found.", { status: 404 });
  const canShare = hasStorePermission(role, "finance");
  return {
    canShare, shares: canShare ? await listStatementShares(session.shop, params.partyId ?? "") : [], partyId: params.partyId ?? "",
    merchant: statement.merchant, party: statement.party, from: statement.from, to: statement.to, today: statement.today,
    openingMinor: statement.openingMinor.toString(), closingMinor: statement.closingMinor.toString(),
    rows: statement.rows.map(({ entry, runningMinor }) => ({
      id: entry.id, date: entry.occurredOn, direction: entry.direction, amountMinor: entry.amountMinor.toString(),
      reference: entry.reference, note: entry.note, runningMinor: runningMinor.toString(),
    })),
  };
}

export async function action({ request, params }: ActionFunctionArgs) {
  const { session, actorId } = await requireStore(request, "finance");
  const form = await request.formData();
  const text = (name: string) => (typeof form.get(name) === "string" ? String(form.get(name)).trim() : "");
  try {
    if (text("intent") === "revoke") {
      await revokeStatementShare(session.shop, text("shareId").slice(0, 60));
      return { message: "Link revoked.", url: null, whatsapp: null };
    }
    const days = Number(text("days") || 7);
    const share = await createStatementShare(
      { shop: session.shop, actorId },
      { partyId: params.partyId ?? "", from: text("from") || null, to: text("to") || null, days },
    );
    const url = new URL(`/statement/${share.token}`, new URL(process.env.SHOPIFY_APP_URL || request.url).origin).toString();
    const message = `Your statement of account: ${url}`;
    return { message: `Link created. It expires ${share.expiresAt.toISOString().slice(0, 10)}. Copy it now: it cannot be shown again.`, url, whatsapp: `https://wa.me/?text=${encodeURIComponent(message)}` };
  } catch (error) {
    if (error instanceof LedgerInputError) return { message: error.message, url: null, whatsapp: null };
    throw error;
  }
}

const css = `
.khata-statement { font-family: system-ui, sans-serif; max-width: 820px; margin: 0 auto; padding: 16px; color: #111; }
.khata-statement table { width: 100%; border-collapse: collapse; margin-top: 12px; }
.khata-statement th, .khata-statement td { border-bottom: 1px solid #ccc; padding: 6px 8px; text-align: left; font-size: 14px; }
.khata-statement .num { text-align: right; font-variant-numeric: tabular-nums; }
.khata-statement .summary { display: flex; gap: 24px; margin-top: 12px; flex-wrap: wrap; }
@media print { .khata-statement .no-print { display: none !important; } .khata-statement { padding: 0; max-width: none; } body { background: #fff; } }
`;

export default function KhataStatement() {
  const statement = useLoaderData<typeof loader>();
  const shared = useActionData<typeof action>();
  const pdfUrl = `/app/khata/statement/${encodeURIComponent(statement.partyId)}?format=pdf&from=${statement.from}&to=${statement.to}`;
  const opening = BigInt(statement.openingMinor);
  const closing = BigInt(statement.closingMinor);
  return (
    <div className="khata-statement">
      <style>{css}</style>
      <div className="no-print">
        <button type="button" onClick={() => history.back()}>Back</button>
        {" "}<button type="button" onClick={() => window.print()}>Print</button>
        <Form method="get" style={{ marginTop: 8 }}>
          <label>From <input type="date" name="from" defaultValue={statement.from} /></label>{" "}
          <label>To <input type="date" name="to" defaultValue={statement.to} /></label>{" "}
          <button type="submit">Update</button>
        </Form>
      </div>
      <div className="no-print" style={{ marginTop: 8 }}>
        <PrivateDownload url={pdfUrl} filename={`statement-${statement.from}-to-${statement.to}.pdf`} label="Download PDF (English)" />
        {statement.canShare ? (
          <div style={{ marginTop: 8 }}>
            <Form method="post">
              <input type="hidden" name="from" value={statement.from} /><input type="hidden" name="to" value={statement.to} />
              <label>Link valid for <input type="number" name="days" min={1} max={30} defaultValue={7} style={{ width: 56 }} /> days (up to 30)</label>{" "}
              <button type="submit" name="intent" value="create">Create shareable link</button>
            </Form>
            {shared?.message ? <p role="status">{shared.message}</p> : null}
            {shared?.url ? <p><input readOnly value={shared.url} size={60} aria-label="Statement link" /> {shared.whatsapp ? <a href={shared.whatsapp} target="_blank" rel="noreferrer">Share on WhatsApp</a> : null}</p> : null}
            {statement.shares.length ? (
              <ul>{statement.shares.map((share) => (
                <li key={share.id}>
                  Created {share.createdAt.slice(0, 10)}, expires {share.expiresAt.slice(0, 10)}, {share.status}, {share.viewCount} views{" "}
                  {share.status === "active" ? <Form method="post" style={{ display: "inline" }}><input type="hidden" name="shareId" value={share.id} /><button type="submit" name="intent" value="revoke">Revoke</button></Form> : null}
                </li>
              ))}</ul>
            ) : null}
          </div>
        ) : null}
      </div>
      <h1>Statement of account</h1>
      <p><strong>{statement.merchant}</strong> for <strong>{statement.party.displayName}</strong></p>
      <p>Period {statement.from} to {statement.to}. Printed {statement.today}. All amounts in Pakistani rupees (PKR).</p>
      <div className="summary">
        <span>Opening balance: <strong>{balanceLabel(opening)}</strong></span>
        <span>Closing balance: <strong>{balanceLabel(closing)}</strong></span>
      </div>
      <table>
        <thead>
          <tr><th>Date</th><th>Details</th><th className="num">You gave</th><th className="num">You got</th><th className="num">Balance</th></tr>
        </thead>
        <tbody>
          {statement.rows.length === 0 && <tr><td colSpan={5}>No entries in this period.</td></tr>}
          {statement.rows.map((row) => (
            <tr key={row.id}>
              <td>{row.date}</td>
              <td>{[row.reference, row.note].filter(Boolean).join(" · ")}</td>
              <td className="num">{row.direction === "GAVE" ? formatMinor(BigInt(row.amountMinor)) : ""}</td>
              <td className="num">{row.direction === "GOT" ? formatMinor(BigInt(row.amountMinor)) : ""}</td>
              <td className="num">{formatMinor(BigInt(row.runningMinor))}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p>Balance column: positive means the party owes {statement.merchant}; negative means {statement.merchant} owes the party.</p>
    </div>
  );
}
