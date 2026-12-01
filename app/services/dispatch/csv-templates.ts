import { safeCsv } from "../finance";

export const csvFields = [
  "orderName", "consigneeName", "consigneePhone", "address", "city", "codAmountRupees",
  "pieces", "weightKg", "productDescription", "specialInstructions",
] as const;
export type CsvField = (typeof csvFields)[number];

export const csvFieldLabels: Record<CsvField, string> = {
  orderName: "Order name", consigneeName: "Consignee name", consigneePhone: "Consignee phone",
  address: "Address", city: "City", codAmountRupees: "COD amount (rupees)", pieces: "Pieces",
  weightKg: "Weight (kg)", productDescription: "Product description", specialInstructions: "Special instructions",
};

/** Fields that come from Shopify protected customer data. */
export const personalCsvFields: readonly CsvField[] = ["consigneeName", "consigneePhone", "address", "city", "specialInstructions"];

export type CsvColumn = { header: string; field: CsvField };

export class CsvTemplateError extends Error {}

/** No courier portal bulk-upload layout is documented in the research, so only this generic one is built in. */
export const genericColumns: readonly CsvColumn[] = [
  { header: "Order No", field: "orderName" },
  { header: "Consignee Name", field: "consigneeName" },
  { header: "Consignee Phone", field: "consigneePhone" },
  { header: "Address", field: "address" },
  { header: "City", field: "city" },
  { header: "COD Amount (PKR)", field: "codAmountRupees" },
  { header: "Pieces", field: "pieces" },
  { header: "Weight (kg)", field: "weightKg" },
  { header: "Product Description", field: "productDescription" },
  { header: "Special Instructions", field: "specialInstructions" },
];

export const maxTemplateColumns = 30;

export function isCsvField(value: unknown): value is CsvField {
  return typeof value === "string" && (csvFields as readonly string[]).includes(value);
}

export function validateColumns(raw: unknown): CsvColumn[] {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > maxTemplateColumns) {
    throw new CsvTemplateError(`Use between 1 and ${maxTemplateColumns} columns.`);
  }
  return raw.map((entry) => {
    const header = typeof entry?.header === "string" ? entry.header.trim() : "";
    if (!header || header.length > 60) throw new CsvTemplateError("Each column needs a header of at most 60 characters.");
    if (!isCsvField(entry?.field)) throw new CsvTemplateError("Choose a column source from the list.");
    return { header, field: entry.field };
  });
}

/** One column per line: `Header = field`. */
export function parseColumnSpec(text: string): CsvColumn[] {
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  return validateColumns(lines.map((line) => {
    const cut = line.lastIndexOf("=");
    if (cut < 1) throw new CsvTemplateError(`Write each column as "Header = field". Problem line: ${line.slice(0, 40)}`);
    return { header: line.slice(0, cut).trim(), field: line.slice(cut + 1).trim() };
  }));
}

export function columnSpecText(columns: readonly CsvColumn[]) {
  return columns.map((column) => `${column.header} = ${column.field}`).join("\n");
}

export function validateTemplateName(name: string) {
  const text = name.trim();
  if (!text || text.length > 60) throw new CsvTemplateError("Enter a template name of at most 60 characters.");
  return text;
}

/** Whole rupees with two decimals from integer minor units. */
export function rupees(minor: bigint) {
  const sign = minor < 0n ? "-" : "";
  const digits = (minor < 0n ? -minor : minor).toString().padStart(3, "0");
  return `${sign}${digits.slice(0, -2)}.${digits.slice(-2)}`;
}

/** Local Pakistani format without a leading plus, so the CSV guard never alters a number. */
export function localPhone(phone: string) {
  const compact = phone.replace(/[\s()-]/g, "");
  if (/^\+92\d{10}$/.test(compact)) return `0${compact.slice(3)}`;
  if (/^0092\d{10}$/.test(compact)) return `0${compact.slice(4)}`;
  if (/^92\d{10}$/.test(compact)) return `0${compact.slice(2)}`;
  return compact;
}

export type CsvOrderRow = Record<CsvField, string>;

export function buildCsv(columns: readonly CsvColumn[], rows: readonly CsvOrderRow[]) {
  return safeCsv([
    columns.map((column) => column.header),
    ...rows.map((row) => columns.map((column) => row[column.field])),
  ]);
}

export function usesPersonalData(columns: readonly CsvColumn[]) {
  return columns.some((column) => personalCsvFields.includes(column.field));
}

export const maxExportOrders = 200;
export const genericTemplateId = "generic";
