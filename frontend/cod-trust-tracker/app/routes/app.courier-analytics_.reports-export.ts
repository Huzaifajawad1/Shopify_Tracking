import type { LoaderFunctionArgs } from "react-router";
import { parseAnalyticsFilters } from "../services/courier-analytics";
import { returnCsv, salesCsv } from "../services/courier-analytics-reports";
import { readReturnAnalytics } from "../services/courier-analytics-returns.server";
import { readSalesReport } from "../services/courier-analytics-sales.server";
import { requireStore } from "../services/store-access.server";

export async function loader({ request }: LoaderFunctionArgs) {
  const { session: { shop } } = await requireStore(request, "operations");
  const params = new URL(request.url).searchParams;
  const parsed = parseAnalyticsFilters(params);
  if (!parsed.ok) throw new Response(parsed.error, { status: 400 });
  const { filters } = parsed;
  const report = params.get("report");
  let body: string;
  let name: string;
  if (report === "sales") {
    const sales = await readSalesReport(shop, filters);
    body = salesCsv(sales.rows, sales.products);
    name = "sales-by-courier";
  } else if (report === "returns") {
    const returns = await readReturnAnalytics(shop, filters);
    body = returnCsv({ courier: returns.byCourier, city: returns.byCity, product: returns.byProduct }, returns.reasons);
    name = "return-analytics";
  } else {
    throw new Response("Choose the sales or returns report.", { status: 400 });
  }
  return new Response(body, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${name}-${filters.from}-${filters.to}.csv"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
