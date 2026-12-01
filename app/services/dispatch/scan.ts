export type ScanState =
  | "added" | "already_scanned" | "wrong_account" | "not_found" | "voided"
  | "already_dispatched" | "on_other_loadsheet" | "not_ready" | "ambiguous" | "empty";

export type ScanCandidate = {
  id: string;
  accountId: string;
  trackingNumber: string;
  status: string;
  orderName: string;
  orderReady: boolean;
  orderCancelled: boolean;
};

export type ScanContext = {
  accountId: string;
  /** Shipment ids already on the loadsheet being scanned. */
  onThisSheet: ReadonlySet<string>;
  /** Shipment id to loadsheet number, for parcels on a different loadsheet. */
  onOtherSheet: ReadonlyMap<string, string>;
};

export type ScanResult = { state: ScanState; shipment: ScanCandidate | null; message: string };

/** Barcode scanners send the code and Enter. Drop control characters and surrounding space. */
export function normalizeScan(raw: string) {
  // eslint-disable-next-line no-control-regex
  return raw.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 64);
}

/** Tracking numbers are stored upper case. */
export function trackingForScan(code: string) {
  return code.toUpperCase();
}

/** Order names are matched with and without the leading hash, ignoring case. */
export function orderNamesForScan(code: string) {
  const bare = code.startsWith("#") ? code.slice(1) : code;
  return bare ? [bare, `#${bare}`] : [];
}

const priority: ScanState[] = [
  "added", "already_scanned", "on_other_loadsheet", "not_ready", "already_dispatched", "voided",
];

function classifyOne(candidate: ScanCandidate, context: ScanContext): ScanState {
  if (context.onThisSheet.has(candidate.id)) return "already_scanned";
  if (candidate.status === "VOIDED" || candidate.orderCancelled) return "voided";
  if (candidate.status !== "BOOKED") return "already_dispatched";
  if (context.onOtherSheet.has(candidate.id)) return "on_other_loadsheet";
  if (!candidate.orderReady) return "not_ready";
  return "added";
}

export function scanMessage(state: ScanState, shipment: ScanCandidate | null, otherSheet?: string) {
  const ref = shipment ? `${shipment.trackingNumber} (${shipment.orderName})` : "";
  switch (state) {
    case "added": return `Added ${ref}.`;
    case "already_scanned": return `${ref} is already on this loadsheet.`;
    case "wrong_account": return shipment ? `${ref} belongs to a different courier account.` : "This parcel belongs to a different courier account.";
    case "not_found": return "No shipment in this store matches this scan.";
    case "voided": return `${ref} is cancelled or voided. Do not hand it over.`;
    case "already_dispatched": return `${ref} was already handed over or is past the booked stage.`;
    case "on_other_loadsheet": return `${ref} is already on loadsheet ${otherSheet ?? "another loadsheet"}.`;
    case "not_ready": return `${ref} belongs to an order that is not ready for handoff.`;
    case "ambiguous": return "More than one shipment matches this order. Scan the tracking number instead.";
    case "empty": return "Scan or type a tracking number.";
  }
}

/**
 * Candidates are shipments matched by tracking number (matchedBy "tracking") or order name
 * ("order"). A tracking match wins over order-name matches.
 */
export function classifyScan(
  code: string,
  candidates: readonly (ScanCandidate & { matchedBy: "tracking" | "order" })[],
  context: ScanContext,
): ScanResult {
  if (!code) return { state: "empty", shipment: null, message: scanMessage("empty", null) };
  const tracking = candidates.filter((candidate) => candidate.matchedBy === "tracking");
  const pool = tracking.length ? tracking : candidates;
  if (!pool.length) return { state: "not_found", shipment: null, message: scanMessage("not_found", null) };
  const inAccount = pool.filter((candidate) => candidate.accountId === context.accountId);
  if (!inAccount.length) {
    const sample = pool.length === 1 ? pool[0] : null;
    return { state: "wrong_account", shipment: sample, message: scanMessage("wrong_account", sample) };
  }
  const states = inAccount.map((candidate) => ({ candidate, state: classifyOne(candidate, context) }));
  const addable = states.filter((entry) => entry.state === "added");
  if (addable.length > 1) return { state: "ambiguous", shipment: null, message: scanMessage("ambiguous", null) };
  const best = [...states].sort((a, b) => priority.indexOf(a.state) - priority.indexOf(b.state))[0];
  return {
    state: best.state, shipment: best.candidate,
    message: scanMessage(best.state, best.candidate, context.onOtherSheet.get(best.candidate.id)),
  };
}

export const scanTone: Record<ScanState, "success" | "warning" | "critical"> = {
  added: "success", already_scanned: "warning", wrong_account: "critical", not_found: "critical",
  voided: "critical", already_dispatched: "warning", on_other_loadsheet: "warning", not_ready: "critical",
  ambiguous: "warning", empty: "warning",
};

export function formatLoadsheetNumber(sequence: number) {
  if (!Number.isInteger(sequence) || sequence < 1) throw new Error("Loadsheet sequence must be a positive integer.");
  return `LS-${String(sequence).padStart(6, "0")}`;
}

export function loadsheetTotals(items: readonly { codMinor: bigint; pieces: number }[]) {
  return {
    count: items.length,
    pieces: items.reduce((sum, item) => sum + item.pieces, 0),
    codMinor: items.reduce((sum, item) => sum + item.codMinor, 0n),
  };
}
