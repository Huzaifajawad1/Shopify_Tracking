import { useEffect, useRef } from "react";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { Form, Link, redirect, useActionData, useFetcher, useLoaderData, useNavigation } from "react-router";
import { BlockStack, Button, Card, InlineStack, Page, Text } from "@shopify/polaris";
import { PosToggle, readIncludePos } from "../components/pos-toggle";
import { Field, LogisticsFeedback } from "../components/logistics";
import "../components/logistics.css";
import { courierProvider, courierProviders } from "../services/couriers/providers";
import {
  closeLoadsheet, loadsheetDetail, openLoadsheet, recentLoadsheets, removeLoadsheetItem, scanIntoLoadsheet, type ScanOutcome,
} from "../services/dispatch/dispatch.server";
import {
  deleteCsvTemplate, listCsvTemplates, saveCsvTemplate,
} from "../services/dispatch/csv-export.server";
import {
  columnSpecText, csvFieldLabels, csvFields, genericColumns, genericTemplateId, maxExportOrders,
} from "../services/dispatch/csv-templates";
import { BarcodeScanner } from "../components/barcode-scanner";
import { loadsheetTotals, scanTone } from "../services/dispatch/scan";
import { t as translateFor } from "../i18n";
import { Ltr, useI18n } from "../i18n/react";
import { readStaffLocale } from "../i18n/user-locale.server";
import db from "../db.server";
import { LogisticsInputError, textField } from "../services/logistics/inputs";
import { readyOrdersForBooking } from "../services/logistics/shipments.server";
import { requireStore } from "../services/store-access.server";
import { hasStorePermission } from "../services/store-roles";

export async function loader({ request }: LoaderFunctionArgs) {
  const { session, role } = await requireStore(request, "warehouse");
  const { shop } = session;
  const sheetId = new URL(request.url).searchParams.get("loadsheet") || "";
  const canExport = hasStorePermission(role, "operations");
  const includePos = readIncludePos(new URL(request.url).searchParams);
  const [accounts, recent, detail, templates, orders] = await Promise.all([
    db.courierAccount.findMany({ where: { shop, status: "ACTIVE" }, select: { id: true, provider: true, label: true }, orderBy: [{ provider: "asc" }, { label: "asc" }] }),
    recentLoadsheets(shop),
    sheetId ? loadsheetDetail(shop, sheetId) : null,
    canExport ? listCsvTemplates(shop) : [],
    canExport ? readyOrdersForBooking(shop, db, includePos) : [],
  ]);
  if (detail?.sheet.closedAt) throw redirect(`/app/dispatch/loadsheet/${detail.sheet.id}`);
  const totals = detail ? loadsheetTotals(detail.items) : null;
  return {
    accounts, canExport, includePos,
    recent: recent.map((sheet) => ({ id: sheet.id, number: sheet.number, accountId: sheet.accountId, provider: sheet.provider, createdAt: sheet.createdAt, closedAt: sheet.closedAt })),
    open: detail && totals ? {
      id: detail.sheet.id, number: detail.sheet.number, accountId: detail.sheet.accountId,
      accountLabel: detail.account ? `${courierProvider(detail.sheet.provider).name} · ${detail.account.label}` : detail.sheet.provider,
      items: detail.items.map((item) => ({
        shipmentId: item.shipmentId, trackingNumber: item.trackingNumber, orderName: item.orderName, city: item.city,
        pieces: item.pieces, codMinor: item.codMinor.toString(), scannedAt: item.scannedAt,
      })),
      count: totals.count, pieces: totals.pieces, codMinor: totals.codMinor.toString(),
    } : null,
    templates: templates.map((template) => ({
      id: template.id, provider: template.provider, name: template.name, spec: columnSpecText(template.columns as { header: string; field: never }[]),
    })),
    orders: orders.map((order) => ({ id: order.id, name: order.name, city: order.city })),
    genericSpec: columnSpecText(genericColumns),
  };
}

export async function action({ request }: ActionFunctionArgs) {
  const { session, actorId, role } = await requireStore(request, "warehouse");
  const { shop } = session;
  const form = await request.formData();
  const intent = textField(form, "intent");
  try {
    if (intent === "open") {
      const sheet = await openLoadsheet(shop, actorId, textField(form, "accountId"));
      return redirect(`/app/dispatch?loadsheet=${encodeURIComponent(sheet.id)}`);
    }
    if (intent === "scan") {
      const scan = await scanIntoLoadsheet(shop, actorId, textField(form, "loadsheetId"), textField(form, "code"));
      return { scan };
    }
    if (intent === "remove") {
      return { message: await removeLoadsheetItem(shop, textField(form, "loadsheetId"), textField(form, "shipmentId")) };
    }
    if (intent === "close") {
      const id = textField(form, "loadsheetId");
      await closeLoadsheet(shop, actorId, id, textField(form, "handedOverTo"), textField(form, "note"));
      return redirect(`/app/dispatch/loadsheet/${encodeURIComponent(id)}`);
    }
    if (intent === "save_template" || intent === "delete_template") {
      if (!hasStorePermission(role, "operations")) throw new Response("This action requires an operations role.", { status: 403 });
      if (intent === "delete_template") return { message: await deleteCsvTemplate(shop, textField(form, "templateId")) };
      return {
        message: await saveCsvTemplate(
          shop, actorId, textField(form, "templateId") || null, textField(form, "provider"), textField(form, "name"), String(form.get("spec") ?? ""),
        ),
      };
    }
    return { error: translateFor((await readStaffLocale(shop, actorId)).locale, "dispatch.invalidAction") };
  } catch (error) {
    if (error instanceof LogisticsInputError) return { error: error.message };
    throw error;
  }
}

const toneColors = {
  success: { background: "#cdfee1", border: "#0c5132" },
  warning: { background: "#ffd79d", border: "#5e4200" },
  critical: { background: "#fed3d1", border: "#8e1f0b" },
} as const;

function ScanPanel({ loadsheetId }: { loadsheetId: string }) {
  const { t } = useI18n();
  const fetcher = useFetcher<{ scan?: ScanOutcome; error?: string }>();
  const input = useRef<HTMLInputElement>(null);
  const busy = fetcher.state !== "idle";
  useEffect(() => {
    if (fetcher.state === "idle") {
      if (input.current) input.current.value = "";
      input.current?.focus();
    }
  }, [fetcher.state, fetcher.data]);
  const scan = fetcher.data?.scan;
  const tone = scan ? toneColors[scanTone[scan.state]] : fetcher.data?.error ? toneColors.critical : null;
  return (
    <BlockStack gap="300">
      <fetcher.Form method="post">
        <input type="hidden" name="intent" value="scan" />
        <input type="hidden" name="loadsheetId" value={loadsheetId} />
        <Field label={t("dispatch.scanLabel")}>
          {/* eslint-disable-next-line jsx-a11y/no-autofocus */}
          <input ref={input} dir="ltr" name="code" autoFocus autoComplete="off" autoCapitalize="characters" spellCheck={false} maxLength={64} readOnly={busy} />
        </Field>
      </fetcher.Form>
      <BarcodeScanner label={t("dispatch.scanWithCamera")} onScan={(code) => {
        if (!input.current) return;
        input.current.value = code;
        input.current.form?.requestSubmit();
      }} />
      <div aria-live="assertive" role="status">
        {tone ? (
          <div style={{ ...tone, borderStyle: "solid", borderWidth: 3, borderRadius: 8, padding: "1rem", fontSize: "1.5rem", fontWeight: 700 }}>
            <span dir="auto">{scan ? scan.message : fetcher.data?.error}</span>
          </div>
        ) : null}
      </div>
    </BlockStack>
  );
}

export default function Dispatch() {
  const data = useLoaderData<typeof loader>();
  const result = useActionData<typeof action>() as { message?: string; error?: string } | undefined;
  const busy = useNavigation().state === "submitting";
  const { open } = data;
  const { t, money, integer, dateTime } = useI18n();
  return (
    <Page title={t("dispatch.title")} subtitle={t("dispatch.subtitle")} secondaryActions={[
      { content: t("dispatch.labelsLink"), url: "/app/labels" },
    ]}>
      <BlockStack gap="400">
        <LogisticsFeedback result={result} />
        {!open ? (
          <Card>
            <Form method="post">
              <input type="hidden" name="intent" value="open" />
              <BlockStack gap="300">
                <Text as="h2" variant="headingMd">{t("dispatch.startTitle")}</Text>
                <AccountPicker accounts={data.accounts} />
                <div><Button submit variant="primary" disabled={busy}>{t("dispatch.openLoadsheet")}</Button></div>
              </BlockStack>
            </Form>
          </Card>
        ) : (
          <>
            <Card>
              <BlockStack gap="300">
                <Text as="h2" variant="headingMd"><Ltr>{open.number}</Ltr> · {open.accountLabel}</Text>
                <Text as="p">{t("dispatch.sheetSummary", { count: integer(open.count), pieces: integer(open.pieces), cod: money(BigInt(open.codMinor)) })}</Text>
                <ScanPanel loadsheetId={open.id} />
              </BlockStack>
            </Card>
            <Card>
              <div className="logistics-table-scroll">
                <table>
                  <thead><tr><th scope="col">{t("dispatch.colTracking")}</th><th scope="col">{t("dispatch.colOrder")}</th><th scope="col">{t("dispatch.colCity")}</th><th scope="col">{t("dispatch.colPieces")}</th><th scope="col">{t("dispatch.colCod")}</th><th scope="col">{t("dispatch.colScanned")}</th><th scope="col"><span className="Polaris-VisuallyHidden">{t("dispatch.remove")}</span></th></tr></thead>
                  <tbody>
                    {open.items.map((item) => (
                      <tr key={item.shipmentId}>
                        <td><Ltr>{item.trackingNumber}</Ltr></td><td><Ltr>{item.orderName}</Ltr></td><td>{item.city || "—"}</td><td><Ltr>{integer(item.pieces)}</Ltr></td><td><Ltr>{money(BigInt(item.codMinor))}</Ltr></td>
                        <td><time dateTime={new Date(item.scannedAt).toISOString()}>{dateTime(item.scannedAt)}</time></td>
                        <td>
                          <Form method="post">
                            <input type="hidden" name="intent" value="remove" />
                            <input type="hidden" name="loadsheetId" value={open.id} />
                            <input type="hidden" name="shipmentId" value={item.shipmentId} />
                            <Button submit size="slim" disabled={busy}>{t("dispatch.remove")}</Button>
                          </Form>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
            <Card>
              <Form method="post">
                <input type="hidden" name="intent" value="close" />
                <input type="hidden" name="loadsheetId" value={open.id} />
                <BlockStack gap="300">
                  <Text as="h2" variant="headingMd">{t("dispatch.closeTitle")}</Text>
                  <Text as="p">{t("dispatch.closeHelp")}</Text>
                  <div className="logistics-form-grid">
                    <Field label={t("dispatch.handedOver")}><input name="handedOverTo" required maxLength={100} /></Field>
                    <Field label={t("dispatch.note")}><input name="note" maxLength={350} /></Field>
                  </div>
                  <div><Button submit variant="primary" tone="critical" disabled={busy || open.count === 0}>{t("dispatch.closeButton", { count: integer(open.count) })}</Button></div>
                </BlockStack>
              </Form>
            </Card>
          </>
        )}
        <Card>
          <BlockStack gap="200">
            <Text as="h2" variant="headingMd">{t("dispatch.related")}</Text>
            <InlineStack gap="400">
              <Link to="/app/dispatch/returns-scan">{t("dispatch.scanReturnsLink")}</Link>
              <Link to="/app/labels">{t("dispatch.printLabelsLink")}</Link>
            </InlineStack>
            <Text as="h3" variant="headingSm">{t("dispatch.recent")}</Text>
            {data.recent.length === 0 ? <Text as="p">{t("dispatch.noneYet")}</Text> : (
              <ul>
                {data.recent.map((sheet) => (
                  <li key={sheet.id}>
                    <Link to={sheet.closedAt ? `/app/dispatch/loadsheet/${sheet.id}` : `/app/dispatch?loadsheet=${sheet.id}`}><Ltr>{sheet.number}</Ltr></Link>
                    {" "}{courierProvider(sheet.provider).name} · {sheet.closedAt ? t("dispatch.stateClosed") : t("dispatch.stateOpen")}
                  </li>
                ))}
              </ul>
            )}
          </BlockStack>
        </Card>
        {data.canExport ? <ExportCard data={data} busy={busy} /> : null}
      </BlockStack>
    </Page>
  );
}

function AccountPicker({ accounts }: { accounts: { id: string; label: string; provider: string }[] }) {
  const { t } = useI18n();
  return (
    <Field label={t("dispatch.courierAccount")}>
      <select name="accountId" defaultValue="" required>
        <option value="">{t("dispatch.chooseAccount")}</option>
        {accounts.map((account) => (
          <option key={account.id} value={account.id}>{courierProvider(account.provider).name} · {account.label}</option>
        ))}
      </select>
    </Field>
  );
}

function ExportCard({ data, busy }: { data: ReturnType<typeof useLoaderData<typeof loader>>; busy: boolean }) {
  const { t } = useI18n();
  return (
    <>
      <Card>
        <Form method="post" action="/app/dispatch/export" reloadDocument>
          <BlockStack gap="300">
            <Text as="h2" variant="headingMd">{t("dispatch.csvTitle")}</Text>
            <Text as="p">{t("dispatch.csvHelp")}</Text>
            <Field label={t("dispatch.template")}>
              <select name="templateId" defaultValue={genericTemplateId}>
                <option value={genericTemplateId}>{t("dispatch.generic")}</option>
                {data.templates.map((template) => <option key={template.id} value={template.id}>{courierProvider(template.provider).name} · {template.name}</option>)}
              </select>
            </Field>
            <PosToggle includePos={data.includePos} />
            {data.orders.length === 0 ? <Text as="p">{t("dispatch.noReady")}</Text> : (
              <fieldset style={{ border: 0, padding: 0, margin: 0, maxHeight: "16rem", overflow: "auto" }}>
                <legend>{t("dispatch.readyOrders", { max: maxExportOrders })}</legend>
                {data.orders.map((order) => (
                  <label key={order.id} style={{ display: "block" }}>
                    <input type="checkbox" name="orderIds" value={order.id} /> <Ltr>{order.name}</Ltr> {order.city ? `· ${order.city}` : ""}
                  </label>
                ))}
              </fieldset>
            )}
            <div><Button submit disabled={busy || data.orders.length === 0}>{t("dispatch.downloadCsv")}</Button></div>
          </BlockStack>
        </Form>
      </Card>
      <Card>
        <BlockStack gap="300">
          <Text as="h2" variant="headingMd">{t("dispatch.templatesTitle")}</Text>
          <Text as="p">{t("dispatch.templatesHelp", { sources: csvFields.map((field) => `${field} (${csvFieldLabels[field]})`).join(", ") })}</Text>
          {data.templates.map((template) => (
            <Form method="post" key={template.id}>
              <input type="hidden" name="templateId" value={template.id} />
              <BlockStack gap="200">
                <Text as="h3" variant="headingSm">{courierProvider(template.provider).name} · {template.name}</Text>
                <TemplateFields provider={template.provider} name={template.name} spec={template.spec} />
                <InlineStack gap="200">
                  <button type="submit" name="intent" value="save_template" disabled={busy}>{t("dispatch.save")}</button>
                  <button type="submit" name="intent" value="delete_template" disabled={busy}>{t("dispatch.delete")}</button>
                </InlineStack>
              </BlockStack>
            </Form>
          ))}
          <Form method="post">
            <BlockStack gap="200">
              <Text as="h3" variant="headingSm">{t("dispatch.newTemplate")}</Text>
              <TemplateFields provider="OTHER" name="" spec={data.genericSpec} />
              <div><button type="submit" name="intent" value="save_template" disabled={busy}>{t("dispatch.addTemplate")}</button></div>
            </BlockStack>
          </Form>
        </BlockStack>
      </Card>
    </>
  );
}

function TemplateFields({ provider, name, spec }: { provider: string; name: string; spec: string }) {
  const { t } = useI18n();
  return (
    <>
      <div className="logistics-form-grid">
        <Field label={t("dispatch.courier")}>
          <select name="provider" defaultValue={provider}>
            {Object.keys(courierProviders).map((id) => <option key={id} value={id}>{courierProvider(id).name}</option>)}
          </select>
        </Field>
        <Field label={t("dispatch.templateName")}><input name="name" defaultValue={name} maxLength={60} required /></Field>
      </div>
      <Field label={t("dispatch.columns")}><textarea dir="ltr" name="spec" defaultValue={spec} rows={8} required /></Field>
    </>
  );
}
