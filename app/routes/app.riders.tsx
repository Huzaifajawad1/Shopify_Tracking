import { useEffect, useState } from "react";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { Form, Link, useActionData, useLoaderData, useNavigation } from "react-router";
import { Badge, Banner, BlockStack, Button, Card, InlineStack, Page, Text } from "@shopify/polaris";
import db from "../db.server";
import { PosToggle, readIncludePos } from "../components/pos-toggle";
import { Field, LogisticsFeedback } from "../components/logistics";
import "../components/logistics.css";
import { LogisticsInputError, textField } from "../services/logistics/inputs";
import { readyOrdersForBooking } from "../services/logistics/shipments.server";
import {
  RiderInputError, assignExistingShipments, assignOrders, createRider, listRiders, selfAccount, setRiderActive,
  unassignedSelfShipments,
} from "../services/riders/riders.server";
import { t as translateFor } from "../i18n";
import { Ltr, useI18n } from "../i18n/react";
import { readStaffLocale } from "../i18n/user-locale.server";
import { requireStore } from "../services/store-access.server";

export async function loader({ request }: LoaderFunctionArgs) {
  const { session } = await requireStore(request, "operations");
  const { shop } = session;
  const includePos = readIncludePos(new URL(request.url).searchParams);
  const account = await selfAccount(shop);
  const [riders, orders, unassigned] = await Promise.all([
    listRiders(shop),
    account ? readyOrdersForBooking(shop, db, includePos) : Promise.resolve([]),
    account ? unassignedSelfShipments(shop) : Promise.resolve([]),
  ]);
  return {
    hasAccount: Boolean(account), includePos,
    riders: riders.map((rider) => ({
      id: rider.id, name: rider.name, phoneHint: rider.phoneHint, active: rider.active, activeParcels: rider.activeParcels,
      deliveredToday: rider.deliveredToday, outstandingMinor: rider.outstandingMinor.toString(),
    })),
    orders: orders.map((order) => ({
      id: order.id, name: order.name, city: order.city ?? "", paymentMethod: order.paymentMethod, totalMinor: order.totalMinor.toString(),
    })),
    unassigned: unassigned.map((row) => ({ id: row.id, tracking: row.trackingNumber, order: row.order.name, codMinor: row.codMinor.toString() })),
  };
}

export async function action({ request }: ActionFunctionArgs) {
  const { session, actorId } = await requireStore(request, "operations");
  const form = await request.formData();
  const { shop } = session;
  const { locale } = await readStaffLocale(shop, actorId);
  const t = (key: Parameters<typeof translateFor>[1], vars?: Parameters<typeof translateFor>[2]) => translateFor(locale, key, vars);
  try {
    switch (textField(form, "intent")) {
      case "create": {
        const rider = await createRider(shop, textField(form, "name"), textField(form, "phone"));
        return { message: t("riders.added", { name: rider.name }), added: true };
      }
      case "toggle":
        await setRiderActive(shop, textField(form, "riderId"), textField(form, "active") === "yes");
        return { message: t("riders.updated") };
      case "assign": {
        const ids = form.getAll("orderId").filter((value): value is string => typeof value === "string");
        const result = await assignOrders(shop, actorId, textField(form, "riderId"), ids, form.get("includePos") === "1");
        const failed = result.failures.map((row) => `${row.label}: ${row.error}`).join(" ");
        if (result.assigned === 0 && failed) return { error: failed };
        return { message: `${t("riders.assigned", { n: result.assigned })}${failed ? t("riders.notAssigned", { reasons: failed }) : ""}` };
      }
      case "assignExisting": {
        const ids = form.getAll("shipmentId").filter((value): value is string => typeof value === "string");
        return { message: t("riders.assignedExisting", { n: await assignExistingShipments(shop, actorId, textField(form, "riderId"), ids) }) };
      }
      default:
        return { error: t("riders.invalidAction") };
    }
  } catch (error) {
    if (error instanceof RiderInputError || error instanceof LogisticsInputError) return { error: error.message };
    throw error;
  }
}

export default function Riders() {
  const { hasAccount, includePos, riders, orders, unassigned } = useLoaderData<typeof loader>();
  const result = useActionData<typeof action>();
  const busy = useNavigation().state === "submitting";
  const { t, money, integer } = useI18n();
  // Remount the add-rider form after a successful add so the old name and phone cannot be submitted twice.
  const [addFormKey, setAddFormKey] = useState(0);
  useEffect(() => {
    if (result && "added" in result && result.added) {
      setAddFormKey((key) => key + 1);
    }
  }, [result]);
  const active = riders.filter((rider) => rider.active);
  const riderSelect = (
    <Field label={t("riders.riderSelect")}>
      <select name="riderId" required defaultValue="">
        <option value="" disabled>{t("riders.chooseRider")}</option>
        {active.map((rider) => <option key={rider.id} value={rider.id}>{rider.name}</option>)}
      </select>
    </Field>
  );
  return (
    <Page title={t("riders.title")}>
      <BlockStack gap="400">
        <LogisticsFeedback result={result} />
        {!hasAccount && (
          <Banner tone="warning" title={t("riders.addAccountTitle")}>
            <p>{t("riders.addAccountBody")}</p>
          </Banner>
        )}
        <Card>
          <BlockStack gap="300">
            <Text as="h2" variant="headingMd">{t("riders.ridersHeading")}</Text>
            {riders.length === 0 ? <Text as="p" tone="subdued">{t("riders.noRiders")}</Text> : (
              <div className="logistics-table-scroll">
                <table>
                  <thead><tr><th>{t("riders.colRider")}</th><th>{t("riders.colActive")}</th><th>{t("riders.colDelivered")}</th><th>{t("riders.colCash")}</th><th /></tr></thead>
                  <tbody>
                    {riders.map((rider) => (
                      <tr key={rider.id}>
                        <td><Link to={`/app/riders/${rider.id}`}>{rider.name}</Link>{rider.phoneHint ? <> (<Ltr>..{rider.phoneHint}</Ltr>)</> : ""} {!rider.active && <Badge>{t("riders.inactive")}</Badge>}</td>
                        <td><Ltr>{integer(rider.activeParcels)}</Ltr></td><td><Ltr>{integer(rider.deliveredToday)}</Ltr></td><td><Ltr>{money(BigInt(rider.outstandingMinor))}</Ltr></td>
                        <td>
                          <Form method="post">
                            <input type="hidden" name="intent" value="toggle" /><input type="hidden" name="riderId" value={rider.id} />
                            <input type="hidden" name="active" value={rider.active ? "no" : "yes"} />
                            <Button submit size="slim" disabled={busy}>{rider.active ? t("riders.deactivate") : t("riders.activate")}</Button>
                          </Form>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <Form method="post" className="logistics-form-grid" key={addFormKey}>
              <input type="hidden" name="intent" value="create" />
              <Field label={t("riders.riderName")}><input name="name" required minLength={2} maxLength={80} /></Field>
              <Field label={t("riders.phoneLabel")}><input dir="ltr" name="phone" inputMode="tel" autoComplete="off" /></Field>
              <Button submit variant="primary" disabled={busy}>{t("riders.addRider")}</Button>
            </Form>
          </BlockStack>
        </Card>
        {hasAccount && (
          <Card>
            <BlockStack gap="300">
              <Text as="h2" variant="headingMd">{t("riders.assignHeading")}</Text>
              <PosToggle includePos={includePos} />
              {orders.length === 0 ? <Text as="p" tone="subdued">{t("riders.noReadyOrders")}</Text> : (
                <Form method="post">
                  <input type="hidden" name="intent" value="assign" />
                  <BlockStack gap="300">
                    {riderSelect}
                    <div className="logistics-table-scroll">
                      <table>
                        <thead><tr><th /><th>{t("riders.colOrder")}</th><th>{t("riders.colCity")}</th><th>{t("riders.colPayment")}</th><th>{t("riders.colTotal")}</th></tr></thead>
                        <tbody>
                          {orders.map((order) => (
                            <tr key={order.id}>
                              <td><input type="checkbox" name="orderId" value={order.id} aria-label={t("riders.selectOrder", { name: order.name })} /></td>
                              <td><Ltr>{order.name}</Ltr></td><td>{order.city}</td><td>{order.paymentMethod}</td><td><Ltr>{money(BigInt(order.totalMinor))}</Ltr></td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    <InlineStack><Button submit variant="primary" disabled={busy}>{t("riders.assignSelectedMax")}</Button></InlineStack>
                  </BlockStack>
                </Form>
              )}
            </BlockStack>
          </Card>
        )}
        {unassigned.length > 0 && (
          <Card>
            <BlockStack gap="300">
              <Text as="h2" variant="headingMd">{t("riders.unassignedHeading")}</Text>
              <Form method="post">
                <input type="hidden" name="intent" value="assignExisting" />
                <BlockStack gap="300">
                  {riderSelect}
                  {unassigned.map((row) => (
                    <label key={row.id}><input type="checkbox" name="shipmentId" value={row.id} /> <Ltr>{row.tracking}</Ltr> · <Ltr>{row.order}</Ltr> · <Ltr>{money(BigInt(row.codMinor))}</Ltr></label>
                  ))}
                  <InlineStack><Button submit disabled={busy}>{t("riders.assignSelected")}</Button></InlineStack>
                </BlockStack>
              </Form>
            </BlockStack>
          </Card>
        )}
      </BlockStack>
    </Page>
  );
}
