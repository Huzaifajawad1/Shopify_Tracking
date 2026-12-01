export interface DuplicateCandidate {
  orderId: string;
  phoneRef: string | null;
  addressRef: string | null;
  lineKeys: string[];
  orderDate: Date;
  cancelled: boolean;
}

export interface DuplicateMatch {
  orderId: string;
  matchedOn: "phone" | "address" | "phone+address";
  sharedLines: string[];
}

export const defaultDuplicateWindowHours = 48;

/** Stable key for matching products across orders: variant, else SKU, else lowercase title. */
export function lineKey(line: { variantId?: string | null; sku?: string | null; title: string }): string {
  if (line.variantId) return `v:${line.variantId}`;
  if (line.sku?.trim()) return `s:${line.sku.trim().toLowerCase()}`;
  return `t:${line.title.trim().toLowerCase().replace(/\s+/g, " ")}`;
}

/**
 * Other orders from the same phone or address within the window, with at least one shared line item.
 * Cancelled orders and the order itself are ignored. Orders with no line information never match.
 */
export function findDuplicateOrders(
  current: DuplicateCandidate,
  others: DuplicateCandidate[],
  windowHours = defaultDuplicateWindowHours,
): DuplicateMatch[] {
  const windowMs = Math.max(0, windowHours) * 3_600_000;
  const mine = new Set(current.lineKeys);
  const matches: DuplicateMatch[] = [];
  for (const other of others) {
    if (other.orderId === current.orderId || other.cancelled || current.cancelled) continue;
    if (Math.abs(other.orderDate.getTime() - current.orderDate.getTime()) > windowMs) continue;
    const phone = Boolean(current.phoneRef && other.phoneRef === current.phoneRef);
    const address = Boolean(current.addressRef && other.addressRef === current.addressRef);
    if (!phone && !address) continue;
    const sharedLines = [...new Set(other.lineKeys.filter((key) => mine.has(key)))].sort();
    if (!sharedLines.length) continue;
    matches.push({ orderId: other.orderId, matchedOn: phone && address ? "phone+address" : phone ? "phone" : "address", sharedLines });
  }
  return matches.sort((a, b) => a.orderId.localeCompare(b.orderId));
}
