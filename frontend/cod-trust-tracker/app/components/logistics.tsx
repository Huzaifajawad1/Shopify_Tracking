import type { ReactNode } from "react";
import { Banner, BlockStack, InlineStack, Text } from "@shopify/polaris";
import { useI18n } from "../i18n/react";
import { courierProvider } from "../services/couriers/courier.interface";
import { statusOptions, isShipmentStatus } from "../services/logistics/shipment-status";

export function LogisticsFeedback({ result }: { result?: { error?: string; message?: string } }) {
  if (result?.error) return <Banner tone="critical">{result.error}</Banner>;
  if (result?.message) return <Banner tone="success">{result.message}</Banner>;
  return null;
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="logistics-field">
      <span>{label}</span>
      {children}
    </label>
  );
}

export function AccountSelect({
  accounts, name = "accountId", selected,
}: {
  accounts: { id: string; label: string; provider: string }[];
  name?: string;
  selected?: string;
}) {
  const { t } = useI18n();
  return (
    <Field label={t("dispatch.courierAccount")}>
      <select name={name} defaultValue={selected || ""} required>
        <option value="">{t("dispatch.chooseAccount")}</option>
        {accounts.map((account) => (
          <option key={account.id} value={account.id}>{courierProvider(account.provider).name} · {account.label}</option>
        ))}
      </select>
    </Field>
  );
}

export function TrackingTimestamp({ value }: { value: Date | string }) {
  return (
    <time dateTime={new Date(value).toISOString()}>
      {new Intl.DateTimeFormat("en-PK", {
        dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Karachi",
      }).format(new Date(value))}
    </time>
  );
}

export function ShipmentHistory({
  events,
}: {
  events: { id: string; status: string; source: string; occurredAt: Date | string; note: string | null; applied: boolean; sourceReference: string | null }[];
}) {
  return (
    <details>
      <summary>Tracking history ({events.length})</summary>
      <BlockStack gap="100">
        {events.map((event) => (
          <InlineStack key={event.id} gap="200">
            <TrackingTimestamp value={event.occurredAt} />
            <Text as="span">
              {event.source === "PICK_CHECK" ? "Pick check" : event.source.startsWith("SHOPIFY_TRACKING_") ? "Shopify tracking" : (
                <>
                  {isShipmentStatus(event.status) ? statusOptions[event.status] : event.status}
                  {" · "}{event.source === "POSTEX" ? "PostEx snapshot" : event.source === "API" ? "Courier API" : event.source}
                  {event.sourceReference ? ` · ${event.sourceReference}` : ""}
                  {event.applied ? "" : " · Status unchanged"}
                </>
              )}
            </Text>
            {event.note && <Text as="span">{event.note}</Text>}
          </InlineStack>
        ))}
      </BlockStack>
    </details>
  );
}
