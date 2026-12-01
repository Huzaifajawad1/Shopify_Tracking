export function whatsappRecipient(value: string) {
  const compact = value.trim().replace(/[\s().-]/g, "");
  const international = compact.startsWith("00") ? compact.slice(2) : compact.replace(/^\+/, "");
  const normalized = /^03\d{9}$/.test(international) ? `92${international.slice(1)}` : international;
  return /^[1-9]\d{7,14}$/.test(normalized) ? normalized : null;
}

export function validWhatsAppSetup(value: {
  phoneNumberId: string;
  graphVersion: string;
  templateName: string;
  language: string;
}) {
  return /^[1-9]\d{5,24}$/.test(value.phoneNumberId)
    && /^v\d{2}\.\d{1,2}$/.test(value.graphVersion)
    && /^[a-z\d_]{1,100}$/.test(value.templateName)
    && /^[a-z]{2,3}(?:_[A-Z]{2})?$/.test(value.language);
}

type MessageInput = {
  phoneNumberId: string;
  graphVersion: string;
  recipient: string;
  templateName: string;
  language: string;
  orderName?: string;
  accessToken: string;
};

export type WhatsAppOutcome =
  | { status: "SUBMITTED"; providerMessageId: string }
  | { status: "REJECTED" | "UNKNOWN"; providerMessageId: null };

export async function submitWhatsAppTemplate(input: MessageInput, fetcher = fetch): Promise<WhatsAppOutcome> {
  if (!validWhatsAppSetup(input) || whatsappRecipient(input.recipient) !== input.recipient || !input.accessToken) {
    throw new Error("Invalid WhatsApp template request.");
  }

  const template = {
    name: input.templateName,
    language: { code: input.language },
    ...(input.orderName ? {
      components: [{ type: "body", parameters: [{ type: "text", text: input.orderName }] }],
    } : {}),
  };
  try {
    const response = await fetcher(`https://graph.facebook.com/${input.graphVersion}/${input.phoneNumberId}/messages`, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
      headers: { Authorization: `Bearer ${input.accessToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ messaging_product: "whatsapp", type: "template", to: input.recipient, template }),
    });
    if (response.ok) {
      const result = await response.json() as { messages?: { id?: unknown }[] };
      const id = result.messages?.[0]?.id;
      if (typeof id === "string" && id.length <= 255 && id.startsWith("wamid.")) {
        return { status: "SUBMITTED", providerMessageId: id };
      }
    }
    if ([400, 401, 403, 404, 422, 429].includes(response.status)) return { status: "REJECTED", providerMessageId: null };
  } catch {
    // The provider may already have accepted a timed-out request.
  }
  return { status: "UNKNOWN", providerMessageId: null };
}
