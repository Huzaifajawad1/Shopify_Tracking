export const statusOptions = {
  BOOKED: "Booked",
  DISPATCHED: "Handed to courier",
  IN_TRANSIT: "In transit",
  OUT_FOR_DELIVERY: "Out for delivery",
  DELIVERY_FAILED: "Delivery failed",
  REATTEMPT_REQUESTED: "Reattempt requested",
  RETURN_IN_TRANSIT: "Returning to sender",
  RETURNED: "Courier reported returned",
  DELIVERED: "Delivered",
  VOIDED: "Voided",
} as const;

export type ShipmentStatus = keyof typeof statusOptions;

const outcomes = ["DELIVERED", "RETURNED", "RETURN_IN_TRANSIT"] as const;

const transitions: Record<ShipmentStatus, readonly ShipmentStatus[]> = {
  BOOKED: ["DISPATCHED", "IN_TRANSIT", "OUT_FOR_DELIVERY", "DELIVERY_FAILED", ...outcomes, "VOIDED"],
  DISPATCHED: ["IN_TRANSIT", "OUT_FOR_DELIVERY", "DELIVERY_FAILED", ...outcomes],
  IN_TRANSIT: ["OUT_FOR_DELIVERY", "DELIVERY_FAILED", ...outcomes],
  OUT_FOR_DELIVERY: ["DELIVERY_FAILED", ...outcomes],
  DELIVERY_FAILED: ["REATTEMPT_REQUESTED", "OUT_FOR_DELIVERY", ...outcomes],
  REATTEMPT_REQUESTED: ["IN_TRANSIT", "OUT_FOR_DELIVERY", "DELIVERY_FAILED", ...outcomes],
  RETURN_IN_TRANSIT: ["RETURNED", "DELIVERED"],
  RETURNED: [],
  DELIVERED: [],
  VOIDED: [],
};

export const exceptionStatuses = ["DELIVERY_FAILED", "REATTEMPT_REQUESTED", "RETURN_IN_TRANSIT"] as const;

export function isShipmentStatus(value: string): value is ShipmentStatus {
  return Object.hasOwn(statusOptions, value);
}

export function nextShipmentStatuses(value: string): readonly ShipmentStatus[] {
  return isShipmentStatus(value) ? transitions[value] : [];
}

export function shipmentEventCanApply(
  current: string,
  statusAt: Date,
  incoming: ShipmentStatus,
  occurredAt: Date,
) {
  return occurredAt >= statusAt && nextShipmentStatuses(current).includes(incoming);
}
