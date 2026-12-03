import { useState } from "react";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { Form, Link, useActionData, useLoaderData, useNavigation } from "react-router";
import { PrivateDownload } from "../components/private-download";
import { Badge, Banner, BlockStack, Button, Card, InlineGrid, InlineStack, Page, Select, Text, TextField } from "@shopify/polaris";
import { TitleBar } from "@shopify/app-bridge-react";
import { LedgerInputError, formatMinor, parseDay, parseRupees } from "../services/ledger/ledger";
import type { MessageKey } from "../i18n";
import { isolateLtr } from "../i18n/messages/khata";
import { Ltr, useI18n } from "../i18n/react";
import { cashAccounts, manualCashCategories } from "../services/ledger/cashbook";
import { addCashEntry, loadCashbook, reverseCashEntry, setOpeningBalance } from "../services/ledger/cashbook.server";
import { field, pick, respond } from "../services/ledger/forms";
import { financeReadPermission } from "../services/http/finance-read";
import { requireStore } from "../services/store-access.server";
import { hasStorePermission } from "../services/store-roles";
import { StateTextField } from "../components/state-text-field";


export async function loader({ request }: LoaderFunctionArgs) {
  const { session, role } = await requireStore(request, financeReadPermission);
  const book = await loadCashbook(session.shop, new URL(request.url).searchParams.get("account"));
  return { ...book, canWrite: hasStorePermission(role, "finance") };
}

export async function action({ request }: ActionFunctionArgs) {
  const { session, actorId } = await requireStore(request, "finance");
  const form = await request.formData();
  const actor = { shop: session.shop, actorId };
  return respond(async () => {
    const account = pick(field(form, "account"), cashAccounts, "account");
    switch (field(form, "intent")) {
      case "entry":
        return addCashEntry(actor, {
          account, direction: pick(field(form, "direction"), ["IN", "OUT"] as const, "direction"),
          amountMinor: parseRupees(field(form, "amount")), category: pick(field(form, "category"), manualCashCategories, "category"),
          occurredOn: parseDay(field(form, "occurredOn"), "Date"), reference: field(form, "reference").trim().slice(0, 160),
        });
      case "opening":
        return setOpeningBalance(actor, {
          account, direction: pick(field(form, "direction"), ["IN", "OUT"] as const, "direction"),
          amountMinor: parseRupees(field(form, "amount"), "Opening balance"), occurredOn: parseDay(field(form, "occurredOn"), "Date"),
        });
      case "reverse":
        return reverseCashEntry(actor, field(form, "entryId"), field(form, "reason"));
      default:
        throw new LedgerInputError("Unknown cash book operation.");
    }
  });
}

export default function Cashbook() {
  const book = useLoaderData<typeof loader>();
  const result = useActionData<typeof action>();
  const busy = useNavigation().state !== "idle";
  const { t, money } = useI18n();
  const accountLabel = (account: string) => t(`khata.acc${account.charAt(0)}${account.slice(1).toLowerCase()}` as MessageKey);
  const categoryLabel = (category: string) => t(`khata.cat${category}` as MessageKey);
  const [amount, setAmount] = useState("");
  const [date, setDate] = useState(book.today);
  const [direction, setDirection] = useState("IN");
  const [category, setCategory] = useState("SALES");
  const [openingAmount, setOpeningAmount] = useState("");

  return (
    <Page backAction={{ content: t("khata.title"), url: "/app/khata" }} title={t("khata.cashTitle")}>
      <TitleBar title={t("khata.cashTitle")} />
      <BlockStack gap="400">
        {result && "error" in result && <Banner tone="critical">{result.error}</Banner>}
        {result && "message" in result && <Banner tone="success">{result.message}</Banner>}
        <InlineGrid columns={{ xs: 1, sm: 3 }} gap="400">
          {cashAccounts.map((account) => (
            <Card key={account}>
              <BlockStack gap="100">
                <Link to={`/app/khata/cashbook?account=${account}`}>{accountLabel(account)}{account === book.account ? ` ${t("khata.shown")}` : ""}</Link>
                <Text as="p" variant="headingXl"><Ltr>{money(BigInt(book.position[account]))}</Ltr></Text>
              </BlockStack>
            </Card>
          ))}
        </InlineGrid>
        <Card>
          <BlockStack gap="200">
            <Text as="h2" variant="headingMd">{t("khata.byDay", { account: accountLabel(book.account) })}</Text>
            {book.days.length === 0 && <Text as="p">{t("khata.noCashEntries")}</Text>}
            {book.days.map((day) => (
              <InlineStack key={day.date} align="space-between" gap="200">
                <Text as="span"><Ltr>{day.date}</Ltr></Text>
                <Text as="span" tone="subdued">{t("khata.dayLine", { open: isolateLtr(formatMinor(BigInt(day.openingMinor))), in: isolateLtr(formatMinor(BigInt(day.inMinor))), out: isolateLtr(formatMinor(BigInt(day.outMinor))) })}</Text>
                <Text as="span" fontWeight="semibold">{t("khata.dayClose", { close: isolateLtr(formatMinor(BigInt(day.closingMinor))) })}</Text>
              </InlineStack>
            ))}
          </BlockStack>
        </Card>
        <Card>
          <BlockStack gap="200">
            <Text as="h2" variant="headingMd">{t("khata.monthlyTitle")}</Text>
            {book.months.length === 0 && <Text as="p">{t("khata.noMonthly")}</Text>}
            {book.months.map((month) => (
              <InlineStack key={month.month} align="space-between">
                <Text as="span"><Ltr>{month.month}</Ltr></Text>
                <Text as="span">{t("khata.monthLine", { in: isolateLtr(formatMinor(BigInt(month.inMinor))), out: isolateLtr(formatMinor(BigInt(month.outMinor))) })}</Text>
              </InlineStack>
            ))}
            <PrivateDownload url={`/app/khata/export?type=cashbook&from=${book.today.slice(0, 4)}-01-01&to=${book.today}`} filename={`cashbook-${book.today.slice(0, 4)}.csv`} label={t("khata.downloadCash")} />
          </BlockStack>
        </Card>
        {book.canWrite && (
          <Card>
            <Form method="post">
              <input type="hidden" name="intent" value="entry" />
              <input type="hidden" name="account" value={book.account} />
              <BlockStack gap="300">
                <Text as="h2" variant="headingMd">{t("khata.addCashTitle", { account: accountLabel(book.account) })}</Text>
                <Select label={t("khata.direction")} name="direction" value={direction} onChange={setDirection} options={[{ label: t("khata.moneyIn"), value: "IN" }, { label: t("khata.moneyOut"), value: "OUT" }]} />
                <TextField label={t("khata.amountRs")} name="amount" value={amount} onChange={setAmount} autoComplete="off" inputMode="decimal" />
                <Select label={t("khata.category")} name="category" value={category} onChange={setCategory} options={manualCashCategories.map((value) => ({ label: categoryLabel(value), value }))} />
                <TextField label={t("common.date")} name="occurredOn" type="date" value={date} onChange={setDate} autoComplete="off" />
                <StateTextField label={t("khata.referenceOptional")} name="reference" maxLength={160} />
                <InlineStack><Button submit variant="primary" disabled={busy || !amount.trim()}>{t("khata.saveEntry")}</Button></InlineStack>
              </BlockStack>
            </Form>
          </Card>
        )}
        {book.canWrite && !book.openingSet[book.account] && (
          <Card>
            <Form method="post">
              <input type="hidden" name="intent" value="opening" />
              <input type="hidden" name="account" value={book.account} />
              <input type="hidden" name="direction" value="IN" />
              <BlockStack gap="300">
                <Text as="h2" variant="headingMd">{t("khata.openingTitle")}</Text>
                <Text as="p" tone="subdued">{t("khata.openingHelp")}</Text>
                <TextField label={t("khata.openingAmount")} name="amount" value={openingAmount} onChange={setOpeningAmount} autoComplete="off" inputMode="decimal" />
                <TextField label={t("khata.asOfDate")} name="occurredOn" type="date" value={date} onChange={setDate} autoComplete="off" />
                <InlineStack><Button submit disabled={busy || !openingAmount.trim()}>{t("khata.setOpening")}</Button></InlineStack>
              </BlockStack>
            </Form>
          </Card>
        )}
        <Card>
          <BlockStack gap="300">
            <Text as="h2" variant="headingMd">{t("khata.recentEntries")}</Text>
            {book.entries.map((entry) => (
              <BlockStack key={entry.id} gap="100">
                <InlineStack align="space-between" gap="200">
                  <Text as="span"><Ltr>{entry.occurredOn}</Ltr> · {categoryLabel(entry.category)}{entry.reference ? <> · <Ltr>{entry.reference}</Ltr></> : null}</Text>
                  <InlineStack gap="200">
                    {entry.reversed && <Badge>{t("khata.reversed")}</Badge>}
                    {entry.isReversal && <Badge>{t("khata.badgeReversal")}</Badge>}
                    {entry.linked && <Badge>{t("khata.badgeParty")}</Badge>}
                    {entry.sourced && <Badge>{t("khata.badgeRider")}</Badge>}
                    <Text as="span" fontWeight="semibold" tone={entry.direction === "IN" ? "success" : "critical"}>
                      <Ltr>{entry.direction === "IN" ? "+" : "-"}{formatMinor(BigInt(entry.amountMinor))}</Ltr>
                    </Text>
                  </InlineStack>
                </InlineStack>
                {book.canWrite && !entry.reversed && !entry.isReversal && !entry.isOpening && !entry.linked && !entry.sourced && (
                  <details>
                    <summary>{t("khata.reverse")}</summary>
                    <Form method="post">
                      <input type="hidden" name="intent" value="reverse" />
                      <input type="hidden" name="account" value={book.account} />
                      <input type="hidden" name="entryId" value={entry.id} />
                      <InlineStack gap="200" blockAlign="end">
                        <StateTextField label={t("khata.reason")} name="reason" maxLength={300} />
                        <Button submit tone="critical" disabled={busy}>{t("khata.reverseEntry")}</Button>
                      </InlineStack>
                    </Form>
                  </details>
                )}
              </BlockStack>
            ))}
          </BlockStack>
        </Card>
      </BlockStack>
    </Page>
  );
}
