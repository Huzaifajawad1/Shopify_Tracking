import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { Form, Link as RouteLink, useActionData, useLoaderData, useNavigation } from "react-router";
import { Badge, BlockStack, Button, Card, InlineStack, Page, Text } from "@shopify/polaris";
import db from "../db.server";
import { AccountSelect, Field, LogisticsFeedback, TrackingTimestamp } from "../components/logistics";
import "../components/logistics.css";
import { LogisticsInputError, pieceCount, textField } from "../services/logistics/inputs";
import { closeReturn, getReturnInspectionLines, inspectReturn, markCourierConflicts, openReturn, receiveReturn } from "../services/logistics/returns.server";
import { courierConflictDisposition, itemDispositionLabels, itemDispositions, returnDispositionOptions } from "../services/logistics/returns";
import { statusOptions } from "../services/logistics/shipment-status";
import { returnOrderAdminUrl } from "../services/logistics/shopify-returns";
import { requireStore } from "../services/store-access.server";
import { hasStorePermission } from "../services/store-roles";

const pageSize = 25;
const stages = {
  EXPECTED: "Expected",
  RECEIVED: "Physically received",
  INSPECTED: "Inspected",
  CLOSED: "Closed",
} as const;
const dispositionLabels: Record<string, string> = {
  ...returnDispositionOptions, [courierConflictDisposition]: "Courier conflict resolved", MIXED: "Mixed item dispositions", NO_ORDER_ITEMS: "No order items received",
};

export async function loader({ request }: LoaderFunctionArgs) {
  const { session, role } = await requireStore(request);
  const { shop } = session;
  const params = new URL(request.url).searchParams;
  const q = (params.get("q") || "").trim().slice(0, 64).toUpperCase();
  const selectedId = (params.get("shipmentId") || "").slice(0, 128);
  const inspectionId = (params.get("inspectionId") || "").slice(0, 128);
  const includeClosed = params.get("closed") === "1";
  const page = Math.max(1, Math.min(10_000, Number.parseInt(params.get("page") || "1", 10) || 1));
  const canOpen = hasStorePermission(role, "support");
  const canReceive = hasStorePermission(role, "warehouse");
  const canUseShopifyReturns = canOpen || canReceive || hasStorePermission(role, "finance");

  const [returns, accounts, eligible] = await Promise.all([
    db.returnIntake.findMany({
      where: {
        shop, ...(includeClosed ? {} : { status: { not: "CLOSED" } }),
        ...(q ? { reference: { contains: q } } : {}),
      },
      orderBy: [{ updatedAt: "desc" }, { id: "desc" }], skip: (page - 1) * pageSize, take: pageSize + 1,
      select: {
        id: true, reference: true, kind: true, status: true, disposition: true, expectedPieces: true, receivedPieces: true,
        reason: true, inspection: true, noOrderItems: true, dispositionEvidence: true, receivedAt: true, inspectedAt: true, closedAt: true,
        inspectedItems: {
          orderBy: { externalLineId: "asc" },
          select: { externalLineId: true, title: true, sku: true, restock: true, quarantine: true, dispose: true },
        },
        shipment: {
          select: { status: true, order: { select: { name: true, externalId: true } }, account: { select: { label: true } } },
        },
      },
    }),
    canReceive ? db.courierAccount.findMany({
      where: { shop },
      select: { id: true, label: true, provider: true },
      orderBy: { label: "asc" },
    }) : Promise.resolve([]),
    canOpen ? db.shipment.findMany({
      where: {
        shop, status: { in: ["RETURN_IN_TRANSIT", "RETURNED", "DELIVERED"] },
        ...(selectedId ? { id: selectedId } : {}),
      },
      orderBy: { statusAt: "desc" },
      take: 50,
      select: {
        id: true, trackingNumber: true, status: true,
        order: { select: { name: true } }, account: { select: { label: true } },
      },
    }) : Promise.resolve([]),
  ]);
  const canResolveConflicts = hasStorePermission(role, "operations");
  const current = markCourierConflicts(returns.slice(0, pageSize));
  const inspectionLines = canReceive && current.some((intake) => intake.id === inspectionId && intake.status === "RECEIVED")
    ? await getReturnInspectionLines(shop, inspectionId) : null;
  return {
    returns: current, hasNext: returns.length > pageSize, canResolveConflicts, accounts, eligible, canOpen, canReceive,
    canUseShopifyReturns, q, page, includeClosed, selectedId, inspectionId, inspectionLines, shop,
  };
}

export async function action({ request }: ActionFunctionArgs) {
  const { session, actorId, role } = await requireStore(request);
  const form = await request.formData();
  const { shop } = session;
  const intent = textField(form, "intent");
  if (!["open", "receive", "inspect", "close"].includes(intent)) return { error: "Choose a supported return action." };
  if (!hasStorePermission(role, intent === "open" ? "support" : "warehouse")) {
    throw new Response("This action requires a different store role.", { status: 403 });
  }

  try {
    if (intent === "open") {
      const message = await openReturn(
        shop, actorId, textField(form, "shipmentId"), textField(form, "reference"),
        textField(form, "reason"), pieceCount(textField(form, "pieces")),
      );
      return { message };
    }
    if (intent === "receive") {
      const message = await receiveReturn(
        shop, actorId, textField(form, "accountId"), textField(form, "reference"),
        pieceCount(textField(form, "pieces")),
      );
      return { message };
    }
    const id = textField(form, "id");
    const message = intent === "inspect"
      ? await inspectReturn(shop, actorId, id, textField(form, "inspection"), form)
      : await closeReturn(shop, actorId, id, textField(form, "disposition"), textField(form, "evidence"), form.get("confirmed") === "yes", { resolveConflict: hasStorePermission(role, "operations") });
    return { message };
  } catch (error) {
    if (error instanceof LogisticsInputError) return { error: error.message };
    throw error;
  }
}

export default function Returns() {
  const {
    returns, accounts, eligible, canOpen, canReceive, q, page, includeClosed, hasNext, selectedId,
    inspectionId, inspectionLines, canUseShopifyReturns, shop, canResolveConflicts,
  } = useLoaderData<typeof loader>();
  const result = useActionData<typeof action>();
  const busy = useNavigation().state === "submitting";
  const pagination = (target: number, inspect?: string) => {
    const query = new URLSearchParams({ page: String(target) });
    if (q) query.set("q", q);
    if (includeClosed) query.set("closed", "1");
    if (inspect) query.set("inspectionId", inspect);
    return `?${query}`;
  };
  return (
    <Page title="Returns" subtitle="Parcel receipt, inspection and stock disposition">
      <BlockStack gap="400">
        <LogisticsFeedback result={result} />
        <InlineStack gap="400">
          {canUseShopifyReturns && <RouteLink to="/app/returns/shopify">Shopify return requests</RouteLink>}
          <RouteLink to="/app/courier-analytics/returns">Return analytics</RouteLink>
        </InlineStack>
        {canOpen && eligible.length > 0 && (
          <Card>
            <BlockStack gap="300">
              <Text as="h2" variant="headingMd">Register an expected return</Text>
              <Text as="p" tone="subdued">For a customer return, book the reverse shipment in your courier portal and enter its tracking number. A failed-delivery return uses the original number.</Text>
              <Form method="post" className="logistics-form-grid">
                <input type="hidden" name="intent" value="open" />
                <Field label="Outbound shipment">
                  <select name="shipmentId" required defaultValue={selectedId || ""}>
                    <option value="">Choose a shipment</option>
                    {eligible.map((shipment) => (
                      <option key={shipment.id} value={shipment.id}>
                        {shipment.trackingNumber} · {shipment.order.name} · {shipment.account.label}
                        {shipment.status === "DELIVERED" ? " · Customer return" : " · Failed delivery"}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="Reverse tracking number"><input name="reference" maxLength={64} /></Field>
                <Field label="Expected pieces"><input name="pieces" type="number" min={1} max={100} required defaultValue={1} /></Field>
                <Field label="Reason"><input name="reason" required maxLength={350} /></Field>
                <Button submit variant="primary" disabled={busy}>Register return</Button>
              </Form>
            </BlockStack>
          </Card>
        )}
        {canReceive && accounts.length > 0 && (
          <Card>
            <BlockStack gap="300">
              <Text as="h2" variant="headingMd">Receive a parcel</Text>
              <Form method="post" className="logistics-form-grid">
                <input type="hidden" name="intent" value="receive" />
                <AccountSelect accounts={accounts} />
                <Field label="Scan or enter tracking number"><input name="reference" required maxLength={64} /></Field>
                <Field label="Received pieces"><input name="pieces" type="number" min={1} max={100} required defaultValue={1} /></Field>
                <Button submit variant="primary" disabled={busy}>Record receipt</Button>
              </Form>
            </BlockStack>
          </Card>
        )}
        <Card>
          <Form method="get" className="logistics-form-grid">
            <Field label="Return tracking number"><input name="q" defaultValue={q} maxLength={64} /></Field>
            <label><input type="checkbox" name="closed" value="1" defaultChecked={includeClosed} /> Include closed returns</label>
            <Button submit>Filter</Button>
          </Form>
        </Card>
        {!returns.length && <Card><Text as="p">No matching returns.</Text></Card>}
        {returns.map((intake) => {
          const adminOrderUrl = returnOrderAdminUrl(shop, intake.shipment.order.externalId);
          return (
          <Card key={intake.id}>
            <BlockStack gap="300">
              <InlineStack align="space-between" blockAlign="center" gap="300">
                <Text as="h2" variant="headingMd">{intake.reference} · {intake.shipment.order.name}</Text>
                <InlineStack gap="200">
                  {intake.courierConflict && <Badge tone="critical">{`Needs review: courier says ${statusOptions[intake.courierConflict as keyof typeof statusOptions] ?? intake.courierConflict}`}</Badge>}
                  <Badge tone={intake.status === "CLOSED" ? "success" : "attention"}>
                    {stages[intake.status as keyof typeof stages] || intake.status}
                  </Badge>
                </InlineStack>
              </InlineStack>
              <Text as="p">
                {intake.kind === "RETURN_TO_ORIGIN" ? "Failed delivery return" : "Customer return"}
                {" · "}{intake.shipment.account.label}{" · "}{intake.reason}
              </Text>
              <Text as="p">Expected {intake.expectedPieces} piece(s){intake.receivedPieces !== null ? `, received ${intake.receivedPieces}` : ""}.</Text>
              {intake.receivedAt && <Text as="p">Received <TrackingTimestamp value={intake.receivedAt} /></Text>}
              {intake.inspection && <Text as="p">
                {intake.inspection}{intake.inspectedAt && <> · Inspected <TrackingTimestamp value={intake.inspectedAt} /></>}
              </Text>}
              {intake.noOrderItems && !intake.disposition && <Text as="p">No order items received.</Text>}
              {intake.inspectedItems.length > 0 && (
                <div className="logistics-table-scroll">
                  <table aria-label="Inspected return items">
                    <thead><tr><th scope="col">Item</th>{itemDispositions.map((kind) => <th scope="col" key={kind}>{itemDispositionLabels[kind]}</th>)}</tr></thead>
                    <tbody>{intake.inspectedItems.map((item) => (
                      <tr key={item.externalLineId}>
                        <th scope="row">{item.title}{item.sku && ` · ${item.sku}`}</th>
                        {itemDispositions.map((kind) => <td key={kind}>{item[kind]}</td>)}
                      </tr>
                    ))}</tbody>
                  </table>
                </div>
              )}
              {intake.disposition && <Text as="p">
                {dispositionLabels[intake.disposition]}{" · "}
                {intake.closedAt && <TrackingTimestamp value={intake.closedAt} />}
              </Text>}
              {intake.dispositionEvidence && <Text as="p">Handling record · {intake.dispositionEvidence}</Text>}
              {canUseShopifyReturns && adminOrderUrl && (
                <InlineStack gap="200">
                  <RouteLink to={`/app/returns/shopify?${new URLSearchParams({ order: intake.shipment.order.externalId })}`}>Shopify return and exchange records</RouteLink>
                  <Button url={adminOrderUrl} target="_blank" variant="plain">Review order in Shopify</Button>
                </InlineStack>
              )}
              {intake.courierConflict && (canResolveConflicts ? (
                <Form method="post" className="logistics-form-grid">
                  <input type="hidden" name="intent" value="close" />
                  <input type="hidden" name="id" value={intake.id} />
                  <Field label="Resolution note: courier complaint or ticket reference, or what was agreed">
                    <textarea name="evidence" required maxLength={320} />
                  </Field>
                  <Button submit disabled={busy}>Close with courier conflict resolved</Button>
                </Form>
              ) : <Text as="p" tone="subdued">An operations or owner user must resolve this with the courier before the return can be inspected or closed.</Text>)}
              {canReceive && !intake.courierConflict && intake.status === "RECEIVED" && (intake.id !== inspectionId ? (
                <RouteLink to={pagination(page, intake.id)}>Inspect returned items</RouteLink>
              ) : (
                <Form method="post">
                  <input type="hidden" name="intent" value="inspect" />
                  <input type="hidden" name="id" value={intake.id} />
                  <BlockStack gap="300">
                    {inspectionLines ? (
                      <>
                        <Text as="p" tone="subdued">Count the units physically in this parcel. For a split shipment, check the packing record before assigning any units.</Text>
                        <div className="logistics-table-scroll">
                          <table aria-label="Return quantities by item">
                            <thead>
                              <tr>
                                <th scope="col">Item</th><th scope="col">Quantity remaining</th>
                                {itemDispositions.map((kind) => <th scope="col" key={kind}>{itemDispositionLabels[kind]}</th>)}
                              </tr>
                            </thead>
                            <tbody>{inspectionLines.map((line) => (
                              <tr key={line.externalId}>
                                <th scope="row">{line.title}{line.sku && ` · ${line.sku}`}</th>
                                <td>{line.remaining}</td>
                                {itemDispositions.map((kind) => (
                                  <td key={kind}>
                                    <input type="number" name={`item:${kind}:${line.externalId}`} defaultValue={0} disabled={!line.remaining}
                                      min={0} max={line.remaining} step={1} aria-label={`${itemDispositionLabels[kind]} units of ${line.title}`} />
                                  </td>
                                ))}
                              </tr>
                            ))}</tbody>
                          </table>
                        </div>
                      </>
                    ) : <Text as="p" tone="subdued">An item checklist is unavailable for this order. Record the parcel condition and physically inspected quantities in the notes.</Text>}
                    <label><input type="checkbox" name="noOrderItems" value="yes" /> This parcel contained no items from this order.</label>
                    <Field label="Condition and quantity notes"><textarea name="inspection" required maxLength={350} /></Field>
                    <InlineStack gap="300">
                      <Button submit disabled={busy}>Record inspection</Button>
                      <RouteLink to={pagination(page)}>Cancel</RouteLink>
                    </InlineStack>
                  </BlockStack>
                </Form>
              ))}
              {canReceive && !intake.courierConflict && intake.status === "INSPECTED" && (
                <BlockStack gap="200">
                  <Text as="p" tone="subdued">{intake.noOrderItems
                    ? "Record how the parcel was handled."
                    : "For restockable units, confirm the change in Shopify before closing. For quarantined or disposed units, record the physical handling."}</Text>
                  <Form method="post" className="logistics-form-grid">
                    <input type="hidden" name="intent" value="close" />
                    <input type="hidden" name="id" value={intake.id} />
                    {intake.inspectedItems.length || intake.noOrderItems ? (
                      <>
                        <Field label={intake.noOrderItems ? "Parcel handling record" : "Shopify adjustment, quarantine location, or disposal record"}>
                          <textarea name="evidence" required maxLength={350} />
                        </Field>
                        <label><input type="checkbox" name="confirmed" value="yes" required /> {intake.noOrderItems
                          ? "I verified the parcel handling." : "I completed these item dispositions."}</label>
                      </>
                    ) : (
                      <Field label="Stock disposition">
                        <select name="disposition" defaultValue="" required>
                          <option value="">Choose a disposition</option>
                          {Object.entries(returnDispositionOptions).map(([value, label]) => (
                            <option key={value} value={value}>{label}</option>
                          ))}
                        </select>
                      </Field>
                    )}
                    <Button submit disabled={busy}>Close return</Button>
                  </Form>
                </BlockStack>
              )}
            </BlockStack>
          </Card>
          );
        })}
        <InlineStack gap="300">
          {page > 1 && <RouteLink to={pagination(page - 1)}>Previous</RouteLink>}
          {hasNext && <RouteLink to={pagination(page + 1)}>Next</RouteLink>}
        </InlineStack>
      </BlockStack>
    </Page>
  );
}
