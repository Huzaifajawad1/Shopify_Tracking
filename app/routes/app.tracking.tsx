import { Badge, Banner, BlockStack, Button, Card, DataTable, InlineStack, Page, Text } from "@shopify/polaris";
import { data, Form, Link, useActionData, useLoaderData, useNavigation } from "react-router";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import db from "../db.server";
import { requireStore } from "../services/store-access.server";
import { issueTrackingShare } from "../services/tracking-share.server";

export async function loader({ request }: LoaderFunctionArgs) {
  const { session: { shop } } = await requireStore(request, "support");
  const selected = new URL(request.url).searchParams.get("shipmentId");
  const rows = await db.shipment.findMany({
    where: { shop, status: { not: "VOIDED" }, ...(selected ? { id: selected } : {}) },
    orderBy: { createdAt: "desc" },
    take: 60,
    select: {
      id: true, trackingNumber: true, provider: true, status: true,
      order: { select: { name: true } },
      trackingShare: { select: { expiresAt: true } },
    },
  });
  return rows.map(({ trackingShare, ...row }) => ({
    ...row, isShared: !!trackingShare && trackingShare.expiresAt.getTime() > Date.now(),
  }));
}

export async function action({ request }: ActionFunctionArgs) {
  const { session: { shop } } = await requireStore(request, "support");
  const form = await request.formData();
  const shipmentId = form.get("shipmentId");
  if (typeof shipmentId !== "string" || shipmentId.length > 128) {
    return data({ error: "Choose a shipment." }, { status: 400 });
  }

  if (form.get("intent") === "revoke") {
    await db.trackingShare.deleteMany({ where: { shop, shipmentId } });
    return { message: "Tracking link revoked." };
  }
  if (form.get("intent") !== "issue") return data({ error: "Unknown tracking action." }, { status: 400 });

  let appUrl: URL;
  try {
    // Use the configured public origin, rather than a caller-controlled Host header.
    // eslint-disable-next-line no-undef
    appUrl = new URL(process.env.SHOPIFY_APP_URL ?? "");
    if (appUrl.protocol !== "https:") throw new Error("HTTPS is required");
  } catch {
    return data({ error: "A public HTTPS app URL is required to issue tracking links." }, { status: 422 });
  }
  const issued = await issueTrackingShare(shop, shipmentId);
  if (!issued) return data({ error: "Shipment not found." }, { status: 404 });
  return { link: new URL(`/track/${issued.token}`, appUrl.origin).toString() };
}

export default function TrackingLinks() {
  const rows = useLoaderData<typeof loader>();
  const result = useActionData<typeof action>();
  const busy = useNavigation().state !== "idle";
  return (
    <Page title="Customer tracking links" backAction={{ content: "Shipments", url: "/app/shipments" }} secondaryActions={[
      { content: "Tracking page branding", url: "/app/tracking-brand" },
    ]}>
      <BlockStack gap="400">
        {result && "error" in result ? <Banner tone="critical">{result.error}</Banner> : null}
        {result && "message" in result ? <Banner tone="success">{result.message}</Banner> : null}
        {result && "link" in result ? <Banner tone="success">
          <a href={result.link} target="_blank" rel="noopener noreferrer">{result.link}</a>
        </Banner> : null}
        <Card>
          <BlockStack gap="300">
            <Text as="p">Links display the parcel status and expire after 30 days. Generating a new link revokes the previous one.</Text>
            {!rows.length ? <Link to="/app/shipments">View shipments</Link> : <DataTable
              headings={["Order", "Tracking number", "Link status", "Actions"]}
              columnContentTypes={["text", "text", "text", "text"]}
              rows={rows.map((row) => [row.order.name, row.trackingNumber, <Badge key={row.id}>{row.isShared ? "Active" : "Inactive"}</Badge>,
                <InlineStack key={row.id} gap="200">
                  <Form method="post">
                    <input type="hidden" name="shipmentId" value={row.id} />
                    <input type="hidden" name="intent" value="issue" />
                    <BlockStack gap="100">
                      <Button submit disabled={busy}>{row.isShared ? "Replace tracking link" : "Generate link"}</Button>
                      {row.isShared ? <Text as="p" tone="subdued">The link you sent earlier will stop working.</Text> : null}
                    </BlockStack>
                  </Form>
                  {row.isShared ? <Form method="post">
                    <input type="hidden" name="shipmentId" value={row.id} />
                    <input type="hidden" name="intent" value="revoke" />
                    <Button submit disabled={busy}>Revoke</Button>
                  </Form> : null}
                </InlineStack>,
              ])}
            />}
          </BlockStack>
        </Card>
      </BlockStack>
    </Page>
  );
}
