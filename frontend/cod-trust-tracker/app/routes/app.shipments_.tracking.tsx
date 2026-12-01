import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { Form, useActionData, useLoaderData, useNavigation } from "react-router";
import { BlockStack, Button, Card, Page, Text } from "@shopify/polaris";
import { Field, LogisticsFeedback } from "../components/logistics";
import "../components/logistics.css";
import { LogisticsInputError, textField } from "../services/logistics/inputs";
import {
  attachTrackingToFulfillment, loadFulfillmentTrackingOptions, trackingWriteScope,
} from "../services/logistics/shopify-tracking.server";
import { requireStore } from "../services/store-access.server";

export async function loader({ request }: LoaderFunctionArgs) {
  const { admin, scopes, session, role } = await requireStore(request, "warehouse");
  const shipmentId = new URL(request.url).searchParams.get("shipmentId") || "";
  const access = await scopes.query();
  const canRequest = role === "OWNER" && access.optional.includes(trackingWriteScope);
  if (!access.granted.includes(trackingWriteScope)) {
    return { shipmentId, canRequest, canWrite: false as const };
  }
  try {
    const options = await loadFulfillmentTrackingOptions(admin, session.shop, shipmentId);
    return { ...options, canWrite: true as const };
  } catch (error) {
    if (error instanceof LogisticsInputError) return { error: error.message, canWrite: true as const };
    throw error;
  }
}

export async function action({ request }: ActionFunctionArgs) {
  const { admin, scopes, session, actorId, role } = await requireStore(request, "warehouse");
  const form = await request.formData();
  const intent = textField(form, "intent");
  const access = await scopes.query();
  if (intent === "grant") {
    if (role !== "OWNER") throw new Response("Only the store owner can request fulfillment access.", { status: 403 });
    if (access.granted.includes(trackingWriteScope)) return { message: "Shopify fulfillment access is active." };
    if (!access.optional.includes(trackingWriteScope)) {
      return { error: "This app installation does not offer optional fulfillment access." };
    }
    await scopes.request([trackingWriteScope]);
    return { message: "Shopify fulfillment access is active." };
  }
  if (intent !== "attach") return { error: "Choose a valid tracking action." };
  if (!access.granted.includes(trackingWriteScope)) {
    return { error: "Ask the store owner to grant merchant-managed fulfillment access." };
  }
  if (textField(form, "confirm") !== "yes") return { error: "Confirm the parcel belongs to the selected fulfillment." };
  try {
    return { message: await attachTrackingToFulfillment(
      admin, session.shop, actorId, textField(form, "shipmentId"), textField(form, "fulfillmentId"),
    ) };
  } catch (error) {
    if (error instanceof LogisticsInputError) return { error: error.message };
    throw error;
  }
}

export default function ShopifyFulfillmentTracking() {
  const data = useLoaderData<typeof loader>();
  const result = useActionData<typeof action>();
  const busy = useNavigation().state === "submitting";
  const detail = data.canWrite && "shipment" in data ? data.shipment : undefined;
  const options = data.canWrite && "options" in data ? data.options : [];
  return (
    <Page title="Shopify tracking" subtitle={detail ? `${detail.number} · ${detail.orderName} · ${detail.accountLabel}` : undefined}
      backAction={{ content: "Shipments", url: "/app/shipments" }}
    >
      <BlockStack gap="400">
        <LogisticsFeedback result={result} />
        <Card>
          <BlockStack gap="300">
            {!data.canWrite ? (
              <>
                <Text as="p">Allow the app to add tracking to existing merchant-managed Shopify fulfillments.</Text>
                {data.canRequest ? (
                  <Form method="post">
                    <input name="intent" type="hidden" value="grant" />
                    <Button submit variant="primary" disabled={busy}>Allow Shopify tracking updates</Button>
                  </Form>
                ) : <Text as="p">Ask the store owner to enable optional fulfillment access.</Text>}
              </>
            ) : "error" in data && data.error ? (
              <LogisticsFeedback result={{ error: data.error }} />
            ) : options?.length && detail ? (
              <>
                <Text as="p">Select the Shopify fulfillment that contains this parcel’s items. Customer notifications are disabled for the update.</Text>
                {options.some((entry) => entry.pending) && (
                  <Text as="p">A tracking request is pending. Check the fulfillment in Shopify and finish the update there if needed.</Text>
                )}
                {options.some((entry) => entry.removed) && (
                  <Text as="p">Shopify tracking changed after verification. Review that fulfillment directly in Shopify.</Text>
                )}
                <Form method="post">
                  <input type="hidden" name="intent" value="attach" />
                  <input type="hidden" name="shipmentId" value={detail.id} />
                  <BlockStack gap="300">
                    <Field label="Existing fulfillment">
                      <select name="fulfillmentId" required defaultValue="">
                        <option value="">Choose a fulfillment</option>
                        {options.map((entry) => (
                          <option key={entry.id} value={entry.id} disabled={entry.removed}>
                            {entry.name} · {entry.totalQuantity} item(s)
                            {entry.linked ? " · Tracking present" : entry.pending ? " · Pending review" : ""}
                          </option>
                        ))}
                      </select>
                    </Field>
                    <label><input type="checkbox" name="confirm" value="yes" required /> This parcel belongs to the selected fulfillment</label>
                    <div><Button submit variant="primary" disabled={busy}>Add or verify tracking</Button></div>
                  </BlockStack>
                </Form>
              </>
            ) : (
              <Text as="p">No eligible Shopify fulfillment was found. Check the existing shipments and tracking in Shopify.</Text>
            )}
          </BlockStack>
        </Card>
      </BlockStack>
    </Page>
  );
}
