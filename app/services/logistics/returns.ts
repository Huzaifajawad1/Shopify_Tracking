export const returnDispositionOptions = {
  RESTOCKED: "Restocked",
  QUARANTINED: "Quarantined",
  DISPOSED: "Disposed",
} as const;

export const itemDispositionLabels = {
  restock: "Restock",
  quarantine: "Quarantine",
  dispose: "Dispose",
} as const;

export type ReturnItemDisposition = keyof typeof itemDispositionLabels;
export type ReturnItemCounts = Record<ReturnItemDisposition, number>;

export const itemDispositions = Object.keys(itemDispositionLabels) as ReturnItemDisposition[];

export function inspectedQuantity({ restock, quarantine, dispose }: ReturnItemCounts) {
  return restock + quarantine + dispose;
}

export function returnItemSummary(items: ReturnItemCounts[]) {
  const used = itemDispositions.filter((disposition) => items.some((item) => item[disposition] > 0));
  if (used.length > 1) return "MIXED";
  switch (used[0]) {
    case "restock": return "RESTOCKED";
    case "quarantine": return "QUARANTINED";
    case "dispose": return "DISPOSED";
    default: return null;
  }
}

export const courierConflictDisposition = "COURIER_CONFLICT";
export const courierConflictPrefix = "Courier conflict resolved: ";
