import { useState } from "react";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { data, Form, useActionData, useLoaderData, useNavigation } from "react-router";
import { BlockStack, Button, Card, InlineStack, Page, Text } from "@shopify/polaris";
import { Field, LogisticsFeedback } from "../components/logistics";
import "../components/logistics.css";
import "../styles/print-labels.css";
import { courierProvider, hasCapability } from "../services/couriers/providers";
import { LabelView, syntheticLabel } from "../services/labels/label-view";
import { maxLogoBytes } from "../services/labels/logo-image";
import {
  LabelInputError, labelFormatNames, labelFormats, maxFooterLength, maxLabelIds, type LabelFormat,
} from "../services/labels/label-settings";
import { getLabelSettings, printableShipments, removeLabelLogo, saveLabelLogo, saveLabelSettings } from "../services/labels/labels.server";
import { textField } from "../services/logistics/inputs";
import { t as translateFor } from "../i18n";
import { Ltr, useI18n } from "../i18n/react";
import { readStaffLocale } from "../i18n/user-locale.server";
import { BodyTooLargeError, limitedFormData } from "../services/http/limited-form-data.server";
import { requireStore } from "../services/store-access.server";
import { hasStorePermission } from "../services/store-roles";

export async function loader({ request }: LoaderFunctionArgs) {
  const { session, role } = await requireStore(request, "warehouse");
  const [settings, shipments] = await Promise.all([getLabelSettings(session.shop), printableShipments(session.shop)]);
  return {
    settings, canEdit: hasStorePermission(role, "owner"),
    shipments: shipments.map((shipment) => ({
      id: shipment.id, trackingNumber: shipment.trackingNumber, orderName: shipment.order.name, city: shipment.order.city,
      courier: courierProvider(shipment.provider).name, status: shipment.status, courierPdf: hasCapability(shipment.provider, "label"),
    })),
  };
}

export async function action({ request }: ActionFunctionArgs) {
  const { session, actorId } = await requireStore(request, "owner");
  const { locale } = await readStaffLocale(session.shop, actorId);
  const t = (key: Parameters<typeof translateFor>[1]) => translateFor(locale, key);
  // Stream the body with a hard cap so a chunked upload cannot skip the Content-Length check.
  let form: FormData;
  try {
    form = await limitedFormData(request, maxLogoBytes + 64 * 1024);
  } catch (error) {
    if (error instanceof BodyTooLargeError) return data({ error: t("labels.logoTooBig") }, { status: 413 });
    throw error;
  }
  const intent = textField(form, "intent");
  if (intent === "upload_logo" || intent === "remove_logo") {
    try {
      if (intent === "remove_logo") return { message: await removeLabelLogo(session.shop) };
      const file = form.get("logo");
      if (!(file instanceof File) || file.size === 0) return { error: t("labels.chooseLogo") };
      if (file.size > maxLogoBytes) return { error: t("labels.logoTooBig") };
      return { message: await saveLabelLogo(session.shop, new Uint8Array(await file.arrayBuffer())) };
    } catch (error) {
      if (error instanceof LabelInputError) return { error: error.message };
      throw error;
    }
  }
  const format = textField(form, "format") as LabelFormat;
  try {
    const message = await saveLabelSettings(session.shop, {
      format, logoUrl: textField(form, "logoUrl"), footerText: textField(form, "footerText"),
      showLogo: form.get("showLogo") === "on", showProductList: form.get("showProductList") === "on",
      showOrderNote: form.get("showOrderNote") === "on", showCodBig: form.get("showCodBig") === "on",
      showShipperPhone: form.get("showShipperPhone") === "on",
    });
    return { message };
  } catch (error) {
    if (error instanceof LabelInputError) return { error: error.message };
    throw error;
  }
}

function Toggle({ name, label, checked }: { name: string; label: string; checked: boolean }) {
  return <label><input type="checkbox" name={name} defaultChecked={checked} /> {label}</label>;
}

export default function Labels() {
  const { settings, canEdit, shipments } = useLoaderData<typeof loader>();
  const result = useActionData<typeof action>();
  const busy = useNavigation().state === "submitting";
  const { t, integer } = useI18n();
  return (
    <Page title={t("labels.title")} subtitle={t("labels.subtitle")}>
      <BlockStack gap="400">
        <LogisticsFeedback result={result} />
        <Card>
          <BlockStack gap="300">
            <Text as="h2" variant="headingMd">{t("labels.printHeading")}</Text>
            <Text as="p">{t("labels.printHelp", { max: integer(maxLabelIds) })}</Text>
            {shipments.length === 0 ? <Text as="p">{t("labels.noParcels")}</Text> : (
              <Form method="get" action="/app/labels/print" id="print-form">
                <BlockStack gap="300">
                  <PrintPicker shipments={shipments} />
                  <div><Button submit variant="primary">{t("labels.openPrint")}</Button></div>
                </BlockStack>
              </Form>
            )}
            {shipments.filter((shipment) => shipment.courierPdf).map((shipment) => (
              <Form key={shipment.id} method="post" action="/app/shipments/download" id={`pdf-${shipment.id}`} reloadDocument>
                <input type="hidden" name="intent" value="label" />
                <input type="hidden" name="shipmentId" value={shipment.id} />
              </Form>
            ))}
          </BlockStack>
        </Card>
        <Card>
          <Form method="post">
            <BlockStack gap="300">
              <Text as="h2" variant="headingMd">{t("labels.settingsHeading")}</Text>
              {!canEdit && <Text as="p" tone="subdued">{t("labels.ownerOnly")}</Text>}
              <fieldset disabled={!canEdit || busy} style={{ border: 0, padding: 0, margin: 0 }}>
                <BlockStack gap="300">
                  <Field label={t("labels.format")}>
                    <select name="format" defaultValue={settings.format}>
                      {labelFormats.map((format) => <option key={format} value={format}>{labelFormatNames[format]}</option>)}
                    </select>
                  </Field>
                  <Toggle name="showLogo" label={t("labels.showLogo")} checked={settings.showLogo} />
                  <Field label={t("labels.logoAddress")}>
                    <input dir="ltr" name="logoUrl" type="url" inputMode="url" maxLength={500} defaultValue={settings.logoUrl} />
                  </Field>
                  <Toggle name="showProductList" label={t("labels.showProducts")} checked={settings.showProductList} />
                  <Toggle name="showOrderNote" label={t("labels.showNote")} checked={settings.showOrderNote} />
                  <Toggle name="showCodBig" label={t("labels.showCodBig")} checked={settings.showCodBig} />
                  <Toggle name="showShipperPhone" label={t("labels.showShipperPhone")} checked={settings.showShipperPhone} />
                  <Field label={t("labels.footer", { max: integer(maxFooterLength) })}>
                    <input name="footerText" maxLength={maxFooterLength} defaultValue={settings.footerText} />
                  </Field>
                  {canEdit && <div><Button submit variant="primary">{t("labels.saveSettings")}</Button></div>}
                </BlockStack>
              </fieldset>
            </BlockStack>
          </Form>
        </Card>
        <Card>
          <BlockStack gap="300">
            <Text as="h2" variant="headingMd">{t("labels.logoHeading")}</Text>
            <Text as="p">{t("labels.logoHelp")}</Text>
            {settings.logoDataUri ? <img src={settings.logoDataUri} alt={t("labels.currentLogo")} style={{ maxHeight: 80, maxWidth: 240 }} /> : null}
            {canEdit ? (
              <Form method="post" encType="multipart/form-data">
                <BlockStack gap="300">
                  <input type="hidden" name="intent" value="upload_logo" />
                  <Field label={t("labels.logoFile")}><input type="file" name="logo" accept="image/png,image/jpeg" required /></Field>
                  <div><Button submit disabled={busy}>{t("labels.uploadLogo")}</Button></div>
                </BlockStack>
              </Form>
            ) : null}
            {canEdit && settings.logoDataUri ? (
              <Form method="post">
                <input type="hidden" name="intent" value="remove_logo" />
                <Button submit tone="critical" disabled={busy}>{t("labels.removeLogo")}</Button>
              </Form>
            ) : null}
          </BlockStack>
        </Card>
        <Card>
          <BlockStack gap="300">
            <Text as="h2" variant="headingMd">{t("labels.previewHeading")}</Text>
            <div className="label-preview-wrap" dir="ltr" lang="en">
              <LabelView label={syntheticLabel} settings={settings} />
            </div>
            <InlineStack><Text as="p" tone="subdued">{t("labels.previewNote")}</Text></InlineStack>
          </BlockStack>
        </Card>
      </BlockStack>
    </Page>
  );
}

function PrintPicker({ shipments }: { shipments: { id: string; trackingNumber: string; orderName: string; city: string | null; courier: string; status: string; courierPdf: boolean }[] }) {
  const { t } = useI18n();
  const [picked, setPicked] = useState<string[]>([]);
  const toggle = (id: string) => setPicked((current) => (
    current.includes(id) ? current.filter((value) => value !== id) : current.length < maxLabelIds ? [...current, id] : current
  ));
  return (
    <div className="logistics-table-scroll">
      <input type="hidden" name="ids" value={picked.join(",")} />
      <table>
        <thead><tr><th scope="col">{t("labels.colPrint")}</th><th scope="col">{t("labels.colTracking")}</th><th scope="col">{t("labels.colOrder")}</th><th scope="col">{t("labels.colCity")}</th><th scope="col">{t("labels.colCourier")}</th><th scope="col">{t("labels.colPdf")}</th></tr></thead>
        <tbody>
          {shipments.map((shipment) => (
            <tr key={shipment.id}>
              <td>
                <input
                  type="checkbox" checked={picked.includes(shipment.id)} onChange={() => toggle(shipment.id)}
                  aria-label={t("labels.printLabelFor", { tracking: shipment.trackingNumber })}
                />
              </td>
              <td><Ltr>{shipment.trackingNumber}</Ltr></td><td><Ltr>{shipment.orderName}</Ltr></td><td>{shipment.city || "—"}</td><td>{shipment.courier}</td>
              <td>{shipment.courierPdf ? <button type="submit" form={`pdf-${shipment.id}`}>{t("labels.downloadPdf")}</button> : "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
