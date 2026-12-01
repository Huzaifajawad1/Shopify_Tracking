// Pure checklist computation. The server module gathers facts; this turns them into item statuses.
import { fill, guideItemIds, type GuideItemId, type GuideLang, type GuideStatus, setupGuideText } from "../i18n/setup-guide";

export type SetupFacts = {
  codOrders: number; codAliases: number; unmappedGateways: string[];
  accounts: { total: number; verified: number; withOriginCity: number };
  shipperProfiles: number; labelSettingsSaved: boolean; trackingBrandSaved: boolean; lookupEnabled: boolean; activeRiders: number;
  scopesMissing: string[];
  protectedData: "working" | "failed" | "unknown";
};

export type GuideItem = {
  id: GuideItemId; status: GuideStatus; required: boolean; to: string;
  detail: { key: string; values: Record<string, string | number> } | null;
};

const requiredIds: readonly GuideItemId[] = [
  "codPayment", "gatewayAliases", "courierAccount", "shipperProfile", "originCity", "labels", "trackingBrand", "protectedData",
];

export function computeGuide(f: SetupFacts): GuideItem[] {
  const item = (id: GuideItemId, status: GuideStatus, to: string, key: string | null, values: Record<string, string | number> = {}): GuideItem =>
    ({ id, status, required: requiredIds.includes(id), to, detail: key ? { key, values } : null });
  const gateways = f.unmappedGateways.slice(0, 10).join(", ");
  return [
    f.codOrders > 0 || f.codAliases > 0
      ? item("codPayment", "done", "/app/orders", f.codOrders > 0 ? "codOrders" : "aliasesSet", { n: f.codOrders > 0 ? f.codOrders : f.codAliases })
      : item("codPayment", "todo", "/app/orders", "noCodOrders"),
    f.unmappedGateways.length
      ? item("gatewayAliases", "attention", "/app/orders", "gatewaysSeen", { names: gateways })
      : item("gatewayAliases", "done", "/app/orders", "noUnmapped"),
    f.accounts.verified > 0 ? item("courierAccount", "done", "/app/couriers", "accountVerified", { n: f.accounts.verified })
      : f.accounts.total > 0 ? item("courierAccount", "attention", "/app/couriers", "accountNotVerified")
      : item("courierAccount", "todo", "/app/couriers", "noAccount"),
    item("shipperProfile", f.shipperProfiles > 0 ? "done" : "todo", "/app/couriers", null),
    f.accounts.withOriginCity > 0 ? item("originCity", "done", "/app/couriers", null)
      : item("originCity", "todo", "/app/couriers", f.accounts.total > 0 ? "originMissing" : "noAccount"),
    item("labels", f.labelSettingsSaved ? "done" : "todo", "/app/labels", null),
    item("trackingBrand", f.trackingBrandSaved ? "done" : "todo", "/app/tracking-brand", null),
    item("orderLookup", "optional", "/app/tracking-brand", f.lookupEnabled ? "lookupOn" : "lookupOff"),
    item("riders", f.activeRiders > 0 ? "done" : "optional", "/app/riders", f.activeRiders > 0 ? "ridersCount" : null, { n: f.activeRiders }),
    f.scopesMissing.length ? item("scopes", "optional", "/app/couriers", "scopesMissing", { names: f.scopesMissing.join(", ") })
      : item("scopes", "done", "/app/couriers", "scopesGranted"),
    f.protectedData === "working" ? item("protectedData", "done", "/app/shipments", "protectedWorking")
      : f.protectedData === "failed" ? item("protectedData", "attention", "/app/shipments", "protectedFailed")
      : item("protectedData", "unknown", "/app/shipments", "protectedUnknown"),
  ];
}

export function guideProgress(items: readonly GuideItem[]) {
  const required = items.filter((entry) => entry.required);
  return { done: required.filter((entry) => entry.status === "done").length, total: required.length };
}

export function detailText(entry: GuideItem, lang: GuideLang) {
  if (!entry.detail) return "";
  const template = setupGuideText[lang].detail[entry.detail.key];
  return template ? fill(template, entry.detail.values) : "";
}

export const guideOrder = guideItemIds;
