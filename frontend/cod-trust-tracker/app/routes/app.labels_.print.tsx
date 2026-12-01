import type { LoaderFunctionArgs } from "react-router";
import { Link, useLoaderData } from "react-router";
import { Banner, Button } from "@shopify/polaris";
import "../styles/print-labels.css";
import { LabelView } from "../services/labels/label-view";
import { LabelInputError, labelFormatNames, pageCss, parseLabelIds } from "../services/labels/label-settings";
import { loadLabelData } from "../services/labels/labels.server";
import { requireStore } from "../services/store-access.server";

export async function loader({ request }: LoaderFunctionArgs) {
  const { session, admin } = await requireStore(request, "warehouse");
  try {
    const ids = parseLabelIds(new URL(request.url).searchParams.get("ids"));
    return await loadLabelData(session.shop, admin, ids);
  } catch (error) {
    if (error instanceof LabelInputError) throw new Response(error.message, { status: 400 });
    throw error;
  }
}

export const headers = () => ({ "Cache-Control": "private, no-store" });

export default function PrintLabels() {
  const { labels, settings, consigneeError } = useLoaderData<typeof loader>();
  return (
    <div>
      {/* The @page rule must be global, so it is written inline for the chosen format. */}
      <style>{pageCss(settings.format)}</style>
      <div className="no-print label-toolbar">
        <Button variant="primary" onClick={() => window.print()}>{`Print ${labels.length} label${labels.length === 1 ? "" : "s"}`}</Button>
        <Link to="/app/labels">Back to label settings</Link>
        <span>{labelFormatNames[settings.format]}. Contains customer details from Shopify. Do not share this page.</span>
      </div>
      {consigneeError ? (
        <div className="no-print"><Banner tone="critical" title="Customer details unavailable">{consigneeError}</Banner></div>
      ) : null}
      <div className={`label-sheet label-sheet-${settings.format.toLowerCase()}`}>
        {labels.map((label) => (
          <LabelView key={label.shipmentId} label={label} settings={settings} consigneeError={consigneeError} />
        ))}
      </div>
    </div>
  );
}
