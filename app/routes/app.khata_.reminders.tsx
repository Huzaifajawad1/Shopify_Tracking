import { useState } from "react";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { Form, Link, useActionData, useLoaderData, useNavigation } from "react-router";
import { Badge, Banner, BlockStack, Button, Card, Checkbox, InlineStack, Page, Select, Text, TextField } from "@shopify/polaris";
import { TitleBar } from "@shopify/app-bridge-react";
import type { MessageKey } from "../i18n";
import { isolateLtr } from "../i18n/messages/khata";
import { Ltr, useI18n } from "../i18n/react";
import { field, respond } from "../services/ledger/forms";
import {
  loadReminderHistory, loadReminderSettings, overdueCandidates, saveReminderSettings, sendBulkReminders,
} from "../services/ledger/reminders.server";
import { inQuietHours } from "../services/whatsapp-reminders";
import { financeReadPermission } from "../services/http/finance-read";
import { requireStore } from "../services/store-access.server";
import { hasStorePermission } from "../services/store-roles";

export async function loader({ request }: LoaderFunctionArgs) {
  const { session, role } = await requireStore(request, financeReadPermission);
  const [settings, candidates, history] = await Promise.all([
    loadReminderSettings(session.shop), overdueCandidates(session.shop), loadReminderHistory(session.shop),
  ]);
  return {
    settings, history, canWrite: hasStorePermission(role, "finance"), quiet: inQuietHours(),
    candidates: candidates.map((row) => ({
      partyId: row.partyId, name: row.name, phoneHint: row.phoneHint, amountMinor: row.amountMinor.toString(),
      overdueMinor: row.overdueMinor.toString(), oldestOverdueDays: row.oldestOverdueDays, blocker: row.blocker,
      nextEligibleAt: row.nextEligibleAt?.toISOString() ?? null,
    })),
  };
}

export async function action({ request }: ActionFunctionArgs) {
  const { session, actorId, role } = await requireStore(request, "finance");
  const form = await request.formData();
  const actor = { shop: session.shop, actorId, role };
  return respond(async () => {
    if (field(form, "intent") === "settings") {
      return saveReminderSettings(actor, {
        enabled: field(form, "enabled") === "yes", templateName: field(form, "templateName"), language: field(form, "language"),
        intervalHours: field(form, "intervalHours"), schedule: field(form, "schedule"), scheduleDay: field(form, "scheduleDay"),
        statementLink: field(form, "statementLink"), includeStatementShare: field(form, "includeStatementShare") === "yes",
      });
    }
    if (field(form, "intent") === "bulk") {
      const summary = await sendBulkReminders(actor, form.getAll("partyId").filter((value): value is string => typeof value === "string"));
      const stopped = summary.stoppedForRateLimit ? " Sending stopped early because WhatsApp refused (rate limit or permission). See the history." : "";
      return {
        message: `${summary.submitted} accepted by WhatsApp, ${summary.failed} failed, ${summary.unknown} unconfirmed, ${summary.skipped} skipped.${stopped}`,
      };
    }
    return { error: "Unknown reminder operation." };
  });
}

const statusTone = { DELIVERED: "success", READ: "success", FAILED: "critical", UNKNOWN: "warning" } as const;

export default function KhataReminders() {
  const data = useLoaderData<typeof loader>();
  const result = useActionData<typeof action>() as { message?: string; error?: string } | undefined;
  const busy = useNavigation().state !== "idle";
  const { t, money } = useI18n();
  const { settings } = data;
  const [enabled, setEnabled] = useState(settings.enabled);
  const [schedule, setSchedule] = useState<string>(settings.schedule);
  const [templateName, setTemplateName] = useState(settings.templateName);
  const [language, setLanguage] = useState(settings.language);
  const [interval, setInterval] = useState(String(settings.intervalHours));
  const [link, setLink] = useState(settings.statementLink);
  const [shareLink, setShareLink] = useState(settings.includeStatementShare);
  const [day, setDay] = useState(String(settings.schedule === "MONTHLY" ? settings.scheduleDay || 1 : settings.scheduleDay));
  const ready = data.candidates.filter((row) => !row.blocker);
  const [chosen, setChosen] = useState<string[]>(() => ready.map((row) => row.partyId));

  return (
    <Page backAction={{ content: t("khata.title"), url: "/app/khata" }} title={t("khata.remTitle")}>
      <TitleBar title={t("khata.remTitle")} />
      <BlockStack gap="400">
        {result?.error && <Banner tone="critical">{result.error}</Banner>}
        {result?.message && <Banner tone="success">{result.message}</Banner>}
        {!settings.connected && (
          <Banner tone="info" title={t("khata.tapTitle")}>
            {t("khata.tapBody", { link: "\u0000" }).split("\u0000").flatMap((part, index) => index === 0 ? [part] : [<Link key="setup" to="/app/support">{t("khata.tapLink")}</Link>, part])}
          </Banner>
        )}
        <Card>
          <Form method="post">
            <input type="hidden" name="intent" value="settings" />
            <BlockStack gap="300">
              <Text as="h2" variant="headingMd">{t("khata.cloudTemplateTitle")}</Text>
              <Text as="p" tone="subdued">
                {t("khata.templateHelp")}
              </Text>
              <Checkbox label={t("khata.sendViaCloud")} name="enabled" value="yes" checked={enabled} onChange={setEnabled} disabled={!data.canWrite} />
              <InlineStack gap="300">
                <TextField label={t("khata.templateName")} name="templateName" value={templateName} onChange={setTemplateName} autoComplete="off" disabled={!data.canWrite} />
                <TextField label={t("khata.languageCode")} name="language" value={language} onChange={setLanguage} autoComplete="off" helpText={t("khata.languageCodeHelp")} disabled={!data.canWrite} />
                <TextField label={t("khata.minHours")} name="intervalHours" type="number" min={24} max={720} value={interval} onChange={setInterval} autoComplete="off" disabled={!data.canWrite} />
              </InlineStack>
              <TextField label={t("khata.statementLink")} name="statementLink" value={link} onChange={setLink} autoComplete="off" disabled={!data.canWrite}
                helpText={t("khata.statementLinkHelp")} />
              <Checkbox label={t("khata.includeShare")} name="includeStatementShare" value="yes" checked={shareLink} onChange={setShareLink} disabled={!data.canWrite}
                helpText={t("khata.includeShareHelp")} />
              <InlineStack gap="300">
                <Select label={t("khata.schedule")} name="schedule" value={schedule} onChange={setSchedule} disabled={!data.canWrite}
                  options={[{ label: t("khata.schOff"), value: "OFF" }, { label: t("khata.schWeekly"), value: "WEEKLY" }, { label: t("khata.schMonthly"), value: "MONTHLY" }]} />
                {schedule === "WEEKLY" && (
                  <Select label={t("khata.day")} name="scheduleDay" value={day} onChange={setDay} disabled={!data.canWrite}
                    options={[0, 1, 2, 3, 4, 5, 6].map((index) => ({ label: t(`khata.wd${index}` as MessageKey), value: String(index) }))} />
                )}
                {schedule === "MONTHLY" && (
                  <TextField label={t("khata.dayOfMonth")} name="scheduleDay" type="number" min={1} max={28} value={day} onChange={setDay} autoComplete="off" disabled={!data.canWrite} />
                )}
              </InlineStack>
              <Text as="p" tone="subdued">{t("khata.autoOnlySaved")}</Text>
              {data.canWrite && <InlineStack><Button submit disabled={busy}>{t("khata.saveSettings")}</Button></InlineStack>}
            </BlockStack>
          </Form>
        </Card>
        <Card>
          <Form method="post">
            <input type="hidden" name="intent" value="bulk" />
            <BlockStack gap="300">
              <Text as="h2" variant="headingMd">{t("khata.overdueTitle")}</Text>
              {data.quiet && <Banner tone="warning">{t("khata.quietBanner")}</Banner>}
              {!data.candidates.length && <Text as="p" tone="subdued">{t("khata.noOverdue")}</Text>}
              {data.candidates.map((row) => (
                <InlineStack key={row.partyId} gap="300" blockAlign="center" align="space-between">
                  <Checkbox label={row.name} labelHidden={false} name="partyId" value={row.partyId} disabled={Boolean(row.blocker) || !settings.enabled || !data.canWrite}
                    checked={!row.blocker && chosen.includes(row.partyId)}
                    onChange={(on) => setChosen(on ? [...chosen, row.partyId] : chosen.filter((id) => id !== row.partyId))} />
                  <Text as="span">{t("khata.overdueLine", { amount: isolateLtr(money(BigInt(row.amountMinor))), days: isolateLtr(row.oldestOverdueDays) })}</Text>
                  {row.blocker
                    ? <Badge tone="attention">{`${["NO_SAVED_NUMBER", "SUPPRESSED", "INTERVAL"].includes(row.blocker) ? t(`khata.blk${row.blocker}` as MessageKey) : row.blocker}${row.nextEligibleAt ? ` ${t("khata.until", { when: isolateLtr(row.nextEligibleAt.slice(0, 16).replace("T", " ")) })}` : ""}`}</Badge>
                    : <Badge tone="success">{t("khata.ready")}</Badge>}
                </InlineStack>
              ))}
              <Text as="p" tone="subdued">{chosen.length === 1 ? t("khata.previewOne") : t("khata.previewMany", { n: chosen.length })}</Text>
              {data.canWrite && <InlineStack><Button submit variant="primary" disabled={busy || !settings.enabled || !chosen.length}>{t("khata.sendSelected")}</Button></InlineStack>}
            </BlockStack>
          </Form>
        </Card>
        <Card>
          <BlockStack gap="200">
            <Text as="h2" variant="headingMd">{t("khata.historyTitle")}</Text>
            {!data.history.length && <Text as="p" tone="subdued">{t("khata.noHistory")}</Text>}
            {data.history.map((row) => (
              <BlockStack key={row.id} gap="050">
                <InlineStack gap="300" blockAlign="center">
                  <Link to={`/app/khata/${row.partyId}`}>{row.name}</Link>
                  <Badge tone={statusTone[row.status as keyof typeof statusTone]}>{["DELIVERED", "READ", "FAILED", "UNKNOWN", "SENDING", "SUBMITTED", "SENT"].includes(row.status) ? t(`khata.st${row.status}` as MessageKey) : row.status}</Badge>
                  <Text as="span" tone="subdued"><Ltr>{money(BigInt(row.amountMinor))}</Ltr> · {["MANUAL", "BULK", "SCHEDULED"].includes(row.trigger) ? t(`khata.tr${row.trigger}` as MessageKey) : row.trigger.toLowerCase()} · <Ltr>{row.createdAt.slice(0, 16).replace("T", " ")} UTC</Ltr></Text>
                </InlineStack>
                {row.failureDetail && <Text as="p" tone="critical">{row.failureDetail}{row.failureCode ? ` ${t("khata.failureCode", { code: isolateLtr(row.failureCode) })}` : ""}</Text>}
              </BlockStack>
            ))}
          </BlockStack>
        </Card>
      </BlockStack>
    </Page>
  );
}
