import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { Form, useActionData, useLoaderData, useNavigation } from "react-router";
import { Banner, BlockStack, Button, Card, Page, Text } from "@shopify/polaris";
import db from "../db.server";
import { LogisticsFeedback } from "../components/logistics";
import "../components/logistics.css";
import { getFulfilmentSetting, saveFulfilmentSetting } from "../services/couriers/booking-preferences.server";
import { accountSettings } from "../services/couriers/registry.server";
import { courierProvider, hasCapability } from "../services/couriers/providers";
import { fulfillmentScope, parseCourierScope, scopeNeeded, scopeStatus } from "../services/couriers/scopes";
import { LogisticsInputError, textField } from "../services/logistics/inputs";
import { requireStore } from "../services/store-access.server";
import { hasStorePermission } from "../services/store-roles";

export async function loader({ request }: LoaderFunctionArgs) {
  const { session, role, scopes } = await requireStore(request);
  const accounts = await db.courierAccount.findMany({
    where: { shop: session.shop, status: "ACTIVE" }, orderBy: { label: "asc" }, select: { id: true, provider: true, label: true, settings: true },
  });
  const rows = await Promise.all(accounts.filter((account) => hasCapability(account.provider, "book")).map(async (account) => ({
    id: account.id, label: `${courierProvider(account.provider).name} · ${account.label}`,
    autoFulfill: accountSettings(account.settings).autoFulfill === true, ...await getFulfilmentSetting(session.shop, account.id),
  })));
  const scope = scopeStatus(await scopes.query(), role, fulfillmentScope);
  return { rows, canEdit: hasStorePermission(role, "operations"), scope, needScope: rows.some((row) => scopeNeeded(row.autoFulfill, scope)) };
}

export async function action({ request }: ActionFunctionArgs) {
  const { session, actorId, scopes } = await requireStore(request, "operations");
  const form = await request.formData();
  if (textField(form, "intent") === "grant_scope") {
    const scope = parseCourierScope(form.get("scope"), [fulfillmentScope]);
    if (!scope) return { error: "Choose a valid Shopify access request." };
    const access = await scopes.query();
    if (!access.granted.includes(scope)) {
      if (!access.optional.includes(scope)) return { error: "This app installation does not offer that optional access." };
      await scopes.request([scope]);
    }
    return { message: "Shopify fulfilment access is active." };
  }
  try {
    return {
      message: await saveFulfilmentSetting(session.shop, actorId, textField(form, "id"), {
        fulfilMode: textField(form, "fulfilMode"), notifyCustomer: form.get("notifyCustomer") === "on",
      }),
    };
  } catch (error) {
    if (error instanceof LogisticsInputError) return { error: error.message };
    throw error;
  }
}

export default function FulfilmentSettings() {
  const { rows, canEdit, scope, needScope } = useLoaderData<typeof loader>();
  const result = useActionData<typeof action>();
  const busy = useNavigation().state === "submitting";
  return (
    <Page title="Fulfilment after booking" backAction={{ content: "Shipments", url: "/app/shipments" }}>
      <BlockStack gap="400">
        <LogisticsFeedback result={result} />
        <Text as="p" tone="subdued">
          These settings apply when &quot;Fulfil the Shopify order with the tracking number after booking&quot; is on for the account in Courier accounts.
        </Text>
        {needScope && (
          <Banner tone="warning" title="Fulfilment access needed">
            <BlockStack gap="200">
              <Text as="p">Orders are not fulfilled until Shopify fulfilment access is granted. Bookings still work.</Text>
              {scope.canRequest ? (
                <Form method="post">
                  <input type="hidden" name="intent" value="grant_scope" />
                  <input type="hidden" name="scope" value={scope.scope} />
                  <Button submit disabled={busy}>Grant access</Button>
                </Form>
              ) : <Text as="p" tone="subdued">Ask the store owner to grant access.</Text>}
            </BlockStack>
          </Banner>
        )}
        {rows.length === 0 && <Text as="p" tone="subdued">No active courier account can book through the app.</Text>}
        {rows.map((row) => (
          <Card key={row.id}>
            <Form method="post">
              <BlockStack gap="300">
                <Text as="h2" variant="headingMd">{row.label}</Text>
                <Text as="p" tone="subdued">Auto-fulfilment is {row.autoFulfill ? "on" : "off"} for this account.</Text>
                <input type="hidden" name="id" value={row.id} />
                <label>
                  <input type="radio" name="fulfilMode" value="ALL" defaultChecked={row.fulfilMode === "ALL"} disabled={!canEdit} />
                  {" "}Fulfil all lines automatically
                </label>
                <label>
                  <input type="radio" name="fulfilMode" value="MANUAL" defaultChecked={row.fulfilMode === "MANUAL"} disabled={!canEdit} />
                  {" "}Leave for manual fulfilment in Shopify (for partial shipments)
                </label>
                <label>
                  <input type="checkbox" name="notifyCustomer" defaultChecked={row.notifyCustomer} disabled={!canEdit} />
                  {" "}Send Shopify shipping confirmation email to the customer
                </label>
                {canEdit && <Button submit disabled={busy}>Save</Button>}
              </BlockStack>
            </Form>
          </Card>
        ))}
      </BlockStack>
    </Page>
  );
}
