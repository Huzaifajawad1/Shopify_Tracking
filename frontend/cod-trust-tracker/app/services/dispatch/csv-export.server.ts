import { codToCollect } from "../cod-amount";
import { loadBookingPreferences, withCodOverrides } from "../couriers/booking-preferences.server";
import db from "../../db.server";
import { channelWhere } from "../pos";
import type { ShopifyGraphqlClient } from "../channel-graphql.server";
import { isCourierProvider } from "../couriers/providers";
import { LogisticsInputError } from "../logistics/inputs";
import { ConsigneeAccessError, fetchConsignees, type LiveConsignee } from "../labels/consignee.server";
import {
  buildCsv, columnSpecText, genericColumns, localPhone, parseColumnSpec, rupees, usesPersonalData,
  validateColumns, validateTemplateName, CsvTemplateError, type CsvColumn, type CsvOrderRow,
} from "./csv-templates";

import { genericTemplateId, maxExportOrders } from "./csv-templates";

export { genericTemplateId, maxExportOrders };

export function listCsvTemplates(shop: string) {
  return db.courierCsvTemplate.findMany({ where: { shop }, orderBy: [{ provider: "asc" }, { name: "asc" }] });
}

export async function saveCsvTemplate(shop: string, actorId: string, id: string | null, provider: string, name: string, spec: string) {
  if (!isCourierProvider(provider)) throw new LogisticsInputError("Choose a courier for this template.");
  let columns: CsvColumn[];
  let label: string;
  try {
    label = validateTemplateName(name);
    columns = parseColumnSpec(spec);
  } catch (error) {
    if (error instanceof CsvTemplateError) throw new LogisticsInputError(error.message);
    throw error;
  }
  try {
    if (id) {
      const updated = await db.courierCsvTemplate.updateMany({ where: { shop, id }, data: { provider, name: label, columns } });
      if (!updated.count) throw new LogisticsInputError("Choose a template from this store.");
    } else {
      await db.courierCsvTemplate.create({ data: { shop, provider, name: label, columns, createdBy: actorId } });
    }
  } catch (error) {
    if ((error as { code?: string }).code === "P2002") throw new LogisticsInputError("A template with this name already exists for this courier.");
    throw error;
  }
  return "Template saved.";
}

export async function deleteCsvTemplate(shop: string, id: string) {
  const removed = await db.courierCsvTemplate.deleteMany({ where: { shop, id } });
  if (!removed.count) throw new LogisticsInputError("Choose a template from this store.");
  return "Template deleted.";
}

export async function resolveColumns(shop: string, templateId: string): Promise<CsvColumn[]> {
  if (!templateId || templateId === genericTemplateId) return [...genericColumns];
  const template = await db.courierCsvTemplate.findFirst({ where: { shop, id: templateId } });
  if (!template) throw new LogisticsInputError("Choose a template from this store.");
  try {
    return validateColumns(template.columns);
  } catch {
    throw new LogisticsInputError("This template is invalid. Edit and save it again.");
  }
}

export { columnSpecText };

/** Build the upload CSV. Consignee fields come live from Shopify and are not stored anywhere. */
export async function exportOrdersCsv(shop: string, admin: ShopifyGraphqlClient, orderIds: string[], templateId: string, includePos = false) {
  const ids = [...new Set(orderIds)];
  if (ids.length < 1 || ids.length > maxExportOrders) throw new LogisticsInputError(`Select between 1 and ${maxExportOrders} orders.`);
  const columns = await resolveColumns(shop, templateId);
  const orders = await db.merchantOrder.findMany({
    where: { shop, id: { in: ids }, readiness: "READY", cancelledAt: null, ...channelWhere(includePos ? "ALL" : "COURIER") },
    orderBy: [{ orderDate: "asc" }, { id: "asc" }],
    select: {
      id: true, name: true, externalId: true, city: true, totalMinor: true, outstandingMinor: true, paymentMethod: true, paymentMethodOverride: true, paymentStatus: true,
      lines: { orderBy: { id: "asc" }, take: 30, select: { title: true, quantity: true } },
    },
  });
  if (orders.length !== ids.length) throw new LogisticsInputError("Select ready, active orders from this store.");
  // Decide every COD amount first so an unconfirmed order stops the export before any Shopify call.
  const prefs = await loadBookingPreferences(db, shop, orders.map((order) => order.id));
  const dueByOrder = new Map((await withCodOverrides(db, shop, orders)).map((order) => {
    const due = codToCollect(order);
    if ("error" in due) throw new LogisticsInputError(due.error);
    return [order.id, due.codMinor] as const;
  }));
  const needsLive = usesPersonalData(columns) || columns.some((column) => column.field === "weightKg");
  let live = new Map<string, LiveConsignee>();
  if (needsLive) {
    try {
      live = await fetchConsignees(admin, orders.map((order) => order.externalId));
    } catch (error) {
      if (error instanceof ConsigneeAccessError) throw new LogisticsInputError(error.message);
      throw error;
    }
    const missing = orders.filter((order) => !live.get(order.externalId));
    if (missing.length) throw new LogisticsInputError(`Shopify returned no details for: ${missing.map((order) => order.name).join(", ")}.`);
  }
  const rows: CsvOrderRow[] = orders.map((order) => {
    const consignee = live.get(order.externalId);
    const cod = dueByOrder.get(order.id) ?? 0n;
    return {
      orderName: order.name,
      consigneeName: consignee?.name ?? "",
      consigneePhone: localPhone(consignee?.phone ?? ""),
      address: consignee?.address ?? "",
      city: consignee?.city || order.city || "",
      codAmountRupees: rupees(cod),
      pieces: String(prefs.get(order.id)?.pieces ?? 1),
      weightKg: (prefs.get(order.id)?.weightGrams ?? consignee?.weightGrams) ? String(Number((((prefs.get(order.id)?.weightGrams ?? consignee?.weightGrams) ?? 0) / 1000).toFixed(3))) : "",
      productDescription: order.lines.map((line) => `${line.quantity} x ${line.title}`).join("; ").slice(0, 200),
      specialInstructions: (consignee?.note ?? "").slice(0, 200),
    };
  });
  return { csv: buildCsv(columns, rows), count: rows.length, personal: usesPersonalData(columns) };
}
