export const orderReadiness = ["PENDING", "REVIEW", "READY", "HOLD"] as const;
type Readiness = (typeof orderReadiness)[number];
const transitions: Record<Readiness, Readiness[]> = {
  PENDING: ["REVIEW", "READY", "HOLD"],
  REVIEW: ["READY", "HOLD"],
  READY: ["REVIEW", "HOLD"],
  HOLD: ["REVIEW", "READY"],
};

export function allowedReadinessChanges(current: string, cancelled: boolean): Readiness[] {
  if (cancelled) return current === "HOLD" ? [] : ["HOLD"];
  return orderReadiness.includes(current as Readiness) ? transitions[current as Readiness] : [];
}

export function canReviewOrder(current: string, next: string, cancelled: boolean) {
  return allowedReadinessChanges(current, cancelled).some((status) => status === next);
}

export const codConfirmationOutcomes = {
  CONFIRMED: "Buyer confirmed",
  UNREACHABLE: "Buyer unreachable",
  DECLINED: "Buyer declined",
} as const;

export const codConfirmationChannels = {
  CALL: "Phone call",
  WHATSAPP: "WhatsApp",
  OTHER: "Other channel",
} as const;

export function needsFreshCodConfirmation(
  confirmation: { revision: number; outcome: string } | null | undefined,
  revision: number,
) {
  return Boolean(confirmation && (confirmation.revision !== revision || confirmation.outcome !== "CONFIRMED"));
}
