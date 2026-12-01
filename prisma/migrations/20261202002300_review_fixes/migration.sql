-- One WhatsApp Cloud API phone number belongs to one store. This fails if two stores already share a number: resolve those rows first.
CREATE UNIQUE INDEX "WhatsAppConnection_phoneNumberId_key" ON "WhatsAppConnection"("phoneNumberId");
