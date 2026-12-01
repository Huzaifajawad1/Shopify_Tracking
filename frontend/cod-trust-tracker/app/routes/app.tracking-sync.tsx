import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { Form, useActionData, useLoaderData, useNavigation } from "react-router";
import { BlockStack, Button, Card, Page, Text } from "@shopify/polaris";
import { Field, LogisticsFeedback } from "../components/logistics";
import "../components/logistics.css";
import { trackingIntervalOptions, undocumentedRateLimitFloorMinutes } from "../services/couriers/providers";
import { getTrackingIntervalMinutes, lastTrackingRefresh, saveTrackingIntervalMinutes } from "../services/couriers/sync-settings.server";
import { LogisticsInputError } from "../services/logistics/inputs";
import { requireStore } from "../services/store-access.server";

export async function loader({ request }: LoaderFunctionArgs) {
  const { session: { shop } } = await requireStore(request, "owner");
  const [minutes, last] = await Promise.all([getTrackingIntervalMinutes(shop), lastTrackingRefresh(shop)]);
  return { minutes, lastRefresh: last?.toISOString() ?? null };
}

export async function action({ request }: ActionFunctionArgs) {
  const { session: { shop } } = await requireStore(request, "owner");
  const form = await request.formData();
  try {
    return { message: await saveTrackingIntervalMinutes(shop, Number(form.get("minutes"))) };
  } catch (error) {
    if (error instanceof LogisticsInputError) return { error: error.message };
    throw error;
  }
}

export default function TrackingSync() {
  const { minutes, lastRefresh } = useLoaderData<typeof loader>();
  const result = useActionData<typeof action>();
  const busy = useNavigation().state === "submitting";
  return (
    <Page title="Tracking refresh" subtitle="How often parcels booked through courier APIs are checked.">
      <BlockStack gap="400">
        <LogisticsFeedback result={result} />
        <Card>
          <Form method="post">
            <BlockStack gap="300">
              <Text as="p">Last tracking refresh: {lastRefresh ? new Date(lastRefresh).toLocaleString() : "not yet"}</Text>
              <Field label="Refresh every">
                <select name="minutes" defaultValue={minutes}>
                  {trackingIntervalOptions.map((value) => <option key={value} value={value}>{value} minutes</option>)}
                </select>
              </Field>
              <Text as="p" tone="subdued">
                No courier publishes a rate limit, so each courier is checked at most once every {undocumentedRateLimitFloorMinutes} minutes
                even when a shorter interval is chosen. Couriers without a tracking API are updated by import or by hand.
              </Text>
              <div><Button submit variant="primary" disabled={busy}>Save</Button></div>
            </BlockStack>
          </Form>
        </Card>
      </BlockStack>
    </Page>
  );
}
