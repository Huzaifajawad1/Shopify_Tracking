import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { Form, Link, useActionData, useLoaderData, useNavigation } from "react-router";
import { Badge, BlockStack, Button, Card, InlineStack, Page, Text } from "@shopify/polaris";
import { Field, LogisticsFeedback } from "../components/logistics";
import "../components/logistics.css";
import { LogisticsInputError, textField } from "../services/logistics/inputs";
import {
  RiderInputError, issueRiderToken, recordHandover, reassignShipment, revokeRiderToken, riderDetail,
} from "../services/riders/riders.server";
import {
  canReassign, defaultTokenHours, maxTokenHours, parseCollectedRupees, tokenIsLive, whatsappShareLink,
} from "../services/riders/rules";
import { t as translateFor } from "../i18n";
import { Ltr, useI18n } from "../i18n/react";
import { formatDateTime } from "../i18n/locale";
import { readStaffLocale } from "../i18n/user-locale.server";
import { requireStore } from "../services/store-access.server";
import { hasStorePermission } from "../services/store-roles";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { session, role } = await requireStore(request, "operations");
  const detail = await riderDetail(session.shop, params.riderId ?? "");
  if (!detail) throw new Response("Rider not found.", { status: 404 });
  const now = new Date();
  return {
    rider: { id: detail.rider.id, name: detail.rider.name, active: detail.rider.active },
    canHandover: hasStorePermission(role, "finance"), nonce: crypto.randomUUID(),
    cash: { collected: detail.cash.collectedMinor.toString(), handed: detail.cash.handedMinor.toString(), outstanding: detail.cash.outstandingMinor.toString() },
    riders: detail.riders.filter((rider) => rider.id !== detail.rider.id),
    tokens: detail.tokens.map((token) => ({
      id: token.id, expiresAt: token.expiresAt.toISOString(), live: tokenIsLive(token, now),
      revokedAt: token.revokedAt?.toISOString() ?? null,
    })),
    handovers: detail.handovers.map((row) => ({ id: row.id, amount: row.amountMinor.toString(), receivedAt: row.receivedAt.toISOString(), note: row.note })),
    assignments: detail.assignments.map((row) => ({
      id: row.id, shipmentId: row.shipmentId, assignedAt: row.assignedAt.toISOString(),
      tracking: row.shipment?.trackingNumber ?? "", status: row.shipment?.status ?? "", order: row.shipment?.order.name ?? "",
      expected: row.codExpectedMinor.toString(), collected: row.codCollectedMinor === null ? null : row.codCollectedMinor.toString(),
      shortfallReason: row.shortfallReason, reassignable: row.shipment ? canReassign(row.shipment.status) : false,
      timeline: row.timeline.map((event) => ({ action: event.action, reason: event.reason, at: event.createdAt.toISOString() })),
    })),
  };
}

export async function action({ request, params }: ActionFunctionArgs) {
  // Authenticate before reading the body; then require the permission this intent needs.
  await requireStore(request, "view");
  const form = await request.formData();
  const intent = textField(form, "intent");
  const { session, actorId } = await requireStore(request, intent === "handover" ? "finance" : "operations");
  const { shop } = session;
  const riderId = params.riderId ?? "";
  const { locale } = await readStaffLocale(shop, actorId);
  const t = (key: Parameters<typeof translateFor>[1], vars?: Parameters<typeof translateFor>[2]) => translateFor(locale, key, vars);
  try {
    switch (intent) {
      case "link": {
        const hours = Number(textField(form, "hours") || defaultTokenHours);
        const { token, expiresAt } = await issueRiderToken(shop, actorId, riderId, hours);
        const link = new URL(`/rider/${token}`, new URL(process.env.SHOPIFY_APP_URL ?? "").origin).toString();
        return {
          message: t("riders.linkCreated"), link, expiresAt: expiresAt.toISOString(),
          share: whatsappShareLink(t("riders.shareText", { when: formatDateTime(expiresAt, locale), link })),
        };
      }
      case "revoke":
        return { message: (await revokeRiderToken(shop, riderId, textField(form, "tokenId"))) ? t("riders.linkRevoked") : t("riders.linkAlreadyRevoked") };
      case "reassign":
        return { message: (await reassignShipment(shop, actorId, textField(form, "shipmentId"), textField(form, "toRiderId"))) ? t("riders.reassigned") : t("riders.alreadyWithRider") };
      case "handover": {
        const result = await recordHandover(shop, actorId, riderId, parseCollectedRupees(textField(form, "amount")), textField(form, "note"), textField(form, "nonce"));
        return { message: result.created ? t("riders.handoverRecorded") : t("riders.handoverDuplicate") };
      }
      default:
        return { error: t("riders.invalidAction") };
    }
  } catch (error) {
    if (error instanceof RiderInputError || error instanceof LogisticsInputError) return { error: error.message };
    throw error;
  }
}

const riderStatusKeys: Record<string, true> = {
  "riders.st_BOOKED": true, "riders.st_DISPATCHED": true, "riders.st_IN_TRANSIT": true, "riders.st_OUT_FOR_DELIVERY": true, "riders.st_DELIVERED": true,
  "riders.st_DELIVERY_FAILED": true, "riders.st_REATTEMPT_REQUESTED": true, "riders.st_RETURNED": true, "riders.st_RETURN_IN_TRANSIT": true, "riders.st_VOIDED": true,
};

export default function RiderDetail() {
  const { rider, canHandover, nonce, cash, riders, tokens, handovers, assignments } = useLoaderData<typeof loader>();
  const result = useActionData<typeof action>();
  const busy = useNavigation().state === "submitting";
  const { t, money, dateTime } = useI18n();
  const statusText = (status: string) => {
    const key = `riders.st_${status}`;
    return key in riderStatusKeys ? t(key as never) : status || t("riders.unknownStatus");
  };
  const link = result && "link" in result && result.link ? { link: result.link, share: result.share ?? "" } : null;
  return (
    <Page title={rider.name} backAction={{ content: t("riders.detailBack"), url: "/app/riders" }}>
      <BlockStack gap="400">
        <LogisticsFeedback result={result} />
        <Card>
          <BlockStack gap="300">
            <Text as="h2" variant="headingMd">{t("riders.linkHeading")}</Text>
            {link && (
              <BlockStack gap="200">
                <input readOnly dir="ltr" value={link.link} aria-label={t("riders.linkAria")} onFocus={(event) => event.currentTarget.select()} />
                <InlineStack gap="200">
                  <Button onClick={() => navigator.clipboard?.writeText(link.link)}>{t("riders.copyLink")}</Button>
                  <a href={link.share} target="_blank" rel="noreferrer noopener">{t("riders.shareWhatsapp")}</a>
                </InlineStack>
              </BlockStack>
            )}
            {rider.active ? (
              <Form method="post" className="logistics-form-grid">
                <input type="hidden" name="intent" value="link" />
                <Field label={t("riders.validFor", { max: maxTokenHours })}>
                  <input dir="ltr" name="hours" type="number" min={1} max={maxTokenHours} defaultValue={defaultTokenHours} required />
                </Field>
                <Button submit variant="primary" disabled={busy}>{t("riders.createLink")}</Button>
              </Form>
            ) : <Text as="p" tone="subdued">{t("riders.activateToLink")}</Text>}
            {tokens.map((token) => (
              <InlineStack key={token.id} gap="200" blockAlign="center">
                <Badge tone={token.live ? "success" : undefined}>{token.revokedAt ? t("riders.tokenRevoked") : token.live ? t("riders.tokenActive") : t("riders.tokenExpired")}</Badge>
                <Text as="span">{t("riders.expires", { when: dateTime(token.expiresAt) })}</Text>
                {token.live && <Form method="post">
                  <input type="hidden" name="intent" value="revoke" /><input type="hidden" name="tokenId" value={token.id} />
                  <Button submit size="slim" tone="critical" disabled={busy}>{t("riders.revoke")}</Button>
                </Form>}
              </InlineStack>
            ))}
          </BlockStack>
        </Card>
        <Card>
          <BlockStack gap="300">
            <Text as="h2" variant="headingMd">{t("riders.cashHeading")}</Text>
            <Text as="p" fontWeight="semibold">{t("riders.cashSummary", { collected: money(BigInt(cash.collected)), handed: money(BigInt(cash.handed)), holding: money(BigInt(cash.outstanding)) })}</Text>
            {canHandover ? (
              <Form method="post" className="logistics-form-grid" key={nonce}>
                <input type="hidden" name="intent" value="handover" /><input type="hidden" name="nonce" value={nonce} />
                <Field label={t("riders.amountReceived")}><input dir="ltr" name="amount" inputMode="decimal" required /></Field>
                <Field label={t("riders.note")}><input name="note" maxLength={300} /></Field>
                <Button submit disabled={busy}>{t("riders.recordHandover")}</Button>
              </Form>
            ) : <Text as="p" tone="subdued">{t("riders.needFinance")}</Text>}
            {handovers.map((row) => (
              <Text as="p" key={row.id}>{dateTime(row.receivedAt)} · <Ltr>{money(BigInt(row.amount))}</Ltr>{row.note ? ` · ${row.note}` : ""}</Text>
            ))}
          </BlockStack>
        </Card>
        <Card>
          <BlockStack gap="300">
            <Text as="h2" variant="headingMd">{t("riders.assignmentsHeading")}</Text>
            {assignments.length === 0 && <Text as="p" tone="subdued">{t("riders.nothingAssigned")} <Link to="/app/riders">{t("riders.assignOrders")}</Link></Text>}
            {assignments.map((row) => (
              <BlockStack key={row.id} gap="100">
                <InlineStack gap="200" blockAlign="center">
                  <Text as="span" fontWeight="semibold"><Ltr>{row.order}</Ltr> · <Ltr>{row.tracking}</Ltr></Text>
                  <Badge>{statusText(row.status)}</Badge>
                  <Text as="span"><Ltr>{t("riders.codExpected", { expected: money(BigInt(row.expected)) })}</Ltr>{row.collected !== null ? <>{" "}<Ltr>{t("riders.codCollected", { collected: money(BigInt(row.collected)) })}</Ltr></> : ""}</Text>
                </InlineStack>
                {row.shortfallReason && <Text as="p" tone="caution">{t("riders.difference", { reason: row.shortfallReason })}</Text>}
                {row.timeline.map((event, index) => (
                  <Text as="p" tone="subdued" key={index}>{dateTime(event.at)} · {event.action}{event.reason && event.action !== "REASSIGNED" ? ` · ${event.reason}` : ""}</Text>
                ))}
                {row.reassignable && riders.length > 0 && (
                  <Form method="post" className="logistics-form-grid">
                    <input type="hidden" name="intent" value="reassign" /><input type="hidden" name="shipmentId" value={row.shipmentId} />
                    <Field label={t("riders.reassignTo")}>
                      <select name="toRiderId" required defaultValue="">
                        <option value="" disabled>{t("riders.chooseRider")}</option>
                        {riders.map((other) => <option key={other.id} value={other.id}>{other.name}</option>)}
                      </select>
                    </Field>
                    <Button submit size="slim" disabled={busy}>{t("riders.reassign")}</Button>
                  </Form>
                )}
              </BlockStack>
            ))}
          </BlockStack>
        </Card>
      </BlockStack>
    </Page>
  );
}
