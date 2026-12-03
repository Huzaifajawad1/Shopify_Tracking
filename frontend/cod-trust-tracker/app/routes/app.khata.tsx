import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { Form, Link, useActionData, useLoaderData, useNavigation } from "react-router";
import { PrivateDownload } from "../components/private-download";
import { Badge, Banner, BlockStack, Button, Card, Checkbox, InlineGrid, InlineStack, Page, Select, Text, TextField } from "@shopify/polaris";
import { TitleBar } from "@shopify/app-bridge-react";
import { useState } from "react";
import db from "../db.server";
import { LedgerInputError, cleanKind, partyKinds, describeBalance } from "../services/ledger/ledger";
import type { MessageKey } from "../i18n";
import { useI18n, Ltr } from "../i18n/react";
import { cleanText, createParty, loadHome } from "../services/ledger/ledger.server";
import { autopostSummary, rebuildKhataPostings } from "../services/ledger/autopost.server";
import { field, optionalRupees, partyKind, respond } from "../services/ledger/forms";
import { isolateLtr } from "../i18n/messages/khata";
import { financeReadPermission } from "../services/http/finance-read";
import { requireStore } from "../services/store-access.server";
import { hasStorePermission } from "../services/store-roles";

const kindKey = (kind: string) => `khata.kind${kind.charAt(0)}${kind.slice(1).toLowerCase()}` as MessageKey;

export async function loader({ request }: LoaderFunctionArgs) {
  const { session, role } = await requireStore(request, financeReadPermission);
  const params = new URL(request.url).searchParams;
  const kind = cleanKind(params.get("kind"));
  const canWrite = hasStorePermission(role, "finance");
  const [home, suppliers] = await Promise.all([
    loadHome(session.shop, params.get("q") ?? "", kind),
    canWrite ? db.supplier.findMany({ where: { shop: session.shop }, orderBy: { name: "asc" }, select: { id: true, name: true } }) : [],
  ]);
  return {
    parties: home.parties,
    youWillGet: home.totals.youWillGet.toString(),
    youWillGive: home.totals.youWillGive.toString(),
    suppliers, canWrite, q: params.get("q") ?? "", kind: kind ?? "",
  };
}

export async function action({ request }: ActionFunctionArgs) {
  const { session, actorId } = await requireStore(request, "finance");
  const form = await request.formData();
  if (field(form, "intent") === "rebuild") {
    return respond(async () => {
      const counts = await rebuildKhataPostings(session.shop);
      return { message: `Khata postings rebuilt. ${autopostSummary(counts)}.${counts.truncated ? " More remain; run it again." : ""}` };
    });
  }
  if (field(form, "intent") !== "addParty") return respond(async () => { throw new LedgerInputError("Unknown khata operation."); });
  return respond(async () => {
    const party = await createParty({ shop: session.shop, actorId }, {
      kind: partyKind(form), displayName: cleanText(field(form, "displayName"), "Name", 120, true), phone: field(form, "phone"),
      whatsappOptIn: field(form, "whatsappOptIn") === "yes", supplierId: field(form, "supplierId"),
      creditLimitMinor: optionalRupees(form, "creditLimit", "Credit limit"), notes: cleanText(field(form, "notes"), "Notes", 500),
    });
    return { message: `${party.displayName} added.`, partyId: party.id };
  });
}

export default function Khata() {
  const result = useLoaderData<typeof loader>();
  const actionResult = useActionData<typeof action>();
  const busy = useNavigation().state !== "idle";
  const { t, money } = useI18n();
  const balanceLabel = (net: bigint) => {
    const { side, amountMinor } = describeBalance(net);
    return side === "SETTLED" ? t("khata.settled") : t(side === "GET" ? "khata.balanceGet" : "khata.balanceGive", { amount: money(amountMinor) });
  };
  const [query, setQuery] = useState(result.q);
  const [filterKind, setFilterKind] = useState(result.kind);
  const [kind, setKind] = useState("CUSTOMER");
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [optIn, setOptIn] = useState(false);
  const [supplierId, setSupplierId] = useState("");
  const [creditLimit, setCreditLimit] = useState("");
  const [notes, setNotes] = useState("");
  const courierParties = result.parties.filter((party) => party.kind === "COURIER" && !party.archivedAt);
  const courierOwes = courierParties.reduce((sum, party) => sum + (BigInt(party.netMinor) > 0n ? BigInt(party.netMinor) : 0n), 0n);

  return (
    <Page>
      <TitleBar title={t("khata.title")} />
      <BlockStack gap="400">
        {actionResult && "error" in actionResult && <Banner tone="critical">{actionResult.error}</Banner>}
        {actionResult && "message" in actionResult && <Banner tone="success">{actionResult.message}</Banner>}
        <InlineGrid columns={{ xs: 1, sm: 2 }} gap="400">
          <Card>
            <BlockStack gap="100">
              <Text as="p" tone="subdued">{t("khata.youWillGet")}</Text>
              <Text as="p" variant="heading2xl" tone="success"><Ltr>{money(BigInt(result.youWillGet))}</Ltr></Text>
            </BlockStack>
          </Card>
          <Card>
            <BlockStack gap="100">
              <Text as="p" tone="subdued">{t("khata.youWillGive")}</Text>
              <Text as="p" variant="heading2xl" tone="critical"><Ltr>{money(BigInt(result.youWillGive))}</Ltr></Text>
            </BlockStack>
          </Card>
        </InlineGrid>
        {courierParties.length > 0 && (
          <Card>
            <BlockStack gap="200">
              <Text as="h2" variant="headingMd">{t("khata.courierOwesTitle", { amount: isolateLtr(money(courierOwes)) })}</Text>
              <Text as="p" tone="subdued">{t("khata.courierOwesHelp")}</Text>
              {courierParties.map((party) => (
                <InlineStack key={party.id} align="space-between" gap="200">
                  <Link to={`/app/khata/${party.id}`}>{party.displayName}</Link>
                  <Text as="span" fontWeight="semibold">{BigInt(party.netMinor) > 0n ? t("khata.courierOwes", { amount: isolateLtr(money(BigInt(party.netMinor))) }) : balanceLabel(BigInt(party.netMinor))}</Text>
                </InlineStack>
              ))}
            </BlockStack>
          </Card>
        )}
        <InlineStack gap="300">
          <Link to="/app/khata/cashbook">{t("khata.linkCashBook")}</Link>
          <Link to="/app/khata/audit">{t("khata.linkAudit")}</Link>
          <Link to="/app/khata/reminders">{t("khata.linkReminders")}</Link>
          <PrivateDownload url="/app/khata/export?type=parties" filename="khata-parties.csv" label={t("khata.downloadParties")} />
          <PrivateDownload url={`/app/khata/export?type=entries&from=${new Date().getFullYear()}-01-01&to=${new Date().toISOString().slice(0, 10)}`} filename="khata-entries.csv" label={t("khata.downloadEntries")} />
        </InlineStack>
        <Card>
          <BlockStack gap="300">
            <Form method="get">
              <InlineStack gap="200" blockAlign="end">
                <TextField label={t("khata.searchParties")} name="q" value={query} onChange={setQuery} autoComplete="off" />
                <Select label={t("khata.type")} name="kind" value={filterKind} onChange={setFilterKind}
                  options={[{ label: t("common.all"), value: "" }, ...partyKinds.map((value) => ({ label: t(kindKey(value)), value }))]} />
                <Button submit>{t("common.search")}</Button>
              </InlineStack>
            </Form>
            {result.parties.length === 0 && <Text as="p">{t("khata.noParties")}</Text>}
            {result.parties.map((party) => {
              const net = BigInt(party.netMinor);
              const { side } = describeBalance(net);
              return (
                <InlineStack key={party.id} align="space-between" gap="200" blockAlign="center">
                  <BlockStack gap="050">
                    <Link to={`/app/khata/${party.id}`}>{party.displayName}</Link>
                    <Text as="span" tone="subdued">{t(kindKey(party.kind))}{party.phoneHint ? <> · {t("khata.phoneEnds", { hint: "" })}<Ltr>{party.phoneHint}</Ltr></> : null}</Text>
                  </BlockStack>
                  <InlineStack gap="200">
                    {party.archivedAt && <Badge>{t("khata.archived")}</Badge>}
                    <Badge tone={side === "GET" ? "success" : side === "GIVE" ? "critical" : undefined}>{balanceLabel(net)}</Badge>
                  </InlineStack>
                </InlineStack>
              );
            })}
          </BlockStack>
        </Card>
        {result.canWrite && (
          <Card>
            <Form method="post">
              <input type="hidden" name="intent" value="rebuild" />
              <BlockStack gap="200">
                <Text as="h2" variant="headingMd">{t("khata.rebuildTitle")}</Text>
                <Text as="p" tone="subdued">{t("khata.rebuildHelp")}</Text>
                <InlineStack><Button submit disabled={busy}>{t("khata.rebuildTitle")}</Button></InlineStack>
              </BlockStack>
            </Form>
          </Card>
        )}
        {result.canWrite && (
          <Card>
            <Form method="post">
              <input type="hidden" name="intent" value="addParty" />
              <BlockStack gap="300">
                <Text as="h2" variant="headingMd">{t("khata.addPartyTitle")}</Text>
                <Select label={t("khata.type")} name="kind" value={kind} onChange={setKind}
                  options={partyKinds.map((value) => ({ label: t(kindKey(value)), value }))} />
                <TextField label={t("common.name")} name="displayName" value={name} onChange={setName} autoComplete="off" maxLength={120} />
                <TextField label={t("khata.mobileOptional")} name="phone" value={phone} onChange={setPhone} autoComplete="off" inputMode="tel"
                  helpText={t("khata.mobileHelp")} />
                <Checkbox label={t("khata.optInLabel")} name="whatsappOptIn" value="yes" checked={optIn} onChange={setOptIn} />
                {kind === "SUPPLIER" && (
                  <Select label={t("khata.linkSupplier")} name="supplierId" value={supplierId} onChange={setSupplierId}
                    options={[{ label: t("khata.notLinked"), value: "" }, ...result.suppliers.map(({ id, name: label }) => ({ label, value: id }))]}
                    helpText={t("khata.linkSupplierHelp")} />
                )}
                <TextField label={t("khata.creditLimitOptional")} name="creditLimit" value={creditLimit} onChange={setCreditLimit} autoComplete="off" inputMode="decimal" />
                <TextField label={t("khata.notesOptional")} name="notes" value={notes} onChange={setNotes} autoComplete="off" maxLength={500} />
                <InlineStack><Button submit variant="primary" disabled={busy || !name.trim()}>{t("khata.addPartyBtn")}</Button></InlineStack>
              </BlockStack>
            </Form>
          </Card>
        )}
      </BlockStack>
    </Page>
  );
}
