import { formatPkr } from "../../i18n/locale";
import { formatMinorUnits } from "../channel-money";
import { code128Bars } from "./code128";
import { formatWeightKg, type LabelSettingsValues } from "./label-settings";
import type { LabelData } from "./label-types";

export function Barcode({ value, height = 48 }: { value: string; height?: number }) {
  let encoded: ReturnType<typeof code128Bars>;
  try {
    encoded = code128Bars(value);
  } catch {
    return <span className="label-barcode-text">{value}</span>;
  }
  const { bars, modules } = encoded;
  return (
    <svg
      className="label-barcode" viewBox={`0 0 ${modules} ${height}`} preserveAspectRatio="none"
      shapeRendering="crispEdges" role="img" aria-label={`Barcode ${value}`}
    >
      {bars.map(([x, width]) => <rect key={x} x={x} y={0} width={width} height={height} fill="#000" />)}
    </svg>
  );
}

export function LabelView({
  label, settings, consigneeError,
}: { label: LabelData; settings: LabelSettingsValues; consigneeError?: string | null }) {
  const cod = BigInt(label.codMinor);
  const weight = formatWeightKg(label.weightGrams);
  return (
    <article className={`label label-${settings.format.toLowerCase()}`}>
      <header className="label-head">
        {settings.showLogo && (settings.logoDataUri || settings.logoUrl) ? (
          // eslint-disable-next-line jsx-a11y/alt-text
          <img className="label-logo" src={settings.logoDataUri || settings.logoUrl} alt="" referrerPolicy="no-referrer" />
        ) : <span />}
        <strong className="label-courier">{label.courierName}</strong>
      </header>
      <section className="label-tracking">
        <Barcode value={label.trackingNumber} />
        <div className="label-cn">CN {label.trackingNumber}</div>
      </section>
      <section className="label-cod">
        {cod > 0n ? (
          <div className={settings.showCodBig ? "label-cod-big" : ""}>COLLECT {label.currency === "PKR" ? `Rs ${formatPkr(cod, { symbol: false })}` : formatMinorUnits(label.codMinor, label.currency)}</div>
        ) : label.paid ? <div className={settings.showCodBig ? "label-cod-big" : ""}>PREPAID</div>
          : <div className="label-cod-big label-unconfirmed"><strong>PAYMENT NOT CONFIRMED — DO NOT HAND OVER</strong></div>}
      </section>
      <section className="label-party">
        <h4>Deliver to</h4>
        {label.consignee ? (
          <>
            <div><strong>{label.consignee.name || "No name on order"}</strong> {label.consignee.phone}</div>
            <div>{label.consignee.address}</div>
            <div className="label-city">{label.consignee.city}</div>
          </>
        ) : (
          <div className="label-missing">
            {consigneeError ? "Consignee details unavailable. See the message above." : "This order was not found in Shopify."}
          </div>
        )}
      </section>
      <section className="label-party">
        <h4>From</h4>
        {label.shipper ? (
          <div>
            {label.shipper.name}{settings.showShipperPhone ? `, ${label.shipper.phone}` : ""}
            <br />{label.shipper.address}, {label.shipper.city}
          </div>
        ) : <div className="label-missing">No shipper profile set up.</div>}
      </section>
      <section className="label-meta">
        <span>Order {label.orderName}</span>
        <span>Pieces {label.pieces}</span>
        {weight ? <span>Weight {weight}</span> : null}
      </section>
      <div className="label-order-barcode"><Barcode value={label.orderName} height={28} /></div>
      {settings.showProductList && label.lines.length > 0 ? (
        <ul className="label-lines">
          {label.lines.map((line, index) => <li key={`${line.title}-${index}`}>{line.quantity} x {line.title}</li>)}
        </ul>
      ) : null}
      {settings.showOrderNote && label.note ? <p className="label-note">Note: {label.note}</p> : null}
      {settings.footerText ? <footer className="label-footer">{settings.footerText}</footer> : null}
    </article>
  );
}

export const syntheticLabel: LabelData = {
  shipmentId: "preview",
  courierName: "Sample Courier",
  trackingNumber: "SAMPLE1234567",
  orderName: "#1001",
  codMinor: "125099",
  currency: "PKR",
  paid: false,
  pieces: 2,
  weightGrams: 1500,
  shipper: { name: "Sample Store", contactName: "Sample Owner", phone: "0300-0000000", address: "1 Example Road", city: "Lahore" },
  consignee: { name: "Sample Customer", phone: "0311-0000000", address: "12 Example Street, Block A", city: "Karachi" },
  consigneeMissing: false,
  lines: [{ title: "Sample product", quantity: 2 }, { title: "Another sample", quantity: 1 }],
  note: "Sample note: call before delivery.",
};
