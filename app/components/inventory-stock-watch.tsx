import { useState } from "react";
import { Badge, BlockStack, Button, InlineStack, Text, TextField } from "@shopify/polaris";
import { useFetcher } from "react-router";
import { stockWatchStatus } from "../services/inventory-stock-watch";

export function StockWatchBadge({ available, threshold }: { available: number | null; threshold: number | null }) {
  const { label, tone } = stockWatchStatus(available, threshold);
  return <Badge tone={tone}>{label}</Badge>;
}

export function StockWatchForm({ itemId, locationId, threshold, editable }: {
  itemId: string;
  locationId: string;
  threshold: number | null;
  editable: boolean;
}) {
  const watch = useFetcher<{ message?: string; error?: string }>();
  const busy = watch.state !== "idle";
  const fields = <>
    <input type="hidden" name="itemId" value={itemId} />
    <input type="hidden" name="locationId" value={locationId} />
  </>;
  return (
    <details>
      <summary>{threshold === null ? "Set a low-stock threshold" : "Manage stock watch"}</summary>
      <BlockStack gap="200">
        {editable && (
          <watch.Form method="post" action="/app/inventory/watch">
            {fields}
            <input type="hidden" name="intent" value="save" />
            <InlineStack gap="200" blockAlign="end">
              <StockWatchThresholdInput key={threshold} threshold={threshold} />
              <Button submit disabled={busy}>Save threshold</Button>
            </InlineStack>
          </watch.Form>
        )}
        {threshold !== null && (
          <watch.Form method="post" action="/app/inventory/watch">
            {fields}
            <input type="hidden" name="intent" value="remove" />
            <Button variant="plain" tone="critical" submit disabled={busy}>Remove from watchlist</Button>
          </watch.Form>
        )}
        <div role="status">
          {watch.data?.error && <Text as="p" tone="critical">{watch.data.error}</Text>}
          {watch.data?.message && <Text as="p" tone="success">{watch.data.message}</Text>}
        </div>
      </BlockStack>
    </details>
  );
}

function StockWatchThresholdInput({ threshold }: { threshold: number | null }) {
  const [value, setValue] = useState(threshold === null ? "" : String(threshold));
  return <TextField
    label="Low-stock threshold in units"
    value={value}
    onChange={setValue}
    name="threshold"
    type="number"
    min={0}
    max={2_147_483_647}
    step={1}
    autoComplete="off"
    requiredIndicator
  />;
}
