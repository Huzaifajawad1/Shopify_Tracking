import db from "../db.server";
import { parseBankCreditCsv, suggestExactMatches } from "./finance";
import type { GatewayPayout } from "./prepaid-settlements";
import { parsePrepaidGatewayCsv } from "./prepaid-settlements";

const previewLimit = 30;

type BankCredit = ReturnType<typeof parseBankCreditCsv>[number];
type BankReviewReason =
  | "nonPositiveNet" | "missingReference" | "currencyMismatch"
  | "ambiguousReference" | "amountMismatch" | "bookedTooEarly";

function bankReviewReason(payout: GatewayPayout, referencedCredits: BankCredit[] = []): BankReviewReason | null {
  if (payout.net <= 0n) return "nonPositiveNet";
  if (referencedCredits.length === 0) return "missingReference";
  const sameCurrency = referencedCredits.filter(({ currency }) => currency === payout.currency);
  if (sameCurrency.length === 0) return "currencyMismatch";
  if (sameCurrency.length > 1) return "ambiguousReference";
  const [credit] = sameCurrency;
  if (credit.amountMinor !== payout.net) return "amountMismatch";
  if (credit.bookedDate < payout.date) return "bookedTooEarly";
  return null;
}

export async function previewPrepaidSettlements(shop: string, gatewayCsv: string, bankCsv?: string) {
  const payouts = parsePrepaidGatewayCsv(gatewayCsv);
  const bankRows = bankCsv === undefined ? [] : parseBankCreditCsv(bankCsv);
  const creditsByPayout = new Map<string, BankCredit[]>();
  for (const credit of bankRows) {
    if (!credit.payoutReference) continue;
    const group = creditsByPayout.get(credit.payoutReference) ?? [];
    group.push(credit);
    creditsByPayout.set(credit.payoutReference, group);
  }
  const orderIds = [...new Set(payouts.flatMap(({ entries }) =>
    entries.flatMap(({ orderId }) => orderId ? [orderId] : []),
  ))];
  const orders = orderIds.length ? await db.merchantOrder.findMany({
    where: { shop, paymentMethod: "PREPAID", externalId: { in: orderIds } },
    select: { externalId: true, currency: true },
  }) : [];
  const currenciesByOrder = new Map(orders.map(({ externalId, currency }) => [externalId, currency]));

  const candidatePairs = suggestExactMatches(
    payouts.map(({ reference, currency, net, date }) => ({
      id: reference, payoutReference: reference, currency, totalMinor: net, allocatedMinor: 0n, date,
    })),
    bankRows.map((credit) => ({
      id: credit.creditReference, payoutReference: credit.payoutReference, currency: credit.currency,
      totalMinor: credit.amountMinor, allocatedMinor: 0n, date: credit.bookedDate,
    })),
  );
  const candidates = new Map(candidatePairs.map(({ remittanceId, bankCreditId }) => [remittanceId, bankCreditId]));
  return {
    payoutCount: payouts.length,
    entryCount: payouts.reduce((count, payout) => count + payout.entries.length, 0),
    candidateCount: candidatePairs.length,
    bankFileIncluded: bankCsv !== undefined,
    payouts: payouts.slice(0, previewLimit).map((payout) => {
      let matchedEntries = 0;
      let missingOrderId = 0;
      let unavailableOrders = 0;
      let orderCurrencyMismatches = 0;
      for (const { orderId } of payout.entries) {
        const orderCurrency = orderId ? currenciesByOrder.get(orderId) : undefined;
        if (!orderId) missingOrderId++;
        else if (orderCurrency === undefined) unavailableOrders++;
        else if (orderCurrency !== payout.currency) orderCurrencyMismatches++;
        else matchedEntries++;
      }
      const bankCandidate = candidates.get(payout.reference) ?? null;
      return {
        reference: payout.reference,
        date: payout.date.toISOString().slice(0, 10),
        currency: payout.currency,
        gross: payout.captured.toString(),
        refunds: payout.refunded.toString(),
        fees: (payout.fees + payout.tax).toString(),
        adjustment: payout.adjustment.toString(),
        net: payout.net.toString(),
        entries: payout.entries.length,
        matchedEntries,
        missingOrderId,
        unavailableOrders,
        orderCurrencyMismatches,
        bankCandidate,
        bankReviewReason: bankCsv !== undefined && !bankCandidate
          ? bankReviewReason(payout, creditsByPayout.get(payout.reference))
          : null,
      };
    }),
  };
}
