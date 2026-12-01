import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { Form, useActionData, useLoaderData, useNavigation, useSearchParams } from "react-router";
import { BlockStack, Button, Card, InlineStack, Page, Text } from "@shopify/polaris";
import { Field, LogisticsFeedback } from "../components/logistics";
import "../components/logistics.css";
import { OrderRiskPanel } from "../components/order-risk";
import {
  OrderRiskInputError, addRiskBlock, assessOrderRisk, assessRecentOrders, getRiskSettings, listAssessments,
  listRiskBlocks, removeRiskBlock, saveRiskSettings,
} from "../services/order-risk/order-risk.server";
import { hasStorePermission } from "../services/store-roles";
import { classifyShopifyError, logShopifyFailure, protectedDataMessage } from "../services/shopify-errors";
import { requireStore } from "../services/store-access.server";

const text = (form: FormData, field: string) => {
  const value = form.get(field);
  return typeof value === "string" ? value.trim() : "";
};

export async function loader({ request }: LoaderFunctionArgs) {
  const { session, role } = await requireStore(request, "operations");
  const level = new URL(request.url).searchParams.get("level");
  const [assessments, blocks, settings] = await Promise.all([
    listAssessments(session.shop, level),
    listRiskBlocks(session.shop),
    getRiskSettings(session.shop),
  ]);
  return { assessments, blocks, settings, canManage: hasStorePermission(role, "operations") };
}

export async function action({ request }: ActionFunctionArgs) {
  const { session, admin, actorId } = await requireStore(request, "operations");
  const form = await request.formData();
  const intent = text(form, "intent");
  try {
    if (intent === "assess_recent") {
      const result = await assessRecentOrders(session.shop, admin, 25);
      return { message: `Assessed ${result.assessed} order(s)${result.failed ? `, ${result.failed} could not be read from Shopify` : ""}.${result.denied ? ` ${protectedDataMessage}` : ""}` };
    }
    if (intent === "reassess") {
      await assessOrderRisk(session.shop, admin, text(form, "orderId"));
      return { message: "Order re-assessed." };
    }
    if (intent === "block") {
      await addRiskBlock(session.shop, text(form, "phone"), text(form, "reason"), actorId);
      return { message: "Phone number added to the blocklist." };
    }
    if (intent === "unblock") {
      await removeRiskBlock(session.shop, text(form, "id"));
      return { message: "Phone number removed from the blocklist." };
    }
    if (intent === "settings") {
      await saveRiskSettings(session.shop, {
        duplicateWindowHours: text(form, "duplicateWindowHours"),
        highRiskReturnRatio: text(form, "highRiskReturnRatio"),
        minOrdersForRatio: text(form, "minOrdersForRatio"),
        autoHoldHigh: form.get("autoHoldHigh") === "on",
      });
      return { message: "Risk settings saved." };
    }
    return { error: "Choose a supported action." };
  } catch (error) {
    if (error instanceof OrderRiskInputError) return { error: error.message };
    logShopifyFailure("Order risk action failed.", error);
    return { error: classifyShopifyError(error) === "permission" ? protectedDataMessage : "Shopify could not return this order right now. Try again." };
  }
}

export default function OrderRisk() {
  const { assessments, blocks, settings, canManage } = useLoaderData<typeof loader>();
  const result = useActionData<typeof action>();
  const busy = useNavigation().state === "submitting";
  const [params] = useSearchParams();
  const level = params.get("level") ?? "";
  return (
    <Page title="Order risk" subtitle="Duplicate orders, fake numbers and weak addresses before you book a courier">
      <BlockStack gap="400">
        <LogisticsFeedback result={result} />
        <Card>
          <BlockStack gap="300">
            <InlineStack gap="300" blockAlign="end">
              <Form method="get">
                <Field label="Show">
                  <select name="level" defaultValue={level} onChange={(event) => event.currentTarget.form?.requestSubmit()}>
                    <option value="">All levels</option>
                    <option value="HIGH">High risk</option>
                    <option value="MEDIUM">Medium risk</option>
                    <option value="LOW">Low risk</option>
                  </select>
                </Field>
              </Form>
              {canManage && (
                <Form method="post">
                  <input type="hidden" name="intent" value="assess_recent" />
                  <Button submit disabled={busy}>Assess latest orders</Button>
                </Form>
              )}
            </InlineStack>
            {!assessments.length && <Text as="p">No assessed orders yet.</Text>}
            {assessments.map((item) => (
              <InlineStack key={item.orderId} align="space-between" blockAlign="start" gap="300">
                <BlockStack gap="100">
                  <Text as="h3" variant="headingSm">{item.orderName}{item.city ? ` · ${item.city}` : ""}</Text>
                  <OrderRiskPanel risk={item} />
                </BlockStack>
                {canManage && (
                  <Form method="post">
                    <input type="hidden" name="intent" value="reassess" />
                    <input type="hidden" name="orderId" value={item.orderId} />
                    <Button submit disabled={busy}>Re-assess</Button>
                  </Form>
                )}
              </InlineStack>
            ))}
          </BlockStack>
        </Card>
        <Card>
          <BlockStack gap="300">
            <Text as="h2" variant="headingMd">Blocklist</Text>
            <Text as="p" tone="subdued">Only a protected reference of each number is stored. The last two digits are shown to help you recognise it.</Text>
            {canManage && (
              <Form method="post" className="logistics-form-grid">
                <input type="hidden" name="intent" value="block" />
                <Field label="Mobile number"><input name="phone" required inputMode="tel" maxLength={20} autoComplete="off" /></Field>
                <Field label="Reason"><input name="reason" maxLength={200} /></Field>
                <Button submit disabled={busy}>Block number</Button>
              </Form>
            )}
            {!blocks.length && <Text as="p">No blocked numbers.</Text>}
            {blocks.map((block) => (
              <InlineStack key={block.id} gap="300" blockAlign="center">
                <Text as="span">{block.phoneHint} · {block.reason}</Text>
                {canManage && (
                  <Form method="post">
                    <input type="hidden" name="intent" value="unblock" />
                    <input type="hidden" name="id" value={block.id} />
                    <Button submit disabled={busy} tone="critical">Remove</Button>
                  </Form>
                )}
              </InlineStack>
            ))}
          </BlockStack>
        </Card>
        <Card>
          <BlockStack gap="300">
            <Text as="h2" variant="headingMd">Settings</Text>
            <Form method="post" className="logistics-form-grid">
              <input type="hidden" name="intent" value="settings" />
              <Field label="Duplicate window (hours)">
                <input name="duplicateWindowHours" type="number" min={1} max={720} defaultValue={settings.duplicateWindowHours} required disabled={!canManage} />
              </Field>
              <Field label="High-risk return ratio (0 to 1)">
                <input name="highRiskReturnRatio" type="number" min={0.05} max={1} step={0.05} defaultValue={settings.highRiskReturnRatio} required disabled={!canManage} />
              </Field>
              <Field label="Minimum finished orders before using the ratio">
                <input name="minOrdersForRatio" type="number" min={1} max={100} defaultValue={settings.minOrdersForRatio} required disabled={!canManage} />
              </Field>
              <label>
                <input name="autoHoldHigh" type="checkbox" defaultChecked={settings.autoHoldHigh} disabled={!canManage} /> Recommend holding high-risk orders
              </label>
              {canManage && <Button submit disabled={busy} variant="primary">Save settings</Button>}
            </Form>
          </BlockStack>
        </Card>
      </BlockStack>
    </Page>
  );
}
