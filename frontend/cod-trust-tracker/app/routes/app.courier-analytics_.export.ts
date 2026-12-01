import type { LoaderFunctionArgs } from "react-router";
import { courierAnalyticsCsv, readCourierAnalytics } from "../services/courier-analytics.server";
import { parseAnalyticsFilters } from "../services/courier-analytics";
import { requireStore } from "../services/store-access.server";

export async function loader({ request }: LoaderFunctionArgs) {
  const { session: { shop } } = await requireStore(request, "operations");
  const parsed = parseAnalyticsFilters(new URL(request.url).searchParams);
  if (!parsed.ok) throw new Response(parsed.error, { status: 400 });
  const { filters } = parsed;
  const report = await readCourierAnalytics(shop, filters);
  return new Response(courierAnalyticsCsv(report), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="courier-analytics-${filters.from}-${filters.to}.csv"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
