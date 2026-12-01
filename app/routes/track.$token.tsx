import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { data, useLoaderData, useLocation } from "react-router";
import { TrackingBrandCard } from "../components/tracking-brand-card";
import { resolvePublicLocale, storeLocaleFor, withLocaleCookie } from "../i18n/public.server";
import { LanguageSwitch, LocaleProvider, LocaleRoot, useI18n } from "../i18n/react";
import { lookupTrackingShare } from "../services/tracking-share.server";
import "../styles/i18n.css";
import "../styles/tracking.css";

const baseHeaders = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
  "X-Robots-Tag": "noindex, nofollow",
};

export const headers: HeadersFunction = ({ loaderHeaders }) => ({ ...baseHeaders, ...Object.fromEntries(loaderHeaders.entries()) });

export async function loader({ request, params }: LoaderFunctionArgs) {
  const result = await lookupTrackingShare(params.token ?? "");
  // An invalid link falls back to English; the answer never depends on whether a token exists.
  const { locale, setCookie } = resolvePublicLocale(request, result ? await storeLocaleFor(result.shop) : "en");
  const responseHeaders = withLocaleCookie(baseHeaders, setCookie);
  if (!result) return data({ shipment: null, locale }, { status: 404, headers: responseHeaders });
  return data({
    locale,
    shipment: {
      status: result.status, trackingNumber: result.trackingNumber, courierName: result.courierName, courierLink: result.courierLink,
      brand: result.brand, statusAt: result.statusAt.toISOString(),
      timeline: result.timeline.map((event) => ({ status: event.status, occurredAt: event.occurredAt.toISOString() })),
    },
  }, { headers: responseHeaders });
}

export default function ShipmentTracking() {
  const { shipment, locale } = useLoaderData<typeof loader>();
  return <LocaleProvider locale={locale}><LocaleRoot locale={locale}><TrackingBody shipment={shipment} /></LocaleRoot></LocaleProvider>;
}

function TrackingBody({ shipment }: { shipment: ReturnType<typeof useLoaderData<typeof loader>>["shipment"] }) {
  const { t, locale } = useI18n();
  const { search } = useLocation();
  return <main className="tracking-page" style={{ flexDirection: "column", gap: "1rem" }}>
    <LanguageSwitch locale={locale} search={search} />
    {shipment ? <TrackingBrandCard brand={shipment.brand} view={shipment} locale={locale} /> : <article className="tracking-card">
      <h1>{t("pub.trackingUnavailable")}</h1>
      <p>{t("pub.trackingUnavailableHelp")}</p>
    </article>}
  </main>;
}
