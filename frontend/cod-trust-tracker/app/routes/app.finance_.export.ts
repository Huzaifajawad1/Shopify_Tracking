import type { LoaderFunctionArgs } from "react-router";
import { requireStore } from "../services/store-access.server";
import { FinanceInputError } from "../services/finance";
import { exportFinanceLedger, getFinanceCloseExport } from "../services/finance.server";

function csvResponse(csv: string, filename: string, digest?: string) {
  const headers: Record<string, string> = {
    "Cache-Control": "private, no-store",
    "Content-Disposition": `attachment; filename="${filename}"`,
    "Content-Type": "text/csv; charset=utf-8",
    "X-Content-Type-Options": "nosniff",
  };
  if (digest) headers["X-Content-SHA256"] = digest;
  return new Response(csv, { headers });
}

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await requireStore(request, "finance");
  const params = new URL(request.url).searchParams;
  const from = params.get("from") ?? "";
  const to = params.get("to") ?? "";
  const close = params.get("close");
  try {
    if (close) {
      const snapshot = await getFinanceCloseExport(session.shop, close.slice(0, 120));
      if (!snapshot) return new Response("Finance close not found.", { status: 404, headers: { "Cache-Control": "no-store" } });
      return csvResponse(snapshot.csv, snapshot.filename, snapshot.digest);
    }
    const csv = await exportFinanceLedger(session.shop, from, to);
    return csvResponse(csv, `finance-${from}-${to}.csv`);
  } catch (error) {
    if (error instanceof FinanceInputError) {
      return new Response(error.message, { status: 400, headers: { "Cache-Control": "no-store", "Content-Type": "text/plain; charset=utf-8" } });
    }
    throw error;
  }
};
