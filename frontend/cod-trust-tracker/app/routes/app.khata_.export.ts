import type { LoaderFunctionArgs } from "react-router";
import { LedgerInputError, karachiToday } from "../services/ledger/ledger";
import { exportEntries, exportParties } from "../services/ledger/ledger.server";
import { exportCashbook } from "../services/ledger/cashbook.server";
import { csvResponse } from "../services/ledger/forms";
import { requireStore } from "../services/store-access.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await requireStore(request, "finance");
  const params = new URL(request.url).searchParams;
  const type = params.get("type");
  const from = params.get("from") ?? `${karachiToday().slice(0, 4)}-01-01`;
  const to = params.get("to") ?? karachiToday();
  try {
    if (type === "parties") return csvResponse(await exportParties(session.shop), "khata-parties.csv");
    if (type === "entries") {
      const partyId = params.get("partyId");
      return csvResponse(await exportEntries(session.shop, from, to, partyId ? partyId.slice(0, 120) : null), `khata-entries-${from}-${to}.csv`);
    }
    if (type === "cashbook") return csvResponse(await exportCashbook(session.shop, from, to), `cashbook-${from}-${to}.csv`);
    throw new LedgerInputError("Choose an export type: parties, entries or cashbook.");
  } catch (error) {
    if (error instanceof LedgerInputError) {
      return new Response(error.message, { status: 400, headers: { "Cache-Control": "no-store", "Content-Type": "text/plain; charset=utf-8" } });
    }
    throw error;
  }
};
