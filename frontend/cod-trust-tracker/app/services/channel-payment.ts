const codGateways = ["cash on delivery", "cash on delivery (cod)", "cash_on_delivery", "cod"];
const prepaidGateways = [
  "paypal",
  "paypal express checkout",
  "paypal_express",
  "shopify payments",
  "shopify_payments",
  "stripe",
];

export interface PaymentAliases {
  codAliases: string[];
  prepaidAliases: string[];
}

export const defaultPaymentAliases: PaymentAliases = { codAliases: [], prepaidAliases: [] };

function normalizeGateway(value: string) {
  return value.trim().replace(/\s+/g, " ").toLowerCase();
}

export function readPaymentAliases(cod: string, prepaid: string): PaymentAliases {
  const parse = (value: string) => [...new Set(value.split(/\r?\n/).map(normalizeGateway).filter(Boolean))];
  const codAliases = parse(cod);
  const prepaidAliases = parse(prepaid);
  if (codAliases.length > 30 || prepaidAliases.length > 30
    || [...codAliases, ...prepaidAliases].some((value) => value.length > 120)) {
    throw new Error("Enter up to 30 gateway names per payment method, with at most 120 characters each.");
  }
  const codNames = [...codGateways, ...codAliases];
  const prepaidNames = [...prepaidGateways, ...prepaidAliases];
  if (codNames.some((name) => prepaidNames.includes(name))) {
    throw new Error("Use each gateway name under one payment method.");
  }
  return { codAliases, prepaidAliases };
}

export function classifyPaymentMethod(gateways: string[], aliases: PaymentAliases): "COD" | "PREPAID" | "UNKNOWN" {
  const names = gateways.map(normalizeGateway).filter(Boolean);
  if (names.length === 0) return "UNKNOWN";
  if (names.every((name) => codGateways.includes(name) || aliases.codAliases.includes(name))) return "COD";
  if (names.every((name) => prepaidGateways.includes(name) || aliases.prepaidAliases.includes(name))) return "PREPAID";
  return "UNKNOWN";
}
