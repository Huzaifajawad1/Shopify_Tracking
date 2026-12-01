import type { LoaderFunctionArgs } from "react-router";
import { pakistanReportPeriod } from "../services/report-period";
import { readLocationParam } from "../services/pos";
import { readOperationsReport, reportCsv } from "../services/reports.server";
import { requireStore } from "../services/store-access.server";
import { hasStorePermission } from "../services/store-roles";

export async function loader({ request }: LoaderFunctionArgs) {
  const { session: { shop }, role } = await requireStore(request);
  const params = new URL(request.url).searchParams;
  const period = pakistanReportPeriod(params.get("from"), params.get("to"));
  if (!period) throw new Response("Choose a valid report period.", { status: 400 });
  const location = readLocationParam(params.get("location"));
  if (location === undefined) throw new Response("Choose a valid location.", { status: 400 });
  const report = await readOperationsReport(shop, period, hasStorePermission(role, "finance"), location);

  return new Response(reportCsv(report), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="operations-${period.from}-${period.to}.csv"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
