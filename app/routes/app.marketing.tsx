import { useState } from "react";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { data, Form, Link, useActionData, useLoaderData, useNavigation } from "react-router";
import { Badge, Banner, BlockStack, Button, Card, InlineStack, Page, Text, TextField } from "@shopify/polaris";
import { TitleBar } from "@shopify/app-bridge-react";
import { createCheckoutCode, readCheckoutCodeInput, readCheckoutCodes } from "../services/channel-marketing.server";
import { requireStore } from "../services/store-access.server";
import { hasStorePermission } from "../services/store-roles";

export async function loader({ request }: LoaderFunctionArgs) {
  const { admin, role, session } = await requireStore(request, "view");
  const after = new URL(request.url).searchParams.get("after");
  if ((after?.length ?? 0) > 512) throw new Response("Invalid discount page.", { status: 400 });
  const shop = encodeURIComponent(session.shop.replace(/\.myshopify\.com$/, ""));
  const access = { shop, canCreate: hasStorePermission(role, "owner"), after };
  try {
    return { ...access, ...await readCheckoutCodes(admin, after), error: null };
  } catch (error) {
    if (error instanceof Response) throw error;
    return { ...access, codes: [], next: null, error: "Shopify discounts are unavailable. Check your Shopify access or try again." };
  }
}

export async function action({ request }: ActionFunctionArgs) {
  const { admin } = await requireStore(request, "owner");
  let input;
  try {
    input = readCheckoutCodeInput(await request.formData());
  } catch (error) {
    return data({ error: error instanceof Error ? error.message : "Invalid checkout discount." }, { status: 400 });
  }
  try {
    const result = await createCheckoutCode(admin, input);
    return result.error ? data({ error: result.error }, { status: 409 }) : { message: `Shopify created checkout code ${result.code}.` };
  } catch (error) {
    if (error instanceof Response) throw error;
    return data({ error: "Shopify did not confirm the code. Check the checkout codes before resubmitting." }, { status: 502 });
  }
}

export default function Marketing() {
  const result = useLoaderData<typeof loader>();
  const actionResult = useActionData<typeof action>();
  const navigation = useNavigation();
  const [code, setCode] = useState("");
  const [percentage, setPercentage] = useState("");
  const [duration, setDuration] = useState("7");
  const [usageLimit, setUsageLimit] = useState("100");
  const shopifyAdmin = `https://admin.shopify.com/store/${result.shop}`;

  return (
    <Page>
      <TitleBar title="Marketing" />
      <BlockStack gap="400">
        {actionResult && "error" in actionResult && <Banner tone="critical">{actionResult.error}</Banner>}
        {actionResult && "message" in actionResult && <Banner tone="success">{actionResult.message}</Banner>}
        <Card>
          <BlockStack gap="200">
            <Text as="h2" variant="headingMd">Checkout discounts</Text>
            <InlineStack gap="200">
              <Button url={`${shopifyAdmin}/marketing`} target="_blank">Open Shopify Marketing</Button>
              <Button url={`${shopifyAdmin}/discounts`} target="_blank">Manage discounts in Shopify</Button>
            </InlineStack>
          </BlockStack>
        </Card>
        {result.canCreate && (
          <Card>
            <Form method="post">
              <BlockStack gap="300">
                <Text as="h2" variant="headingMd">Create a percentage code</Text>
                <Text as="p" tone="subdued">Starts immediately and applies to one-time purchases. Each customer can use it once.</Text>
                <TextField label="Checkout code" name="code" value={code} onChange={setCode} autoComplete="off" maxLength={32} />
                <TextField label="Percent off" name="percentage" type="number" min={1} max={100} value={percentage} onChange={setPercentage} autoComplete="off" />
                <TextField label="Expires after (days)" name="duration" type="number" min={1} max={90} value={duration} onChange={setDuration} autoComplete="off" />
                <TextField label="Total redemption limit" name="usageLimit" type="number" min={1} max={100000} value={usageLimit} onChange={setUsageLimit} autoComplete="off" />
                <label><input type="checkbox" name="confirmed" value="yes" required /> I confirm these checkout discount settings.</label>
                <InlineStack><Button submit variant="primary" disabled={navigation.state !== "idle"}>Create checkout code</Button></InlineStack>
              </BlockStack>
            </Form>
          </Card>
        )}
        <Card>
          <BlockStack gap="300">
            <Text as="h2" variant="headingMd">Amount-off checkout codes</Text>
            {result.error && <Banner tone="warning">{result.error}</Banner>}
            {!result.error && result.codes.length === 0 && <Text as="p">No amount-off checkout codes on this page.</Text>}
            {result.codes.map((discount) => (
              <InlineStack key={discount.id} align="space-between" gap="200">
                <BlockStack gap="100">
                  <Text as="h3" variant="headingSm">{discount.title}</Text>
                  <Text as="p" tone="subdued">{discount.code ?? "Code unavailable"} · {discount.summary}</Text>
                  <Text as="p" tone="subdued">
                    {discount.asyncUsageCount}{discount.usageLimit === null ? "" : ` of ${discount.usageLimit}`} redeemed
                    {discount.endsAt ? ` · Ends ${new Date(discount.endsAt).toLocaleString("en-PK", { timeZone: "Asia/Karachi" })}` : ""}
                  </Text>
                </BlockStack>
                <Badge tone={discount.status === "ACTIVE" ? "success" : undefined}>{discount.status}</Badge>
              </InlineStack>
            ))}
            <InlineStack gap="400">
              {result.after && <Link to="/app/marketing">First page</Link>}
              {result.next && <Link to={`/app/marketing?after=${encodeURIComponent(result.next)}`}>Next page</Link>}
            </InlineStack>
          </BlockStack>
        </Card>
      </BlockStack>
    </Page>
  );
}
