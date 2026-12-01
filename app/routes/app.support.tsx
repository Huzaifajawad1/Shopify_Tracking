import { Badge, Banner, BlockStack, Button, Card, DataTable, InlineStack, Page, Text } from "@shopify/polaris";
import { data, Form, Link, useActionData, useLoaderData, useNavigation } from "react-router";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { TrackingTimestamp } from "../components/logistics";
import db from "../db.server";
import { isShipmentStatus, statusOptions } from "../services/logistics/shipment-status";
import { requireStore } from "../services/store-access.server";
import { saveWhatsAppSetup, sendOrderConfirmation, suppressWhatsAppRecipient } from "../services/support.server";
import { openWhatsAppReply } from "../services/whatsapp-webhook.server";

export async function loader({ request }: LoaderFunctionArgs) {
  const { session: { shop }, role } = await requireStore(request, "support");
  const orderId = new URL(request.url).searchParams.get("order");
  if (orderId && orderId.length > 120) throw new Response("Invalid order selection.", { status: 400 });
  const [connection, orders, cases, dispatches, selectedOrder] = await Promise.all([
    db.whatsAppConnection.findUnique({
      where: { shop }, select: { phoneNumberId: true, graphVersion: true, templateName: true, language: true, usesOrderName: true },
    }),
    db.merchantOrder.findMany({
      where: { shop, cancelledAt: null }, select: { id: true, name: true, paymentMethod: true },
      take: 100, orderBy: { orderDate: "desc" },
    }),
    db.supportCase.findMany({
      where: { shop }, select: { id: true, orderId: true, subject: true, status: true },
      orderBy: { updatedAt: "desc" }, take: 100,
    }),
    db.whatsAppDispatch.findMany({
      where: { shop }, select: { orderId: true, status: true, updatedAt: true, deliveryStatus: true, _count: { select: { replies: true } } },
      orderBy: { updatedAt: "desc" }, take: 100,
    }),
    orderId ? db.merchantOrder.findUnique({
      where: { shop_id: { shop, id: orderId } },
      select: {
        id: true, name: true, readiness: true, cancelledAt: true,
        whatsappDispatch: {
          select: { replies: { orderBy: [{ sentAt: "desc" }, { messageKey: "asc" }], take: 30 } },
        },
        shipments: {
          where: { shop },
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          select: {
            id: true, trackingNumber: true, status: true, statusAt: true,
            account: { select: { label: true } },
            returns: {
              where: { shop },
              orderBy: [{ createdAt: "desc" }, { id: "desc" }],
              select: { id: true, kind: true, status: true },
            },
          },
        },
      },
    }) : null,
  ]);
  const linkedIds = [...new Set(cases.map((entry) => entry.orderId).concat(dispatches.map((entry) => entry.orderId)))];
  const linkedOrders = await db.merchantOrder.findMany({ where: { shop, id: { in: linkedIds } }, select: { id: true, name: true } });
  const names = new Map(linkedOrders.map((entry) => [entry.id, entry.name]));

  return {
    connection: role === "OWNER" ? connection : null,
    connected: !!connection,
    isOwner: role === "OWNER",
    orders,
    selectedOrder: selectedOrder ? {
      ...selectedOrder,
      whatsappDispatch: selectedOrder.whatsappDispatch.flatMap(({ replies }) => replies.map((reply) => ({
        id: reply.messageKey, body: openWhatsAppReply(reply), sentAt: reply.sentAt,
      }))),
    } : null,
    selectionUnavailable: !!orderId && !selectedOrder,
    cases: cases.map((entry) => ({ ...entry, order: names.get(entry.orderId) ?? null })),
    dispatches: dispatches.map((entry) => ({ ...entry, order: names.get(entry.orderId) ?? "Removed order" })),
  };
}

const caseStatuses = ["OPEN", "WAITING", "CLOSED"];
const deliveryLabels: Record<string, string> = {
  sent: "Sent", delivered: "Delivered", read: "Read", failed: "Delivery failed",
};
const readinessLabels: Record<string, string> = {
  PENDING: "Pending",
  REVIEW: "In review",
  READY: "Ready",
  HOLD: "On hold",
};
const returnStatusLabels: Record<string, string> = {
  EXPECTED: "Expected",
  RECEIVED: "Physically received",
  INSPECTED: "Inspected",
  CLOSED: "Closed",
};

export async function action({ request }: ActionFunctionArgs) {
  const { session: { shop }, actorId, role } = await requireStore(request, "support");
  const fields = await request.formData();
  const value = (name: string) => {
    const field = fields.get(name);
    return typeof field === "string" ? field.trim() : "";
  };
  const intent = value("intent");
  const orderId = value("orderId");
  if (intent === "setup") {
    if (role !== "OWNER") throw new Response("Only the store owner can configure WhatsApp.", { status: 403 });
    const saved = await saveWhatsAppSetup(shop, {
      phoneNumberId: value("phoneNumberId"), graphVersion: value("graphVersion"), templateName: value("templateName"),
      language: value("language"), usesOrderName: fields.get("usesOrderName") === "on", accessToken: value("accessToken"),
    });
    return saved ? { message: "WhatsApp sender and template saved." }
      : data({ error: "Check the phone number ID, API version, template, language and access token." }, { status: 400 });
  }
  if (intent === "disconnect") {
    if (role !== "OWNER") throw new Response("Only the store owner can disconnect WhatsApp.", { status: 403 });
    await db.whatsAppConnection.deleteMany({ where: { shop } });
    return { message: "WhatsApp sender disconnected." };
  }
  if (intent === "send") {
    if (fields.get("consent") !== "on") return data({ error: "Confirm the customer opted in before sending." }, { status: 400 });
    const result = await sendOrderConfirmation(shop, actorId, orderId, value("phone"));
    return result.error ? data({ error: result.error }, { status: 422 }) : { message: result.message };
  }
  if (intent === "optOut") {
    const updated = await suppressWhatsAppRecipient(shop, actorId, value("phone"));
    return updated ? { message: "The recipient is opted out of WhatsApp confirmations." }
      : data({ error: "Enter a valid WhatsApp number." }, { status: 400 });
  }
  if (intent === "case") {
    const subject = value("subject");
    if (!subject || subject.length > 160) return data({ error: "Enter a case subject of up to 160 characters." }, { status: 400 });
    const saved = await db.$transaction(async (tx) => {
      const order = await tx.merchantOrder.findUnique({ where: { shop_id: { shop, id: orderId } }, select: { id: true } });
      if (!order) return false;
      await tx.supportCase.create({ data: { shop, orderId, subject, openedBy: actorId, updatedBy: actorId } });
      return true;
    });
    return saved ? { message: "Support case opened." } : data({ error: "Order not found." }, { status: 404 });
  }
  if (intent === "caseStatus") {
    const status = value("status");
    if (!caseStatuses.includes(status)) return data({ error: "Choose a valid case status." }, { status: 400 });
    const updated = await db.supportCase.updateMany({ where: { shop, id: value("caseId") }, data: { status, updatedBy: actorId } });
    return updated.count ? { message: "Support case updated." } : data({ error: "Case not found." }, { status: 404 });
  }
  return data({ error: "Unknown support action." }, { status: 400 });
}

export default function CustomerSupport() {
  const result = useLoaderData<typeof loader>();
  const actionResult = useActionData<typeof action>();
  const busy = useNavigation().state !== "idle";
  const { selectedOrder } = result;
  const orderChoices = selectedOrder && !result.orders.some(({ id }) => id === selectedOrder.id)
    ? [{ id: selectedOrder.id, name: selectedOrder.name }, ...result.orders]
    : result.orders;
  const codOrders = result.orders.filter((order) => order.paymentMethod === "COD");
  return (
    <Page title="Customer support">
      <BlockStack gap="400">
        {actionResult && "error" in actionResult ? <Banner tone="critical">{actionResult.error}</Banner> : null}
        {actionResult && "message" in actionResult ? <Banner tone="success">{actionResult.message}</Banner> : null}
        <Card>
          <BlockStack gap="300">
            <Text as="h2" variant="headingMd">Order context</Text>
            {orderChoices.length > 0 && <Form method="get" action="/app/support">
              <InlineStack gap="300" blockAlign="center">
                <label>Order to view <select key={selectedOrder?.id ?? ""} name="order" defaultValue={selectedOrder?.id ?? ""} required>
                  <option value="">Choose an order</option>
                  {orderChoices.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
                </select></label>
                <Button submit disabled={busy}>View context</Button>
                {selectedOrder && <Link to="/app/support">Clear selection</Link>}
              </InlineStack>
            </Form>}
            {result.selectionUnavailable && <Banner tone="warning">
              <BlockStack gap="100">
                <Text as="p">The selected order is unavailable.</Text>
                <Link to="/app/support">Clear selection</Link>
              </BlockStack>
            </Banner>}
            {selectedOrder && <>
              <InlineStack gap="200" blockAlign="center">
                <Text as="h3" variant="headingSm">{selectedOrder.name}</Text>
                <Text as="span">Readiness</Text>
                <Badge tone={selectedOrder.readiness === "READY" ? "success" : undefined}>
                  {readinessLabels[selectedOrder.readiness] ?? selectedOrder.readiness}
                </Badge>
                {selectedOrder.cancelledAt && <Badge tone="attention">Cancelled</Badge>}
              </InlineStack>
              {selectedOrder.shipments.length ? <DataTable
                columnContentTypes={["text", "text", "text", "text"]}
                headings={["Tracking number", "Courier account", "Shipment status", "Return intake"]}
                rows={selectedOrder.shipments.map((shipment) => [
                  shipment.trackingNumber,
                  shipment.account.label,
                  <BlockStack key={shipment.id} gap="100">
                    <Text as="p">{isShipmentStatus(shipment.status) ? statusOptions[shipment.status] : shipment.status}</Text>
                    <Text as="p" tone="subdued"><TrackingTimestamp value={shipment.statusAt} /></Text>
                  </BlockStack>,
                  shipment.returns.length ? <BlockStack key={shipment.id} gap="100">
                    {shipment.returns.map((entry) => (
                      <Text key={entry.id} as="p">
                        {entry.kind === "RETURN_TO_ORIGIN" ? "Failed delivery return" : "Customer return"}
                        {" · "}{returnStatusLabels[entry.status] ?? entry.status}
                      </Text>
                    ))}
                  </BlockStack> : "No return recorded",
                ])}
              /> : <Text as="p" tone="subdued">No shipments recorded.</Text>}
              {selectedOrder.whatsappDispatch.length > 0 && (
                <BlockStack gap="200">
                  <Text as="h3" variant="headingSm">WhatsApp replies</Text>
                  {selectedOrder.whatsappDispatch.map(({ id, body, sentAt }) => (
                    <BlockStack gap="100" key={id}>
                      <Text as="p" tone="subdued"><TrackingTimestamp value={sentAt} /></Text>
                      <Text as="p" breakWord>{body}</Text>
                    </BlockStack>
                  ))}
                </BlockStack>
              )}
            </>}
            {!orderChoices.length && !result.selectionUnavailable && <Text as="p" tone="subdued">Sync Shopify orders to view order context.</Text>}
          </BlockStack>
        </Card>
        <Card>
          <BlockStack gap="300">
            <Text as="h2" variant="headingMd">Order support cases</Text>
            <Link to="/app/tracking">Create a customer tracking link</Link>
            {orderChoices.length ? <Form method="post" key={selectedOrder?.id ?? (result.selectionUnavailable ? "unavailable" : "")}>
              <input name="intent" value="case" type="hidden" />
              <InlineStack gap="300" blockAlign="center">
                <label>Order <select name="orderId" defaultValue={selectedOrder?.id ?? (result.selectionUnavailable ? "" : undefined)} required>
                  {result.selectionUnavailable && <option value="">Choose an order</option>}
                  {orderChoices.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
                </select></label>
                <label>Subject <input name="subject" maxLength={160} required /></label>
                <Button submit disabled={busy}>Open case</Button>
              </InlineStack>
            </Form> : <Text as="p">Sync Shopify orders before opening support cases.</Text>}
            {result.cases.length > 0 ? <DataTable
              columnContentTypes={["text", "text", "text"]}
              headings={["Order", "Subject", "Status"]}
              rows={result.cases.map((entry) => [
                entry.order ? <Link key={entry.orderId} to={`/app/support?order=${encodeURIComponent(entry.orderId)}`}>{entry.order}</Link> : "Removed order",
                entry.subject,
                <Form key={entry.id} method="post">
                  <input name="intent" value="caseStatus" type="hidden" />
                  <input name="caseId" value={entry.id} type="hidden" />
                  <InlineStack gap="200">
                    <select name="status" key={entry.status} defaultValue={entry.status} aria-label={`Status for ${entry.order ?? "removed order"}`}>
                      {caseStatuses.map((status) => <option key={status} value={status}>{status}</option>)}
                    </select>
                    <Button submit disabled={busy}>Update</Button>
                  </InlineStack>
                </Form>,
              ])}
            /> : null}
          </BlockStack>
        </Card>
        <Card>
          <BlockStack gap="300">
            <InlineStack align="space-between">
              <Text as="h2" variant="headingMd">WhatsApp confirmations</Text>
              <Badge tone={result.connected ? "info" : "attention"}>{result.connected ? "Sender configured" : "Setup needed"}</Badge>
            </InlineStack>
            {result.connected && codOrders.length ? <Form method="post">
              <input name="intent" value="send" type="hidden" />
              <BlockStack gap="200">
                <label>COD order <select name="orderId" required>
                  {codOrders.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
                </select></label>
                <label>Customer WhatsApp number <input name="phone" type="tel" autoComplete="off" maxLength={32} required /></label>
                <label><input name="consent" type="checkbox" required /> The customer opted in to receive this order confirmation.</label>
                <InlineStack><Button variant="primary" submit disabled={busy}>Send approved template</Button></InlineStack>
              </BlockStack>
            </Form> : null}
            <Form method="post">
              <input name="intent" value="optOut" type="hidden" />
              <InlineStack gap="300" blockAlign="center">
                <label>Opt-out number <input name="phone" type="tel" autoComplete="off" maxLength={32} required /></label>
                <Button submit disabled={busy}>Record opt-out</Button>
              </InlineStack>
            </Form>
            {result.dispatches.length ? <DataTable
              columnContentTypes={["text", "text", "numeric"]}
              headings={["Order", "Delivery", "Replies"]}
              rows={result.dispatches.map(({ orderId, order, status, deliveryStatus, _count }) => [
                <Link key={orderId} to={`/app/support?order=${encodeURIComponent(orderId)}`}>{order}</Link>,
                (deliveryStatus && deliveryLabels[deliveryStatus])
                  || (status === "SENDING" || status === "UNKNOWN" ? "Verify in WhatsApp" : status === "SUBMITTED" ? "Accepted by WhatsApp" : "Rejected"),
                _count.replies,
              ])}
            /> : null}
          </BlockStack>
        </Card>
        {result.isOwner ? <Card>
          <BlockStack gap="300">
            <Text as="h2" variant="headingMd">WhatsApp Business setup</Text>
            <Text as="p">Use your approved utility template with zero variables or one order-reference variable.</Text>
            <InlineStack gap="300">
              <Button url="https://developers.facebook.com/documentation/business-messaging/whatsapp/get-started" target="_blank">Set up a WhatsApp sender</Button>
              <Button url="https://business.facebook.com/latest/whatsapp_manager/message_templates" target="_blank">Open message templates</Button>
            </InlineStack>
            <Form method="post">
              <input name="intent" value="setup" type="hidden" />
              <BlockStack gap="200">
                <label>Phone number ID <input name="phoneNumberId" defaultValue={result.connection?.phoneNumberId} inputMode="numeric" required /></label>
                <label>Graph API version <input name="graphVersion" defaultValue={result.connection?.graphVersion} required /></label>
                <label>Approved template name <input name="templateName" defaultValue={result.connection?.templateName} required /></label>
                <label>Template language code <input name="language" defaultValue={result.connection?.language ?? "en"} maxLength={6} required /></label>
                <label><input name="usesOrderName" type="checkbox" defaultChecked={result.connection?.usesOrderName} /> Include the Shopify order reference as a body variable</label>
                <label>Access token <input name="accessToken" type="password" autoComplete="new-password" required /></label>
                <InlineStack><Button submit disabled={busy}>Save sender</Button></InlineStack>
              </BlockStack>
            </Form>
            {result.connected ? <Form method="post"><input name="intent" value="disconnect" type="hidden" /><Button submit disabled={busy}>Disconnect</Button></Form> : null}
          </BlockStack>
        </Card> : null}
      </BlockStack>
    </Page>
  );
}
