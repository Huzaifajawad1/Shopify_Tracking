import { useState } from "react";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { Form, Link, useActionData, useLoaderData, useNavigation } from "react-router";
import { Badge, Banner, BlockStack, Button, Card, InlineStack, Page, Select, Text, TextField } from "@shopify/polaris";
import { TitleBar } from "@shopify/app-bridge-react";
import { LedgerInputError, formatMinor, parseRupees } from "../services/ledger/ledger";
import { loadAudit, setReversalThreshold } from "../services/ledger/ledger.server";
import { field, respond } from "../services/ledger/forms";
import { financeReadPermission } from "../services/http/finance-read";
import { requireStore } from "../services/store-access.server";

const sourceLabels: Record<string, string> = {
  MANUAL: "Manual", PURCHASE_RECEIPT: "Purchase receipt", ORDER: "Order", REVERSAL: "Reversal",
  SHIPMENT_COD: "Delivered COD parcel", COURIER_REMITTANCE_ROW: "Courier remittance",
};

export async function loader({ request }: LoaderFunctionArgs) {
  const { session, role } = await requireStore(request, financeReadPermission);
  const params = new URL(request.url).searchParams;
  try {
    const audit = await loadAudit(session.shop, {
      partyId: params.get("party") || null, from: params.get("from") || null, to: params.get("to") || null,
    });
    return { ...audit, error: "", isOwner: role === "OWNER", party: params.get("party") ?? "", from: params.get("from") ?? "", to: params.get("to") ?? "" };
  } catch (error) {
    if (!(error instanceof LedgerInputError)) throw error;
    return { entries: [], parties: [], threshold: null, error: error.message, isOwner: role === "OWNER", party: "", from: "", to: "" };
  }
}

export async function action({ request }: ActionFunctionArgs) {
  const { session, actorId, role } = await requireStore(request, "owner");
  const form = await request.formData();
  return respond(async () => {
    const text = field(form, "threshold").trim();
    await setReversalThreshold({ shop: session.shop, actorId, role }, text ? parseRupees(text, "Threshold") : null);
    return { message: text ? "Reversal approval threshold saved." : "Reversal approval threshold removed." };
  });
}

export default function KhataAudit() {
  const data = useLoaderData<typeof loader>();
  const result = useActionData<typeof action>();
  const busy = useNavigation().state !== "idle";
  const [party, setParty] = useState(data.party);
  const [from, setFrom] = useState(data.from);
  const [to, setTo] = useState(data.to);
  const [threshold, setThreshold] = useState(data.threshold ? formatMinor(BigInt(data.threshold)) : "");
  return (
    <Page backAction={{ content: "Khata", url: "/app/khata" }} title="Khata audit log">
      <TitleBar title="Khata audit log" />
      <BlockStack gap="400">
        {data.error && <Banner tone="critical">{data.error}</Banner>}
        {result && "error" in result && <Banner tone="critical">{result.error}</Banner>}
        {result && "message" in result && <Banner tone="success">{result.message}</Banner>}
        <Card>
          <Form method="get">
            <InlineStack gap="200" blockAlign="end">
              <Select label="Party" name="party" value={party} onChange={setParty}
                options={[{ label: "All parties", value: "" }, ...data.parties.map((entry) => ({ label: entry.displayName, value: entry.id }))]} />
              <TextField label="From" name="from" type="date" value={from} onChange={setFrom} autoComplete="off" />
              <TextField label="To" name="to" type="date" value={to} onChange={setTo} autoComplete="off" />
              <Button submit>Filter</Button>
            </InlineStack>
          </Form>
        </Card>
        <Card>
          <BlockStack gap="300">
            <Text as="h2" variant="headingMd">Entries created and reversed</Text>
            {data.entries.length === 0 && <Text as="p">No entries match.</Text>}
            {data.entries.map((entry) => (
              <BlockStack key={entry.id} gap="050">
                <InlineStack align="space-between" gap="200">
                  <Text as="span">
                    <Link to={`/app/khata/${entry.partyId}`}>{entry.party}</Link> · {entry.direction === "GAVE" ? "You gave" : "You got"} · {sourceLabels[entry.sourceType]}
                    {entry.reference ? ` · ${entry.reference}` : ""}
                  </Text>
                  <InlineStack gap="200">
                    <Badge tone={entry.action === "Reversal" ? "attention" : undefined}>{entry.action}</Badge>
                    <Text as="span" fontWeight="semibold">{formatMinor(BigInt(entry.amountMinor))}</Text>
                  </InlineStack>
                </InlineStack>
                <Text as="span" tone="subdued">{entry.action} by {entry.actor} at {entry.at.slice(0, 16).replace("T", " ")} UTC</Text>
                {entry.reversal && (
                  <Text as="span" tone="subdued">Reversed by {entry.reversal.actor} at {entry.reversal.at.slice(0, 16).replace("T", " ")} UTC{entry.reversal.reason ? `: ${entry.reversal.reason}` : ""}</Text>
                )}
              </BlockStack>
            ))}
            <Text as="p" tone="subdued">Shows the latest 200 matching entries. Entries cannot be edited or deleted.</Text>
          </BlockStack>
        </Card>
        {data.isOwner && (
          <Card>
            <Form method="post">
              <BlockStack gap="300">
                <Text as="h2" variant="headingMd">Reversal approval threshold</Text>
                <Text as="p" tone="subdued">Reversing an entry at or above this amount needs the owner or finance role. Leave empty for no extra limit.</Text>
                <TextField label="Threshold (Rs)" name="threshold" value={threshold} onChange={setThreshold} autoComplete="off" inputMode="decimal" />
                <InlineStack><Button submit disabled={busy}>Save threshold</Button></InlineStack>
              </BlockStack>
            </Form>
          </Card>
        )}
      </BlockStack>
    </Page>
  );
}
