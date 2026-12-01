/** Pure barcode helpers shared by the server lookup and the scanning screens. */

export const barcodeFormats = ["code_128", "ean_13", "ean_8", "upc_a", "upc_e", "qr_code"] as const;
export const cameraFallbackText = "Use a USB/Bluetooth scanner or type the code";

const safeCode = /^[A-Za-z0-9._\-/+]{1,64}$/;

export type NormalizedBarcode = { code: string; error?: undefined } | { code?: undefined; error: string };

/** Strip control characters (scanner suffixes) and surrounding space, then require a safe character set. */
export function normalizeBarcode(raw: string): NormalizedBarcode {
  // eslint-disable-next-line no-control-regex
  const code = raw.replace(/[\u0000-\u001f\u007f]/g, "").trim();
  if (!code) return { error: "Scan or type a code." };
  if (!safeCode.test(code)) return { error: "This code has characters a product barcode or SKU does not use." };
  return { code };
}

/** Shopify search syntax for one safe code. Quoted and escaped even though the safe set has no quotes. */
export function barcodeSearchQuery(code: string) {
  const normalized = normalizeBarcode(code);
  if (normalized.error !== undefined) throw new Error(normalized.error);
  const quoted = normalized.code.replace(/[\\"]/g, "\\$&");
  return `barcode:"${quoted}" OR sku:"${quoted}"`;
}

export type VariantHit = {
  id: string;
  title: string;
  sku: string | null;
  barcode: string | null;
  inventoryItemId: string | null;
  productTitle: string;
};

export type VariantMatch =
  | { status: "found"; variant: VariantHit }
  | { status: "none"; message: string }
  | { status: "ambiguous"; message: string };

export type BarcodeLookup = VariantMatch | { status: "invalid"; message: string };

const same = (a: string | null, b: string) => a !== null && a.toLowerCase() === b.toLowerCase();

/** Exact barcode matches win over SKU matches. More than one variant at the same level is ambiguous. */
export function pickVariantMatch(code: string, nodes: VariantHit[]): VariantMatch {
  const byBarcode = nodes.filter((node) => same(node.barcode, code));
  const bySku = nodes.filter((node) => same(node.sku, code));
  const hits = byBarcode.length ? byBarcode : bySku;
  if (hits.length === 1) return { status: "found", variant: hits[0] };
  if (hits.length > 1) {
    return { status: "ambiguous", message: `${hits.length} products share the code ${code}. Fix the duplicate barcode in Shopify.` };
  }
  return { status: "none", message: `No product with barcode ${code} in this store` };
}

/** Ignore the same code seen again within the window (a camera sees one label on many frames). */
export function acceptScan(last: { code: string; at: number } | null, code: string, now: number, windowMs = 1500) {
  return !(last && last.code === code && now - last.at < windowMs);
}

export function cameraErrorMessage(error: unknown) {
  const name = error instanceof Error || (typeof error === "object" && error && "name" in error)
    ? String((error as { name: unknown }).name) : "";
  if (name === "NotAllowedError" || name === "SecurityError") {
    return `Camera access is blocked here (the Shopify admin frame or your browser did not allow it). ${cameraFallbackText}.`;
  }
  if (name === "NotFoundError" || name === "OverconstrainedError") return `No camera found. ${cameraFallbackText}.`;
  return `The camera could not start. ${cameraFallbackText}.`;
}

/* ---------- Receive by scan ---------- */

export type ReceiveLine = { id: string; itemId: string; sku: string | null; label: string; outstanding: number };
export type ReceiveState = {
  counts: Record<string, number>;
  surplus: Record<string, number>;
  pendingOver: string | null;
  message: { tone: "success" | "warning" | "critical"; text: string } | null;
};
export type ReceiveAction =
  | { type: "scan"; lines: ReceiveLine[]; variant: Pick<VariantHit, "inventoryItemId" | "sku"> }
  | { type: "confirmOver" }
  | { type: "cancelOver" }
  | { type: "set"; lineId: string; value: number }
  | { type: "message"; tone: "warning" | "critical"; text: string };

export const emptyReceive: ReceiveState = { counts: {}, surplus: {}, pendingOver: null, message: null };

function lineForVariant(lines: ReceiveLine[], variant: Pick<VariantHit, "inventoryItemId" | "sku">) {
  return lines.find((line) => (variant.inventoryItemId && line.itemId === variant.inventoryItemId)
    || (variant.sku && line.sku && line.sku.toLowerCase() === variant.sku.toLowerCase()));
}

export function receiveReducer(state: ReceiveState, action: ReceiveAction): ReceiveState {
  switch (action.type) {
    case "scan": {
      const line = lineForVariant(action.lines, action.variant);
      const label = action.variant.sku ?? "this item";
      if (!line) return { ...state, pendingOver: null, message: { tone: "critical", text: `${label} is not on this purchase order. Nothing was added.` } };
      const next = (state.counts[line.id] ?? 0) + 1;
      if (next > line.outstanding) {
        return {
          ...state, pendingOver: line.id,
          message: { tone: "warning", text: `${line.label}: only ${line.outstanding} unit(s) outstanding. Confirm to note this unit as surplus.` },
        };
      }
      return {
        ...state, pendingOver: null, counts: { ...state.counts, [line.id]: next },
        message: { tone: "success", text: `${line.label}: ${next} of ${line.outstanding} outstanding.` },
      };
    }
    case "confirmOver": {
      const id = state.pendingOver;
      if (!id) return state;
      return {
        ...state, pendingOver: null, surplus: { ...state.surplus, [id]: (state.surplus[id] ?? 0) + 1 },
        message: { tone: "warning", text: "Surplus unit noted. It is not recorded on the receipt; the order only accepts outstanding units." },
      };
    }
    case "cancelOver": return { ...state, pendingOver: null, message: null };
    case "set": {
      const counts = { ...state.counts };
      if (!Number.isInteger(action.value) || action.value <= 0) delete counts[action.lineId];
      else counts[action.lineId] = action.value;
      return { ...state, counts };
    }
    case "message": return { ...state, message: { tone: action.tone, text: action.text } };
  }
}

/* ---------- Pack verification ---------- */

export type PackLine = { id: string; sku: string | null; variantId: string | null; required: number; title: string };
export type PackState = { counts: Record<string, number>; unmatched: Record<string, number> };
export type PackAction =
  | { type: "scan"; lines: PackLine[]; variant: Pick<VariantHit, "id" | "sku">; code: string }
  | { type: "undo"; lineId: string }
  | { type: "set"; lineId: string; value: number }
  | { type: "reset" };

export const emptyPack: PackState = { counts: {}, unmatched: {} };
export type PackLineState = "missing" | "short" | "match" | "extra";

export function packReducer(state: PackState, action: PackAction): PackState {
  switch (action.type) {
    case "scan": {
      const { variant } = action;
      const line = action.lines.find((candidate) => (candidate.variantId && candidate.variantId === variant.id)
        || (candidate.sku && variant.sku && candidate.sku.toLowerCase() === variant.sku.toLowerCase()));
      if (!line) {
        const key = variant.sku ?? action.code;
        return { ...state, unmatched: { ...state.unmatched, [key]: (state.unmatched[key] ?? 0) + 1 } };
      }
      return { ...state, counts: { ...state.counts, [line.id]: (state.counts[line.id] ?? 0) + 1 } };
    }
    case "undo": {
      const counts = { ...state.counts };
      if ((counts[action.lineId] ?? 0) > 1) counts[action.lineId] -= 1; else delete counts[action.lineId];
      return { ...state, counts };
    }
    case "set": {
      const counts = { ...state.counts };
      if (!Number.isInteger(action.value) || action.value <= 0) delete counts[action.lineId]; else counts[action.lineId] = action.value;
      return { ...state, counts };
    }
    case "reset": return emptyPack;
  }
}

export function packLineState(line: PackLine, counts: Record<string, number>): PackLineState {
  const scanned = counts[line.id] ?? 0;
  if (scanned === 0) return "missing";
  if (scanned < line.required) return "short";
  return scanned === line.required ? "match" : "extra";
}

export function packSummary(lines: PackLine[], state: PackState) {
  const states = lines.map((line) => ({ line, state: packLineState(line, state.counts) }));
  const unmatched = Object.entries(state.unmatched);
  const verified = states.every((entry) => entry.state === "match") && unmatched.length === 0;
  return {
    states, unmatched, verified,
    missing: states.filter((entry) => entry.state === "missing" || entry.state === "short").length,
    extra: states.filter((entry) => entry.state === "extra").length,
  };
}
