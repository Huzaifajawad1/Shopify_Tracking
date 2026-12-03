import { useState } from "react";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { Form, Link, useActionData, useLoaderData, useNavigation } from "react-router";
import { Badge, Banner, BlockStack, Button, Card, Checkbox, InlineGrid, InlineStack, Page, Select, Text, TextField } from "@shopify/polaris";
import { TitleBar } from "@shopify/app-bridge-react";
import {
  LedgerInputError, ageingBuckets, cashDirectionFor, defaultAccountFor, describeBalance, formatMinor,
  methods, parseDay, parseRupees,
} from "../services/ledger/ledger";
import type { MessageKey } from "../i18n";
import { isolateLtr } from "../i18n/messages/khata";
import { Ltr, useI18n } from "../i18n/react";
import {
  cleanText, loadParty, nonceKey, postOrder, postPurchaseReceipt, recordEntry, reverseEntry, sendReminder,
  setPartyArchived, updateParty,
} from "../services/ledger/ledger.server";
import { direction, field, method, optionalDay, optionalRupees, pick, respond } from "../services/ledger/forms";
import { financeReadPermission } from "../services/http/finance-read";
import { requireStore } from "../services/store-access.server";
import { hasStorePermission } from "../services/store-roles";
import { clearPartyPhone, reminderPartyInfo, sendManualReminder } from "../services/ledger/reminders.server";
import db from "../db.server";
import { StateTextField } from "../components/state-text-field";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { session, role } = await requireStore(request, financeReadPermission);
  const detail = await loadParty(session.shop, params.partyId ?? "");
  if (!detail) throw new Response("Party not found.", { status: 404 });
  const reminder = await reminderPartyInfo(session.shop, detail.party.id);
  return { ...detail, reminder, canWrite: hasStorePermission(role, "finance"), nonce: crypto.randomUUID() };
}

export async function action({ request, params }: ActionFunctionArgs) {
  const { session, actorId, role } = await requireStore(request, "finance");
  const form = await request.formData();
  const actor = { shop: session.shop, actorId, role };
  const partyId = params.partyId ?? "";
  return respond(async () => {
    switch (field(form, "intent")) {
      case "entry": {
        const party = await db.ledgerParty.findUnique({ where: { shop_id: { shop: session.shop, id: partyId } }, select: { id: true } });
        if (!party) throw new LedgerInputError("Party not found.");
        const meth = method(form);
        const cashAccount = field(form, "postToCashbook") === "yes"
          ? pick(field(form, "cashAccount"), ["CASH", "BANK", "WALLET"] as const, "cash book account") : null;
        return recordEntry(actor, {
          partyId, direction: direction(form), amountMinor: parseRupees(field(form, "amount")),
          occurredOn: parseDay(field(form, "occurredOn"), "Entry date"), method: meth,
          reference: cleanText(field(form, "reference"), "Reference", 120), dueOn: optionalDay(form, "dueOn", "Due date"),
          note: cleanText(field(form, "note"), "Note", 300), nonce: nonceKey(field(form, "nonce")), cashAccount,
          confirmDuplicate: field(form, "confirmDuplicate") === "yes",
        });
      }
      case "reverse":
        return reverseEntry(actor, field(form, "entryId"), field(form, "reason"));
      case "postReceipt":
        return postPurchaseReceipt(actor, {
          partyId, receiptId: field(form, "receiptId"), amountMinor: parseRupees(field(form, "amount"), "Bill amount"),
          dueOn: optionalDay(form, "dueOn", "Due date"), note: cleanText(field(form, "note"), "Note", 300),
        });
      case "postOrder":
        return postOrder(actor, { partyId, orderRef: field(form, "orderRef"), dueOn: optionalDay(form, "dueOn", "Due date"), allowCod: field(form, "allowCod") === "yes" });
      case "remind":
        return sendReminder(actor, partyId, field(form, "phone"));
      case "remindCloud": {
        const sent = await sendManualReminder(actor, partyId, field(form, "phone"), field(form, "saveNumber") === "yes");
        return sent.status === "SUBMITTED" ? { message: sent.message } : { error: sent.message };
      }
      case "forgetNumber":
        await clearPartyPhone(actor, partyId);
        return { message: "Saved number removed. Automatic reminders for this party are off." };
      case "update":
        await updateParty(actor, partyId, {
          phone: field(form, "phone"), whatsappOptIn: field(form, "whatsappOptIn") === "yes",
          creditLimitMinor: optionalRupees(form, "creditLimit", "Credit limit"), notes: cleanText(field(form, "notes"), "Notes", 500),
        });
        return { message: "Party updated." };
      case "archive":
        await setPartyArchived(actor, partyId, true);
        return { message: "Party archived." };
      case "unarchive":
        await setPartyArchived(actor, partyId, false);
        return { message: "Party restored." };
      default:
        throw new LedgerInputError("Unknown khata operation.");
    }
  });
}


export default function KhataParty() {
  const detail = useLoaderData<typeof loader>();
  const result = useActionData<typeof action>();
  const busy = useNavigation().state !== "idle";
  const { t, money } = useI18n();
  const balanceLabel = (value: bigint) => {
    const { side: balanceSide, amountMinor } = describeBalance(value);
    return balanceSide === "SETTLED" ? t("khata.settled") : t(balanceSide === "GET" ? "khata.balanceGet" : "khata.balanceGive", { amount: isolateLtr(money(amountMinor)) });
  };
  const meaning = (direction: "GAVE" | "GOT") => t(`khata.dir${direction === "GAVE" ? "Gave" : "Got"}${party.kind === "SUPPLIER" ? "Supplier" : "Customer"}` as MessageKey);
  const { party, canWrite } = detail;
  const net = BigInt(detail.netMinor);
  const { side } = describeBalance(net);
  const [dir, setDir] = useState(party.kind === "SUPPLIER" ? "GOT" : "GAVE");
  const [amount, setAmount] = useState("");
  const [dueOn, setDueOn] = useState("");
  const [reference, setReference] = useState("");
  const [note, setNote] = useState("");
  const [date, setDate] = useState(detail.today);
  const [meth, setMeth] = useState("CASH");
  const [toCash, setToCash] = useState(false);
  const [account, setAccount] = useState("CASH");
  const [confirmed, setConfirmed] = useState(false);
  const [allowCod, setAllowCod] = useState(false);
  const [saveNumber, setSaveNumber] = useState(false);
  const [optIn, setOptIn] = useState(party.whatsappOptIn);
  const [notes, setNotes] = useState(party.notes);
  const [limit, setLimit] = useState(party.creditLimitMinor ? formatMinor(BigInt(party.creditLimitMinor)) : "");
  const moves = cashDirectionFor(party.kind, dir as "GAVE" | "GOT") !== null;
  const outcome = result as { message?: string; error?: string; warning?: string; duplicate?: boolean } | undefined;
  const duplicate = Boolean(outcome?.duplicate);
  const link = result && "link" in result ? (result as { message: string; link: string; text: string }) : null;

  return (
    <Page backAction={{ content: t("khata.title"), url: "/app/khata" }} title={party.displayName}
      secondaryActions={[{ content: t("khata.printStatement"), url: `/app/khata/statement/${party.id}` }]}>
      <TitleBar title={party.displayName} />
      <BlockStack gap="400">
        {outcome?.error && <Banner tone="critical">{outcome.error}</Banner>}
        {duplicate && outcome?.message && <Banner tone="warning" title={t("khata.dupTitle")}>{outcome.message}</Banner>}
        {outcome?.message && !link && !duplicate && <Banner tone="success">{outcome.message}</Banner>}
        {outcome?.warning && <Banner tone="warning" title={t("khata.creditLimitTitle")}>{outcome.warning}</Banner>}
        {detail.creditWarning && !outcome?.warning && <Banner tone="warning" title={t("khata.creditExceededTitle")}>{detail.creditWarning}</Banner>}
        {link && (
          <Banner tone="success" title={link.message}>
            <BlockStack gap="200">
              <textarea readOnly rows={8} value={link.text} style={{ width: "100%" }} aria-label={t("khata.reminderMessage")} />
              <InlineStack gap="200">
                <a href={link.link} target="_blank" rel="noopener noreferrer">{t("khata.openWhatsapp")}</a>
                <Button onClick={() => void navigator.clipboard?.writeText(link.text)}>{t("khata.copyMessage")}</Button>
              </InlineStack>
            </BlockStack>
          </Banner>
        )}
        <Card>
          <InlineStack align="space-between" blockAlign="center">
            <BlockStack gap="100">
              <Text as="p" tone="subdued">{t(`khata.kind${party.kind.charAt(0)}${party.kind.slice(1).toLowerCase()}` as MessageKey)}{party.phoneHint ? <> · {t("khata.numberEnds", { hint: "" })}<Ltr>{party.phoneHint}</Ltr></> : null}{party.archived ? ` · ${t("khata.archivedTag")}` : ""}</Text>
              <Text as="p" variant="heading2xl" tone={side === "GET" ? "success" : side === "GIVE" ? "critical" : undefined}>
                {party.kind === "COURIER" && side === "GET" ? t("khata.courierOwes", { amount: isolateLtr(money(net)) }) : balanceLabel(net)}
              </Text>
              {party.creditLimitMinor && <Text as="p" tone="subdued">{t("khata.creditLimitLine", { amount: isolateLtr(money(BigInt(party.creditLimitMinor))) })}</Text>}
            </BlockStack>
            <BlockStack gap="100">
              <Badge tone={party.whatsappOptIn ? "success" : undefined}>{party.whatsappOptIn ? t("khata.consentOn") : t("khata.consentOff")}</Badge>
              {detail.lastReminderAt && <Text as="span" tone="subdued">{t("khata.lastReminder", { date: isolateLtr(detail.lastReminderAt.slice(0, 10)) })}</Text>}
            </BlockStack>
          </InlineStack>
        </Card>
        <Card>
          <BlockStack gap="200">
            <Text as="h2" variant="headingMd">{party.kind === "SUPPLIER" ? t("khata.agePayables") : t("khata.ageReceivables")}</Text>
            <InlineGrid columns={{ xs: 2, sm: 5 }} gap="200">
              {ageingBuckets.map((bucket) => (
                <BlockStack key={bucket} gap="050">
                  <Text as="span" tone="subdued">{bucket === "current" ? t("khata.ageCurrent") : <Ltr>{bucket}</Ltr>}</Text>
                  <Text as="span" variant="headingMd"><Ltr>{money(BigInt(detail.ageing.buckets[bucket]))}</Ltr></Text>
                </BlockStack>
              ))}
            </InlineGrid>
            {BigInt(detail.ageing.unallocatedCreditMinor) > 0n && (
              <Text as="p" tone="subdued">{t("khata.advanceUnapplied", { amount: isolateLtr(money(BigInt(detail.ageing.unallocatedCreditMinor))) })}</Text>
            )}
            <Text as="p" tone="subdued">{t("khata.fifo")}</Text>
          </BlockStack>
        </Card>
        {canWrite && !party.archived && (
          <Card>
            <Form method="post">
              <input type="hidden" name="intent" value="entry" />
              <input type="hidden" name="nonce" value={detail.nonce} />
              <BlockStack gap="300">
                <Text as="h2" variant="headingMd">{t("khata.addEntryTitle")}</Text>
                <Select label={t("khata.type")} name="direction" value={dir} onChange={setDir} options={[
                  { label: t("khata.youGaveOption", { meaning: meaning("GAVE") }), value: "GAVE" },
                  { label: t("khata.youGotOption", { meaning: meaning("GOT") }), value: "GOT" },
                ]} />
                <TextField label={t("khata.amountRs")} name="amount" value={amount} onChange={setAmount} autoComplete="off" inputMode="decimal" helpText={t("khata.amountHelp")} />
                <TextField label={t("common.date")} name="occurredOn" type="date" value={date} onChange={setDate} autoComplete="off" />
                <Select label={t("khata.method")} name="method" value={meth} onChange={(value) => { setMeth(value); setAccount(defaultAccountFor(value as (typeof methods)[number])); }}
                  options={methods.map((value) => ({ label: t(`khata.m${value}` as MessageKey), value }))} />
                <TextField label={t("khata.dueOptional")} name="dueOn" type="date" value={dueOn} onChange={setDueOn} autoComplete="off" />
                <TextField label={t("khata.referenceOptional")} name="reference" value={reference} onChange={setReference} autoComplete="off" maxLength={120} />
                <TextField label={t("khata.noteOptional")} name="note" value={note} onChange={setNote} autoComplete="off" maxLength={300} />
                {moves && (
                  <>
                    <Checkbox label={t("khata.alsoCashBook")} name="postToCashbook" value="yes" checked={toCash} onChange={setToCash} />
                    {toCash && <Select label={t("khata.cashBookAccount")} name="cashAccount" value={account} onChange={setAccount}
                      options={[{ label: t("khata.accCash"), value: "CASH" }, { label: t("khata.accBank"), value: "BANK" }, { label: t("khata.accWallet"), value: "WALLET" }]} />}
                  </>
                )}
                {duplicate && <Checkbox label={t("khata.addAnyway")} name="confirmDuplicate" value="yes" checked={confirmed} onChange={setConfirmed} />}
                <InlineStack><Button submit variant="primary" disabled={busy || !amount.trim() || (duplicate && !confirmed)}>{t("khata.saveEntry")}</Button></InlineStack>
              </BlockStack>
            </Form>
          </Card>
        )}
        {canWrite && !party.archived && party.kind === "SUPPLIER" && detail.unposted.length > 0 && (
          <Card>
            <Form method="post">
              <input type="hidden" name="intent" value="postReceipt" />
              <BlockStack gap="300">
                <Text as="h2" variant="headingMd">{t("khata.postBillTitle")}</Text>
                <Text as="p" tone="subdued">{t("khata.postBillHelp")}</Text>
                <Select label={t("khata.receipt")} name="receiptId" options={detail.unposted.map((receipt) => ({ label: receipt.label, value: receipt.id }))} />
                <StateTextField label={t("khata.billAmountRs")} name="amount" inputMode="decimal" />
                <StateTextField label={t("khata.dueOptional")} name="dueOn" type="date" />
                <InlineStack><Button submit disabled={busy}>{t("khata.postBill")}</Button></InlineStack>
              </BlockStack>
            </Form>
          </Card>
        )}
        {canWrite && !party.archived && party.kind === "CUSTOMER" && (
          <Card>
            <Form method="post">
              <input type="hidden" name="intent" value="postOrder" />
              <BlockStack gap="300">
                <Text as="h2" variant="headingMd">{t("khata.postOrderTitle")}</Text>
                <StateTextField label={t("khata.orderRef")} name="orderRef" helpText={t("khata.orderRefHelp")} />
                <StateTextField label={t("khata.dueOptional")} name="dueOn" type="date" />
                <Checkbox label={t("khata.allowCod")} name="allowCod" value="yes" checked={allowCod} onChange={setAllowCod} />
                <InlineStack><Button submit disabled={busy}>{t("khata.postOrder")}</Button></InlineStack>
              </BlockStack>
            </Form>
          </Card>
        )}
        {canWrite && net > 0n && detail.reminder.cloudReady && (
          <Card>
            <Form method="post">
              <input type="hidden" name="intent" value="remindCloud" />
              <BlockStack gap="300">
                <Text as="h2" variant="headingMd">{t("khata.cloudTitle")}</Text>
                <Text as="p" tone="subdued">
                  {t("khata.cloudHelp")}{" "}
                  {detail.reminder.hasSavedNumber ? t("khata.cloudSaved") : party.phoneHint ? t("khata.cloudEnterEnding", { hint: isolateLtr(party.phoneHint) }) : t("khata.cloudEnter")}
                </Text>
                <StateTextField label={t("khata.partyWhatsapp")} name="phone" inputMode="tel" />
                {!detail.reminder.hasSavedNumber && (
                  <Checkbox label={t("khata.saveNumber")} name="saveNumber" value="yes" checked={saveNumber} onChange={setSaveNumber}
                    helpText={t("khata.saveNumberHelp")} />
                )}
                <InlineStack gap="200">
                  <Button submit variant="primary" disabled={busy || !party.whatsappOptIn || !party.hasPhone}>{t("khata.sendReminder")}</Button>
                </InlineStack>
              </BlockStack>
            </Form>
            {detail.reminder.hasSavedNumber && (
              <Form method="post">
                <input type="hidden" name="intent" value="forgetNumber" />
                <InlineStack gap="200" blockAlign="center">
                  <Text as="span" tone="subdued">{t("khata.numberSaved", { date: isolateLtr(detail.reminder.savedAt?.slice(0, 10) ?? "") })}</Text>
                  <Button submit disabled={busy}>{t("khata.removeNumber")}</Button>
                </InlineStack>
              </Form>
            )}
          </Card>
        )}
        {canWrite && net > 0n && (
          <Card>
            <Form method="post">
              <input type="hidden" name="intent" value="remind" />
              <BlockStack gap="300">
                <Text as="h2" variant="headingMd">{t("khata.remindTitle")}</Text>
                <Text as="p" tone="subdued">
                  {party.phoneHint ? t("khata.remindHelpEnding", { hint: isolateLtr(party.phoneHint) }) : t("khata.remindHelp")}
                </Text>
                <StateTextField label={t("khata.partyWhatsapp")} name="phone" inputMode="tel" />
                <InlineStack><Button submit disabled={busy || !party.whatsappOptIn || !party.hasPhone}>{t("khata.prepareReminder")}</Button></InlineStack>
              </BlockStack>
            </Form>
          </Card>
        )}
        <Card>
          <BlockStack gap="300">
            <Text as="h2" variant="headingMd">{t("khata.entriesTitle")}</Text>
            {detail.entries.length === 0 && <Text as="p">{t("khata.noEntries")}</Text>}
            {detail.entries.map((entry) => (
              <BlockStack key={entry.id} gap="100">
                <InlineStack align="space-between" gap="200">
                  <Text as="span"><Ltr>{entry.occurredOn}</Ltr> · {entry.direction === "GAVE" ? t("khata.youGave") : t("khata.youGot")} · {t(`khata.src${entry.sourceType}` as MessageKey)}{entry.reference ? <> · <Ltr>{entry.reference}</Ltr></> : null}</Text>
                  <InlineStack gap="200">
                    {entry.reversed && <Badge>{t("khata.reversed")}</Badge>}
                    <Text as="span" fontWeight="semibold"><Ltr>{formatMinor(BigInt(entry.amountMinor))}</Ltr></Text>
                  </InlineStack>
                </InlineStack>
                {(entry.note || entry.dueOn) && <Text as="span" tone="subdued">{entry.dueOn ? `${t("khata.dueOn", { date: isolateLtr(entry.dueOn) })} ` : ""}{entry.note}</Text>}
                {canWrite && !entry.reversed && entry.sourceType !== "REVERSAL" && (
                  <details>
                    <summary>{t("khata.reverse")}</summary>
                    <Form method="post">
                      <input type="hidden" name="intent" value="reverse" />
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
            <Text as="p" tone="subdued">{t("khata.entriesImmutable")}</Text>
          </BlockStack>
        </Card>
        {canWrite && (
          <Card>
            <Form method="post">
              <input type="hidden" name="intent" value="update" />
              <BlockStack gap="300">
                <Text as="h2" variant="headingMd">{t("khata.partyDetails")}</Text>
                <StateTextField label={party.hasPhone ? t("khata.replaceMobile") : t("khata.mobileOptional")} name="phone" inputMode="tel"
                  helpText={t("khata.replaceMobileHelp")} />
                <Checkbox label="This party agreed to receive WhatsApp payment reminders" name="whatsappOptIn" value="yes" checked={optIn} onChange={setOptIn} />
                <TextField label={t("khata.creditLimitOptional")} name="creditLimit" value={limit} onChange={setLimit} autoComplete="off" inputMode="decimal"
                  helpText={t("khata.creditLimitHelp")} />
                <TextField label={t("khata.notes")} name="notes" value={notes} onChange={setNotes} autoComplete="off" maxLength={500} />
                <InlineStack gap="200">
                  <Button submit disabled={busy}>{t("khata.saveDetails")}</Button>
                </InlineStack>
              </BlockStack>
            </Form>
            <Form method="post">
              <input type="hidden" name="intent" value={party.archived ? "unarchive" : "archive"} />
              <Button submit variant="plain" tone={party.archived ? undefined : "critical"} disabled={busy}>{party.archived ? t("khata.restoreParty") : t("khata.archiveParty")}</Button>
            </Form>
          </Card>
        )}
        <Link to="/app/khata">{t("khata.backToKhata")}</Link>
      </BlockStack>
    </Page>
  );
}
