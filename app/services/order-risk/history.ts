export interface HistoryOrder {
  cancelled: boolean;
  shipmentStatuses: string[];
}

export interface BuyerHistory {
  orders: number;
  delivered: number;
  returned: number;
  cancelled: number;
}

const returnedStatuses = new Set(["RETURNED", "RETURN_IN_TRANSIT"]);

/** Derive buyer outcomes from existing shipment statuses. A returned shipment beats a delivered one. */
export function summarizeHistory(orders: HistoryOrder[]): BuyerHistory {
  const history: BuyerHistory = { orders: orders.length, delivered: 0, returned: 0, cancelled: 0 };
  for (const order of orders) {
    const statuses = order.shipmentStatuses.filter((status) => status !== "VOIDED");
    if (order.cancelled) history.cancelled += 1;
    else if (statuses.some((status) => returnedStatuses.has(status))) history.returned += 1;
    else if (statuses.includes("DELIVERED")) history.delivered += 1;
  }
  return history;
}
