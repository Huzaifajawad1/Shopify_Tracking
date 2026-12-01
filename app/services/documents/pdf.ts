// Dependency-light PDF rendering with pdf-lib (pure JS, no browser). English only: the standard Helvetica
// font has no Arabic-script shaping, so any character outside printable ASCII is replaced with "?".
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import type { PDFFont, PDFPage } from "pdf-lib";
import { balanceLabel, formatMinor } from "../ledger/ledger";
import { formatInvoiceNumber, formatTaxRate } from "./invoice-math";

const PAGE = { width: 595.28, height: 841.89, margin: 40 };
const INK = rgb(0.1, 0.1, 0.1);
const MUTED = rgb(0.4, 0.4, 0.4);
const RULE = rgb(0.8, 0.8, 0.8);

/** Keeps printable ASCII so the standard font can always encode it. */
export const pdfText = (value: string) => value.replace(/[\r\n\t]+/g, " ").replace(/[^\x20-\x7E]/g, "?");

/** Pakistan time (Asia/Karachi), for example "01 Dec 2026, 14:05 PKT". */
export function karachiStamp(date: Date) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Karachi", day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false,
  }).formatToParts(date);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  return `${get("day")} ${get("month")} ${get("year")}, ${get("hour")}:${get("minute")} PKT`;
}

class Writer {
  readonly doc: PDFDocument;
  font!: PDFFont;
  bold!: PDFFont;
  page!: PDFPage;
  y = 0;
  constructor(doc: PDFDocument) { this.doc = doc; }
  static async create(title: string) {
    const doc = await PDFDocument.create();
    const writer = new Writer(doc);
    writer.font = await doc.embedFont(StandardFonts.Helvetica);
    writer.bold = await doc.embedFont(StandardFonts.HelveticaBold);
    doc.setTitle(pdfText(title));
    doc.setCreator("Operations app");
    doc.setProducer("pdf-lib");
    writer.newPage();
    return writer;
  }
  newPage() {
    this.page = this.doc.addPage([PAGE.width, PAGE.height]);
    this.y = PAGE.height - PAGE.margin;
  }
  ensure(height: number) { if (this.y - height < PAGE.margin + 20) this.newPage(); }
  fit(text: string, size: number, width: number, font = this.font) {
    let out = pdfText(text);
    if (font.widthOfTextAtSize(out, size) <= width) return out;
    while (out.length > 1 && font.widthOfTextAtSize(`${out}...`, size) > width) out = out.slice(0, -1);
    return `${out}...`;
  }
  wrap(text: string, size: number, width: number, font = this.font) {
    const lines: string[] = [];
    let line = "";
    for (const word of pdfText(text).split(" ")) {
      let piece = word;
      while (font.widthOfTextAtSize(piece, size) > width && piece.length > 1) {
        let cut = piece.length - 1;
        while (cut > 1 && font.widthOfTextAtSize(piece.slice(0, cut), size) > width) cut -= 1;
        if (line) { lines.push(line); line = ""; }
        lines.push(piece.slice(0, cut));
        piece = piece.slice(cut);
      }
      const next = line ? `${line} ${piece}` : piece;
      if (line && font.widthOfTextAtSize(next, size) > width) { lines.push(line); line = piece; } else line = next;
    }
    if (line) lines.push(line);
    return lines.length ? lines : [""];
  }
  text(text: string, x: number, size = 10, opts: { bold?: boolean; muted?: boolean; right?: boolean } = {}) {
    const font = opts.bold ? this.bold : this.font;
    const clean = pdfText(text);
    const left = opts.right ? x - font.widthOfTextAtSize(clean, size) : x;
    this.page.drawText(clean, { x: left, y: this.y - size, size, font, color: opts.muted ? MUTED : INK });
  }
  line(thickness = 0.5) {
    this.page.drawLine({ start: { x: PAGE.margin, y: this.y }, end: { x: PAGE.width - PAGE.margin, y: this.y }, thickness, color: RULE });
  }
  /** Pagination footer on every page, drawn once at the end. */
  footers(label: string) {
    const pages = this.doc.getPages();
    pages.forEach((page, index) => {
      const text = pdfText(`${label}  |  Page ${index + 1} of ${pages.length}`);
      page.drawText(text, { x: PAGE.margin, y: PAGE.margin - 12, size: 8, font: this.font, color: MUTED });
    });
  }
}

const R = PAGE.width - PAGE.margin;
const L = PAGE.margin;
const rs = (minor: bigint) => `Rs ${formatMinor(minor)}`;

export interface StatementPdfInput {
  merchant: string;
  partyName: string;
  from: string;
  to: string;
  openingMinor: bigint;
  closingMinor: bigint;
  rows: { date: string; details: string; direction: "GAVE" | "GOT"; amountMinor: bigint; runningMinor: bigint }[];
  generatedAt: Date;
}

export async function renderStatementPdf(input: StatementPdfInput): Promise<Uint8Array> {
  const w = await Writer.create(`Statement of account - ${input.partyName}`);
  w.text(input.merchant, L, 16, { bold: true }); w.y -= 22;
  w.text("Statement of account", L, 12); w.y -= 18;
  w.text(`Party: ${input.partyName}`, L, 10, { bold: true }); w.y -= 14;
  w.text(`Period: ${input.from} to ${input.to}`, L, 10); w.y -= 14;
  w.text(`Generated: ${karachiStamp(input.generatedAt)} (Pakistan time). Amounts in Pakistani rupees (PKR).`, L, 8, { muted: true }); w.y -= 18;
  w.text(`Opening balance: ${balanceLabel(input.openingMinor)}`, L, 10, { bold: true }); w.y -= 14;
  w.text(`Closing balance: ${balanceLabel(input.closingMinor)}`, L, 10, { bold: true }); w.y -= 20;

  const col = { date: L, details: L + 66, gave: L + 330, got: L + 400, balance: R };
  const header = () => {
    w.ensure(30);
    w.line(1); w.y -= 4;
    w.text("Date", col.date, 9, { bold: true }); w.text("Details", col.details, 9, { bold: true });
    w.text("You gave", col.gave + 60, 9, { bold: true, right: true }); w.text("You got", col.got + 60, 9, { bold: true, right: true });
    w.text("Balance", col.balance, 9, { bold: true, right: true });
    w.y -= 16; w.line(1); w.y -= 4;
  };
  header();
  if (input.rows.length === 0) { w.text("No entries in this period.", L, 9, { muted: true }); w.y -= 16; }
  for (const row of input.rows) {
    const detailLines = w.wrap(row.details || "-", 9, col.gave - col.details - 8);
    const height = detailLines.length * 12 + 4;
    if (w.y - height < PAGE.margin + 20) { w.newPage(); header(); }
    w.text(row.date, col.date, 9);
    detailLines.forEach((text, index) => { const top = w.y; w.y -= index * 12; w.text(text, col.details, 9); w.y = top; });
    if (row.direction === "GAVE") w.text(formatMinor(row.amountMinor), col.gave + 60, 9, { right: true });
    else w.text(formatMinor(row.amountMinor), col.got + 60, 9, { right: true });
    w.text(formatMinor(row.runningMinor), col.balance, 9, { right: true });
    w.y -= height;
  }
  w.line(1); w.y -= 6;
  w.ensure(40);
  w.text(`Closing balance: ${balanceLabel(input.closingMinor)}`, L, 10, { bold: true }); w.y -= 14;
  w.text("Balance column: positive means the party owes the merchant; negative means the merchant owes the party.", L, 8, { muted: true });
  w.footers(`${pdfText(input.merchant)} statement for ${pdfText(input.partyName)}`);
  return w.doc.save();
}

export interface InvoicePdfInput {
  merchant: string;
  status: "DRAFT" | "ISSUED" | "VOID";
  year: number | null; sequence: number | null;
  issueDate: string | null; dueOn: string | null;
  partyName: string;
  fbrInvoiceNumber: string;
  notes: string;
  voidReason: string;
  lines: { description: string; quantity: number; unitPriceMinor: bigint; discountMinor: bigint; taxRateBp: number; netMinor: bigint; taxMinor: bigint }[];
  subtotalMinor: bigint; taxMinor: bigint; totalMinor: bigint;
  generatedAt: Date;
}

export async function renderInvoicePdf(input: InvoicePdfInput): Promise<Uint8Array> {
  const number = input.year && input.sequence ? formatInvoiceNumber(input.year, input.sequence) : "DRAFT";
  const w = await Writer.create(`Invoice ${number}`);
  w.text(input.merchant, L, 16, { bold: true }); w.text(input.status === "VOID" ? "INVOICE (VOID)" : "INVOICE", R, 16, { bold: true, right: true }); w.y -= 24;
  w.text(`Invoice number: ${number}`, L, 10, { bold: true }); w.y -= 14;
  if (input.fbrInvoiceNumber) { w.text(`FBR invoice number: ${input.fbrInvoiceNumber}`, L, 10); w.y -= 14; }
  w.text(`Issue date: ${input.issueDate ?? "Not issued"}`, L, 10); w.y -= 14;
  if (input.dueOn) { w.text(`Due date: ${input.dueOn}`, L, 10); w.y -= 14; }
  w.text(`Bill to: ${input.partyName}`, L, 10, { bold: true }); w.y -= 14;
  if (input.status === "VOID") { w.text(`VOID. ${input.voidReason}`.slice(0, 120), L, 10, { bold: true }); w.y -= 14; }
  w.text(`Generated: ${karachiStamp(input.generatedAt)} (Pakistan time). Amounts in Pakistani rupees (PKR).`, L, 8, { muted: true }); w.y -= 20;

  const col = { desc: L, qty: L + 270, price: L + 335, disc: L + 395, tax: L + 450, net: R };
  const header = () => {
    w.ensure(30);
    w.line(1); w.y -= 4;
    w.text("Description", col.desc, 9, { bold: true }); w.text("Qty", col.qty + 25, 9, { bold: true, right: true });
    w.text("Unit price", col.price + 50, 9, { bold: true, right: true }); w.text("Discount", col.disc + 48, 9, { bold: true, right: true });
    w.text("Tax", col.tax + 40, 9, { bold: true, right: true }); w.text("Amount", col.net, 9, { bold: true, right: true });
    w.y -= 16; w.line(1); w.y -= 4;
  };
  header();
  for (const line of input.lines) {
    const descLines = w.wrap(line.description, 9, col.qty - col.desc - 8);
    const height = descLines.length * 12 + 4;
    if (w.y - height < PAGE.margin + 20) { w.newPage(); header(); }
    descLines.forEach((text, index) => { const top = w.y; w.y -= index * 12; w.text(text, col.desc, 9); w.y = top; });
    w.text(String(line.quantity), col.qty + 25, 9, { right: true });
    w.text(formatMinor(line.unitPriceMinor), col.price + 50, 9, { right: true });
    w.text(line.discountMinor ? formatMinor(line.discountMinor) : "-", col.disc + 48, 9, { right: true });
    w.text(line.taxRateBp ? `${formatTaxRate(line.taxRateBp)} ${formatMinor(line.taxMinor)}` : "-", col.tax + 40, 8, { right: true });
    w.text(formatMinor(line.netMinor), col.net, 9, { right: true });
    w.y -= height;
  }
  w.line(1); w.y -= 8;
  w.ensure(70);
  const total = (label: string, value: bigint, bold = false) => {
    w.text(label, col.disc + 48, 10, { right: true, bold }); w.text(rs(value), R, 10, { right: true, bold }); w.y -= 15;
  };
  total("Subtotal", input.subtotalMinor); total("Tax", input.taxMinor); total("Total", input.totalMinor, true);
  if (input.notes) {
    w.y -= 6;
    w.text("Notes", L, 9, { bold: true }); w.y -= 13;
    for (const text of w.wrap(input.notes, 9, R - L)) { w.ensure(14); w.text(text, L, 9); w.y -= 12; }
  }
  w.footers(`${pdfText(input.merchant)} invoice ${number}`);
  return w.doc.save();
}
