import { Banner, BlockStack, Button, Card, InlineStack, Page, Text } from "@shopify/polaris";
import { data, Form, useActionData, useLoaderData, useNavigation } from "react-router";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { adminGraphql } from "../services/channel-graphql.server";
import { requireStore } from "../services/store-access.server";
import { storeAdminUrl } from "../services/workspace-switch";
import {
  issueWorkspaceCode, listWorkspaceLinks, redeemWorkspaceCode, removeWorkspaceLink,
} from "../services/workspace-switch.server";

export async function loader({ request }: LoaderFunctionArgs) {
  const { session: { shop }, actorId, admin } = await requireStore(request);
  const [links, appHandle] = await Promise.all([
    listWorkspaceLinks({ shop, actorId }),
    adminGraphql<{ app: { handle: string | null } | null }>(admin, `#graphql
      query WorkspaceAppHome {
        app { handle }
      }
    `).then((result) => result.app?.handle ?? null, () => null),
  ]);
  return {
    shop, appHandle, links: links.map((link) => ({ ...link, url: storeAdminUrl(link.shop, appHandle) })),
  };
}

export async function action({ request }: ActionFunctionArgs) {
  const { session: { shop }, actorId } = await requireStore(request);
  const staff = { shop, actorId };
  const fields = await request.formData();
  const intent = fields.get("intent");
  if (intent === "issue") {
    const destination = fields.get("destination");
    const invite = typeof destination === "string" ? await issueWorkspaceCode(staff, destination) : null;
    if (invite) return data(invite, { headers: { "Cache-Control": "no-store" } });
    return data({ error: "Enter the .myshopify.com address of a different store." }, { status: 400 });
  }
  if (intent === "redeem") {
    const code = fields.get("code");
    if (typeof code === "string" && await redeemWorkspaceCode(staff, code)) {
      return { message: "The stores are linked for these staff accounts." };
    }
    return data({ error: "The code is unavailable for this store. Create a new code in the other store." }, { status: 400 });
  }
  if (intent === "remove") {
    const id = fields.get("id");
    if (typeof id === "string" && /^[a-z0-9]{1,40}$/.test(id) && await removeWorkspaceLink(staff, id)) {
      return { message: "Store shortcut removed." };
    }
    return data({ error: "Store shortcut unavailable." }, { status: 404 });
  }
  return data({ error: "Choose a store action." }, { status: 400 });
}

export default function Workspaces() {
  const { shop, appHandle, links } = useLoaderData<typeof loader>();
  const result = useActionData<typeof action>();
  const busy = useNavigation().state !== "idle";
  const destinationUrl = result && "destination" in result && result.destination
    ? storeAdminUrl(result.destination, appHandle)
    : null;
  return (
    <Page title="Stores" subtitle={`Current store ${shop}`}>
      <BlockStack gap="400">
        {result && "error" in result && result.error && <Banner tone="critical">{result.error}</Banner>}
        {result && "message" in result && result.message && <Banner tone="success">{result.message}</Banner>}
        {result && "code" in result && result.code && (
          <Banner title="Store linking code" tone="info">
            <BlockStack gap="200">
              <Text as="p"><code>{result.code}</code></Text>
              <Text as="p">Copy this code, open {result.destination} in Shopify and paste it under Stores within ten minutes.</Text>
              {destinationUrl && <InlineStack><Button url={destinationUrl} target="_top">Open destination in Shopify</Button></InlineStack>}
            </BlockStack>
          </Banner>
        )}
        <Card>
          <BlockStack gap="300">
            <Text as="h2" variant="headingMd">Linked stores</Text>
            <Text as="p">Shopify opens each store with its own staff permissions.</Text>
            {links.length ? links.map((link) => (
              <InlineStack key={link.id} gap="300" align="space-between" blockAlign="center" wrap>
                <Text as="span">{link.shop}</Text>
                <InlineStack gap="200">
                  {link.url && <Button url={link.url} target="_top">Open in Shopify</Button>}
                  <Form method="post">
                    <input type="hidden" name="intent" value="remove" />
                    <input type="hidden" name="id" value={link.id} />
                    <Button submit disabled={busy}>Unlink</Button>
                  </Form>
                </InlineStack>
              </InlineStack>
            )) : <Text as="p">Create a code to link a second store where you already have app access.</Text>}
          </BlockStack>
        </Card>
        <Card>
          <BlockStack gap="300">
            <Text as="h2" variant="headingMd">Link another store</Text>
            <Form method="post">
              <input type="hidden" name="intent" value="issue" />
              <InlineStack gap="200" blockAlign="center">
                <label>Store address <input name="destination" placeholder="example.myshopify.com" autoComplete="off" maxLength={80} required /></label>
                <Button submit disabled={busy}>Create code</Button>
              </InlineStack>
            </Form>
            <Form method="post">
              <input type="hidden" name="intent" value="redeem" />
              <InlineStack gap="200" blockAlign="center">
                <label>Code from your other store <input name="code" autoComplete="off" spellCheck={false} maxLength={24} required /></label>
                <Button submit disabled={busy}>Link stores</Button>
              </InlineStack>
            </Form>
            <Text as="p" tone="subdued">Creating a new code replaces your previous code from this store.</Text>
          </BlockStack>
        </Card>
      </BlockStack>
    </Page>
  );
}
