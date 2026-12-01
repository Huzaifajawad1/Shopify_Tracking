import type { LoaderFunctionArgs } from "react-router";
import { lookupBarcode } from "../services/barcodes.server";
import { ShopifyRequestError } from "../services/shopify-errors";
import { requireStore } from "../services/store-access.server";

/** JSON lookup used by the scan screens: GET /app/barcodes/lookup?code=... */
export async function loader({ request }: LoaderFunctionArgs) {
  const { admin, session } = await requireStore(request, "warehouse");
  const code = new URL(request.url).searchParams.get("code") ?? "";
  try {
    return Response.json(await lookupBarcode(admin, session.shop, code), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof Response) throw error;
    const permission = error instanceof ShopifyRequestError && error.kind === "permission";
    return Response.json({
      status: "error",
      message: permission ? "Shopify did not allow reading products. Reinstall or approve the read_products access." : "Shopify could not look up this code. Try again.",
    }, { status: 502 });
  }
}
