import type { LoaderFunctionArgs } from "react-router";
import { buildAccountantPack } from "../services/accountant-export.server";
import { FinanceInputError } from "../services/finance";
import { requireStore } from "../services/store-access.server";

const noStore = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };

/** ZIP of CSVs for one saved finance close (?close=<id>). Owner and finance roles only. */
export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session, actorId } = await requireStore(request, "finance");
  const close = (new URL(request.url).searchParams.get("close") ?? "").slice(0, 120);
  if (!close) return new Response("Choose a saved finance close.", { status: 400, headers: { ...noStore, "Content-Type": "text/plain; charset=utf-8" } });
  try {
    const pack = await buildAccountantPack(session.shop, close, actorId);
    if (!pack) return new Response("Finance close not found.", { status: 404, headers: noStore });
    return new Response(new Uint8Array(pack.zip), {
      headers: { ...noStore, "Content-Type": "application/zip", "Content-Disposition": `attachment; filename="${pack.filename}"` },
    });
  } catch (error) {
    if (error instanceof FinanceInputError) {
      return new Response(error.message, { status: 400, headers: { ...noStore, "Content-Type": "text/plain; charset=utf-8" } });
    }
    throw error;
  }
};
