import type { LoaderFunctionArgs } from "react-router";
import { buildShopExportThrottled, ExportRefusedError } from "../services/export-all.server";
import { requireStore } from "../services/store-access.server";

export async function loader({ request }: LoaderFunctionArgs) {
  const { session: { shop } } = await requireStore(request, "owner");
  let zip;
  try {
    ({ zip } = await buildShopExportThrottled(shop));
  } catch (error) {
    // Only the service's own messages are shown; anything else is generic.
    if (error instanceof ExportRefusedError) throw new Response(error.message, { status: error.status });
    throw new Response("The export could not be built. Try again in a few minutes.", { status: 500 });
  }
  const date = new Date().toISOString().slice(0, 10);
  return new Response(new Uint8Array(zip), {
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="shop-export-${date}.zip"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
