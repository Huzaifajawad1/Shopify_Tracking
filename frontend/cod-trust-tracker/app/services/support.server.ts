import db from "../db.server";
import { openSecret, protectedReference, sealSecret } from "./secrets.server";
import { submitWhatsAppTemplate, validWhatsAppSetup, whatsappRecipient } from "./whatsapp";

const whatsappContext = (shop: string) => JSON.stringify(["whatsapp-token", shop]);
export const whatsappRecipientKey = (shop: string, number: string) => protectedReference(number, `whatsapp-recipient:${shop}`);

export const whatsappNumberTakenMessage = "This WhatsApp phone number ID is already connected to another store. Use the number registered to this store, or disconnect it there first.";

export async function saveWhatsAppSetup(shop: string, input: {
  phoneNumberId: string;
  graphVersion: string;
  templateName: string;
  language: string;
  usesOrderName: boolean;
  accessToken: string;
}) {
  const { accessToken, ...template } = input;
  if (!validWhatsAppSetup(template) || accessToken.length < 10 || accessToken.length > 2048 || /\s/.test(accessToken)) return false;

  const credentials = { ...template, tokenCiphertext: sealSecret(accessToken, whatsappContext(shop)) };
  try {
    await db.whatsAppConnection.upsert({
      where: { shop }, create: { shop, ...credentials }, update: credentials,
    });
  } catch (error) {
    if ((error as { code?: string } | null)?.code === "P2002") throw new Response(whatsappNumberTakenMessage, { status: 409 });
    throw error;
  }
  return true;
}

type SendResult = { message: string; error?: never } | { error: string; message?: never };

export async function sendOrderConfirmation(shop: string, actorId: string, orderId: string, phone: string): Promise<SendResult> {
  const recipient = whatsappRecipient(phone);
  if (!recipient) return { error: "Enter a valid WhatsApp number." };
  const recipientKey = whatsappRecipientKey(shop, recipient);
  const reservation = await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${JSON.stringify([shop, recipientKey])}, 2))`;
    const [order, connection, suppression] = await Promise.all([
      tx.merchantOrder.findUnique({
        where: { shop_id: { shop, id: orderId } },
        select: { name: true, paymentMethod: true, cancelledAt: true },
      }),
      tx.whatsAppConnection.findUnique({ where: { shop } }),
      tx.whatsAppSuppression.findUnique({ where: { shop_recipientKey: { shop, recipientKey } } }),
    ]);
    if (!connection) return { error: "Ask the store owner to connect a WhatsApp template." };
    if (!order || order.cancelledAt || order.paymentMethod !== "COD") return { error: "Choose an active COD order." };
    if (suppression) return { error: "This recipient is opted out." };

    const fields = {
      actorId, recipientKey, templateName: connection.templateName, language: connection.language,
      senderPhoneId: connection.phoneNumberId,
    };
    const result = await tx.whatsAppDispatch.createMany({
      data: [{ shop, orderId, ...fields }],
      skipDuplicates: true,
    });
    if (!result.count) {
      // A provider rejection is safe to retry. Queued, submitted and uncertain sends must not be repeated.
      const retried = await tx.whatsAppDispatch.updateMany({
        where: { shop, orderId, status: "REJECTED" },
        data: { ...fields, status: "SENDING", providerMessageId: null, deliveryStatus: null, deliveryAt: null },
      });
      if (!retried.count) return { error: "A confirmation is already submitted or requires provider verification." };
    }
    return { connection, orderName: order.name };
  });
  if (!reservation.connection) return { error: reservation.error };
  const { connection, orderName } = reservation;

  let outcome: Awaited<ReturnType<typeof submitWhatsAppTemplate>>;
  try {
    outcome = await submitWhatsAppTemplate({
      ...connection,
      accessToken: openSecret(connection.tokenCiphertext, whatsappContext(shop)),
      orderName: connection.usesOrderName ? orderName : undefined,
      recipient,
    });
  } catch {
    outcome = { status: "REJECTED", providerMessageId: null };
  }
  await db.whatsAppDispatch.updateMany({ where: { shop, orderId, status: "SENDING" }, data: outcome });
  if (outcome.status === "REJECTED") return { error: "WhatsApp rejected the template. Check the sender, template and credentials." };
  if (outcome.status === "UNKNOWN") return { error: "Submission is uncertain. Check the provider before contacting the recipient again." };
  return { message: "WhatsApp accepted the confirmation template." };
}

export async function suppressWhatsAppRecipient(shop: string, actorId: string, phone: string) {
  const recipient = whatsappRecipient(phone);
  if (!recipient) return false;
  const recipientKey = whatsappRecipientKey(shop, recipient);
  await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${JSON.stringify([shop, recipientKey])}, 2))`;
    await tx.whatsAppSuppression.upsert({
      where: { shop_recipientKey: { shop, recipientKey } },
      create: { shop, recipientKey, updatedBy: actorId },
      update: {},
    });
  });
  return true;
}
