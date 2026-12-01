import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { data, Form, useActionData, useLoaderData, useLocation, useNavigation } from "react-router";
import { resolvePublicLocale, storeLocaleFor, withLocaleCookie } from "../i18n/public.server";
import { LanguageSwitch, LocaleProvider, LocaleRoot, Ltr, useI18n } from "../i18n/react";
import type { MessageKey } from "../i18n";
import {
  RiderAccessError, RiderInputError, loadRiderBoard, performRiderAction,
} from "../services/riders/riders.server";
import { failureReasons, mapsLink, telLink } from "../services/riders/rules";
import "../styles/i18n.css";
import "../styles/rider.css";

const privateHeaders = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
  "X-Robots-Tag": "noindex, nofollow",
};

export const headers: HeadersFunction = ({ loaderHeaders }) => ({ ...privateHeaders, ...Object.fromEntries(loaderHeaders.entries()) });

const statusKey: Record<string, MessageKey> = {
  BOOKED: "pub.riderStatusReady", DISPATCHED: "pub.riderStatusReady", IN_TRANSIT: "pub.riderStatusReady", OUT_FOR_DELIVERY: "pub.riderStatusOut",
  DELIVERY_FAILED: "pub.riderStatusFailed", REATTEMPT_REQUESTED: "pub.riderStatusRetry",
};
// Fixed English messages returned by performRiderAction, shown in the rider's language. Other service messages stay English.
const serviceMessageKey: Record<string, MessageKey> = {
  "Already recorded.": "pub.riderAlreadyRecorded", "Delivery recorded.": "pub.riderDeliveryRecorded",
  "Failed attempt recorded.": "pub.riderFailedRecorded", "Marked out for delivery.": "pub.riderMarkedOut",
  "This page expired. Reload it and try again.": "pub.riderPageExpired",
};

export async function loader({ request, params }: LoaderFunctionArgs) {
  try {
    const board = await loadRiderBoard(params.token ?? "");
    const { locale, setCookie } = resolvePublicLocale(request, await storeLocaleFor(board.shop));
    return data({
      ok: true as const, locale, riderName: board.rider.name, expiresAt: board.expiresAt.toISOString(), nonce: crypto.randomUUID(),
      detailsUnavailable: board.detailsUnavailable,
      parcels: board.parcels.map((parcel) => ({ ...parcel, codMinor: parcel.codMinor.toString() })),
    }, { headers: withLocaleCookie(privateHeaders, setCookie) });
  } catch (error) {
    if (error instanceof RiderAccessError) {
      // Invalid links answer in English or the viewer's own choice, never the store default.
      const { locale, setCookie } = resolvePublicLocale(request, "en");
      return data({ ok: false as const, locale }, { status: 404, headers: withLocaleCookie(privateHeaders, setCookie) });
    }
    throw error;
  }
}

export async function action({ request, params }: ActionFunctionArgs) {
  if (request.headers.get("Sec-Fetch-Site") === "cross-site") {
    return data({ error: "This request was blocked.", errorKey: "pub.riderBlocked" as const }, { status: 403, headers: privateHeaders });
  }
  const form = await request.formData();
  const text = (name: string) => {
    const value = form.get(name);
    return typeof value === "string" ? value : "";
  };
  try {
    const result = await performRiderAction(params.token ?? "", {
      shipmentId: text("shipmentId"), action: text("intent"), nonce: text("nonce"), collected: text("collected"),
      reason: text("reason"), failure: text("failure"), note: text("note"),
    });
    return data({ message: result.message }, { headers: privateHeaders });
  } catch (error) {
    if (error instanceof RiderAccessError) return data({ error: "This link has expired. Ask the store for a new one.", errorKey: "pub.riderExpired" as const }, { status: 404, headers: privateHeaders });
    if (error instanceof RiderInputError) return data({ error: error.message }, { status: 400, headers: privateHeaders });
    throw error;
  }
}

export default function RiderPage() {
  const board = useLoaderData<typeof loader>();
  return <LocaleProvider locale={board.locale}><LocaleRoot locale={board.locale}><RiderBody /></LocaleRoot></LocaleProvider>;
}

function RiderBody() {
  const board = useLoaderData<typeof loader>();
  const result = useActionData<typeof action>();
  const busy = useNavigation().state !== "idle";
  const { t, money, dateTime, locale } = useI18n();
  const { search } = useLocation();
  const switcher = <LanguageSwitch locale={locale} search={search} />;
  if (!board.ok) {
    return <main className="rider-page">{switcher}<section className="rider-card"><h1>{t("pub.riderLinkUnavailable")}</h1><p>{t("pub.riderLinkUnavailableHelp")}</p></section></main>;
  }
  const errorText = result && "error" in result ? (("errorKey" in result && result.errorKey) ? t(result.errorKey as MessageKey) : result.error) : null;
  const messageText = result && "message" in result ? (serviceMessageKey[result.message] ? t(serviceMessageKey[result.message]) : result.message) : null;
  const feedback = errorText ? <p className="rider-banner rider-error" role="alert">{errorText}</p>
    : messageText ? <p className="rider-banner rider-ok" role="status">{messageText}</p> : null;
  return <main className="rider-page">
    {switcher}
    <header className="rider-head">
      <h1>{board.riderName}</h1>
      <p>{t("pub.riderParcelsCount", { n: board.parcels.length })}</p>
    </header>
    {feedback}
    {board.detailsUnavailable ? <p className="rider-banner rider-error">{t("pub.riderDetailsUnavailable")}</p> : null}
    {board.parcels.length === 0 ? <section className="rider-card"><p>{t("pub.riderNoParcels")}</p></section> : null}
    {board.parcels.map((parcel) => {
      const tel = telLink(parcel.phone);
      const map = mapsLink([parcel.address || null, parcel.address ? null : parcel.city]);
      const cod = BigInt(parcel.codMinor);
      return <section className="rider-card" key={parcel.shipmentId}>
        <div className="rider-row">
          <strong><Ltr>{parcel.orderName}</Ltr></strong>
          <span className="rider-pill">{statusKey[parcel.status] ? t(statusKey[parcel.status]) : parcel.status}</span>
        </div>
        <p className="rider-cod">{cod > 0n ? <>{t("pub.riderCollect")} <Ltr>{money(cod)}</Ltr></>
          : parcel.paymentConfirmed ? t("pub.riderPrepaid") : t("pub.riderPaymentUnconfirmed")}</p>
        <p className="rider-meta">{t("pub.riderPieces", { n: parcel.pieces })}{parcel.city ? ` · ${parcel.city}` : ""}</p>
        {parcel.customerName ? <p>{parcel.customerName}</p> : null}
        {parcel.address ? <p>{parcel.address}</p> : null}
        {tel ? <details className="rider-phone">
          <summary className="rider-button">{t("pub.riderShowPhone")}</summary>
          <a className="rider-button" href={tel}>{t("pub.riderCall")} <Ltr>{parcel.phone}</Ltr></a>
        </details> : null}
        <div className="rider-links">
          {map ? <a className="rider-button" href={map} target="_blank" rel="noreferrer noopener">{t("pub.riderOpenMap")}</a> : null}
        </div>
        {parcel.actions.includes("OUT_FOR_DELIVERY") ? <Form method="post" className="rider-form">
          <input type="hidden" name="shipmentId" value={parcel.shipmentId} />
          <input type="hidden" name="nonce" value={board.nonce} />
          <button className="rider-button rider-primary" name="intent" value="OUT_FOR_DELIVERY" disabled={busy}>{t("pub.riderOutForDelivery")}</button>
        </Form> : null}
        {parcel.actions.includes("DELIVERED") ? <details className="rider-form">
          <summary className="rider-button rider-primary">{t("pub.riderDelivered")}</summary>
          <Form method="post">
            <input type="hidden" name="shipmentId" value={parcel.shipmentId} />
            <input type="hidden" name="nonce" value={board.nonce} />
            {cod === 0n && !parcel.paymentConfirmed ? <p className="rider-meta">{t("pub.riderHandoverBlocked")}</p> : cod === 0n ? <p className="rider-meta">{t("pub.riderNothingToCollect")}</p> : <label>{t("pub.riderCashCollected")}
              <input name="collected" dir="ltr" inputMode="decimal" autoComplete="off" required placeholder={money(cod).replace("PKR ", "")} />
            </label>}
            {cod === 0n ? null : <label>{t("pub.riderReasonDifferent")} <Ltr>{money(cod)}</Ltr>
              <input name="reason" maxLength={200} autoComplete="off" />
            </label>}
            <button className="rider-button rider-primary" name="intent" value="DELIVERED" disabled={busy}>{t("pub.riderConfirmDelivered")}</button>
          </Form>
        </details> : null}
        {parcel.actions.includes("FAILED") ? <details className="rider-form">
          <summary className="rider-button">{t("pub.riderFailedAttempt")}</summary>
          <Form method="post">
            <input type="hidden" name="shipmentId" value={parcel.shipmentId} />
            <input type="hidden" name="nonce" value={board.nonce} />
            <label>{t("pub.riderReason")}
              <select name="failure" required defaultValue="">
                <option value="" disabled>{t("pub.riderChooseReason")}</option>
                {Object.keys(failureReasons).map((value) => <option key={value} value={value}>{t(`pub.fail${value as keyof typeof failureReasons}`)}</option>)}
              </select>
            </label>
            <label>{t("pub.riderNoteOptional")}
              <input name="note" maxLength={200} autoComplete="off" />
            </label>
            <button className="rider-button rider-danger" name="intent" value="FAILED" disabled={busy}>{t("pub.riderRecordFailed")}</button>
          </Form>
        </details> : null}
      </section>;
    })}
    <footer className="rider-foot">{t("pub.riderValidUntil")} <Ltr>{dateTime(board.expiresAt)}</Ltr></footer>
  </main>;
}
