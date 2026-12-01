import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { Form, Link as RouteLink, useActionData, useLoaderData, useNavigation } from "react-router";
import { Banner, BlockStack, Button, Card, InlineStack, Page, Text } from "@shopify/polaris";
import { Field, LogisticsFeedback, TrackingTimestamp } from "../components/logistics";
import "../components/logistics.css";
import { formatMinorUnits } from "../services/channel-money";
import { listBookingEditAudit, readBookingEdit, saveBookingEdit } from "../services/couriers/booking-preferences.server";
import { writeOrdersMessage } from "../services/couriers/booking-edit-messages";
import { orderTagScope, parseCourierScope, scopeStatus } from "../services/couriers/scopes";
import { LogisticsInputError, textField } from "../services/logistics/inputs";
import { requireStore } from "../services/store-access.server";

const rupees = (minor: bigint) => `${minor / 100n}.${(minor % 100n).toString().padStart(2, "0")}`;

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { session, admin, role, scopes } = await requireStore(request, "operations");
  const orderId = params.orderId ?? "";
  const [access, audit] = await Promise.all([scopes.query(), listBookingEditAudit(session.shop, orderId)]);
  try {
    const edit = await readBookingEdit(session.shop, orderId, admin);
    return {
      error: null as string | null, writeScope: scopeStatus(access, role, orderTagScope),
      order: { id: edit.order.id, name: edit.order.name, readiness: edit.order.readiness, currency: edit.order.currency },
      buyer: edit.buyer, preference: edit.preference && {
        weightGrams: edit.preference.weightGrams, pieces: edit.preference.pieces, serviceType: edit.preference.serviceType,
        codRupees: edit.preference.codOverrideMinor === null ? "" : rupees(edit.preference.codOverrideMinor),
        codOverrideReason: edit.preference.codOverrideReason,
      },
      canOverrideCod: edit.canOverrideCod,
      defaultCod: formatMinorUnits(edit.defaultCodMinor.toString(), edit.order.currency),
      ceiling: formatMinorUnits(edit.codCeilingMinor.toString(), edit.order.currency),
      audit: audit.map((row) => ({ ...row, createdAt: row.createdAt.toISOString() })),
    };
  } catch (error) {
    if (error instanceof LogisticsInputError) return { error: error.message, writeScope: scopeStatus(access, role, orderTagScope), order: null, buyer: null, preference: null, canOverrideCod: false, defaultCod: "", ceiling: "", audit: [] };
    throw error;
  }
}

export async function action({ request, params }: ActionFunctionArgs) {
  const { session, admin, actorId, scopes } = await requireStore(request, "operations");
  const form = await request.formData();
  if (textField(form, "intent") === "grant_scope") {
    const scope = parseCourierScope(form.get("scope"), [orderTagScope]);
    if (!scope) return { error: "Choose a valid Shopify access request." };
    const access = await scopes.query();
    if (!access.granted.includes(scope)) {
      if (!access.optional.includes(scope)) return { error: "This app installation does not offer that optional access." };
      await scopes.request([scope]);
    }
    return { message: "Shopify order access is active. Save the edit again." };
  }
  try {
    const access = await scopes.query();
    const result = await saveBookingEdit(session.shop, actorId, params.orderId ?? "", {
      buyer: {
        name: textField(form, "name"), phone: textField(form, "phone"), address1: textField(form, "address1"),
        address2: textField(form, "address2"), city: textField(form, "city"),
      },
      weightGrams: textField(form, "weightGrams"), pieces: textField(form, "pieces"), serviceType: textField(form, "serviceType"),
      codRupees: textField(form, "codRupees"),
      codReason: form.get("paidOutside") === "on" ? "PAID_OUTSIDE_SHOPIFY" : "MERCHANT_ADJUSTMENT",
    }, { admin, writeOrdersGranted: access.granted.includes(orderTagScope) });
    return { message: result.message };
  } catch (error) {
    if (error instanceof LogisticsInputError) return { error: error.message };
    throw error;
  }
}

export default function BookingEdit() {
  const data = useLoaderData<typeof loader>();
  const result = useActionData<typeof action>();
  const busy = useNavigation().state === "submitting";
  const { order, buyer, preference, writeScope } = data;
  return (
    <Page title={order ? `Edit ${order.name} before booking` : "Edit before booking"} backAction={{ content: "Orders", url: "/app/orders" }}>
      <BlockStack gap="400">
        <LogisticsFeedback result={result} />
        {data.error && <Banner tone="critical">{data.error}</Banner>}
        {!writeScope.granted && (
          <Banner tone="warning" title="Shopify order access needed to change the address">
            <BlockStack gap="200">
              <Text as="p">{writeOrdersMessage} Weight, pieces, service type and COD can be saved without it.</Text>
              {writeScope.canRequest ? (
                <Form method="post">
                  <input type="hidden" name="intent" value="grant_scope" />
                  <input type="hidden" name="scope" value={writeScope.scope} />
                  <Button submit disabled={busy}>Grant access</Button>
                </Form>
              ) : <Text as="p" tone="subdued">Ask the store owner to grant access.</Text>}
            </BlockStack>
          </Banner>
        )}
        {order && buyer && (
          <Card>
            <Form method="post">
              <BlockStack gap="300">
                <Text as="p" tone="subdued">
                  Name, phone and address are saved to the Shopify order and are not stored by this app. Changing them sends the order back to review.
                </Text>
                <div className="logistics-form-grid">
                  <Field label="Consignee name"><input name="name" defaultValue={buyer.name} maxLength={255} autoComplete="off" /></Field>
                  <Field label="Phone"><input name="phone" defaultValue={buyer.phone} maxLength={64} autoComplete="off" /></Field>
                  <Field label="Address line 1"><input name="address1" defaultValue={buyer.address1} maxLength={255} autoComplete="off" /></Field>
                  <Field label="Address line 2"><input name="address2" defaultValue={buyer.address2} maxLength={255} autoComplete="off" /></Field>
                  <Field label="City"><input name="city" defaultValue={buyer.city} maxLength={255} autoComplete="off" /></Field>
                  <Field label="Weight (grams)"><input name="weightGrams" inputMode="numeric" maxLength={7} defaultValue={preference?.weightGrams ?? ""} /></Field>
                  <Field label="Pieces"><input name="pieces" inputMode="numeric" maxLength={3} defaultValue={preference?.pieces ?? ""} /></Field>
                  <Field label="Service type"><input name="serviceType" maxLength={40} defaultValue={preference?.serviceType ?? ""} /></Field>
                  {data.canOverrideCod ? (
                    <>
                      <Field label={`COD to collect (rupees). Order owes ${data.ceiling}; leave empty to collect ${data.defaultCod}`}>
                        <input name="codRupees" inputMode="decimal" maxLength={15} defaultValue={preference?.codRupees ?? ""} />
                      </Field>
                      <label>
                        <input type="checkbox" name="paidOutside" defaultChecked={preference?.codOverrideReason === "PAID_OUTSIDE_SHOPIFY"} />
                        {" "}Collect nothing: the buyer paid outside Shopify (required for a COD of 0)
                      </label>
                    </>
                  ) : <Text as="p" tone="subdued">COD can only be changed on an unpaid COD order.</Text>}
                </div>
                <InlineStack gap="300">
                  <Button submit variant="primary" disabled={busy || order.readiness !== "READY"}>Save</Button>
                  <RouteLink to="/app/shipments">Back to booking</RouteLink>
                </InlineStack>
                {order.readiness !== "READY" && <Text as="p" tone="subdued">This order is {order.readiness.toLowerCase()}. Mark it ready on Orders to edit it again.</Text>}
              </BlockStack>
            </Form>
          </Card>
        )}
        {data.audit.length > 0 && (
          <Card>
            <BlockStack gap="200">
              <Text as="h2" variant="headingMd">Edit history</Text>
              <div className="logistics-table-scroll">
                <table>
                  <thead><tr><th scope="col">Field</th><th scope="col">Before</th><th scope="col">After</th><th scope="col">Reason</th><th scope="col">By</th><th scope="col">When</th></tr></thead>
                  <tbody>{data.audit.map((row) => (
                    <tr key={row.id}>
                      <td>{row.field}</td><td>{row.oldValue ?? ""}</td><td>{row.newValue ?? ""}</td><td>{row.reason ?? ""}</td>
                      <td>{row.actorId}</td><td><TrackingTimestamp value={row.createdAt} /></td>
                    </tr>
                  ))}</tbody>
                </table>
              </div>
              <Text as="p" tone="subdued">Amounts are in minor units (paisa).</Text>
            </BlockStack>
          </Card>
        )}
      </BlockStack>
    </Page>
  );
}
