import { useCallback, useReducer, useState } from "react";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { Form, useActionData, useLoaderData, useNavigation } from "react-router";
import { BlockStack, Button, Card, Page, Text } from "@shopify/polaris";
import { ProductScanField } from "../components/barcode-scanner";
import { emptyPack, packReducer, packSummary } from "../services/barcodes";
import type { PackLine } from "../services/barcodes";
import { Field, LogisticsFeedback, TrackingTimestamp } from "../components/logistics";
import "../components/logistics.css";
import { LogisticsInputError, textField } from "../services/logistics/inputs";
import { getPickChecklist, recordPickCheck } from "../services/logistics/picking.server";
import { requireStore } from "../services/store-access.server";

export async function loader({ request }: LoaderFunctionArgs) {
  const { session } = await requireStore(request, "warehouse");
  const shipmentId = new URL(request.url).searchParams.get("shipmentId") || "";
  try {
    return await getPickChecklist(session.shop, shipmentId);
  } catch (error) {
    if (error instanceof LogisticsInputError) throw new Response(error.message, { status: 404 });
    throw error;
  }
}

export async function action({ request }: ActionFunctionArgs) {
  const { session, actorId } = await requireStore(request, "warehouse");
  const form = await request.formData();
  try {
    const message = await recordPickCheck(
      session.shop, actorId, textField(form, "shipmentId"), textField(form, "checklistHash"), form,
    );
    return { message };
  } catch (error) {
    if (error instanceof LogisticsInputError) return { error: error.message };
    throw error;
  }
}

const stateLabel = { missing: "Missing", short: "Short", match: "Matches", extra: "Extra units" } as const;

export default function ShipmentPickChecklist() {
  const { shipment, blocked, checklistHash, checkedAt } = useLoaderData<typeof loader>();
  const result = useActionData<typeof action>();
  const busy = useNavigation().state === "submitting";
  const packLines: PackLine[] = shipment.order.lines.map((line) => ({
    id: line.id, sku: line.sku, variantId: line.variantId, required: line.currentQuantity, title: line.title,
  }));
  const [pack, dispatch] = useReducer(packReducer, emptyPack);
  const [problem, setProblem] = useState<string | null>(null);
  const summary = packSummary(packLines, pack);
  const onVariant = useCallback((variant: { id: string; sku: string | null }, code: string) => {
    setProblem(null);
    dispatch({ type: "scan", lines: packLines, variant, code });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shipment.order.lines]);
  return (
    <Page
      title={`Pick ${shipment.order.name}`}
      subtitle={`${shipment.trackingNumber} · ${shipment.account.label}`}
      backAction={{ content: "Shipments", url: `/app/shipments?accountId=${encodeURIComponent(shipment.accountId)}` }}
    >
      <BlockStack gap="400">
        <LogisticsFeedback result={result} />
        {blocked && <Card><Text as="p">{blocked}</Text></Card>}
        {!blocked && (
          <Card>
            <BlockStack gap="300">
              {checkedAt ? (
                <Text as="p">Quantities verified <TrackingTimestamp value={checkedAt} />.</Text>
              ) : <Text as="p">Match the product or SKU and count the items before packing.</Text>}
              {!checkedAt && (
                <BlockStack gap="200">
                  <ProductScanField label="Scan each item (the scanner presses Enter)" onVariant={onVariant} onProblem={setProblem} />
                  <div aria-live="polite" role="status">
                    {problem && <Text as="p" tone="critical">{problem}</Text>}
                    {summary.unmatched.length > 0 && (
                      <Text as="p" tone="critical">
                        Not on this order: {summary.unmatched.map(([key, n]) => `${key} × ${n}`).join(", ")}. Remove them before packing.
                      </Text>
                    )}
                    <Text as="p" tone={summary.verified ? "success" : undefined}>
                      {summary.verified ? "All items match." : `${summary.missing} line(s) missing or short, ${summary.extra} line(s) with extra units.`}
                    </Text>
                  </div>
                </BlockStack>
              )}
              <Form method="post">
                <input name="shipmentId" type="hidden" value={shipment.id} />
                <input name="checklistHash" type="hidden" value={checklistHash} />
                <BlockStack gap="300">
                  <div className="logistics-table-scroll">
                    <table>
                      <thead><tr><th scope="col">Product</th><th scope="col">SKU</th><th scope="col">Required</th><th scope="col">Picked</th><th scope="col">Status</th></tr></thead>
                      <tbody>
                        {shipment.order.lines.map((line) => (
                          <tr key={line.id}>
                            <td>{line.title}</td><td>{line.sku || "—"}</td><td>{line.currentQuantity}</td>
                            <td>
                              {checkedAt ? line.currentQuantity : (
                                <Field label={`Quantity for ${line.sku || line.title}`}>
                                  <input
                                    type="number" name={`picked:${line.id}`} min={0} required
                                    value={pack.counts[line.id] ?? 0}
                                    onChange={(event) => dispatch({ type: "set", lineId: line.id, value: Number(event.target.value) })}
                                  />
                                </Field>
                              )}
                            </td>
                            <td>{checkedAt ? "Verified" : stateLabel[summary.states.find((entry) => entry.line.id === line.id)?.state ?? "missing"]}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  {!checkedAt && (
                    <div><Button submit variant="primary" disabled={busy || !summary.verified}>Packed and verified</Button></div>
                  )}
                </BlockStack>
              </Form>
            </BlockStack>
          </Card>
        )}
      </BlockStack>
    </Page>
  );
}
