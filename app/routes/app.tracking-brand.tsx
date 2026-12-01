import { useState } from "react";
import { Banner, BlockStack, Button, Card, InlineGrid, Page, Text } from "@shopify/polaris";
import { data, Form, useActionData, useLoaderData, useNavigation } from "react-router";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { TrackingBrandCard } from "../components/tracking-brand-card";
import { requireStore } from "../services/store-access.server";
import {
  DEFAULT_PRIMARY_COLOR, MESSAGE_MAX, renderableBrand, validateBrand, type BrandSettings,
} from "../services/tracking-brand";
import { readLookupSettings, readTrackingBrand, saveTrackingBrand, setLookupEnabled } from "../services/tracking-brand.server";
import db from "../db.server";
import "../styles/tracking.css";

export async function loader({ request }: LoaderFunctionArgs) {
  const { session: { shop } } = await requireStore(request, "owner");
  const [saved, workspace, lookup] = await Promise.all([
    readTrackingBrand(shop), db.storeWorkspace.findUnique({ where: { shop }, select: { displayName: true } }),
    readLookupSettings(shop),
  ]);
  const base = (process.env.SHOPIFY_APP_URL ?? "").replace(/\/+$/, "");
  return {
    brand: renderableBrand(saved, workspace?.displayName || shop), configured: !!saved,
    lookup: { enabled: lookup.enabled, url: lookup.enabled && lookup.slug ? `${base}/track/lookup/${lookup.slug}` : null },
  };
}

export async function action({ request }: ActionFunctionArgs) {
  const { session: { shop } } = await requireStore(request, "owner");
  const form = await request.formData();
  if (form.get("intent") === "lookup") {
    const lookup = await setLookupEnabled(shop, form.get("enabled") === "on", form.get("rotate") === "on");
    return { lookupSaved: lookup.enabled ? "on" as const : "off" as const };
  }
  const field = (name: string) => { const value = form.get(name); return typeof value === "string" ? value : ""; };
  const result = await saveTrackingBrand(shop, {
    displayName: field("displayName"), logoUrl: field("logoUrl"), primaryColor: field("primaryColor"),
    supportWhatsapp: field("supportWhatsapp"), supportEmail: field("supportEmail"), message: field("message"),
    showCourierName: form.get("showCourierName") === "on", showTimeline: form.get("showTimeline") === "on",
    upsellUrl: field("upsellUrl"),
  });
  if (!result.ok) return data({ errors: result.errors }, { status: 422 });
  return { saved: true as const };
}

const sample = {
  status: "IN_TRANSIT", statusAt: new Date(0).toISOString(), trackingNumber: "SAMPLE123456",
  courierName: "Courier", courierLink: null,
  timeline: [{ status: "IN_TRANSIT", occurredAt: new Date(0).toISOString() }, { status: "BOOKED", occurredAt: new Date(0).toISOString() }],
};

export default function TrackingBrandSettings() {
  const { brand, configured, lookup } = useLoaderData<typeof loader>();
  const result = useActionData<typeof action>();
  const busy = useNavigation().state !== "idle";
  const errors = result && "errors" in result ? result.errors as Partial<Record<keyof BrandSettings, string>> : {};
  const [draft, setDraft] = useState({
    displayName: brand.displayName, logoUrl: brand.logoUrl ?? "", primaryColor: brand.primaryColor,
    supportWhatsapp: brand.supportWhatsapp ?? "", supportEmail: brand.supportEmail ?? "", message: brand.message,
    showCourierName: brand.showCourierName, showTimeline: brand.showTimeline, upsellUrl: brand.upsellUrl ?? "",
  });
  const set = (name: keyof typeof draft) => (event: { target: { value: string } | { checked: boolean } }) =>
    setDraft((current) => ({ ...current, [name]: "checked" in event.target ? event.target.checked : event.target.value }));
  // The preview only uses values that pass the same validation as the saved page.
  const checked = validateBrand(draft);
  const preview: BrandSettings = checked.ok ? checked.brand : {
    ...draft, logoUrl: null, upsellUrl: null, supportWhatsapp: null, supportEmail: null,
    primaryColor: /^#[0-9a-fA-F]{6}$/.test(draft.primaryColor) ? draft.primaryColor : DEFAULT_PRIMARY_COLOR,
    displayName: draft.displayName.trim().slice(0, 80) || "Your store", message: draft.message.slice(0, MESSAGE_MAX),
  };
  const previewErrors = checked.ok ? {} : checked.errors;
  const row = { display: "flex", flexDirection: "column", gap: 4 } as const;
  return (
    <Page title="Branded tracking page" backAction={{ content: "Tracking links", url: "/app/tracking" }}>
      <BlockStack gap="400">
        {result && "saved" in result ? <Banner tone="success">Tracking page saved.</Banner> : null}
        {result && "lookupSaved" in result ? <Banner tone="success">Order lookup turned {result.lookupSaved}.</Banner> : null}
        {!configured ? <Banner tone="info">No branding saved yet. Customers see your store name with default colours.</Banner> : null}
        <Card>
          <Form method="post"><BlockStack gap="200">
            <input type="hidden" name="intent" value="lookup" />
            <Text as="h2" variant="headingMd">Customer order lookup</Text>
            <Text as="p" tone="subdued">Lets a customer open a private page, enter their order number and phone number, and see delivery status. Off by default. It needs Shopify protected customer data approval for phone numbers; until then the page tells customers it is unavailable.</Text>
            <label><input type="checkbox" name="enabled" defaultChecked={lookup.enabled} /> Turn on order lookup</label>
            <label><input type="checkbox" name="rotate" /> Issue a new page address (old address stops working)</label>
            {lookup.url ? <Text as="p">Page address: <code>{lookup.url}</code></Text> : null}
            <Button submit loading={busy}>Save lookup setting</Button>
          </BlockStack></Form>
        </Card>
        <InlineGrid columns={{ xs: 1, md: 2 }} gap="400">
          <Card>
            <Form method="post"><BlockStack gap="300">
              <label style={row}>Store name shown to customers
                <input name="displayName" value={draft.displayName} onChange={set("displayName")} maxLength={80} required /></label>
              <label style={row}>Logo address (https only)
                <input name="logoUrl" type="url" value={draft.logoUrl} onChange={set("logoUrl")} placeholder="https://" /></label>
              <label style={row}>Brand colour
                <input name="primaryColor" type="color" value={/^#[0-9a-fA-F]{6}$/.test(draft.primaryColor) ? draft.primaryColor : DEFAULT_PRIMARY_COLOR} onChange={set("primaryColor")} /></label>
              <label style={row}>Support WhatsApp (digits with country code)
                <input name="supportWhatsapp" value={draft.supportWhatsapp} onChange={set("supportWhatsapp")} inputMode="numeric" placeholder="923001234567" /></label>
              <label style={row}>Support email
                <input name="supportEmail" type="email" value={draft.supportEmail} onChange={set("supportEmail")} /></label>
              <label style={row}>Message ({draft.message.length}/{MESSAGE_MAX})
                <textarea name="message" value={draft.message} onChange={set("message")} maxLength={MESSAGE_MAX} rows={3} /></label>
              <label style={row}>Link after delivery, such as your shop (https only)
                <input name="upsellUrl" type="url" value={draft.upsellUrl} onChange={set("upsellUrl")} placeholder="https://" /></label>
              <label><input type="checkbox" name="showCourierName" checked={draft.showCourierName} onChange={set("showCourierName")} /> Show the courier name and link</label>
              <label><input type="checkbox" name="showTimeline" checked={draft.showTimeline} onChange={set("showTimeline")} /> Show the status history</label>
              {Object.entries({ ...previewErrors, ...errors }).map(([key, message]) =>
                <Text as="p" tone="critical" key={key}>{message}</Text>)}
              <Button submit variant="primary" loading={busy} disabled={!checked.ok}>Save tracking page</Button>
            </BlockStack></Form>
          </Card>
          <BlockStack gap="200">
            <Text as="h2" variant="headingMd">Live preview</Text>
            <div className="tracking-page" style={{ minHeight: 0, borderRadius: 12 }}>
              <TrackingBrandCard brand={preview} view={sample} />
            </div>
            <Text as="p" tone="subdued">Customers never see phone numbers or addresses. Sample parcel shown.</Text>
          </BlockStack>
        </InlineGrid>
      </BlockStack>
    </Page>
  );
}
