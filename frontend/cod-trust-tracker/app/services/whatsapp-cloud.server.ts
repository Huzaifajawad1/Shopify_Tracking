import { classifyFailure, failureText } from "./whatsapp-reminders";
import type { FailureReason } from "./whatsapp-reminders";
import { validWhatsAppSetup, whatsappRecipient } from "./whatsapp";

const timeoutMs = 10_000;
const responseLimit = 64_000;

export type CloudOutcome =
  | { status: "SUBMITTED"; providerMessageId: string }
  | { status: "REJECTED"; reason: FailureReason; code: string | null; detail: string }
  | { status: "UNKNOWN" };

async function boundedJson(response: Response): Promise<unknown> {
  if (!response.body) return null;
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > responseLimit) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    return null;
  }
}

/**
 * Sends one approved template through POST https://graph.facebook.com/{version}/{phone-number-id}/messages.
 * Redirects are refused, the call times out, the response is size limited, and neither the token nor the
 * provider's error text is ever returned: only a fixed reason, the numeric code and our own fixed sentence.
 */
export async function sendTemplateMessage(input: {
  phoneNumberId: string; graphVersion: string; accessToken: string; recipient: string;
  templateName: string; language: string; components: unknown[];
}, fetcher: typeof fetch = fetch): Promise<CloudOutcome> {
  if (!validWhatsAppSetup(input) || whatsappRecipient(input.recipient) !== input.recipient || !input.accessToken) {
    throw new Error("Invalid WhatsApp template request.");
  }
  let response: Response;
  try {
    response = await fetcher(`https://graph.facebook.com/${input.graphVersion}/${input.phoneNumberId}/messages`, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
      headers: { Authorization: `Bearer ${input.accessToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        messaging_product: "whatsapp", recipient_type: "individual", to: input.recipient, type: "template",
        template: { name: input.templateName, language: { code: input.language }, components: input.components },
      }),
    });
  } catch {
    // The provider may already have accepted a timed-out request, so it is never retried automatically.
    return { status: "UNKNOWN" };
  }
  const body = await boundedJson(response).catch(() => null) as Record<string, unknown> | null;
  if (response.ok) {
    const messages = body && Array.isArray(body.messages) ? body.messages : [];
    const id = (messages[0] as { id?: unknown } | undefined)?.id;
    if (typeof id === "string" && id.length <= 255 && id.startsWith("wamid.")) return { status: "SUBMITTED", providerMessageId: id };
    return { status: "UNKNOWN" };
  }
  if (response.status >= 500) return { status: "UNKNOWN" };
  const error = body && typeof body.error === "object" && body.error ? body.error as Record<string, unknown> : {};
  const numeric = typeof error.code === "number" && Number.isInteger(error.code) ? error.code : null;
  const reason = classifyFailure(numeric, response.status);
  return { status: "REJECTED", reason, code: numeric === null ? `HTTP ${response.status}` : String(numeric), detail: failureText[reason] };
}
