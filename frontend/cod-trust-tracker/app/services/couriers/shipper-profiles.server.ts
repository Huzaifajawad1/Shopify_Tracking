import { Prisma } from "@prisma/client";
import db from "../../db.server";
import { LogisticsInputError } from "../logistics/inputs";

export type ShipperProfileInput = {
  label: string; businessName: string; contactName: string; contactPhone: string;
  pickupAddress: string; city: string; isDefault: boolean;
};

function bounded(value: string, name: string, max: number) {
  const text = value.trim();
  if (!text || text.length > max) throw new LogisticsInputError(`Enter ${name} of at most ${max} characters.`);
  return text;
}

export function validateShipperProfile(input: ShipperProfileInput): ShipperProfileInput {
  const phone = input.contactPhone.trim();
  if (!/^[+0-9][0-9 ()-]{6,19}$/.test(phone)) throw new LogisticsInputError("Enter a contact phone number.");
  return {
    label: bounded(input.label, "a profile label", 60),
    businessName: bounded(input.businessName, "a business name", 100),
    contactName: bounded(input.contactName, "a contact name", 100),
    contactPhone: phone,
    pickupAddress: bounded(input.pickupAddress, "a pickup address", 250),
    city: bounded(input.city, "a city", 60),
    isDefault: input.isDefault,
  };
}

export function listShipperProfiles(shop: string) {
  return db.shipperProfile.findMany({ where: { shop }, orderBy: [{ isDefault: "desc" }, { label: "asc" }] });
}

export async function saveShipperProfile(shop: string, id: string | null, raw: ShipperProfileInput) {
  const data = validateShipperProfile(raw);
  try {
    await db.$transaction(async (tx) => {
      if (data.isDefault) await tx.shipperProfile.updateMany({ where: { shop, isDefault: true, NOT: { id: id ?? "" } }, data: { isDefault: false } });
      if (id) {
        const updated = await tx.shipperProfile.updateMany({ where: { shop, id }, data });
        if (!updated.count) throw new LogisticsInputError("Choose a shipper profile from this store.");
      } else {
        const first = (await tx.shipperProfile.count({ where: { shop } })) === 0;
        await tx.shipperProfile.create({ data: { ...data, shop, isDefault: data.isDefault || first } });
      }
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      throw new LogisticsInputError("A shipper profile with this label already exists.");
    }
    throw error;
  }
  return id ? "Shipper profile saved." : "Shipper profile added.";
}

export async function deleteShipperProfile(shop: string, id: string) {
  const accounts = await db.courierAccount.findMany({ where: { shop }, select: { settings: true } });
  if (accounts.some((account) => (account.settings as { shipperProfileId?: string } | null)?.shipperProfileId === id)) {
    throw new LogisticsInputError("Remove this profile from courier account settings before deleting it.");
  }
  const deleted = await db.shipperProfile.deleteMany({ where: { shop, id } });
  if (!deleted.count) throw new LogisticsInputError("Choose a shipper profile from this store.");
  return "Shipper profile deleted.";
}
