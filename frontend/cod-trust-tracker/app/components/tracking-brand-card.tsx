import type { CSSProperties } from "react";
import { createI18n, Ltr } from "../i18n/react";
import type { Locale } from "../i18n/locale";
import type { MessageKey } from "../i18n";
import {
  isHexColor, readableTextColor, safeHttpsUrl, trackingStepper, DEFAULT_PRIMARY_COLOR, type BrandSettings,
} from "../services/tracking-brand";

const labels: Record<string, string> = {
  BOOKED: "Preparing for dispatch", DISPATCHED: "Handed to the courier", IN_TRANSIT: "In transit",
  OUT_FOR_DELIVERY: "Out for delivery", DELIVERY_FAILED: "Delivery attempt unsuccessful",
  REATTEMPT_REQUESTED: "Another delivery attempt requested", RETURN_IN_TRANSIT: "Returning to the store",
  RETURNED: "Returned to the store", DELIVERED: "Delivered",
};
export const statusLabel = (status: string) => labels[status] ?? "Status pending";

const statusKeys = ["BOOKED", "DISPATCHED", "IN_TRANSIT", "OUT_FOR_DELIVERY", "DELIVERY_FAILED", "REATTEMPT_REQUESTED", "RETURN_IN_TRANSIT", "RETURNED", "DELIVERED"];
// The stepper text comes from the English service; map it to message keys by value.
const stepKeys: Record<string, MessageKey> = {
  "Booked": "pub.stepBooked", "In transit": "pub.stepInTransit", "Out for delivery": "pub.stepOut", "Delivered": "pub.stepDelivered",
  "Returning to store": "pub.stepReturning", "Returned": "pub.stepReturned",
};
const noteKeys: Record<string, MessageKey> = {
  "The delivery attempt was unsuccessful.": "pub.noteFailed", "Another delivery attempt has been requested.": "pub.noteReattempt",
};

export type TrackingView = {
  status: string; statusAt: string; trackingNumber: string;
  courierName: string | null; courierLink: string | null;
  timeline: { status: string; occurredAt: string }[];
};


/** Renders text through React's default escaping. Inline styles use only re-validated colours. */
export function TrackingBrandCard({ brand, view, headingLevel = "h1", locale = "en" }: { brand: BrandSettings; view: TrackingView; headingLevel?: "h1" | "h2"; locale?: Locale }) {
  const { t, dateTime } = createI18n(locale);
  const when = (value: string) => dateTime(value);
  const status = (code: string) => t(statusKeys.includes(code) ? (`pub.status${code}` as MessageKey) : "pub.statusUnknown");
  const Heading = headingLevel;
  const color = isHexColor(brand.primaryColor) ? brand.primaryColor : DEFAULT_PRIMARY_COLOR;
  const style = { "--brand": color, "--brand-text": readableTextColor(color) } as CSSProperties;
  const logo = safeHttpsUrl(brand.logoUrl);
  const upsell = safeHttpsUrl(brand.upsellUrl);
  const stepper = trackingStepper(view.status);
  const whatsapp = brand.supportWhatsapp && /^\d{8,15}$/.test(brand.supportWhatsapp) ? `https://wa.me/${brand.supportWhatsapp}` : null;
  const courierLink = safeHttpsUrl(view.courierLink, 1000);
  return <article className="tracking-card tracking-branded" style={style}>
    <header className="tracking-brand-header">
      {logo ? <img src={logo} alt="" className="tracking-logo" referrerPolicy="no-referrer" loading="lazy" /> : null}
      <p className="tracking-store">{brand.displayName}</p>
    </header>
    <Heading>{status(view.status)}</Heading>
    {brand.message ? <p className="tracking-message">{brand.message}</p> : null}
    <ol className="tracking-stepper" aria-label={t("pub.deliveryProgress")}>
      {stepper.steps.map((step, index) => <li key={step}
        className={index < stepper.current ? "done" : index === stepper.current ? "current" : ""}
        aria-current={index === stepper.current ? "step" : undefined}>
        <span className="dot" aria-hidden="true" />{stepKeys[step] ? t(stepKeys[step]) : step}
      </li>)}
    </ol>
    {stepper.note ? <p className="tracking-note">{noteKeys[stepper.note] ? t(noteKeys[stepper.note]) : stepper.note}</p> : null}
    <dl>
      {brand.showCourierName && view.courierName ? <div><dt>{t("pub.courier")}</dt><dd>{view.courierName}</dd></div> : null}
      <div><dt>{t("pub.trackingNumber")}</dt><dd><Ltr>{view.trackingNumber}</Ltr></dd></div>
      <div><dt>{t("pub.lastUpdate")}</dt><dd><Ltr>{when(view.statusAt)}</Ltr></dd></div>
    </dl>
    {courierLink ? <p><a className="tracking-button" href={courierLink} target="_blank" rel="noopener noreferrer">{t("pub.trackOnCourier")}</a></p> : null}
    {brand.showTimeline && view.timeline.length ? <section aria-label={t("pub.deliveryHistory")}>
      <h2>{t("pub.history")}</h2>
      <ul className="tracking-timeline">
        {view.timeline.map((event, index) => <li key={`${event.status}-${event.occurredAt}-${index}`}>
          <strong>{status(event.status)}</strong> <span><Ltr>{when(event.occurredAt)}</Ltr></span></li>)}
      </ul>
    </section> : null}
    <footer className="tracking-support">
      <p>{t("pub.needHelp", { store: brand.displayName })}</p>
      <p>
        {whatsapp ? <a href={whatsapp} rel="noopener noreferrer">{t("pub.whatsapp")}</a> : null}
        {whatsapp && brand.supportEmail ? " · " : null}
        {brand.supportEmail ? <a href={`mailto:${brand.supportEmail}`}>{brand.supportEmail}</a> : null}
      </p>
      {upsell ? <p><a href={upsell} target="_blank" rel="noopener noreferrer nofollow">{t("pub.continueShopping")}</a></p> : null}
    </footer>
  </article>;
}
