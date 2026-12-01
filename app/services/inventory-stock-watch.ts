export function stockWatchStatus(available: number | null, threshold: number | null) {
  if (available === null) return { label: "Count unavailable", tone: "warning" } as const;
  if (available <= 0) return { label: "Out of stock", tone: "critical" } as const;
  if (threshold !== null && available <= threshold) return { label: "Low stock", tone: "attention" } as const;
  return { label: "In stock", tone: "success" } as const;
}

export const reorderWindowDays = 30;
export const defaultLeadTimeDays = 7;

/** Units to order so stock covers the supplier lead time at the recent sales rate: average daily sales × lead days − on hand. */
export function suggestReorder(input: { unitsSoldInWindow: number; leadTimeDays: number; onHand: number; windowDays?: number }) {
  const window = input.windowDays ?? reorderWindowDays;
  const need = Math.ceil((Math.max(0, input.unitsSoldInWindow) * Math.max(0, input.leadTimeDays)) / window);
  return {
    averageDailySales: Math.max(0, input.unitsSoldInWindow) / window,
    quantity: Math.max(0, need - Math.max(0, input.onHand)),
  };
}

/** Same inclusive rule as the watchlist badges: at or below the threshold is low. */
export const isLowStock = (available: number | null, threshold: number) => available !== null && available <= threshold;
