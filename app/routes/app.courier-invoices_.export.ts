import type { LoaderFunctionArgs } from "react-router";
import { requireStore } from "../services/store-access.server";
import { exportInvoicesCsv } from "../services/courier-invoices.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await requireStore(request, "finance");
  const id = new URL(request.url).searchParams.get("invoice")?.slice(0, 120) || null;
  const csv = await exportInvoicesCsv(session.shop, id);
  if (csv === null) return new Response("Invoice not found.", { status: 404, headers: { "Cache-Control": "no-store" } });
  return new Response(csv, { headers: {
    "Cache-Control": "private, no-store",
    "Content-Disposition": `attachment; filename="courier-invoices${id ? "-invoice" : ""}.csv"`,
    "Content-Type": "text/csv; charset=utf-8",
    "X-Content-Type-Options": "nosniff",
  } });
};
