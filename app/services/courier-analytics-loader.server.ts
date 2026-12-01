import { parseAnalyticsFilters } from "./courier-analytics";
import { readFilterOptions } from "./courier-analytics.server";

/** Parses the shared filters, falling back to the latest 30 days on bad input. */
export async function loadReportFilters(shop: string, searchParams: URLSearchParams) {
  const parsed = parseAnalyticsFilters(searchParams);
  const fallback = parseAnalyticsFilters(new URLSearchParams());
  if (!fallback.ok) throw new Error("Default analytics period is invalid.");
  const filters = parsed.ok ? parsed.filters : fallback.filters;
  const options = await readFilterOptions(shop);
  return {
    filters, options, error: parsed.ok ? null : parsed.error,
    values: {
      from: filters.from, to: filters.to, provider: filters.provider ?? "", accountId: filters.accountId ?? "", city: filters.city ?? "",
      paymentMethod: filters.paymentMethod ?? "", status: filters.status ?? "", source: filters.source ?? "", minSample: filters.minSample,
    },
  };
}
