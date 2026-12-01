import { adminGraphql } from "./channel-graphql.server";
import type { ShopifyGraphqlClient } from "./channel-graphql.server";
import { formatMinorUnits, toMinorUnits } from "./channel-money";
import { orderGid } from "./orders-shopify.server";

const paymentQuery = `#graphql
  query CommerceOrderPayments($id: ID!) {
    order(id: $id) {
      id name displayFinancialStatus
      transactionsCount { count }
      transactions(first: 100) {
        id kind status formattedGateway gateway manualPaymentGateway test
        createdAt processedAt parentTransaction { id }
        amountSet { presentmentMoney { amount currencyCode } }
      }
    }
  }
`;

interface OrderTransaction {
  id: string;
  kind: string;
  status: string;
  formattedGateway: string | null;
  gateway: string | null;
  manualPaymentGateway: boolean;
  test: boolean;
  createdAt: string;
  processedAt: string | null;
  parentTransaction: { id: string } | null;
  amountSet: { presentmentMoney: { amount: string; currencyCode: string } };
}

function meaning(kind: string, status: string) {
  if (status === "PENDING" || status === "AWAITING_RESPONSE") return "Pending";
  if (status === "FAILURE" || status === "ERROR") return "Failed";
  if (status !== "SUCCESS") return "Unknown";
  if (kind === "SALE" || kind === "CAPTURE") return "Captured";
  if (kind === "REFUND") return "Refunded";
  if (kind === "AUTHORIZATION" || kind === "EMV_AUTHORIZATION") return "Authorized";
  if (kind === "VOID") return "Voided";
  return "Recorded";
}

export function summarizeTransactions(transactions: OrderTransaction[]) {
  const amounts = new Map<string, { captured: bigint; refunded: bigint }>();
  const records = [];
  const seen = new Set<string>();
  for (const transaction of transactions) {
    if (seen.has(transaction.id)) continue;
    seen.add(transaction.id);
    const { currencyCode: currency, amount } = transaction.amountSet.presentmentMoney;
    const minor = toMinorUnits(amount, currency);
    const state = meaning(transaction.kind, transaction.status);
    const exclusion = transaction.test ? "Test transaction" : transaction.manualPaymentGateway ? "Manual payment" : null;
    if (!exclusion && (state === "Captured" || state === "Refunded")) {
      const total = amounts.get(currency) ?? { captured: 0n, refunded: 0n };
      if (state === "Captured") total.captured += minor;
      else total.refunded += minor < 0n ? -minor : minor;
      amounts.set(currency, total);
    }
    records.push({
      id: transaction.id,
      parentId: transaction.parentTransaction?.id ?? null,
      gateway: transaction.formattedGateway ?? transaction.gateway ?? "Unspecified gateway",
      state,
      kind: transaction.kind,
      status: transaction.status,
      date: transaction.processedAt ?? transaction.createdAt,
      amount: formatMinorUnits(minor.toString(), currency),
      exclusion,
    });
  }
  return {
    transactions: records.sort((left, right) => right.date.localeCompare(left.date)),
    totals: [...amounts.entries()].sort(([left], [right]) => left.localeCompare(right)).map(([currency, total]) => ({
      currency,
      captured: formatMinorUnits(total.captured.toString(), currency),
      refunded: formatMinorUnits(total.refunded.toString(), currency),
      net: formatMinorUnits((total.captured - total.refunded).toString(), currency),
    })),
  };
}

export async function readOrderPayments(admin: ShopifyGraphqlClient, externalId: string) {
  const { order } = await adminGraphql<{
    order: { id: string; name: string; displayFinancialStatus: string | null;
      transactionsCount: { count: number } | null; transactions: OrderTransaction[] } | null;
  }>(admin, paymentQuery, { id: orderGid(externalId) });
  if (!order) return null;
  const truncated = order.transactionsCount
    ? order.transactionsCount.count > order.transactions.length
    : order.transactions.length === 100;
  const { transactions, totals } = summarizeTransactions(order.transactions);
  return { name: order.name, financialStatus: order.displayFinancialStatus, transactions, totals, truncated };
}
