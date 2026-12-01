import { useCallback, useEffect, useReducer, useState } from "react";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { data, Form, Link, useActionData, useLoaderData, useNavigation } from "react-router";
import { Badge, Banner, BlockStack, Button, Card, InlineStack, Page, Select, Text, TextField } from "@shopify/polaris";
import { TitleBar } from "@shopify/app-bridge-react";
import { ProductScanField } from "../components/barcode-scanner";
import { emptyReceive, receiveReducer } from "../services/barcodes";
import db from "../db.server";
import { LedgerInputError, formatRupees, parseDay, parseRupees } from "../services/ledger/ledger";
import { field, pick } from "../services/ledger/forms";
import { purchaseLineLimit, purchaseLines, purchaseReference } from "../services/purchasing";
import { paymentTermsDays, purchaseUnitCosts } from "../services/purchasing-payables";
import { recordSupplierPayment, supplierBalances } from "../services/purchasing-payables.server";
import {
  addSupplier,
  cancelPurchaseOrder,
  createPurchaseOrder,
  readPurchaseLocations,
  recordPurchaseReceipt,
} from "../services/purchasing.server";
import { requireStore } from "../services/store-access.server";
import { hasStorePermission } from "../services/store-roles";

const pageSize = 15;
const statusLabels = { OPEN: "Open", PARTIAL: "Part received", RECEIVED: "Received", CANCELLED: "Cancelled" };

export async function loader({ request }: LoaderFunctionArgs) {
  const { admin, session, role } = await requireStore(request, "view");
  const shop = session.shop;
  const after = new URL(request.url).searchParams.get("after") ?? "";
  if (after.length > 120) throw new Response("Invalid purchase order page.", { status: 400 });
  const cursor = after ? await db.purchaseOrder.findUnique({
    where: { shop_id: { shop, id: after } },
    select: { id: true, createdAt: true },
  }) : null;
  const canPurchase = hasStorePermission(role, "operations");
  const canReceive = hasStorePermission(role, "warehouse");
  const canPay = hasStorePermission(role, "finance");
  const [suppliers, orders, locations, balances] = await Promise.all([
    canPurchase ? db.supplier.findMany({ where: { shop }, orderBy: { name: "asc" }, select: { id: true, name: true } }) : [],
    db.purchaseOrder.findMany({
      where: {
        shop,
        ...(cursor ? {
          OR: [
            { createdAt: { lt: cursor.createdAt } },
            { createdAt: cursor.createdAt, id: { lt: cursor.id } },
          ],
        } : {}),
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: pageSize + 1,
      select: {
        id: true, status: true, reference: true, locationName: true, paymentTermsDays: true,
        supplier: { select: { name: true } },
        lines: { select: { id: true, itemId: true, sku: true, itemLabel: true, ordered: true, received: true, unitCostMinor: true }, orderBy: { itemLabel: "asc" } },
        receipts: {
          orderBy: { receivedAt: "desc" }, take: 10,
          select: {
            id: true, reference: true, receivedAt: true,
            lines: { select: { quantity: true, orderLine: { select: { itemLabel: true } } } },
          },
        },
      },
    }),
    canPurchase ? readPurchaseLocations(admin).catch((error) => {
      if (error instanceof Response) throw error;
      return null;
    }) : [],
    canPay ? supplierBalances(shop) : [],
  ]);
  return {
    suppliers, orders: orders.slice(0, pageSize), locations, canPurchase, canReceive, canPay,
    balances: balances.map((row) => ({
      supplierId: row.supplierId, name: row.name, billed: formatRupees(row.billedMinor), paid: formatRupees(row.paidMinor),
      outstanding: formatRupees(row.outstandingMinor), overdue: row.overdueMinor > 0n ? formatRupees(row.overdueMinor) : null,
      nextDueOn: row.nextDueOn, owing: row.outstandingMinor > 0n,
    })),
    after: cursor?.id ?? null,
    next: orders.length > pageSize ? orders[pageSize - 1].id : null,
  };
}

export async function action({ request }: ActionFunctionArgs) {
  const form = await request.formData();
  const intent = String(form.get("intent") ?? "");
  const { session, admin, actorId } = await requireStore(
    request, intent === "receive" ? "warehouse" : intent === "payment" ? "finance" : "operations",
  );
  const shop = session.shop;

  try {
    if (intent === "supplier") {
      const result = await addSupplier(shop, String(form.get("name") ?? ""));
      return result.error ? data({ error: result.error }, { status: 409 }) : { message: result.message };
    }
    if (intent === "order") {
      let input;
      try {
        input = {
          supplierId: String(form.get("supplierId") ?? ""),
          locationId: String(form.get("locationId") ?? ""),
          reference: purchaseReference(form.get("reference")),
          lines: purchaseLines(form, false),
          unitCostsMinor: [] as (bigint | null)[],
          paymentTermsDays: paymentTermsDays(form.get("terms")),
        };
        input.unitCostsMinor = purchaseUnitCosts(form, input.lines.length);
      } catch (error) {
        return data({ error: error instanceof Error ? error.message : "Invalid purchase order." }, { status: 400 });
      }
      const result = await createPurchaseOrder(admin, shop, actorId, input);
      return result.error !== undefined ? data({ error: result.error }, { status: 409 }) : { message: result.message };
    }
    if (intent === "receive") {
      let reference;
      let receipt;
      try {
        reference = purchaseReference(form.get("reference"));
        receipt = purchaseLines(form, true);
        if (form.get("confirmed") !== "yes") throw new Error("Confirm that you counted the units received.");
      } catch (error) {
        return data({ error: error instanceof Error ? error.message : "Invalid purchase receipt." }, { status: 400 });
      }
      const result = await recordPurchaseReceipt(shop, actorId, String(form.get("id") ?? ""), reference, receipt);
      return result.error !== undefined ? data({ error: result.error }, { status: 409 }) : { message: result.message };
    }
    if (intent === "payment") {
      try {
        const result = await recordSupplierPayment({ shop, actorId }, {
          supplierId: field(form, "supplierId"), amountMinor: parseRupees(field(form, "amount")),
          paidOn: parseDay(field(form, "paidOn"), "Payment date"),
          method: pick(field(form, "method"), ["CASH", "BANK", "WALLET"] as const, "payment method"),
          reference: field(form, "reference").trim(), nonce: field(form, "nonce"),
        });
        return { message: result.message };
      } catch (error) {
        if (error instanceof LedgerInputError) return data({ error: error.message }, { status: 400 });
        throw error;
      }
    }
    if (intent === "cancel") {
      const result = await cancelPurchaseOrder(shop, String(form.get("id") ?? ""));
      return result.error ? data({ error: result.error }, { status: 409 }) : { message: result.message };
    }
  } catch (error) {
    if (error instanceof Response) throw error;
    return data({ error: "Could not complete the purchase operation. Check Shopify access or retry." }, { status: 502 });
  }
  return data({ error: "Unknown purchasing operation." }, { status: 400 });
}

export default function Purchasing() {
  const result = useLoaderData<typeof loader>();
  const actionResult = useActionData<typeof action>();
  const navigation = useNavigation();
  const [supplierName, setSupplierName] = useState("");
  const busy = navigation.state !== "idle";

  return (
    <Page>
      <TitleBar title="Purchasing" />
      <BlockStack gap="400">
        {actionResult && "error" in actionResult && <Banner tone="critical">{actionResult.error}</Banner>}
        {actionResult && "message" in actionResult && <Banner tone="success">{actionResult.message}</Banner>}
        {result.canPay && result.balances.length > 0 && (
          <Card>
            <BlockStack gap="300">
              <Text as="h2" variant="headingMd">Supplier balances</Text>
              {result.balances.map((row) => (
                <BlockStack key={row.supplierId} gap="200">
                  <InlineStack align="space-between" gap="200">
                    <Text as="p" fontWeight="semibold">{row.name}</Text>
                    <Text as="p" tone={row.owing ? "critical" : "subdued"}>You owe {row.outstanding}</Text>
                  </InlineStack>
                  <Text as="p" tone="subdued">
                    Billed {row.billed} · Paid {row.paid}
                    {row.overdue ? ` · Overdue ${row.overdue}` : ""}{row.nextDueOn ? ` · Next due ${row.nextDueOn}` : ""}
                  </Text>
                  {row.owing && <SupplierPaymentForm supplierId={row.supplierId} busy={busy} succeeded={Boolean(actionResult && "message" in actionResult)} />}
                </BlockStack>
              ))}
              <InlineStack gap="300"><Link to="/app/reports/business?report=payables">Payables report</Link></InlineStack>
            </BlockStack>
          </Card>
        )}
        {result.canPurchase && (
          <>
            <Card>
              <Form method="post">
                <input type="hidden" name="intent" value="supplier" />
                <BlockStack gap="200">
                  <Text as="h2" variant="headingMd">Suppliers</Text>
                  {result.suppliers.length > 0 && <Text as="p">{result.suppliers.map(({ name }) => name).join(", ")}</Text>}
                  <TextField label="Supplier name" name="name" value={supplierName} onChange={setSupplierName} autoComplete="off" maxLength={120} />
                  <InlineStack><Button submit disabled={busy || !supplierName.trim()}>Add supplier</Button></InlineStack>
                </BlockStack>
              </Form>
            </Card>
            {result.locations === null && <Banner tone="warning">Shopify warehouse locations are unavailable. Check access or refresh.</Banner>}
            {result.suppliers.length > 0 && result.locations && result.locations.length > 0 && (
              <PurchaseOrderForm
                suppliers={result.suppliers.map(({ id, name }) => ({ value: id, label: name }))}
                locations={result.locations.map(({ id, name }) => ({ value: id, label: name }))}
                busy={busy}
              />
            )}
          </>
        )}
        {result.orders.length === 0 && <Card><Text as="p">No purchase orders recorded.</Text></Card>}
        {result.orders.map((order) => (
          <Card key={order.id}>
            <BlockStack gap="300">
              <InlineStack align="space-between">
                <BlockStack gap="100">
                  <Text as="h2" variant="headingMd">{order.reference}</Text>
                  <Text as="p" tone="subdued">{order.supplier.name} · {order.locationName}</Text>
                </BlockStack>
                <Badge tone={order.status === "RECEIVED" ? "success" : order.status === "PARTIAL" ? "attention" : undefined}>{statusLabels[order.status]}</Badge>
              </InlineStack>
              {order.lines.map((line) => (
                <InlineStack key={line.id} align="space-between" gap="200">
                  <Text as="p">
                    {line.itemLabel} · {line.received} / {line.ordered} received
                    {line.unitCostMinor !== null ? ` · ${formatRupees(BigInt(line.unitCostMinor))} each` : ""}
                  </Text>
                  {line.received > 0 && <Link to={`/app/inventory?item=${encodeURIComponent(line.itemId)}`}>Reconcile in Inventory</Link>}
                </InlineStack>
              ))}
              {order.receipts.length > 0 && (
                <details>
                  <summary>Recent receipts</summary>
                  <ul>
                    {order.receipts.map((receipt) => <li key={receipt.id}>
                      {receipt.reference} · {new Date(receipt.receivedAt).toLocaleDateString("en-PK", { timeZone: "Asia/Karachi" })}
                      {" · "}{receipt.lines.map((line) => `${line.quantity} × ${line.orderLine.itemLabel}`).join(", ")}
                    </li>)}
                  </ul>
                </details>
              )}
              {result.canReceive && (order.status === "OPEN" || order.status === "PARTIAL") && (
                <ReceiptForm id={order.id} lines={order.lines} busy={busy} />
              )}
              {result.canPurchase && order.status === "OPEN" && (
                <Form method="post">
                  <input type="hidden" name="intent" value="cancel" />
                  <input type="hidden" name="id" value={order.id} />
                  <Button submit variant="plain" tone="critical" disabled={busy}>Cancel purchase order</Button>
                </Form>
              )}
            </BlockStack>
          </Card>
        ))}
        <InlineStack gap="300">
          {result.after && <Link to="/app/purchasing">First page</Link>}
          {result.next && <Link to={`/app/purchasing?after=${encodeURIComponent(result.next)}`}>Next page</Link>}
        </InlineStack>
      </BlockStack>
    </Page>
  );
}

type Option = { value: string; label: string };
function PurchaseOrderForm({ suppliers, locations, busy }: { suppliers: Option[]; locations: Option[]; busy: boolean }) {
  const [supplier, setSupplier] = useState("");
  const [location, setLocation] = useState("");
  const [reference, setReference] = useState("");
  const [rows, setRows] = useState([{ item: "", quantity: "", cost: "" }]);
  const [terms, setTerms] = useState("");

  return (
    <Card>
      <Form method="post">
        <input type="hidden" name="intent" value="order" />
        <BlockStack gap="300">
          <Text as="h2" variant="headingMd">Record a purchase order</Text>
          <Select label="Supplier" name="supplierId" placeholder="Choose a supplier" options={suppliers} value={supplier} onChange={setSupplier} />
          <Select label="Stocking location" name="locationId" placeholder="Choose a Shopify location" options={locations} value={location} onChange={setLocation} />
          <TextField label="Purchase order reference" name="reference" value={reference} onChange={setReference} autoComplete="off" maxLength={60} />
          <TextField label="Payment terms (days after receipt, optional)" name="terms" type="number" min={0} max={365} value={terms} onChange={setTerms} autoComplete="off" />
          {rows.map((row, index) => (
            <InlineStack key={index} gap="200" blockAlign="end">
              <TextField label="SKU or inventory item ID" name="lineId" value={row.item} autoComplete="off"
                onChange={(item) => setRows(rows.map((line, at) => at === index ? { ...line, item } : line))} />
              <TextField label="Unit cost (Rs, optional)" name="unitCost" value={row.cost} autoComplete="off" inputMode="decimal"
                onChange={(cost) => setRows(rows.map((line, at) => at === index ? { ...line, cost } : line))} />
              <TextField label="Ordered units" name="quantity" type="number" min={1} max={100000} value={row.quantity} autoComplete="off"
                onChange={(quantity) => setRows(rows.map((line, at) => at === index ? { ...line, quantity } : line))} />
              {rows.length > 1 && <Button variant="plain" onClick={() => setRows(rows.filter((_, at) => at !== index))}>Remove item</Button>}
            </InlineStack>
          ))}
          <InlineStack gap="200">
            <Button disabled={rows.length >= purchaseLineLimit} onClick={() => setRows([...rows, { item: "", quantity: "", cost: "" }])}>Add item</Button>
            <Button submit variant="primary" disabled={busy || !supplier || !location || !reference.trim()}>Record purchase order</Button>
          </InlineStack>
        </BlockStack>
      </Form>
    </Card>
  );
}

function ReceiptForm({ id, lines, busy }: {
  id: string;
  lines: { id: string; itemId: string; sku?: string | null; itemLabel: string; ordered: number; received: number }[];
  busy: boolean;
}) {
  const [reference, setReference] = useState("");
  const [scan, dispatch] = useReducer(receiveReducer, emptyReceive);
  const open = lines.filter((line) => line.received < line.ordered);
  const receiveLines = open.map((line) => ({
    id: line.id, itemId: line.itemId, sku: line.sku ?? null, label: line.itemLabel, outstanding: line.ordered - line.received,
  }));
  const onVariant = useCallback((variant: { inventoryItemId: string | null; sku: string | null }) => {
    dispatch({ type: "scan", lines: receiveLines, variant });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lines]);
  const onProblem = useCallback((text: string) => dispatch({ type: "message", tone: "critical", text }), []);
  return (
    <details>
      <summary>Record received units</summary>
      <Form method="post">
        <input type="hidden" name="intent" value="receive" />
        <input type="hidden" name="id" value={id} />
        <BlockStack gap="200">
          <TextField label="Receipt reference" name="reference" value={reference} onChange={setReference} autoComplete="off" maxLength={60} />
          <ProductScanField label="Scan items to add one received unit each" onVariant={onVariant} onProblem={onProblem} />
          <div aria-live="polite" role="status">
            {scan.message && <Text as="p" tone={scan.message.tone === "success" ? "success" : "critical"}>{scan.message.text}</Text>}
            {scan.pendingOver && (
              <InlineStack gap="200">
                <Button onClick={() => dispatch({ type: "confirmOver" })}>Confirm surplus unit</Button>
                <Button variant="plain" onClick={() => dispatch({ type: "cancelOver" })}>Cancel</Button>
              </InlineStack>
            )}
            {Object.keys(scan.surplus).length > 0 && (
              <Text as="p" tone="caution">
                Surplus noted (not recorded): {open.filter((line) => scan.surplus[line.id]).map((line) => `${scan.surplus[line.id]} × ${line.itemLabel}`).join(", ")}
              </Text>
            )}
          </div>
          {open.map((line) => (
            <BlockStack key={line.id} gap="100">
              <input type="hidden" name="lineId" value={line.id} />
              <TextField
                label={`${line.itemLabel} · ${line.ordered - line.received} outstanding`}
                name="quantity"
                type="number"
                min={0}
                max={line.ordered - line.received}
                value={scan.counts[line.id] ? String(scan.counts[line.id]) : ""}
                onChange={(value) => dispatch({ type: "set", lineId: line.id, value: Number(value) })}
                autoComplete="off"
              />
            </BlockStack>
          ))}
          <label><input type="checkbox" name="confirmed" value="yes" required /> I counted the units received at this location.</label>
          <InlineStack><Button submit disabled={busy || !reference.trim()}>Record physical receipt</Button></InlineStack>
        </BlockStack>
      </Form>
    </details>
  );
}

function SupplierPaymentForm({ supplierId, busy, succeeded }: { supplierId: string; busy: boolean; succeeded: boolean }) {
  const [nonce, setNonce] = useState("");
  const [amount, setAmount] = useState("");
  const [method, setMethod] = useState("CASH");
  const [reference, setReference] = useState("");
  const [paidOn, setPaidOn] = useState("");
  useEffect(() => {
    setNonce(crypto.randomUUID());
    setPaidOn(new Date(Date.now() + 5 * 3_600_000).toISOString().slice(0, 10));
  }, []);
  useEffect(() => {
    if (succeeded) { setNonce(crypto.randomUUID()); setAmount(""); setReference(""); }
  }, [succeeded]);
  return (
    <details>
      <summary>Record payment</summary>
      <Form method="post">
        <input type="hidden" name="intent" value="payment" />
        <input type="hidden" name="supplierId" value={supplierId} />
        <input type="hidden" name="nonce" value={nonce} />
        <BlockStack gap="200">
          <TextField label="Amount (Rs)" name="amount" value={amount} onChange={setAmount} autoComplete="off" inputMode="decimal" />
          <TextField label="Payment date" name="paidOn" type="date" value={paidOn} onChange={setPaidOn} autoComplete="off" />
          <Select label="Paid from" name="method" options={[{ value: "CASH", label: "Cash" }, { value: "BANK", label: "Bank" }, { value: "WALLET", label: "Wallet (JazzCash, Easypaisa)" }]} value={method} onChange={setMethod} />
          <TextField label="Reference (optional)" name="reference" value={reference} onChange={setReference} autoComplete="off" maxLength={160} />
          <InlineStack><Button submit disabled={busy || !nonce || !amount.trim()}>Record payment</Button></InlineStack>
        </BlockStack>
      </Form>
    </details>
  );
}
