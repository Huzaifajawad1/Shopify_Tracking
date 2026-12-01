// Setup guide text. Keep sentences short. `ur` is right-to-left.
import type { Locale } from "./locale";
import { setup } from "./messages/setup";
export type GuideLang = Locale;
export const guideItemIds = [
  "codPayment", "gatewayAliases", "courierAccount", "shipperProfile", "originCity", "labels", "trackingBrand",
  "orderLookup", "riders", "scopes", "protectedData",
] as const;
export type GuideItemId = (typeof guideItemIds)[number];
export type GuideStatus = "done" | "todo" | "attention" | "optional" | "unknown";

type ItemText = { title: string; help: string };
type GuideText = {
  heading: string; intro: string; language: string; open: string; progress: string;
  status: Record<GuideStatus, string>;
  items: Record<GuideItemId, ItemText>;
  detail: Record<string, string>;
};

// The strings live in messages/setup.ts (so the translation review sees them); this rebuilds the nested shape.
function build(lang: Locale): GuideText {
  const m = setup[lang] as Record<string, string>;
  const pick = (prefix: string) => Object.fromEntries(Object.entries(m).filter(([k]) => k.startsWith(prefix)).map(([k, v]) => [k.slice(prefix.length), v]));
  return {
    heading: m.heading, intro: m.intro, language: m.language, open: m.open, progress: m.progress,
    status: pick("status_") as Record<GuideStatus, string>,
    items: Object.fromEntries(guideItemIds.map((id) => [id, { title: m[`item_${id}_title`], help: m[`item_${id}_help`] }])) as Record<GuideItemId, ItemText>,
    detail: pick("detail_"),
  };
}

export const setupGuideText: Record<GuideLang, GuideText> = { en: build("en"), ur: build("ur"), roman: build("roman") };

export const fill = (template: string, values: Record<string, string | number>) =>
  template.replace(/\{(\w+)\}/g, (_, key: string) => String(values[key] ?? ""));
