import { Button, InlineStack } from "@shopify/polaris";
import { Form } from "react-router";
import { shipmentStatuses } from "../services/courier-analytics";

export type AnalyticsFilterValues = {
  from: string; to: string; provider: string; accountId: string; city: string; paymentMethod: string; status: string; source: string; minSample: number;
};
export type AnalyticsFilterOptions = {
  accounts: { id: string; provider: string; label: string }[]; cities: string[]; sources: string[];
};

/** The same filters as Courier analytics, so a report can be reached from either page with one query string. */
export function AnalyticsFilterForm({ filters, options, providers }: { filters: AnalyticsFilterValues; options: AnalyticsFilterOptions; providers: string[] }) {
  return <Form method="get"><InlineStack gap="300" blockAlign="end" wrap>
    <label>Booked from <input name="from" type="date" defaultValue={filters.from} required /></label>
    <label>Through <input name="to" type="date" defaultValue={filters.to} required /></label>
    <label>Courier <select name="provider" defaultValue={filters.provider}><option value="">All</option>
      {providers.map((p) => <option key={p} value={p}>{p}</option>)}</select></label>
    <label>Account <select name="accountId" defaultValue={filters.accountId}><option value="">All</option>
      {options.accounts.map((a) => <option key={a.id} value={a.id}>{a.label} ({a.provider})</option>)}</select></label>
    <label>City <select name="city" defaultValue={filters.city}><option value="">All</option>
      {options.cities.map((c) => <option key={c} value={c}>{c}</option>)}</select></label>
    <label>Payment <select name="paymentMethod" defaultValue={filters.paymentMethod}><option value="">All</option>
      <option value="COD">COD</option><option value="PREPAID">Prepaid</option></select></label>
    <label>Status <select name="status" defaultValue={filters.status}><option value="">All</option>
      {shipmentStatuses.map((s) => <option key={s} value={s}>{s}</option>)}</select></label>
    <label>Channel <select name="source" defaultValue={filters.source}><option value="">All</option>
      {options.sources.map((s) => <option key={s} value={s}>{s}</option>)}</select></label>
    <label>Minimum sample <input name="minSample" type="number" min={1} max={1000} defaultValue={filters.minSample} style={{ width: 70 }} /></label>
    <Button submit variant="primary">Apply filters</Button>
  </InlineStack></Form>;
}

export function filterQuery(filters: AnalyticsFilterValues) {
  return new URLSearchParams(Object.entries({ ...filters, minSample: String(filters.minSample) }).filter(([, value]) => value)).toString();
}
