import { useEffect, useState } from "react";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { data, Form, useActionData, useLoaderData, useNavigation } from "react-router";
import { Badge, Banner, BlockStack, Button, Card, InlineStack, Page, Select, Text, TextField } from "@shopify/polaris";
import { TitleBar } from "@shopify/app-bridge-react";
import { PrivateDownload } from "../components/private-download";
import { maxAttachmentBytes, parseDayOfMonth, parseMonth } from "../services/expenses";
import {
  addExpense, addExpenseCategory, addRecurringExpense, endRecurringExpense, generateRecurringExpenses, loadExpenses,
  setExpenseCategoryArchived,
} from "../services/expenses.server";
import { field, pick, respond } from "../services/ledger/forms";
import { LedgerInputError, karachiToday, parseDay, parseRupees } from "../services/ledger/ledger";
import { translator, type MessageKey } from "../i18n";
import { readStaffLocale } from "../i18n/user-locale.server";
import { isolateLtr } from "../i18n/messages/khata";
import { Ltr, useI18n } from "../i18n/react";
import { BodyTooLargeError, limitedFormData } from "../services/http/limited-form-data.server";
import { requireStore } from "../services/store-access.server";
import { hasStorePermission } from "../services/store-roles";

const accounts = ["CASH", "BANK", "WALLET"] as const;

export async function loader({ request }: LoaderFunctionArgs) {
  const { session: { shop }, role } = await requireStore(request, "finance");
  const params = new URL(request.url).searchParams;
  const from = params.get("from") ? parseDay(params.get("from"), "From date") : null;
  const to = params.get("to") ? parseDay(params.get("to"), "To date") : null;
  const categoryId = /^[A-Za-z0-9]{1,40}$/.test(params.get("category") ?? "") ? params.get("category") : null;
  await generateRecurringExpenses(shop);
  const book = await loadExpenses(shop, { from, to, categoryId });
  const names = new Map(book.categories.map((category) => [category.id, category.name]));
  return {
    today: karachiToday(), from, to, categoryId, canWrite: hasStorePermission(role, "finance"), maxMb: maxAttachmentBytes / 1024 / 1024,
    categories: book.categories.map(({ id, name, archivedAt }) => ({ id, name, archived: Boolean(archivedAt) })),
    expenses: book.expenses.map((row) => ({
      id: row.id, category: names.get(row.categoryId) ?? null, amountMinor: row.amountMinor.toString(), date: row.occurredOn.toISOString().slice(0, 10),
      account: row.account, note: row.note, recurring: Boolean(row.recurringId), attachment: book.attached.get(row.id) ?? null,
    })),
    recurring: book.recurring.map((row) => ({
      id: row.id, category: names.get(row.categoryId) ?? null, amountMinor: row.amountMinor.toString(), day: row.dayOfMonth, since: row.startMonth, account: row.account,
    })),
    totalMinor: book.totalMinor.toString(),
  };
}

export async function action({ request }: ActionFunctionArgs) {
  const { session, actorId } = await requireStore(request, "finance");
  const { locale } = await readStaffLocale(session.shop, actorId);
  const t = translator(locale);
  const mb = maxAttachmentBytes / 1024 / 1024;
  let form: FormData;
  try {
    form = await limitedFormData(request, maxAttachmentBytes + 64 * 1024);
  } catch (error) {
    if (error instanceof BodyTooLargeError) return data({ error: t("expenses.receiptTooBig", { mb }) }, { status: 413 });
    throw error;
  }
  const actor = { shop: session.shop, actorId };
  return respond(async () => {
    switch (field(form, "intent")) {
      case "expense": {
        const file = form.get("receipt");
        const attachment = file instanceof File && file.size > 0
          ? (file.size > maxAttachmentBytes ? (() => { throw new LedgerInputError(t("expenses.receiptTooBig", { mb })); })() : new Uint8Array(await file.arrayBuffer()))
          : null;
        return addExpense(actor, {
          categoryId: field(form, "categoryId"), amountMinor: parseRupees(field(form, "amount")), occurredOn: parseDay(field(form, "occurredOn"), "Date"),
          account: pick(field(form, "account"), accounts, "account"), note: field(form, "note"), nonce: field(form, "nonce"), attachment,
        });
      }
      case "category": return addExpenseCategory(session.shop, field(form, "name"));
      case "hide": return setExpenseCategoryArchived(session.shop, field(form, "id"), true);
      case "restore": return setExpenseCategoryArchived(session.shop, field(form, "id"), false);
      case "recurring":
        return addRecurringExpense(actor, {
          categoryId: field(form, "categoryId"), amountMinor: parseRupees(field(form, "amount")), account: pick(field(form, "account"), accounts, "account"),
          dayOfMonth: parseDayOfMonth(field(form, "dayOfMonth")), startMonth: parseMonth(field(form, "startMonth")), note: field(form, "note").trim(),
        });
      case "stop": return endRecurringExpense(session.shop, field(form, "id"));
      default: throw new LedgerInputError(t("expenses.unknownOperation"));
    }
  });
}

export default function Expenses() {
  const result = useLoaderData<typeof loader>();
  const actionResult = useActionData<typeof action>();
  const navigation = useNavigation();
  const busy = navigation.state !== "idle";
  const { t, money } = useI18n();
  const accountOptions = (["CASH", "BANK", "WALLET"] as const).map((value) => ({ value, label: t(`expenses.acc${value}` as MessageKey) }));
  const accountName = (value: string) => (["CASH", "BANK", "WALLET"].includes(value) ? t(`expenses.acc${value}` as MessageKey) : value);
  const categoryName = (value: string | null) => value ?? t("expenses.unknownCategory");
  const ok = Boolean(actionResult && "message" in actionResult);
  const active = result.categories.filter((category) => !category.archived);
  const options = active.map(({ id, name }) => ({ value: id, label: name }));
  const [nonce, setNonce] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [amount, setAmount] = useState("");
  const [date, setDate] = useState(result.today);
  const [account, setAccount] = useState("CASH");
  const [note, setNote] = useState("");
  const [newCategory, setNewCategory] = useState("");
  const [recurring, setRecurring] = useState({ categoryId: "", amount: "", day: "1", month: result.today.slice(0, 7), account: "CASH", note: "" });
  useEffect(() => { setNonce(crypto.randomUUID()); }, []);
  useEffect(() => { if (ok) { setNonce(crypto.randomUUID()); setAmount(""); setNote(""); } }, [ok, actionResult]);

  return (
    <Page>
      <TitleBar title={t("expenses.title")} />
      <BlockStack gap="400">
        {actionResult && "error" in actionResult && <Banner tone="critical">{actionResult.error}</Banner>}
        {actionResult && "message" in actionResult && <Banner tone="success">{actionResult.message}</Banner>}
        <Card>
          <Form method="post" encType="multipart/form-data">
            <input type="hidden" name="intent" value="expense" />
            <input type="hidden" name="nonce" value={nonce} />
            <BlockStack gap="300">
              <Text as="h2" variant="headingMd">{t("expenses.recordTitle")}</Text>
              <Select label={t("expenses.category")} name="categoryId" placeholder={t("expenses.chooseCategory")} options={options} value={categoryId} onChange={setCategoryId} />
              <TextField label={t("expenses.amountRs")} name="amount" value={amount} onChange={setAmount} autoComplete="off" inputMode="decimal" />
              <TextField label={t("common.date")} name="occurredOn" type="date" value={date} onChange={setDate} autoComplete="off" />
              <Select label={t("expenses.paidFrom")} name="account" options={accountOptions} value={account} onChange={setAccount} />
              <TextField label={t("expenses.noteOptional")} name="note" value={note} onChange={setNote} autoComplete="off" maxLength={300} />
              <label>{t("expenses.receiptLabel", { mb: result.maxMb })} <input type="file" name="receipt" accept="image/jpeg,image/png,image/webp,application/pdf" /></label>
              <InlineStack><Button submit variant="primary" disabled={busy || !nonce || !categoryId || !amount.trim()}>{t("expenses.recordBtn")}</Button></InlineStack>
              <Text as="p" tone="subdued">{t("expenses.postedHelp")}</Text>
            </BlockStack>
          </Form>
        </Card>

        <Card>
          <BlockStack gap="300">
            <Text as="h2" variant="headingMd">{t("expenses.recurringTitle")}</Text>
            {result.recurring.length === 0 && <Text as="p" tone="subdued">{t("expenses.recurringNone")}</Text>}
            {result.recurring.map((row) => (
              <InlineStack key={row.id} align="space-between" gap="200">
                <Text as="p">{t("expenses.recurringLine", { category: categoryName(row.category), amount: isolateLtr(money(BigInt(row.amountMinor))), day: isolateLtr(row.day), since: isolateLtr(row.since), account: accountName(row.account) })}</Text>
                <Form method="post"><input type="hidden" name="intent" value="stop" /><input type="hidden" name="id" value={row.id} />
                  <Button submit variant="plain" tone="critical" disabled={busy}>{t("expenses.stop")}</Button></Form>
              </InlineStack>
            ))}
            <Form method="post">
              <input type="hidden" name="intent" value="recurring" />
              <BlockStack gap="200">
                <Select label={t("expenses.category")} name="categoryId" placeholder={t("expenses.chooseCategory")} options={options} value={recurring.categoryId} onChange={(value) => setRecurring({ ...recurring, categoryId: value })} />
                <TextField label={t("expenses.amountRs")} name="amount" value={recurring.amount} onChange={(value) => setRecurring({ ...recurring, amount: value })} autoComplete="off" inputMode="decimal" />
                <TextField label={t("expenses.dayOfMonth")} name="dayOfMonth" type="number" min={1} max={28} value={recurring.day} onChange={(value) => setRecurring({ ...recurring, day: value })} autoComplete="off" />
                <TextField label={t("expenses.firstMonth")} name="startMonth" type="month" value={recurring.month} onChange={(value) => setRecurring({ ...recurring, month: value })} autoComplete="off" />
                <Select label={t("expenses.paidFrom")} name="account" options={accountOptions} value={recurring.account} onChange={(value) => setRecurring({ ...recurring, account: value })} />
                <TextField label={t("expenses.noteOptional")} name="note" value={recurring.note} onChange={(value) => setRecurring({ ...recurring, note: value })} autoComplete="off" maxLength={300} />
                <InlineStack><Button submit disabled={busy || !recurring.categoryId || !recurring.amount.trim()}>{t("expenses.addRecurring")}</Button></InlineStack>
              </BlockStack>
            </Form>
          </BlockStack>
        </Card>

        <Card>
          <BlockStack gap="300">
            <Text as="h2" variant="headingMd">{t("expenses.categoriesTitle")}</Text>
            <InlineStack gap="200">
              {result.categories.map((category) => (
                <Form method="post" key={category.id}>
                  <input type="hidden" name="intent" value={category.archived ? "restore" : "hide"} />
                  <input type="hidden" name="id" value={category.id} />
                  <InlineStack gap="100" blockAlign="center">
                    <Badge tone={category.archived ? undefined : "info"}>{category.name}</Badge>
                    <Button submit variant="plain" disabled={busy}>{category.archived ? t("expenses.restore") : t("expenses.hide")}</Button>
                  </InlineStack>
                </Form>
              ))}
            </InlineStack>
            <Form method="post">
              <input type="hidden" name="intent" value="category" />
              <InlineStack gap="200" blockAlign="end">
                <TextField label={t("expenses.newCategory")} name="name" value={newCategory} onChange={setNewCategory} autoComplete="off" maxLength={60} />
                <Button submit disabled={busy || !newCategory.trim()}>{t("expenses.addCategory")}</Button>
              </InlineStack>
            </Form>
          </BlockStack>
        </Card>

        <Card>
          <BlockStack gap="300">
            <InlineStack align="space-between">
              <Text as="h2" variant="headingMd">{t("expenses.listTitle")}</Text>
              <Text as="p" fontWeight="semibold">{t("expenses.totalLine", { amount: isolateLtr(money(BigInt(result.totalMinor))) })}</Text>
            </InlineStack>
            <Form method="get">
              <InlineStack gap="300" blockAlign="end">
                <label>{t("expenses.from")} <input name="from" type="date" defaultValue={result.from ?? ""} /></label>
                <label>{t("expenses.to")} <input name="to" type="date" defaultValue={result.to ?? ""} /></label>
                <Button submit>{t("expenses.filter")}</Button>
              </InlineStack>
            </Form>
            {result.expenses.length === 0 && <Text as="p" tone="subdued">{t("expenses.noneInRange")}</Text>}
            {result.expenses.map((row) => (
              <InlineStack key={row.id} align="space-between" gap="200" blockAlign="center">
                <Text as="p">
                  <Ltr>{row.date}</Ltr> · {categoryName(row.category)} · <Ltr>{money(BigInt(row.amountMinor))}</Ltr> · {accountName(row.account)}{row.recurring ? ` · ${t("expenses.recurringTag")}` : ""}{row.note ? ` · ${row.note}` : ""}
                </Text>
                {row.attachment && <PrivateDownload url={`/app/expenses/attachment/${row.id}`} filename={`receipt-${row.id}`} label={t("expenses.receipt")} />}
              </InlineStack>
            ))}
            <PrivateDownload url="/app/reports/business/export?report=expenses" filename="expenses.csv" label={t("expenses.downloadCsv")} />
          </BlockStack>
        </Card>
      </BlockStack>
    </Page>
  );
}
