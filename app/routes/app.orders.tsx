import { collectionFor } from "../services/cod-amount";
import { useEffect, useState } from "react";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { data, Form, Link, useActionData, useLoaderData, useNavigation, useRevalidator } from "react-router";
import { Badge, Banner, BlockStack, Button, Card, InlineStack, Page, Text, TextField } from "@shopify/polaris";
import { TitleBar } from "@shopify/app-bridge-react";
import db from "../db.server";
import { t as translateFor, type MessageKey } from "../i18n";
import { Ltr, useI18n } from "../i18n/react";
import { readStaffLocale } from "../i18n/user-locale.server";
import { formatMinorUnits } from "../services/channel-money";
import { defaultPaymentAliases, readPaymentAliases } from "../services/channel-payment";
import {
  allowedReadinessChanges, codConfirmationChannels, codConfirmationOutcomes, needsFreshCodConfirmation, orderReadiness,
} from "../services/orders-readiness";
import {
  recordCodConfirmation,
  reviewOrder,
  setPaymentMethodOverride,
  saveOrderPaymentAliases,
  syncShopifyOrder,
  syncShopifyOrders,
} from "../services/orders.server";
import { channelWhere, locationWhere, orderChannelFilters, readChannelFilter, unknownLocation } from "../services/pos";
import type { OrderChannel } from "../services/pos";
import { listLocationOptions } from "../services/pos.server";
import { requireStore } from "../services/store-access.server";
import { enqueueShopifyBackfill } from "../services/shopify-jobs.server";
import { isShopifyOrderGid, shopifyBackfillEventId, toShopifyOrderGid } from "../services/shopify-event";
import { hasStorePermission } from "../services/store-roles";
import { RiskLevelBadge, OrderRiskPanel } from "../components/order-risk";
import { listAssessmentsForOrders } from "../services/order-risk/order-risk.server";

const pageSize = 24;
const statuses = [
  { value: "", key: "orders.statusAll" },
  { value: "PENDING", key: "orders.statusPending" },
  { value: "REVIEW", key: "orders.statusReview" },
  { value: "READY", key: "orders.statusReady" },
  { value: "HOLD", key: "orders.statusHold" },
] as const satisfies readonly { value: string; key: MessageKey }[];
const reviewKeys = {
  PENDING: "orders.reviewPending", REVIEW: "orders.reviewReview", READY: "orders.reviewReady", HOLD: "orders.reviewHold",
} as const satisfies Record<string, MessageKey>;
const badgeKeys: Record<string, MessageKey> = {
  PENDING: "orders.badgePending", REVIEW: "orders.badgeReview", READY: "orders.badgeReady", HOLD: "orders.badgeHold",
};
const outcomeKeys: Record<string, MessageKey> = {
  CONFIRMED: "orders.outcomeConfirmed", UNREACHABLE: "orders.outcomeUnreachable", DECLINED: "orders.outcomeDeclined",
};
const contactChannelKeys: Record<string, MessageKey> = {
  CALL: "orders.channelCall", WHATSAPP: "orders.channelWhatsapp", OTHER: "orders.channelOther",
};
const orderChannelKeys: Record<OrderChannel, MessageKey> = {
  ONLINE_STORE: "orders.chOnline", POS: "orders.chPos", DRAFT: "orders.chDraft", OTHER: "orders.chOther",
};

/** Advance and outstanding amounts for a partly paid order whose outstanding amount Shopify reported. Minor units stay strings in JSON. */
function partPayment(order: { paymentStatus: string; currency: string; totalMinor: bigint; outstandingMinor: bigint | null }) {
  const { outstandingMinor: outstanding, totalMinor: total } = order;
  if (order.paymentStatus.toUpperCase() !== "PARTIALLY_PAID" || outstanding === null || outstanding < 0n || outstanding > total) return null;
  return { currency: order.currency, paidMinor: (total - outstanding).toString(), collectMinor: outstanding.toString() };
}

export async function loader({ request }: LoaderFunctionArgs) {
  const { session, role } = await requireStore(request, "view");
  const url = new URL(request.url);
  const readiness = url.searchParams.get("status") ?? "";
  const orderSearch = (url.searchParams.get("order") ?? "").trim();
  const cursor = url.searchParams.get("after") ?? "";
  const channel = readChannelFilter(url.searchParams.get("channel"));
  const location = (url.searchParams.get("location") ?? "").trim();
  if (!statuses.some(({ value }) => value === readiness) || cursor.length > 120 || orderSearch.length > 100
    || !channel || location.length > 120) {
    throw new Response("Invalid order filter.", { status: 400 });
  }
  const where = {
    shop: session.shop,
    ...(readiness ? { readiness } : {}),
    AND: [channelWhere(channel), locationWhere(location)],
    ...(orderSearch ? {
      OR: [
        { name: { in: /^\d+$/.test(orderSearch) ? [orderSearch, `#${orderSearch}`] : [orderSearch] } },
        { externalId: toShopifyOrderGid(orderSearch) ?? orderSearch },
        { id: orderSearch },
      ],
    } : {}),
  };
  const pageCursor = cursor
    ? await db.merchantOrder.findFirst({ where: { ...where, id: cursor }, select: { id: true, orderDate: true } })
    : null;
  const [settings, backfill, orders, locations] = await Promise.all([
    db.commerceSettings.findUnique({ where: { shop: session.shop } }),
    db.shopifyJob.findUnique({
      where: { shop_eventId: { shop: session.shop, eventId: shopifyBackfillEventId } },
      select: { status: true },
    }),
    db.merchantOrder.findMany({
      where: {
        AND: where,
        ...(pageCursor ? {
          OR: [
            { orderDate: { lt: pageCursor.orderDate } },
            { orderDate: pageCursor.orderDate, id: { lt: pageCursor.id } },
          ],
        } : {}),
      },
      orderBy: [{ orderDate: "desc" }, { id: "desc" }],
      take: pageSize + 1,
      include: {
        lines: { select: { id: true, title: true, sku: true, currentQuantity: true }, orderBy: { title: "asc" } },
        codConfirmations: {
          select: { id: true, revision: true, outcome: true, channel: true, createdAt: true },
          orderBy: { id: "desc" },
          take: 5,
        },
      },
    }),
    listLocationOptions(session.shop),
  ]);
  const hasMore = orders.length > pageSize;
  const visible = orders.slice(0, pageSize);
  const risks = new Map((await listAssessmentsForOrders(session.shop, visible.map((order) => order.id)))
    .map((risk) => [risk.orderId, risk]));
  const page = visible.map((order) => ({
    id: order.id,
    name: order.name,
    isShopify: isShopifyOrderGid(order.externalId),
    amount: formatMinorUnits(order.totalMinor.toString(), order.currency),
    city: order.city,
    paymentMethod: order.paymentMethod,
    paymentMethodOverride: order.paymentMethodOverride,
    partPayment: partPayment(order),
    totalMinor: order.totalMinor.toString(),
    currency: order.currency,
    paymentUnconfirmed: collectionFor(order).kind === "UNCONFIRMED",
    paymentStatus: order.paymentStatus,
    fulfillmentStatus: order.fulfillmentStatus,
    readiness: order.readiness,
    channel: (order.channel as OrderChannel | null) ?? null,
    locationName: order.locationName,
    cancelled: Boolean(order.cancelledAt),
    orderDate: order.orderDate.toISOString(),
    version: order.updatedAt.toISOString(),
    confirmationRevision: order.confirmationRevision,
    requiresConfirmation: order.paymentMethod === "COD"
      && needsFreshCodConfirmation(order.codConfirmations[0], order.confirmationRevision),
    confirmations: order.codConfirmations.map((event) => ({ ...event, createdAt: event.createdAt.toISOString() })),
    lines: order.lines,
    risk: risks.get(order.id) ?? null,
  }));
  return {
    page,
    readiness,
    orderSearch,
    channel,
    location,
    locations,
    after: hasMore ? page.at(-1)?.id ?? null : null,
    onFirstPage: !pageCursor,
    aliases: { cod: settings?.codAliases ?? defaultPaymentAliases.codAliases, prepaid: settings?.prepaidAliases ?? defaultPaymentAliases.prepaidAliases },
    canOperate: hasStorePermission(role, "operations"),
    canViewSupport: hasStorePermission(role, "support"),
    canEditAliases: hasStorePermission(role, "owner"),
    canViewPayments: hasStorePermission(role, "finance"),
    syncInProgress: Boolean(settings?.syncWindowEnd),
    backfillStatus: backfill?.status ?? null,
    lastSyncedAt: settings?.lastSyncedAt?.toISOString() ?? null,
  };
}

export async function action({ request }: ActionFunctionArgs) {
  // Authenticate before reading the body; the stricter owner check for aliases follows once the intent is known.
  const { session, admin, actorId, role } = await requireStore(request, "operations");
  const { locale } = await readStaffLocale(session.shop, actorId);
  const t = (key: MessageKey, vars?: Record<string, string | number>) => translateFor(locale, key, vars);
  const form = await request.formData();
  const intent = String(form.get("intent") ?? "");
  if (intent === "aliases" && !hasStorePermission(role, "owner")) {
    throw new Response("This action requires the store owner.", { status: 403 });
  }
  const shop = session.shop;
  try {
    if (intent === "sync") {
      await enqueueShopifyBackfill(shop);
      return { message: t("orders.msgSyncQueued") };
    }
    if (intent === "sync-page") {
      const result = await syncShopifyOrders(admin, shop);
      return { message: result.hasMore
        ? t("orders.msgPageMore", { n: result.imported })
        : t("orders.msgPageDone", { n: result.imported }) };
    }
    if (intent === "refresh") {
      const id = String(form.get("id") ?? "");
      const order = await db.merchantOrder.findUnique({
        where: { shop_id: { shop, id } },
        select: { externalId: true },
      });
      if (!order) return data({ error: t("orders.errUnavailable") }, { status: 404 });
      if (!isShopifyOrderGid(order.externalId)) {
        return data({ error: t("orders.errMarketplace") }, { status: 400 });
      }
      if (!await syncShopifyOrder(admin, shop, order.externalId)) {
        return data({ error: t("orders.errNoLongerReturned") }, { status: 404 });
      }
      return { message: t("orders.msgRefreshed") };
    }
    if (intent === "review") {
      const expected = String(form.get("expected") ?? "");
      const next = String(form.get("next") ?? "");
      if (!orderReadiness.some((status) => status === next)) {
        return data({ error: t("orders.errReviewStatus") }, { status: 400 });
      }
      const error = await reviewOrder(
        shop, String(form.get("id") ?? ""), expected, String(form.get("version") ?? ""), next, actorId,
      );
      return error ? data({ error }, { status: 409 }) : { message: t("orders.msgReviewUpdated") };
    }
    if (intent === "payment-method") {
      const error = await setPaymentMethodOverride(shop, actorId, String(form.get("id") ?? ""), String(form.get("method") ?? ""));
      return error ? data({ error }, { status: 409 }) : { message: t("orders.msgMethodSaved") };
    }
    if (intent === "confirm-cod") {
      const confirmationRevision = String(form.get("revision") ?? "");
      const lastConfirmationId = String(form.get("previousId") ?? "");
      if (!/^\d+$/.test(confirmationRevision) || !/^\d+$/.test(lastConfirmationId)) {
        return data({ error: t("orders.errReloadOrder") }, { status: 400 });
      }
      const error = await recordCodConfirmation(shop, actorId, {
        orderId: String(form.get("id") ?? ""),
        revision: Number(confirmationRevision),
        previousId: Number(lastConfirmationId),
        channel: String(form.get("channel") ?? ""),
        outcome: String(form.get("outcome") ?? ""),
      });
      return error ? data({ error }, { status: 409 }) : { message: t("orders.msgContactRecorded") };
    }
    if (intent === "aliases") {
      let aliases;
      try {
        aliases = readPaymentAliases(String(form.get("cod") ?? ""), String(form.get("prepaid") ?? ""));
      } catch (error) {
        return data({ error: error instanceof Error ? error.message : t("orders.errInvalidAliases") }, { status: 400 });
      }
      await saveOrderPaymentAliases(shop, aliases);
      return { message: t("orders.msgAliasesSaved") };
    }
  } catch (error) {
    if (error instanceof Response) throw error;
    return data({ error: t("orders.errOperation") }, { status: 502 });
  }
  return data({ error: t("orders.errUnknownOperation") }, { status: 400 });
}

function orderPageUrl(status: string, orderSearch: string, after?: string, channel = "COURIER", location = "") {
  const query = new URLSearchParams();
  if (status) query.set("status", status);
  if (orderSearch) query.set("order", orderSearch);
  if (channel !== "COURIER") query.set("channel", channel);
  if (location) query.set("location", location);
  if (after) query.set("after", after);
  return `/app/orders${query.size ? `?${query}` : ""}`;
}

function CodOrderConfirmation({ order, canOperate, busy }: {
  order: Awaited<ReturnType<typeof loader>>["page"][number];
  canOperate: boolean;
  busy: boolean;
}) {
  const { t, dateTime } = useI18n();
  const outcomeLabel = (outcome: string) => t(outcomeKeys[outcome] ?? "orders.outcomeUnknown");
  const latest = order.confirmations[0];
  const status = latest
    ? latest.revision === order.confirmationRevision ? outcomeLabel(latest.outcome) : t("orders.orderChanged")
    : t("orders.contactNotRecorded");
  return (
    <BlockStack gap="200">
      <Text as="p" fontWeight="semibold">{status}</Text>
      {latest && <details>
        <summary>{t("orders.recentOutcomes")}</summary>
        <ul>
          {order.confirmations.map(({ id, outcome, channel, createdAt }) => (
            <li key={id}>
              {outcomeLabel(outcome)} · {t(contactChannelKeys[channel] ?? "orders.channelUnknown")} ·{" "}
              <Ltr>{dateTime(createdAt)}</Ltr>
            </li>
          ))}
        </ul>
      </details>}
      {canOperate && !order.cancelled && (
        <Form method="post" key={latest?.id ?? 0}>
          <input type="hidden" name="intent" value="confirm-cod" />
          <input type="hidden" name="id" value={order.id} />
          <input type="hidden" name="revision" value={order.confirmationRevision} />
          <input type="hidden" name="previousId" value={latest?.id ?? 0} />
          <InlineStack gap="200" blockAlign="center">
            <label>{t("orders.contactChannel")} <select name="channel" required defaultValue="">
              <option value="" disabled>{t("orders.chooseChannel")}</option>
              {Object.keys(codConfirmationChannels).map((key) => <option key={key} value={key}>{t(contactChannelKeys[key] ?? "orders.channelUnknown")}</option>)}
            </select></label>
            <label>{t("orders.outcome")} <select name="outcome" required defaultValue="">
              <option value="" disabled>{t("orders.chooseOutcome")}</option>
              {Object.keys(codConfirmationOutcomes).map((key) => <option key={key} value={key}>{outcomeLabel(key)}</option>)}
            </select></label>
            <Button submit disabled={busy}>{t("orders.recordContact")}</Button>
          </InlineStack>
        </Form>
      )}
    </BlockStack>
  );
}

export default function Orders() {
  const result = useLoaderData<typeof loader>();
  const actionResult = useActionData<typeof action>();
  const navigation = useNavigation();
  const { revalidate } = useRevalidator();
  const [codAliases, setCodAliases] = useState(result.aliases.cod.join("\n"));
  const [prepaidAliases, setPrepaidAliases] = useState(result.aliases.prepaid.join("\n"));
  const { t, money, dateTime, date } = useI18n();
  const amountText = (minor: string, currency: string) => currency === "PKR" ? money(BigInt(minor)) : formatMinorUnits(minor, currency);
  const busy = navigation.state !== "idle";
  const backfillActive = result.backfillStatus === "RUNNING" || result.backfillStatus === "PENDING";
  useEffect(() => {
    if (!backfillActive) return;
    const timer = setInterval(revalidate, 4_000);
    return () => clearInterval(timer);
  }, [backfillActive, revalidate]);

  return (
    <Page>
      <TitleBar title={t("orders.title")} />
      <BlockStack gap="400">
        {actionResult && "error" in actionResult && <Banner tone="critical">{actionResult.error}</Banner>}
        {actionResult && "message" in actionResult && <Banner tone="success">{actionResult.message}</Banner>}
        <Card>
          <InlineStack align="space-between" blockAlign="center" gap="300">
            <BlockStack gap="100">
              <Text as="h2" variant="headingMd">{t("orders.inbox")}</Text>
              <Text as="p" tone="subdued">
                {backfillActive
                  ? t("orders.syncInProgress")
                  : result.lastSyncedAt
                  ? t("orders.lastSynced", { when: dateTime(result.lastSyncedAt) })
                  : t("orders.startSync")}
              </Text>
            </BlockStack>
            {result.canOperate && <InlineStack gap="200">
              <Form method="post">
                <input type="hidden" name="intent" value="sync" />
                <Button submit disabled={busy || backfillActive} variant="primary">
                  {result.syncInProgress ? t("orders.resumeSync") : t("orders.syncOrders")}
                </Button>
              </Form>
              {result.backfillStatus === "FAILED" && (
                <Form method="post">
                  <input type="hidden" name="intent" value="sync-page" />
                  <Button submit disabled={busy}>{t("orders.syncOnePage")}</Button>
                </Form>
              )}
            </InlineStack>}
          </InlineStack>
          {result.backfillStatus === "FAILED" && (
            <Banner tone="warning">{t("orders.syncPaused")}</Banner>
          )}
        </Card>
        <Card>
          <BlockStack gap="300">
            <Form method="get" action="/app/orders" key={result.orderSearch}>
              <input type="hidden" name="status" value={result.readiness} />
              <InlineStack gap="200" blockAlign="center">
                <label>{t("orders.channel")} <select name="channel" defaultValue={result.channel}>
                  {orderChannelFilters.map((value) => (
                    <option key={value} value={value}>
                      {value === "COURIER" ? t("orders.channelCourier") : value === "ALL" ? t("orders.channelAll") : t(orderChannelKeys[value])}
                    </option>
                  ))}
                </select></label>
                <label>{t("orders.location")} <select name="location" defaultValue={result.location}>
                  <option value="">{t("orders.allLocations")}</option>
                  <option value={unknownLocation}>{t("orders.unknownLocation")}</option>
                  {result.locations.map((place) => <option key={place.id} value={place.id}>{place.name}</option>)}
                </select></label>
                <label>{t("orders.orderSearch")} <input dir="ltr" name="order" maxLength={100} defaultValue={result.orderSearch} /></label>
                <Button submit disabled={busy}>{t("orders.findOrder")}</Button>
                {result.orderSearch && <Link to={orderPageUrl(result.readiness, "", undefined, result.channel, result.location)}>{t("orders.clearSearch")}</Link>}
              </InlineStack>
            </Form>
            <InlineStack gap="400">
              {result.canOperate && <Link to="/app/channels">{t("orders.marketplaceImport")}</Link>}
              {statuses.map(({ value, key }) => (
                <Link key={key} to={orderPageUrl(value, result.orderSearch, undefined, result.channel, result.location)} aria-current={value === result.readiness ? "page" : undefined}>
                  {t(key)}
                </Link>
              ))}
            </InlineStack>
          </BlockStack>
        </Card>
        {result.channel === "COURIER" && <Text as="p" tone="subdued">{t("orders.posHidden")}</Text>}
        {result.page.length === 0 && <Card><Text as="p">{t("orders.noOrders")}</Text></Card>}
        {result.page.map((order) => (
          <Card key={order.id}>
            <BlockStack gap="300">
              <InlineStack align="space-between" blockAlign="center" gap="200">
                <Text as="h3" variant="headingSm"><Ltr>{order.name}</Ltr></Text>
                <InlineStack gap="150">
                  <Badge tone={order.readiness === "READY" ? "success" : undefined}>{t(badgeKeys[order.readiness] ?? "orders.badgePending")}</Badge>
                  {order.cancelled && <Badge tone="critical">{t("orders.cancelled")}</Badge>}
                  {order.channel === "POS" && <Badge tone="info">{`POS${order.locationName ? ` · ${order.locationName}` : ""}`}</Badge>}
                  {order.risk && <RiskLevelBadge level={order.risk.level} />}
                </InlineStack>
              </InlineStack>
              {order.risk && order.risk.level !== "LOW" && <OrderRiskPanel risk={order.risk} />}
              <Text as="p">
                <Ltr>{amountText(order.totalMinor, order.currency)}</Ltr> · {order.paymentMethodOverride ? t("orders.setByStore", { method: order.paymentMethodOverride === "COD" ? t("orders.methodCod") : t("orders.methodPrepaid") }) : order.paymentMethod} · {order.paymentStatus}
              </Text>
              {order.partPayment && <Text as="p" tone="subdued">{t("orders.advancePaid", { paid: amountText(order.partPayment.paidMinor, order.partPayment.currency), collect: amountText(order.partPayment.collectMinor, order.partPayment.currency) })}</Text>}
              {order.paymentUnconfirmed && !order.cancelled && (
                <InlineStack gap="200" blockAlign="center">
                  <Badge tone="warning">{t("orders.paymentNotConfirmed")}</Badge>
                  {result.canOperate && (["COD", "PREPAID"] as const).map((method) => (
                    <Form method="post" key={method}>
                      <input type="hidden" name="intent" value="payment-method" />
                      <input type="hidden" name="id" value={order.id} />
                      <input type="hidden" name="method" value={method} />
                      <Button submit disabled={busy}>{method === "COD" ? t("orders.treatCod") : t("orders.treatPrepaid")}</Button>
                    </Form>
                  ))}
                </InlineStack>
              )}
              {result.canViewPayments && order.paymentMethod === "PREPAID" && (
                <Link to={`/app/payments?order=${encodeURIComponent(order.id)}`}>{t("orders.viewPayment")}</Link>
              )}
              <InlineStack gap="300">
                <Link to={`/app/shipments?order=${encodeURIComponent(order.id)}`}>{t("orders.viewShipments")}</Link>
                {result.canOperate && order.readiness === "READY" && order.isShopify && !order.cancelled && (
                  <Link to={`/app/orders/${encodeURIComponent(order.id)}/booking`}>{t("orders.editBeforeBooking")}</Link>
                )}
                {result.canViewSupport && <Link to={`/app/support?order=${encodeURIComponent(order.id)}`}>{t("orders.openSupport")}</Link>}
              </InlineStack>
              <Text as="p" tone="subdued">
                <Ltr>{date(order.orderDate)}</Ltr>
                {order.city ? ` · ${order.city}` : ""}
                {order.fulfillmentStatus ? ` · ${order.fulfillmentStatus}` : ""}
              </Text>
              {order.lines.length > 0 && (
                <details>
                  <summary>{t("orders.lineItems", { n: order.lines.length })}</summary>
                  <ul>
                    {order.lines.map((line) => (
                      <li key={line.id}><Ltr>{line.currentQuantity} ×</Ltr> {line.title}{line.sku ? <> (<Ltr>{line.sku}</Ltr>)</> : ""}</li>
                    ))}
                  </ul>
                </details>
              )}
              {order.paymentMethod === "COD" && <CodOrderConfirmation order={order} canOperate={result.canOperate} busy={busy} />}
              {result.canOperate && <InlineStack gap="200">
                {allowedReadinessChanges(order.readiness, order.cancelled).filter((next) => next !== "READY" || !order.requiresConfirmation).map((next) => (
                  <Form method="post" key={next}>
                    <input type="hidden" name="intent" value="review" />
                    <input type="hidden" name="id" value={order.id} />
                    <input type="hidden" name="expected" value={order.readiness} />
                    <input type="hidden" name="version" value={order.version} />
                    <input type="hidden" name="next" value={next} />
                    <Button submit disabled={busy}>{t(reviewKeys[next])}</Button>
                  </Form>
                ))}
                {order.isShopify && (
                  <Form method="post">
                    <input type="hidden" name="intent" value="refresh" />
                    <input type="hidden" name="id" value={order.id} />
                    <Button submit disabled={busy} variant="plain">{t("orders.refreshOrder")}</Button>
                  </Form>
                )}
              </InlineStack>}
            </BlockStack>
          </Card>
        ))}
        <InlineStack gap="400">
          {!result.onFirstPage && <Link to={orderPageUrl(result.readiness, result.orderSearch, undefined, result.channel, result.location)}>{t("orders.firstPage")}</Link>}
          {result.after && <Link to={orderPageUrl(result.readiness, result.orderSearch, result.after, result.channel, result.location)}>{t("orders.nextPage")}</Link>}
        </InlineStack>
        {result.canEditAliases && <Card>
          <Form method="post">
            <input type="hidden" name="intent" value="aliases" />
            <BlockStack gap="300">
              <Text as="h2" variant="headingMd">{t("orders.aliasesTitle")}</Text>
              <Text as="p" tone="subdued">{t("orders.aliasesHelp")}</Text>
              <TextField autoComplete="off" label={t("orders.codAliases")} name="cod" value={codAliases} onChange={setCodAliases} multiline={2} />
              <TextField autoComplete="off" label={t("orders.prepaidAliases")} name="prepaid" value={prepaidAliases} onChange={setPrepaidAliases} multiline={2} />
              <InlineStack><Button submit disabled={busy}>{t("orders.saveAliases")}</Button></InlineStack>
            </BlockStack>
          </Form>
        </Card>}
      </BlockStack>
    </Page>
  );
}
