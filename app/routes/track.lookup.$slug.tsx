import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import type { CSSProperties } from "react";
import { data, Form, useActionData, useLoaderData, useLocation, useNavigation } from "react-router";
import { resolvePublicLocale, storeLocaleFor, withLocaleCookie } from "../i18n/public.server";
import { LanguageSwitch, LocaleProvider, LocaleRoot, useI18n } from "../i18n/react";
import { TrackingBrandCard } from "../components/tracking-brand-card";
import { clientIp } from "../services/tracking-lookup";
import { lookupByOrderNumber, resolveLookupShop } from "../services/tracking-lookup.server";
import { isHexColor, readableTextColor, DEFAULT_PRIMARY_COLOR } from "../services/tracking-brand";
import "../styles/i18n.css";
import "../styles/tracking.css";

const brandColor = (value: string) => (isHexColor(value) ? value : DEFAULT_PRIMARY_COLOR);

const privateHeaders = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
  "X-Robots-Tag": "noindex, nofollow",
};

export const headers: HeadersFunction = ({ loaderHeaders }) => ({ ...privateHeaders, ...Object.fromEntries(loaderHeaders.entries()) });

/** Hops of reverse proxy we run in front of the app. 0 (default) means X-Forwarded-For is not trusted. */
const trustedHops = () => Number.parseInt(process.env.OPERATIONS_TRUSTED_PROXY_HOPS ?? "0", 10) || 0;

export async function loader({ request, params }: LoaderFunctionArgs) {
  const store = await resolveLookupShop(params.slug ?? "");
  // An unknown page falls back to English; the answer never depends on whether the slug exists.
  const { locale, setCookie } = resolvePublicLocale(request, store ? await storeLocaleFor(store.shop) : "en");
  const responseHeaders = withLocaleCookie(privateHeaders, setCookie);
  if (!store) return data({ brand: null, locale }, { status: 404, headers: responseHeaders });
  return data({ brand: store.brand, locale }, { headers: responseHeaders });
}

export async function action({ request, params }: ActionFunctionArgs) {
  const form = await request.formData();
  const field = (name: string) => { const value = form.get(name); return typeof value === "string" ? value : ""; };
  const outcome = await lookupByOrderNumber({
    slug: params.slug ?? "", orderNumber: field("orderNumber"), phone: field("phone"),
    ip: clientIp(request.headers, trustedHops()),
  });
  switch (outcome.kind) {
    case "found":
      return data({
        state: "found" as const,
        shipments: outcome.views.map((shipment) => ({
          ...shipment, statusAt: shipment.statusAt.toISOString(),
          timeline: shipment.timeline.map((event) => ({ status: event.status, occurredAt: event.occurredAt.toISOString() })),
        })),
      }, { headers: privateHeaders });
    case "limited":
      return data({ state: "limited" as const }, { status: 429, headers: { ...privateHeaders, "Retry-After": String(outcome.retryAfterSeconds) } });
    case "unavailable":
      return data({ state: outcome.reason === "permission" ? "unavailable" as const : "temporary" as const }, { status: 503, headers: privateHeaders });
    case "not_shipped":
      return data({ state: "not_shipped" as const }, { headers: privateHeaders });
    default:
      return data({ state: "no_match" as const }, { headers: privateHeaders });
  }
}

const messageKeys = {
  no_match: "pub.lookupNoMatch", limited: "pub.lookupLimited", unavailable: "pub.lookupNotAvailable",
  temporary: "pub.lookupTemporary", not_shipped: "pub.lookupNotShipped",
} as const;

export default function TrackingLookup() {
  const { brand, locale } = useLoaderData<typeof loader>();
  return <LocaleProvider locale={locale}><LocaleRoot locale={locale}><LookupBody brand={brand} /></LocaleRoot></LocaleProvider>;
}

function LookupBody({ brand }: { brand: ReturnType<typeof useLoaderData<typeof loader>>["brand"] }) {
  const { t, locale } = useI18n();
  const { search } = useLocation();
  const result = useActionData<typeof action>();
  const busy = useNavigation().state !== "idle";
  const switcher = <LanguageSwitch locale={locale} search={search} />;
  if (!brand) {
    return <main className="tracking-page" style={{ flexDirection: "column", gap: "1rem" }}>{switcher}<article className="tracking-card">
      <h1>{t("pub.lookupUnavailable")}</h1><p>{t("pub.trackingUnavailableHelp")}</p>
    </article></main>;
  }
  if (result?.state === "found") {
    const { shipments } = result;
    const many = shipments.length > 1;
    return <main className="tracking-page tracking-page-stack">
      {switcher}
      {many ? <p className="tracking-count" role="status">{t("pub.sentInParcels", { n: shipments.length })}</p> : null}
      {shipments.map((shipment) => <TrackingBrandCard key={shipment.trackingNumber} brand={shipment.brand} view={shipment} headingLevel={many ? "h2" : "h1"} locale={locale} />)}
    </main>;
  }
  return <main className="tracking-page" style={{ flexDirection: "column", gap: "1rem" }}>{switcher}<article className="tracking-card tracking-lookup" style={{ "--brand": brandColor(brand.primaryColor), "--brand-text": readableTextColor(brandColor(brand.primaryColor)) } as CSSProperties}>
    <p className="tracking-store">{brand.displayName}</p>
    <h1>{t("pub.trackYourOrder")}</h1>
    <Form method="post" autoComplete="off" className="tracking-form">
      <div className="tracking-field">
        <label htmlFor="lookup-order">{t("pub.orderNumber")}</label>
        <input id="lookup-order" name="orderNumber" dir="ltr" required maxLength={21} placeholder="#1001" inputMode="text" autoComplete="off" autoCapitalize="off" spellCheck={false} />
      </div>
      <div className="tracking-field">
        <label htmlFor="lookup-phone">{t("pub.phoneUsed")}</label>
        <input id="lookup-phone" name="phone" dir="ltr" type="tel" required maxLength={20} placeholder="03XX XXXXXXX" inputMode="numeric" autoComplete="tel" />
      </div>
      <button type="submit" className="tracking-button tracking-submit" disabled={busy}>{busy ? t("pub.lookingUp") : t("pub.trackOrder")}</button>
    </Form>
    {result ? <p role="alert" className="tracking-error">{t(messageKeys[result.state])}</p> : null}
  </article></main>;
}
