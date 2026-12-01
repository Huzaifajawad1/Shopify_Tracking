import { createHmac, timingSafeEqual } from "node:crypto";
import db from "../db.server";
import { openSecret, protectedReference, sealSecret } from "./secrets.server";
import { whatsappRecipientKey } from "./support.server";
import { whatsappRecipient } from "./whatsapp";
import { applyReminderDelivery, applyReminderOptOut } from "./ledger/reminders.server";
import { isOptOutText } from "./whatsapp-reminders";

const statuses = ["sent", "failed", "delivered", "read"] as const;
const maxBodyBytes = 1_048_576;
type DeliveryStatus = (typeof statuses)[number];
type MessageEvent = { phoneId: string; outboundId: string; sender: string; timestamp: Date };
type WhatsAppEvent = (MessageEvent & (
  | { kind: "delivery"; status: DeliveryStatus; errorCode: number | null }
  | { kind: "reply"; incomingId: string; body: string }
)) | { kind: "optout"; phoneId: string; sender: string };

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function messageId(value: unknown): string | null {
  return typeof value === "string" && value.startsWith("wamid.") && /^[!-~]{7,255}$/.test(value) ? value : null;
}

function eventFields(phoneId: string, outbound: unknown, recipient: unknown, seconds: unknown): MessageEvent | null {
  const outboundId = messageId(outbound);
  const sender = typeof recipient === "string" ? whatsappRecipient(recipient) : null;
  if (!outboundId || !sender || typeof seconds !== "string" || !/^\d{9,11}$/.test(seconds)) return null;
  const timestamp = new Date(Number(seconds) * 1_000);
  return { phoneId, outboundId, sender, timestamp };
}

function replyText(message: Record<string, unknown>) {
  if (message.type === "text") return object(message.text).body;
  if (message.type === "button") return object(message.button).text;
  if (message.type === "interactive") {
    const interactive = object(message.interactive);
    if (interactive.type === "button_reply" || interactive.type === "list_reply") {
      return object(interactive[interactive.type]).title;
    }
  }
  return null;
}

export function parseWhatsAppCallbacks(body: unknown): WhatsAppEvent[] {
  const payload = object(body);
  if (payload.object !== "whatsapp_business_account") return [];
  const events: WhatsAppEvent[] = [];
  for (const entry of list(payload.entry)) {
    for (const change of list(object(entry).changes).map(object)) {
      if (change.field !== "messages") continue;
      const value = object(change.value);
      const phoneId = object(value.metadata).phone_number_id;
      if (value.messaging_product !== "whatsapp" || typeof phoneId !== "string" || !/^[1-9]\d{5,24}$/.test(phoneId)) continue;
      for (const status of list(value.statuses).map(object)) {
        const fields = eventFields(phoneId, status.id, status.recipient_id, status.timestamp);
        const knownStatus = statuses.find((candidate) => candidate === status.status);
        const firstError = object(list(status.errors)[0]).code;
        const errorCode = typeof firstError === "number" && Number.isInteger(firstError) ? firstError : null;
        if (fields && knownStatus) events.push({ ...fields, kind: "delivery", status: knownStatus, errorCode });
      }
      for (const message of list(value.messages).map(object)) {
        const fields = eventFields(phoneId, object(message.context).id, message.from, message.timestamp);
        const incomingId = messageId(message.id);
        const text = replyText(message);
        const reply = typeof text === "string" ? text.trim().slice(0, 4096) : "";
        const from = typeof message.from === "string" ? whatsappRecipient(message.from) : null;
        // A STOP-style message opts the sender out whether or not it answers one of our messages.
        if (from && messageId(message.id) && reply && isOptOutText(reply)) events.push({ kind: "optout", phoneId, sender: from });
        if (fields && incomingId && reply) events.push({ ...fields, kind: "reply", incomingId, body: reply });
      }
    }
  }
  return events;
}

function matches(left: string, right: string) {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function verifyWhatsAppChallenge(url: URL, token?: string) {
  const challenge = url.searchParams.get("hub.challenge");
  const supplied = url.searchParams.get("hub.verify_token") ?? "";
  return token && url.searchParams.get("hub.mode") === "subscribe" && challenge && /^\d{1,64}$/.test(challenge)
    && matches(token, supplied) ? challenge : null;
}

async function webhookBody(request: Request) {
  if (Number(request.headers.get("content-length")) > maxBodyBytes || !request.body) return null;
  const reader = request.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return Buffer.concat(parts);
    size += value.length;
    if (size > maxBodyBytes) {
      await reader.cancel();
      return null;
    }
    parts.push(value);
  }
}

export async function receiveWhatsAppCallback(request: Request, secret?: string) {
  if (!secret) return new Response(null, { status: 503 });
  const signature = request.headers.get("x-hub-signature-256");
  if (!signature || !/^sha256=[a-f0-9]{64}$/.test(signature)) return new Response(null, { status: 401 });
  const body = await webhookBody(request);
  if (!body) return new Response(null, { status: 413 });
  const expected = `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
  if (!matches(expected, signature)) return new Response(null, { status: 401 });
  let payload;
  try {
    payload = JSON.parse(body.toString("utf8"));
  } catch {
    return new Response(null, { status: 400 });
  }
  const retry = await storeWhatsAppCallbacks(parseWhatsAppCallbacks(payload));
  return new Response(null, { status: retry ? 503 : 200 });
}

const replyContext = (shop: string, dispatchId: string, messageKey: string) => JSON.stringify(["whatsapp-reply", shop, dispatchId, messageKey]);

export function openWhatsAppReply(reply: { shop: string; dispatchId: string; messageKey: string; bodyCiphertext: string }) {
  try {
    return openSecret(reply.bodyCiphertext, replyContext(reply.shop, reply.dispatchId, reply.messageKey));
  } catch {
    return "Reply text unavailable.";
  }
}

async function storeWhatsAppCallbacks(events: WhatsAppEvent[]) {
  if (!events.length) return false;
  const connections = await db.whatsAppConnection.findMany({
    where: { phoneNumberId: { in: [...new Set(events.map(({ phoneId }) => phoneId))] } },
    select: { shop: true, phoneNumberId: true },
  });
  let retry = false;
  for (const { shop, phoneNumberId } of connections) {
    const waiting = await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${shop}, 1))`;
      const active = await tx.storeWorkspace.findUnique({ where: { shop, uninstalledAt: null }, select: { shop: true } });
      if (!active) return false;
      const current = await tx.whatsAppConnection.findUnique({ where: { shop }, select: { phoneNumberId: true } });
      if (current?.phoneNumberId !== phoneNumberId) return false;
      let pending = false;
      for (const event of events.filter(({ phoneId }) => phoneId === phoneNumberId)) {
        if (event.kind === "optout") {
          await applyReminderOptOut(tx, shop, event.sender);
          continue;
        }
        const recipientKey = whatsappRecipientKey(shop, event.sender);
        const filter = { shop, senderPhoneId: phoneNumberId, recipientKey };
        if (event.kind === "delivery") {
          const handled = await applyReminderDelivery(tx, {
            shop, phoneId: phoneNumberId, recipientKey, outboundId: event.outboundId, status: event.status, at: event.timestamp, errorCode: event.errorCode,
          });
          if (handled === "handled") continue;
          pending ||= handled === "pending";
        }
        const dispatch = await tx.whatsAppDispatch.findFirst({
          where: { ...filter, providerMessageId: event.outboundId, status: "SUBMITTED" },
          select: { id: true },
        });
        if (!dispatch) {
          // Meta can call back before the outbound API response finishes committing its message ID.
          const sending = await tx.whatsAppDispatch.findFirst({ where: { ...filter, status: "SENDING" }, select: { id: true } });
          pending ||= Boolean(sending);
          continue;
        }
        if (event.kind === "delivery") {
          await tx.whatsAppDispatch.updateMany({
            where: {
              ...filter, id: dispatch.id, providerMessageId: event.outboundId,
              OR: [{ deliveryStatus: null }, { deliveryStatus: { in: statuses.slice(0, statuses.indexOf(event.status)) } }],
            },
            data: { deliveryStatus: event.status, deliveryAt: event.timestamp },
          });
        } else {
          const messageKey = protectedReference(event.incomingId, `whatsapp-reply-id:${shop}`);
          const bodyCiphertext = sealSecret(event.body, replyContext(shop, dispatch.id, messageKey));
          await tx.whatsAppReply.createMany({
            data: { shop, dispatchId: dispatch.id, messageKey, bodyCiphertext, sentAt: event.timestamp },
            skipDuplicates: true,
          });
        }
      }
      return pending;
    }, { timeout: 15_000 });
    retry ||= waiting;
  }
  return retry;
}
