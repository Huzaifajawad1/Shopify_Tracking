import type { ActionFunctionArgs } from "react-router";
import { exportOrdersCsv } from "../services/dispatch/csv-export.server";
import { LogisticsInputError, textField } from "../services/logistics/inputs";
import { requireStore } from "../services/store-access.server";

/** Courier bulk-upload CSV. Contains customer names, phones and addresses read from Shopify at this moment. */
export async function action({ request }: ActionFunctionArgs) {
  const { session, admin } = await requireStore(request, "operations");
  const form = await request.formData();
  const orderIds = form.getAll("orderIds").filter((id): id is string => typeof id === "string");
  try {
    const { csv, count, personal } = await exportOrdersCsv(session.shop, admin, orderIds, textField(form, "templateId"), form.get("includePos") === "1");
    const stamp = new Date().toISOString().slice(0, 10);
    return new Response(csv, {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="courier-upload-${stamp}-${count}.csv"`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
        "X-Contains-Personal-Data": personal ? "true" : "false",
      },
    });
  } catch (error) {
    if (error instanceof LogisticsInputError) return Response.json({ error: error.message }, { status: 400 });
    throw error;
  }
}
