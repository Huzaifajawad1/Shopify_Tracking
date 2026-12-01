import type { LoaderFunctionArgs } from "react-router";
import { csvResponse } from "../services/ledger/forms";
import { pakistanReportPeriod } from "../services/report-period";
import { businessReportCsv } from "../services/reports.server";
import { businessReportKinds, parseDeadStockDays } from "../services/reports";
import type { BusinessReportKind } from "../services/reports";
import { requireStore } from "../services/store-access.server";

export async function loader({ request }: LoaderFunctionArgs) {
  const { admin, session: { shop } } = await requireStore(request, "finance");
  const params = new URL(request.url).searchParams;
  const kind = params.get("report") ?? "";
  if (!(businessReportKinds as readonly string[]).includes(kind)) throw new Response("Choose a valid report.", { status: 400 });
  const period = pakistanReportPeriod(params.get("from"), params.get("to"));
  if (!period) throw new Response("Choose a valid report period.", { status: 400 });
  let csv;
  try {
    csv = await businessReportCsv(kind as BusinessReportKind, shop, admin, { from: period.from, to: period.to, days: parseDeadStockDays(params.get("days")) });
  } catch (error) {
    if (error instanceof Response) throw error;
    throw new Response("The report could not be built. Check Shopify access and retry.", { status: 502 });
  }
  return csvResponse(csv, `${kind}-${period.to}.csv`);
}
