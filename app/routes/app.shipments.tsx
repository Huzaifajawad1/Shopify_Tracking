import { maxApiBookingOrders, maxBulkCancel } from "../services/couriers/limits";
import { randomUUID } from "node:crypto";
import { useRef, useState } from "react";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { Form, Link as RouteLink, useActionData, useFetcher, useLoaderData, useNavigation, useRevalidator } from "react-router";
import { Badge, BlockStack, Button, ButtonGroup, Card, InlineStack, Link, Page, Text } from "@shopify/polaris";
import db from "../db.server";
import { t as translateFor, type MessageKey } from "../i18n";
import { Ltr, useI18n } from "../i18n/react";
import { readStaffLocale } from "../i18n/user-locale.server";
import { PosToggle, readIncludePos } from "../components/pos-toggle";
import { lastTrackingRefresh } from "../services/couriers/sync-settings.server";
import { AccountSelect, Field, LogisticsFeedback, ShipmentHistory, TrackingTimestamp } from "../components/logistics";
import "../components/logistics.css";
import { formatMinorUnits } from "../services/channel-money";
import { bookOrdersViaApi, listBookingAttempts, rebookLinksFor, rebookOrder, resolveReviewAttempt } from "../services/couriers/booking.server";
import { cancelShipmentsAtCourier, summarizeCancel } from "../services/couriers/automation/cancel.server";
import { getAutomationSettings, suggestForOrders } from "../services/couriers/automation/rules.server";
import { createTrackingShareMessage } from "../services/couriers/automation/share.server";
import { whatsappUrl } from "../services/couriers/automation/whatsapp";
import { CourierRequestError } from "../services/couriers/http.server";
import { courierProvider, hasCapability } from "../services/couriers/providers";
import { CsvInputError } from "../services/csv";
import {
  LogisticsInputError, bookingWorksheetLimit, carrierStatus, minorAmount, pieceCount, shipmentHeaders, shipmentTimestamp, textField,
  trackingHeaders, trackingReference,
} from "../services/logistics/inputs";
import {
  createShipment, dispatchShipments, importShipments, importTrackingEvents, listOutstandingBookingBatches, previewShipmentImport,
  readCsvUpload, readyOrdersForBooking, recordShipmentStatus,
  refreshCourierPayment, refreshCourierTracking, releaseBookingBatch,
} from "../services/logistics/shipments.server";
import {
  exceptionStatuses, nextShipmentStatuses,
} from "../services/logistics/shipment-status";
import { requireStore } from "../services/store-access.server";
import { hasStorePermission, type StorePermission } from "../services/store-roles";

const pageSize = 25;
const statusKeys: Record<string, MessageKey> = {
  BOOKED: "shipments.stBooked", DISPATCHED: "shipments.stDispatched", IN_TRANSIT: "shipments.stInTransit", OUT_FOR_DELIVERY: "shipments.stOutForDelivery",
  DELIVERY_FAILED: "shipments.stDeliveryFailed", REATTEMPT_REQUESTED: "shipments.stReattempt", RETURN_IN_TRANSIT: "shipments.stReturnTransit",
  RETURNED: "shipments.stReturned", DELIVERED: "shipments.stDelivered", VOIDED: "shipments.stVoided",
};
const attemptKeys: Record<string, MessageKey> = {
  BOOKED: "shipments.attBooked", FAILED: "shipments.attFailed", REVIEW: "shipments.attReview", PENDING: "shipments.attPending",
};
const actionPermissions: Record<string, StorePermission> = {
  register: "operations",
  release_booking: "operations",
  book_api: "operations",
  rebook: "operations",
  resolve_review: "operations",
  preview_shipments: "operations",
  import_shipments: "operations",
  import_tracking: "operations",
  handoff: "warehouse",
  status: "support",
  refresh_tracking: "support",
  refresh_payment: "finance",
  cancel_courier: "operations",
  share_tracking: "support",
};

export async function loader({ request }: LoaderFunctionArgs) {
  const { session, role } = await requireStore(request);
  const { shop } = session;
  const params = new URL(request.url).searchParams;
  const q = (params.get("q") || "").trim().slice(0, 100);
  const accountId = params.get("accountId") || "";
  const order = params.get("order") || "";
  const shipment = params.get("shipment") || "";
  const includePos = readIncludePos(params);
  if (order.length > 120 || shipment.length > 120) throw new Response("Invalid shipment filter.", { status: 400 });
  const exceptions = params.get("exceptions") === "1";
  const staleBefore = new Date(Date.now() - 48 * 60 * 60 * 1000);
  const page = Math.max(1, Math.min(10_000, Number.parseInt(params.get("page") || "1", 10) || 1));
  const permissions = {
    operations: hasStorePermission(role, "operations"),
    warehouse: hasStorePermission(role, "warehouse"),
    support: hasStorePermission(role, "support"),
    finance: hasStorePermission(role, "finance"),
  };
  const [accounts, rows, recentOrders, bookingBatches, apiAccounts, apiReadyOrders, apiAttempts] = await Promise.all([
    db.courierAccount.findMany({
      where: { shop }, select: { id: true, provider: true, label: true, status: true },
      orderBy: { label: "asc" },
    }),
    db.shipment.findMany({
      where: {
        shop,
        ...(order ? { orderId: order } : {}),
        ...(shipment ? { id: shipment } : {}),
        ...(accountId ? { accountId } : {}),
        AND: [
          ...(exceptions ? [{ OR: [
            { status: { in: [...exceptionStatuses] } },
            { status: { in: ["DISPATCHED", "IN_TRANSIT", "OUT_FOR_DELIVERY"] }, statusAt: { lt: staleBefore } },
          ] }] : []),
          ...(q ? [{ OR: [
            { trackingNumber: { contains: q.toUpperCase() } },
            { order: { name: { contains: q, mode: "insensitive" as const } } },
          ] }] : []),
        ],
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      skip: (page - 1) * pageSize,
      take: pageSize + 1,
      select: {
        id: true, trackingNumber: true, status: true, statusAt: true, codMinor: true, currency: true, pieces: true,
        accountId: true, provider: true, dispatchedAt: true,
        account: { select: { label: true, status: true, connectionStatus: true } },
        order: { select: { id: true, name: true, city: true, readiness: true, cancelledAt: true, externalId: true } },
        events: { orderBy: [{ occurredAt: "desc" }, { createdAt: "desc" }], take: 10, select: {
          id: true, source: true, status: true, occurredAt: true, note: true, applied: true, sourceReference: true,
        } },
        carrierPayment: permissions.finance,
      },
    }),
    permissions.operations ? db.merchantOrder.findMany({
      where: { shop, cancelledAt: null }, orderBy: [{ orderDate: "desc" }, { id: "desc" }], take: 40,
      select: { id: true, name: true },
    }) : Promise.resolve([]),
    permissions.operations ? listOutstandingBookingBatches(shop) : Promise.resolve([]),
    permissions.operations ? db.courierAccount.findMany({
      where: { shop, status: "ACTIVE", directBookingEnabled: true }, select: { id: true, provider: true, label: true },
      orderBy: { label: "asc" },
    }) : Promise.resolve([]),
    permissions.operations ? readyOrdersForBooking(shop, db, includePos) : Promise.resolve([]),
    permissions.operations ? listBookingAttempts(shop) : Promise.resolve([]),
  ]);
  const attemptOrders = apiAttempts.length ? await db.merchantOrder.findMany({
    where: { shop, id: { in: apiAttempts.map((attempt) => attempt.orderId) } }, select: { id: true, name: true },
  }) : [];
  const orderNames = new Map(attemptOrders.map((entry) => [entry.id, entry.name]));
  const rebookLinks = await rebookLinksFor(shop, apiAttempts.map((attempt) => attempt.orderId));
  const [automation, ruleFacts] = permissions.operations ? await Promise.all([
    getAutomationSettings(shop),
    apiReadyOrders.length ? db.merchantOrder.findMany({
      where: { shop, id: { in: apiReadyOrders.map((entry) => entry.id) } },
      select: { id: true, paymentMethod: true, city: true, totalMinor: true, confirmationRevision: true },
    }) : Promise.resolve([]),
  ]) : [{ autoBookEnabled: false }, []];
  const suggestions = await suggestForOrders(shop, ruleFacts);
  const accountLabels = new Map(apiAccounts.map((account) => [account.id, `${courierProvider(account.provider).name} · ${account.label}`]));
  return {
    autoBookEnabled: automation.autoBookEnabled,
    suggestions: Object.fromEntries([...suggestions].map(([orderId, hit]) => [orderId, {
      ruleName: hit.ruleName, autoBook: hit.autoBook, accountId: hit.accountId, accountLabel: accountLabels.get(hit.accountId) ?? null,
    }])),
    maxBulkCancel,
    apiAccounts: apiAccounts.filter((account) => hasCapability(account.provider, "book")),
    apiReadyOrders: apiReadyOrders.map((entry) => ({ ...entry, totalMinor: entry.totalMinor.toString() })),
    apiAttempts: apiAttempts.map(({ idempotencyKey, ...attempt }) => ({
      ...attempt, orderName: orderNames.get(attempt.orderId) ?? attempt.orderId,
      rebookOf: rebookLinks.get(idempotencyKey)?.previousTracking ?? (rebookLinks.has(idempotencyKey) ? "" : null),
    })),
    includePos, trackingRefreshedAt: (await lastTrackingRefresh(shop))?.toISOString() ?? null,
    accounts, permissions, recentOrders, bookingBatches, nextBookingId: permissions.operations ? randomUUID() : null,
    q, accountId, order, shipment, page, exceptions, staleBefore, hasNext: rows.length > pageSize,
    shipments: rows.slice(0, pageSize).map((row) => ({ ...row, codMinor: row.codMinor.toString() })),
  };
}

export async function action({ request }: ActionFunctionArgs) {
  const { session, actorId, role } = await requireStore(request);
  const { locale } = await readStaffLocale(session.shop, actorId);
  const t = (key: MessageKey, vars?: Record<string, string | number>) => translateFor(locale, key, vars);
  const length = Number(request.headers.get("Content-Length") || 0);
  if (length > 1_050_000) return { error: t("shipments.errCsvSize") };
  const form = await request.formData();
  const intent = textField(form, "intent");
  if (!Object.hasOwn(actionPermissions, intent)) return { error: t("shipments.errUnsupported") };
  if (!hasStorePermission(role, actionPermissions[intent])) throw new Response("This action requires a different store role.", { status: 403 });
  const shop = session.shop;
  const accountId = textField(form, "accountId");
  const shipmentId = textField(form, "shipmentId");

  try {
    if (intent === "release_booking") {
      if (form.get("verified") !== "on") throw new LogisticsInputError(t("shipments.errConfirmNone"));
      const released = await releaseBookingBatch(shop, actorId, textField(form, "batchId"));
      return { message: released ? t("shipments.msgReleased") : t("shipments.msgNoOutstanding") };
    }
    if (intent === "book_api") {
      const orderIds = form.getAll("orders").filter((id): id is string => typeof id === "string");
      const { queued } = await bookOrdersViaApi(shop, actorId, accountId, orderIds);
      return { message: t("shipments.msgQueued", { n: queued }) };
    }
    if (intent === "rebook") {
      await rebookOrder(shop, actorId, textField(form, "orderId"), accountId);
      return { message: t("shipments.msgRebooked") };
    }
    if (intent === "cancel_courier") {
      const ids = form.getAll("shipments").filter((id): id is string => typeof id === "string");
      return { message: summarizeCancel(await cancelShipmentsAtCourier(shop, actorId, ids)) };
    }
    if (intent === "share_tracking") {
      const share = await createTrackingShareMessage(shop, actorId, shipmentId);
      return { share: { shipmentId, text: share.text, link: share.link } };
    }
    if (intent === "resolve_review") {
      return { message: await resolveReviewAttempt(shop, actorId, textField(form, "attemptId"), textField(form, "trackingNumber")) };
    }
    if (intent === "register") {
      const orderRef = textField(form, "orderRef");
      if (!orderRef || orderRef.length > 255) throw new LogisticsInputError(t("shipments.errOrderRef"));
      const created = await createShipment(shop, actorId, accountId, {
        orderRef, trackingNumber: trackingReference(textField(form, "trackingNumber")),
        codMinor: minorAmount(textField(form, "codMinor")), pieces: pieceCount(textField(form, "pieces")),
      });
      return { message: created ? t("shipments.msgRegistered") : t("shipments.msgAlreadyRegistered") };
    }
    if (intent === "preview_shipments") {
      return { preview: await previewShipmentImport(shop, accountId, await readCsvUpload(form)) };
    }
    if (intent === "import_shipments") {
      const checksum = textField(form, "previewChecksum");
      if (!checksum || textField(form, "previewAccountId") !== accountId) {
        throw new LogisticsInputError(t("shipments.errPreviewFirst"));
      }
      const result = await importShipments(shop, actorId, accountId, await readCsvUpload(form), checksum);
      return { message: t("shipments.msgImported", { created: result.created, duplicate: result.duplicate }) };
    }
    if (intent === "import_tracking") {
      const result = await importTrackingEvents(shop, actorId, accountId, await readCsvUpload(form));
      return { message: t("shipments.msgTrackingImported", { applied: result.applied, recorded: result.recorded, duplicate: result.duplicate }) };
    }
    if (intent === "handoff") {
      const ids = form.getAll("shipments").filter((id): id is string => typeof id === "string");
      const message = await dispatchShipments(shop, actorId, accountId, ids);
      return { message: message ? t("shipments.msgHandoff", { n: message }) : t("shipments.msgHandoffDone") };
    }
    if (intent === "status") {
      const status = carrierStatus(textField(form, "status"));
      if (["DELIVERED", "RETURNED", "VOIDED"].includes(status) && !hasStorePermission(role, "operations")) {
        throw new Response("Setting this status requires an operations role.", { status: 403 });
      }
      const message = await recordShipmentStatus(
        shop, actorId, shipmentId, textField(form, "expectedStatus"), status,
        shipmentTimestamp(textField(form, "occurredAt")), textField(form, "note"),
      );
      return { message };
    }
    if (intent === "refresh_tracking") return { message: await refreshCourierTracking(shop, actorId, shipmentId) };
    return { message: await refreshCourierPayment(shop, shipmentId) };
  } catch (error) {
    if (error instanceof LogisticsInputError || error instanceof CourierRequestError || error instanceof CsvInputError) {
      return { error: error.message };
    }
    throw error;
  }
}

function ShipmentCsvForm({ accounts, accountId }: {
  accounts: { id: string; label: string; provider: string }[];
  accountId: string;
}) {
  const fetcher = useFetcher<typeof action>();
  const { t } = useI18n();
  const [changed, setChanged] = useState(false);
  const preview = changed ? undefined : fetcher.data?.preview;
  const invalidCount = preview?.results.filter((row) => row.status === "invalid").length ?? 0;
  const canImport = preview && preview.ready > 0 && invalidCount === 0;
  const busy = fetcher.state !== "idle";
  const feedback = changed || preview ? undefined : fetcher.data;

  return (
    <BlockStack gap="300">
      <LogisticsFeedback result={feedback} />
      <fetcher.Form method="post" encType="multipart/form-data" className="logistics-form-grid"
        onChange={() => setChanged(true)} onSubmit={() => setChanged(false)}>
        <input type="hidden" name="intent" value={canImport ? "import_shipments" : "preview_shipments"} />
        <input type="hidden" name="previewAccountId" value={preview?.accountId || ""} />
        <input type="hidden" name="previewChecksum" value={preview?.checksum || ""} />
        <AccountSelect accounts={accounts} selected={accountId} />
        <Field label={t("shipments.shipmentCsv")}><input type="file" name="csv" accept=".csv,text/csv" required /></Field>
        <Button submit disabled={busy}>{canImport ? t("shipments.importN", { n: preview.ready }) : t("shipments.previewImport")}</Button>
        <Text as="p" tone="subdued">{shipmentHeaders.join(",")}</Text>
      </fetcher.Form>
      {preview && (
        <BlockStack gap="200">
          <Text as="p">{t("shipments.previewSummary", { ready: preview.ready, included: preview.results.length - preview.ready - invalidCount, invalid: invalidCount })}</Text>
          {invalidCount > 0 && <Text as="p" tone="critical">{t("shipments.fixRows")}</Text>}
          <div className="logistics-table-scroll">
            <table>
              <thead><tr><th scope="col">{t("shipments.csvRecord")}</th><th scope="col">{t("shipments.result")}</th></tr></thead>
              <tbody>{preview.results.map((row) => (
                <tr key={row.row}>
                  <td>{row.row}</td>
                  <td>{row.status === "invalid" ? row.error : row.status === "ready" ? t("shipments.readyToRegister") : t("shipments.alreadyIncluded")}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        </BlockStack>
      )}
    </BlockStack>
  );
}

/** Staff paste the buyer's number here. It only builds a wa.me link in the browser and is never sent or stored. */
function WhatsAppShare({ shipmentId }: { shipmentId: string }) {
  const fetcher = useFetcher<typeof action>();
  const { t } = useI18n();
  const [phone, setPhone] = useState("");
  const [copied, setCopied] = useState(false);
  const share = fetcher.data && "share" in fetcher.data && fetcher.data.share?.shipmentId === shipmentId ? fetcher.data.share : undefined;
  const link = share ? whatsappUrl(phone, share.text) : null;
  return (
    <details>
      <summary>{t("shipments.shareWhatsapp")}</summary>
      <BlockStack gap="200">
        <fetcher.Form method="post">
          <input type="hidden" name="intent" value="share_tracking" />
          <input type="hidden" name="shipmentId" value={shipmentId} />
          <Button submit disabled={fetcher.state !== "idle"}>{t("shipments.createMessage")}</Button>
        </fetcher.Form>
        {fetcher.data && "error" in fetcher.data && fetcher.data.error && <Text as="p" tone="critical">{fetcher.data.error}</Text>}
        {share && (
          <BlockStack gap="200">
            <textarea readOnly rows={4} value={share.text} aria-label={t("shipments.trackingMessage")} dir="auto" />
            <Field label={t("shipments.buyerWhatsapp")}>
              <input dir="ltr" value={phone} onChange={(event) => setPhone(event.target.value)} inputMode="tel" placeholder="03xx xxxxxxx" maxLength={20} autoComplete="off" />
            </Field>
            <InlineStack gap="200">
              <Button disabled={!link} onClick={() => { if (link) window.open(link, "_blank", "noopener,noreferrer"); }}>{t("shipments.openWhatsapp")}</Button>
              <Button onClick={() => {
                void navigator.clipboard.writeText(share.text).then(() => setCopied(true), () => setCopied(false));
              }}>{copied ? t("shipments.copied") : t("shipments.copyMessage")}</Button>
            </InlineStack>
            {phone && !link && <Text as="p" tone="subdued">{t("shipments.enterMobile")}</Text>}
          </BlockStack>
        )}
      </BlockStack>
    </details>
  );
}

export default function Shipments() {
  const data = useLoaderData<typeof loader>();
  const {
    autoBookEnabled, suggestions, maxBulkCancel: bulkCancelLimit,
    accounts, permissions, shipments, recentOrders, bookingBatches, nextBookingId, apiAccounts, apiReadyOrders, apiAttempts,
    includePos, trackingRefreshedAt, accountId, order, shipment: selectedShipment, exceptions, page, q, hasNext, staleBefore,
  } = data;
  const result = useActionData<typeof action>();
  const { t, money } = useI18n();
  const amount = (minor: string, currency: string) => currency === "PKR" ? money(BigInt(minor)) : formatMinorUnits(minor, currency);
  const { revalidate } = useRevalidator();
  const busy = useNavigation().state === "submitting";
  const [downloadResult, setDownloadResult] = useState<{ error: string }>();
  const [downloading, setDownloading] = useState(false);
  const handoffForm = useRef<HTMLFormElement>(null);
  const active = accounts.filter((account) => account.status === "ACTIVE");
  const cancellable = shipments.filter((shipment) => shipment.status === "BOOKED" && shipment.account.status === "ACTIVE"
    && hasCapability(shipment.provider, "cancel"));
  const dispatchable = shipments.filter((shipment) => shipment.accountId === accountId
    && ["BOOKED", "DISPATCHED"].includes(shipment.status));
  const pagination = (target: number) => {
    const params = new URLSearchParams();
    if (q) params.set("q", q);
    if (accountId) params.set("accountId", accountId);
    if (order) params.set("order", order);
    if (selectedShipment) params.set("shipment", selectedShipment);
    if (exceptions) params.set("exceptions", "1");
    params.set("page", String(target));
    return `?${params}`;
  };

  async function download(form: FormData, fallbackName: string) {
    setDownloading(true);
    setDownloadResult(undefined);
    try {
      const response = await fetch("/app/shipments/download", { method: "POST", body: form });
      if (!response.ok) {
        const failure = await response.json().catch(() => ({}));
        throw new Error(typeof failure.error === "string" ? failure.error : t("shipments.dlUnavailable"));
      }
      const contentType = response.headers.get("Content-Type") || "";
      if (!contentType.startsWith("application/pdf") && !contentType.startsWith("text/csv")) {
        throw new Error(t("shipments.dlReopen"));
      }
      const url = URL.createObjectURL(await response.blob());
      const a = document.createElement("a");
      a.href = url;
      a.download = fallbackName;
      a.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
      if (form.get("intent") === "start_booking") void revalidate();
    } catch (error) {
      setDownloadResult({ error: error instanceof Error ? error.message : t("shipments.dlFailed") });
    } finally {
      setDownloading(false);
    }
  }

  function printHandoff() {
    setDownloadResult(undefined);
    const form = handoffForm.current;
    if (!form) return;
    const selected = new Set(new FormData(form).getAll("shipments"));
    const batch = dispatchable.filter((shipment) => selected.has(shipment.id));
    if (!batch.length) {
      setDownloadResult({ error: t("shipments.selectForHandoff") });
      return;
    }
    const windowToPrint = window.open("", "_blank", "popup");
    if (!windowToPrint) {
      setDownloadResult({ error: t("shipments.allowPopup") });
      return;
    }
    windowToPrint.opener = null;
    const doc = windowToPrint.document;
    doc.title = "Courier handoff list";
    doc.body.style.fontFamily = "system-ui, sans-serif";
    const heading = doc.createElement("h1");
    heading.textContent = "Courier handoff list";
    const details = doc.createElement("p");
    const account = accounts.find((entry) => entry.id === accountId);
    details.textContent = [
      account?.label, new Intl.DateTimeFormat("en-PK", {
        dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Karachi",
      }).format(new Date()),
    ].filter(Boolean).join(" · ");
    const table = doc.createElement("table");
    table.style.width = "100%";
    table.style.borderCollapse = "collapse";
    const headings = table.createTHead().insertRow();
    for (const title of ["Tracking", "Order", "Pieces", "Expected COD", "Handoff status"]) {
      const cell = doc.createElement("th");
      cell.scope = "col";
      cell.textContent = title;
      cell.style.textAlign = "left";
      cell.style.padding = "8px";
      headings.append(cell);
    }
    const tbody = table.createTBody();
    for (const shipment of batch) {
      const row = tbody.insertRow();
      for (const value of [
        shipment.trackingNumber, shipment.order.name, String(shipment.pieces),
        formatMinorUnits(shipment.codMinor, shipment.currency),
        shipment.status === "DISPATCHED" ? "Handed over" : "Booked",
      ]) {
        const cell = row.insertCell();
        cell.textContent = value;
        cell.style.borderTop = "1px solid #bbb";
        cell.style.padding = "8px";
      }
    }
    const signOff = doc.createElement("p");
    signOff.textContent = "Courier: __________________________    Warehouse: __________________________";
    doc.body.append(heading, details, table, signOff);
    windowToPrint.focus();
    windowToPrint.print();
  }

  return (
    <Page title={t("shipments.title")} subtitle={t("shipments.subtitle")} secondaryActions={[
      ...(permissions.operations ? [{ content: t("shipments.linkLog"), url: "/app/shipments/log" }] : []),
      ...(permissions.warehouse ? [{ content: t("shipments.linkLabels"), url: "/app/labels" }] : []),
      { content: t("shipments.linkTracking"), url: "/app/tracking" },
      ...(permissions.operations ? [
        { content: t("shipments.linkRules"), url: "/app/booking-rules" },
        { content: t("shipments.linkCities"), url: "/app/city-mapping" },
      ] : []),
    ]}>
      <BlockStack gap="400">
        <Text as="p" tone="subdued">
          {trackingRefreshedAt ? <>{t("shipments.lastRefresh")} <TrackingTimestamp value={trackingRefreshedAt} /></> : t("shipments.notRefreshed")}
        </Text>
        <LogisticsFeedback result={result} />
        <LogisticsFeedback result={downloadResult} />
        {permissions.operations && (
          <Card>
            <BlockStack gap="300">
              <Text as="h2" variant="headingMd">{t("shipments.bookApi")}</Text>
              {apiAccounts.length === 0 ? (
                <Text as="p" tone="subdued">
                  {t("shipments.noDirect", { link: "\u0000" }).split("\u0000").flatMap((part, index) => index === 0 ? [part] : [<RouteLink key="l" to="/app/couriers">{t("shipments.courierAccounts")}</RouteLink>, part])}
                </Text>
              ) : (
                <Form method="post" className="logistics-form-grid">
                  <input type="hidden" name="intent" value="book_api" />
                  <AccountSelect accounts={apiAccounts} selected={accountId} />
                  <PosToggle includePos={includePos} />
                  <fieldset>
                    <legend>{t("shipments.readyOrders", { n: maxApiBookingOrders })}</legend>
                    {apiReadyOrders.length === 0 && <Text as="p" tone="subdued">{t("shipments.noReadyOrders")}</Text>}
                    {apiReadyOrders.slice(0, maxApiBookingOrders).map((entry) => (
                      <label key={entry.id} style={{ display: "block" }}>
                        <input type="checkbox" name="orders" value={entry.id} /> <RouteLink to={`/app/orders/${encodeURIComponent(entry.id)}/booking`}>{t("shipments.editBeforeBooking")}</RouteLink> · <Ltr>{entry.name}</Ltr> · {entry.city || t("shipments.noCity")} · {entry.paymentMethod} · <Ltr>{amount(entry.totalMinor, entry.currency)}</Ltr>
                        {suggestions[entry.id] && ` · ${t("shipments.suggested", { account: suggestions[entry.id].accountLabel ?? t("shipments.unavailableAccount"), rule: suggestions[entry.id].ruleName, auto: suggestions[entry.id].autoBook ? autoBookEnabled ? t("shipments.autoBooks") : t("shipments.autoOff") : "" })}`}
                      </label>
                    ))}
                  </fieldset>
                  <Button submit variant="primary" disabled={busy || apiReadyOrders.length === 0}>{t("shipments.queueBooking")}</Button>
                  <Text as="p" tone="subdued">
                    {t("shipments.autoStatus", { state: autoBookEnabled ? t("shipments.stateOn") : t("shipments.stateOff"), link: "\u0000" }).split("\u0000").flatMap((part, index) => index === 0 ? [part] : [<RouteLink key="l" to="/app/booking-rules">{t("shipments.bookingRulesLink")}</RouteLink>, part])}
                  </Text>
                </Form>
              )}
              {apiAttempts.some((attempt) => attempt.state === "REVIEW") && (
                <BlockStack gap="200">
                  <Text as="h3" variant="headingSm">{t("shipments.needsManual")}</Text>
                  {apiAttempts.filter((attempt) => attempt.state === "REVIEW").map((attempt) => (
                    <Form key={attempt.id} method="post" className="logistics-form-grid">
                      <input type="hidden" name="intent" value="resolve_review" />
                      <input type="hidden" name="attemptId" value={attempt.id} />
                      <Text as="p">{attempt.orderName}: {attempt.errorMessage}</Text>
                      <Field label={t("shipments.portalTracking")}>
                        <input dir="ltr" name="trackingNumber" maxLength={64} defaultValue={attempt.trackingNumber ?? ""} />
                      </Field>
                      <Button submit disabled={busy}>{t("shipments.confirm")}</Button>
                    </Form>
                  ))}
                </BlockStack>
              )}
              {apiAttempts.some((attempt) => attempt.state === "FAILED") && apiAccounts.length > 0 && (
                <BlockStack gap="200">
                  <Text as="h3" variant="headingSm">{t("shipments.bookAgain")}</Text>
                  {apiAttempts.filter((attempt, index, all) => attempt.state === "FAILED"
                    && all.findIndex((other) => other.orderId === attempt.orderId) === index).map((attempt) => (
                    <Form key={attempt.id} method="post" className="logistics-form-grid">
                      <input type="hidden" name="intent" value="rebook" />
                      <input type="hidden" name="orderId" value={attempt.orderId} />
                      <Text as="p">{attempt.orderName}: {attempt.errorMessage}</Text>
                      <AccountSelect accounts={apiAccounts} selected={attempt.accountId} />
                      <Button submit disabled={busy}>{t("shipments.rebook")}</Button>
                    </Form>
                  ))}
                </BlockStack>
              )}
              {apiAttempts.length > 0 && (
                <div className="logistics-table-scroll">
                  <table>
                    <thead><tr><th scope="col">{t("shipments.colOrder")}</th><th scope="col">{t("shipments.colState")}</th><th scope="col">{t("shipments.colTracking")}</th><th scope="col">{t("shipments.colDetail")}</th><th scope="col">{t("shipments.colWhen")}</th></tr></thead>
                    <tbody>{apiAttempts.map((attempt) => (
                      <tr key={attempt.id}>
                        <td><Ltr>{attempt.orderName}</Ltr></td>
                        <td><Badge tone={attempt.state === "BOOKED" ? "success" : attempt.state === "FAILED" ? "critical" : "attention"}>{t(attemptKeys[attempt.state] ?? "shipments.attPending")}</Badge></td>
                        <td><Ltr>{attempt.trackingNumber ?? ""}</Ltr></td>
                        <td>
                          {attempt.errorMessage ?? ""}
                          {attempt.rebookOf !== null && <Text as="p" tone="subdued">{t("shipments.rebookingOf", { ref: attempt.rebookOf || t("shipments.earlierAttempt") })}</Text>}
                        </td>
                        <td><TrackingTimestamp value={attempt.createdAt} /></td>
                      </tr>
                    ))}</tbody>
                  </table>
                </div>
              )}
            </BlockStack>
          </Card>
        )}
        {permissions.operations && cancellable.length > 0 && (
          <Card>
            <Form method="post" onSubmit={(event) => {
              if (!window.confirm(t("shipments.confirmCancelMany"))) event.preventDefault();
            }}>
              <BlockStack gap="300">
                <Text as="h2" variant="headingMd">{t("shipments.cancelAtCourier")}</Text>
                <Text as="p" tone="subdued">{t("shipments.cancelHelp", { n: bulkCancelLimit })}</Text>
                <input type="hidden" name="intent" value="cancel_courier" />
                {cancellable.slice(0, bulkCancelLimit).map((shipment) => (
                  <label key={shipment.id} style={{ display: "block" }}>
                    <input type="checkbox" name="shipments" value={shipment.id} /> <Ltr>{shipment.trackingNumber}</Ltr> · <Ltr>{shipment.order.name}</Ltr> · {courierProvider(shipment.provider).name}
                  </label>
                ))}
                <InlineStack><Button submit tone="critical" disabled={busy}>{t("shipments.cancelSelected")}</Button></InlineStack>
              </BlockStack>
            </Form>
          </Card>
        )}
        {permissions.operations && (
          <Card>
            <BlockStack gap="300">
              <Text as="h2" variant="headingMd">{t("shipments.registerExisting")}</Text>
              {bookingBatches.length > 0 && (
                <BlockStack gap="200">
                  <Text as="h3" variant="headingSm">{t("shipments.outstandingBatches")}</Text>
                  {bookingBatches.map((batch) => (
                    <details key={batch.id}>
                      <summary>
                        {courierProvider(batch.provider).name} · {batch.account.label} · {t("shipments.batchOutstanding", { n: batch._count.orders })} · <TrackingTimestamp value={batch.createdAt} />
                      </summary>
                      <BlockStack gap="200">
                        <Text as="p">{t("shipments.checkPortal")}</Text>
                        <InlineStack>
                          <Button disabled={downloading} onClick={() => {
                            const form = new FormData();
                            form.set("intent", "booking_worksheet");
                            form.set("batchId", batch.id);
                            void download(form, `courier-booking-${batch.id}.csv`);
                          }}>{t("shipments.downloadOutstanding")}</Button>
                        </InlineStack>
                        <Form method="post">
                          <input type="hidden" name="intent" value="release_booking" />
                          <input type="hidden" name="batchId" value={batch.id} />
                          <BlockStack gap="100">
                            <label><input type="checkbox" name="verified" required /> {t("shipments.verifiedNone")}</label>
                            <InlineStack><Button submit disabled={busy}>{t("shipments.releaseOutstanding")}</Button></InlineStack>
                          </BlockStack>
                        </Form>
                      </BlockStack>
                    </details>
                  ))}
                </BlockStack>
              )}
              {active.length ? (
                <>
                  <Text as="p" tone="subdued">{t("shipments.reserveHelp")}</Text>
                  <form className="logistics-form-grid" onSubmit={(event) => {
                    event.preventDefault();
                    if (nextBookingId) void download(new FormData(event.currentTarget), `courier-booking-${nextBookingId}.csv`);
                  }}>
                    <input type="hidden" name="intent" value="start_booking" />
                    <input type="hidden" name="batchId" value={nextBookingId ?? ""} />
                    <AccountSelect accounts={active} selected={accountId} />
                    <PosToggle includePos={includePos} />
                    <Button submit disabled={busy || downloading}>{t("shipments.reserveDownload", { n: bookingWorksheetLimit })}</Button>
                  </form>
                  <Text as="p" tone="subdued">{t("shipments.minorHelp")}</Text>
                  <Form method="post" className="logistics-form-grid">
                    <input type="hidden" name="intent" value="register" />
                    <AccountSelect accounts={active} selected={accountId} />
                    <Field label={t("shipments.orderRef")}><input dir="ltr" name="orderRef" list="recent-shipment-orders" required maxLength={255} /></Field>
                    <datalist id="recent-shipment-orders">
                      {recentOrders.map((order) => <option key={order.id} value={order.id}>{order.name}</option>)}
                    </datalist>
                    <Field label={t("shipments.trackingNumber")}><input dir="ltr" name="trackingNumber" required maxLength={64} /></Field>
                    <Field label={t("shipments.codMinor")}><input dir="ltr" name="codMinor" inputMode="numeric" maxLength={15} /></Field>
                    <Field label={t("shipments.pieces")}><input dir="ltr" name="pieces" type="number" min={1} max={100} defaultValue={1} required /></Field>
                    <Button submit variant="primary" disabled={busy}>{t("shipments.registerShipment")}</Button>
                  </Form>
                  <details>
                    <summary>{t("shipments.importFiles")}</summary>
                    <BlockStack gap="300">
                      <Text as="p" tone="subdued">{t("shipments.importHelp")}</Text>
                      <ShipmentCsvForm accounts={active} accountId={accountId} />
                      <Form method="post" encType="multipart/form-data" className="logistics-form-grid">
                        <input type="hidden" name="intent" value="import_tracking" />
                        <AccountSelect accounts={active} selected={accountId} />
                        <Field label={t("shipments.trackingCsv")}><input type="file" name="csv" accept=".csv,text/csv" required /></Field>
                        <Button submit disabled={busy}>{t("shipments.importTracking")}</Button>
                        <Text as="p" tone="subdued">{trackingHeaders.join(",")}</Text>
                      </Form>
                    </BlockStack>
                  </details>
                </>
              ) : <Text as="p">{t("shipments.addActive", { link: "\u0000" }).split("\u0000").flatMap((part, index) => index === 0 ? [part] : [<RouteLink key="l" to="/app/couriers">{t("shipments.courierAccountLink")}</RouteLink>, part])}</Text>}
            </BlockStack>
          </Card>
        )}
        <Card>
          <Form method="get" className="logistics-form-grid">
            {order && <input name="order" type="hidden" value={order} />}
            {selectedShipment && <input name="shipment" type="hidden" value={selectedShipment} />}
            <Field label={t("shipments.orderOrTracking")}><input dir="ltr" name="q" defaultValue={q} maxLength={100} /></Field>
            <Field label={t("shipments.courierAccount")}>
              <select name="accountId" defaultValue={accountId}>
                <option value="">{t("shipments.allAccounts")}</option>
                {accounts.map((account) => <option key={account.id} value={account.id}>{account.label}</option>)}
              </select>
            </Field>
            <label><input type="checkbox" name="exceptions" value="1" defaultChecked={exceptions} /> {t("shipments.exceptionsOnly")}</label>
            <Button submit>{t("shipments.filter")}</Button>
            {(order || selectedShipment) && <RouteLink to="/app/shipments">{t("shipments.viewAll")}</RouteLink>}
          </Form>
        </Card>
        {permissions.warehouse && dispatchable.length > 0 && (
          <Card>
            <BlockStack gap="300">
              <Text as="h2" variant="headingMd">{t("shipments.handoff")}</Text>
              <Form ref={handoffForm} method="post">
                <input type="hidden" name="intent" value="handoff" />
                <input type="hidden" name="accountId" value={accountId} />
                <BlockStack gap="300">
                  <div className="logistics-table-scroll">
                    <table>
                      <thead><tr><th scope="col">{t("shipments.colSelect")}</th><th scope="col">{t("shipments.colTracking")}</th><th scope="col">{t("shipments.colOrder")}</th><th scope="col">{t("shipments.colPieces")}</th><th scope="col">{t("shipments.colReadiness")}</th></tr></thead>
                      <tbody>
                        {dispatchable.map((shipment) => (
                          <tr key={shipment.id}>
                            <td>
                              <input type="checkbox" name="shipments" value={shipment.id} aria-label={t("shipments.selectRow", { tracking: shipment.trackingNumber })} />
                            </td>
                            <td><Ltr>{shipment.trackingNumber}</Ltr></td><td><Ltr>{shipment.order.name}</Ltr></td><td><Ltr>{shipment.pieces}</Ltr></td>
                            <td>{shipment.status === "DISPATCHED" ? t("shipments.handedOver") : shipment.order.cancelledAt ? t("shipments.cancelled") : shipment.order.readiness}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <ButtonGroup>
                    <Button submit disabled={busy}>{t("shipments.recordHandoff")}</Button>
                    <Button disabled={downloading} onClick={() => {
                      if (!handoffForm.current) return;
                      const form = new FormData(handoffForm.current);
                      form.set("intent", "manifest");
                      void download(form, "shipment-handoff.csv");
                    }}>{t("shipments.downloadHandoff")}</Button>
                    <Button onClick={printHandoff}>{t("shipments.printHandoff")}</Button>
                  </ButtonGroup>
                </BlockStack>
              </Form>
            </BlockStack>
          </Card>
        )}
        {!shipments.length && <Card><Text as="p">{t("shipments.noMatching")}</Text></Card>}
        {shipments.map((shipment) => {
          const provider = courierProvider(shipment.provider);
          const stale = ["DISPATCHED", "IN_TRANSIT", "OUT_FOR_DELIVERY"].includes(shipment.status)
            && new Date(shipment.statusAt) < new Date(staleBefore);
          const status = statusKeys[shipment.status] ? t(statusKeys[shipment.status]) : shipment.status;
          const mayUsePostEx = shipment.provider === "POSTEX" && shipment.account.status === "ACTIVE"
            && shipment.account.connectionStatus !== "MANUAL";
          const shopifyTrackingAvailable = permissions.warehouse && !shipment.order.cancelledAt
            && /^gid:\/\/shopify\/Order\/\d+$/.test(shipment.order.externalId)
            && !["VOIDED", "RETURNED", "RETURN_IN_TRANSIT"].includes(shipment.status);
          const returnAvailable = permissions.support && ["DELIVERED", "RETURN_IN_TRANSIT", "RETURNED"].includes(shipment.status);
          const next = nextShipmentStatuses(shipment.status).filter((value) => (
            value !== "DISPATCHED" && (value !== "VOIDED" || permissions.operations)
          ));
          return (
            <Card key={shipment.id}>
              <BlockStack gap="300">
                <InlineStack align="space-between" blockAlign="center" gap="300">
                  <Text as="h2" variant="headingMd"><Ltr>{shipment.trackingNumber}</Ltr> · <Ltr>{shipment.order.name}</Ltr></Text>
                  <InlineStack gap="200">
                    <Badge tone={shipment.status === "DELIVERED" ? "success" : exceptionStatuses.some((value) => value === shipment.status) ? "attention" : undefined}>
                      {status}
                    </Badge>
                    {stale && <Badge tone="attention">{t("shipments.noMovement")}</Badge>}
                  </InlineStack>
                </InlineStack>
                <Text as="p" tone="subdued">
                  {[provider.name, shipment.account.label, shipment.order.city, t("shipments.piece", { n: shipment.pieces }), amount(shipment.codMinor, shipment.currency)].filter(Boolean).join(" · ")}
                </Text>
                {shipment.dispatchedAt && (
                  <Text as="p" tone="subdued">{t("shipments.handedOverAt")} <TrackingTimestamp value={shipment.dispatchedAt} /></Text>
                )}
                <InlineStack gap="300" blockAlign="center">
                  <RouteLink to={`/app/orders?order=${encodeURIComponent(shipment.order.id)}`}>{t("shipments.viewOrder")}</RouteLink>
                  {permissions.support && <RouteLink to={`/app/support?order=${encodeURIComponent(shipment.order.id)}`}>{t("shipments.openSupport")}</RouteLink>}
                  {provider.trackingPortal && <Link url={provider.trackingPortal} external>{t("shipments.courierTracking")}</Link>}
                  {permissions.warehouse && shipment.status === "BOOKED" && (
                    <RouteLink to={`/app/shipments/pick?shipmentId=${encodeURIComponent(shipment.id)}`}>{t("shipments.pickChecklist")}</RouteLink>
                  )}
                  {shopifyTrackingAvailable && (
                    <RouteLink to={`/app/shipments/tracking?shipmentId=${encodeURIComponent(shipment.id)}`}>{t("shipments.shopifyTracking")}</RouteLink>
                  )}
                  {shipment.status === "VOIDED" && permissions.operations && apiAccounts.length > 0 && shipment.order.readiness === "READY" && (
                    <Form method="post">
                      <input type="hidden" name="intent" value="rebook" />
                      <input type="hidden" name="orderId" value={shipment.order.id} />
                      <AccountSelect accounts={apiAccounts} selected={shipment.accountId} />
                      <Button submit disabled={busy}>{t("shipments.rebookOrder")}</Button>
                    </Form>
                  )}
                  {returnAvailable && <RouteLink to={`/app/returns?shipmentId=${encodeURIComponent(shipment.id)}`}>{t("shipments.registerReturn")}</RouteLink>}
                  {mayUsePostEx && permissions.support && (
                    <Form method="post">
                      <input type="hidden" name="shipmentId" value={shipment.id} />
                      <input type="hidden" name="intent" value="refresh_tracking" />
                      <Button submit disabled={busy}>{t("shipments.refreshTracking")}</Button>
                    </Form>
                  )}
                  {mayUsePostEx && permissions.warehouse && (
                    <Button disabled={downloading} onClick={() => {
                      const form = new FormData();
                      form.set("intent", "label");
                      form.set("shipmentId", shipment.id);
                      void download(form, `postex-${shipment.trackingNumber}.pdf`);
                    }}>{t("shipments.downloadPostex")}</Button>
                  )}
                  {mayUsePostEx && permissions.finance && shipment.codMinor !== "0" && (
                    <Form method="post">
                      <input type="hidden" name="shipmentId" value={shipment.id} />
                      <input type="hidden" name="intent" value="refresh_payment" />
                      <Button submit disabled={busy}>{t("shipments.checkRemittance")}</Button>
                    </Form>
                  )}
                </InlineStack>
                {shipment.carrierPayment && (
                  <Text as="p">
                    {shipment.carrierPayment.settledByProvider ? t("shipments.postexSettled") : t("shipments.postexPending")}
                    {" "}{t("shipments.checked")} <TrackingTimestamp value={shipment.carrierPayment.observedAt} />.
                    {shipment.carrierPayment.upfrontReference ? ` ${t("shipments.advanceReceipt", { ref: shipment.carrierPayment.upfrontReference })}` : ""}
                    {shipment.carrierPayment.reserveReference ? ` ${t("shipments.reserveReceipt", { ref: shipment.carrierPayment.reserveReference })}` : ""}
                  </Text>
                )}
                {permissions.support && shipment.status !== "VOIDED" && <WhatsAppShare shipmentId={shipment.id} />}
                {permissions.operations && shipment.status === "BOOKED" && cancellable.some((entry) => entry.id === shipment.id) && (
                  <Form method="post" onSubmit={(event) => {
                    if (!window.confirm(t("shipments.confirmCancelOne"))) event.preventDefault();
                  }}>
                    <input type="hidden" name="intent" value="cancel_courier" />
                    <input type="hidden" name="shipments" value={shipment.id} />
                    <Button submit tone="critical" disabled={busy}>{t("shipments.cancelAtCourier")}</Button>
                  </Form>
                )}
                {permissions.support && next.length > 0 && (
                  <details>
                    <summary>{t("shipments.recordUpdate")}</summary>
                    <Form method="post" className="logistics-form-grid">
                      <input type="hidden" name="intent" value="status" />
                      <input type="hidden" name="shipmentId" value={shipment.id} />
                      <input type="hidden" name="expectedStatus" value={shipment.status} />
                      <Field label={t("shipments.status")}>
                        <select name="status" required defaultValue="">
                          <option value="">{t("shipments.chooseStatus")}</option>
                          {next.map((value) => <option key={value} value={value}>{t(statusKeys[value])}</option>)}
                        </select>
                      </Field>
                      <Field label={t("shipments.timestamp")}>
                        <input dir="ltr" name="occurredAt" placeholder="2026-10-26T14:30:00+05:00" maxLength={35} />
                      </Field>
                      <Field label={t("shipments.courierNote")}>
                        <input name="note" maxLength={350} />
                      </Field>
                      <Button submit disabled={busy}>{t("shipments.saveUpdate")}</Button>
                    </Form>
                    {shipment.status === "DELIVERY_FAILED" && (
                      <Text as="p" tone="subdued">{t("shipments.retryHelp")}</Text>
                    )}
                  </details>
                )}
                <ShipmentHistory events={shipment.events} />
              </BlockStack>
            </Card>
          );
        })}
        <InlineStack gap="300">
          {page > 1 && <RouteLink to={pagination(page - 1)}>{t("shipments.previous")}</RouteLink>}
          {hasNext && <RouteLink to={pagination(page + 1)}>{t("shipments.next")}</RouteLink>}
        </InlineStack>
      </BlockStack>
    </Page>
  );
}
