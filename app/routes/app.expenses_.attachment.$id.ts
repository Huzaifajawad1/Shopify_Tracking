import type { LoaderFunctionArgs } from "react-router";
import { readExpenseAttachment } from "../services/expenses.server";
import { requireStore } from "../services/store-access.server";

const extensions: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "application/pdf": "pdf" };

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { session: { shop } } = await requireStore(request, "finance");
  const id = params.id ?? "";
  if (!/^[A-Za-z0-9]{1,40}$/.test(id)) throw new Response("Receipt not found.", { status: 404 });
  const attachment = await readExpenseAttachment(shop, id);
  if (!attachment) throw new Response("Receipt not found.", { status: 404 });
  return new Response(new Uint8Array(attachment.data), {
    headers: {
      "Content-Type": attachment.contentType,
      "Content-Disposition": `attachment; filename="receipt-${id}.${extensions[attachment.contentType] ?? "bin"}"`,
      "Content-Length": String(attachment.byteSize),
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
    },
  });
}
