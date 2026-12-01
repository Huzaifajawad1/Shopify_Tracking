import { createHash, randomBytes } from "node:crypto";
import db from "../../db.server";
import { LedgerInputError, karachiToday, parseDay } from "../ledger/ledger";
import { loadStatement } from "../ledger/ledger.server";
import { renderStatementPdf } from "./pdf";

export const DEFAULT_SHARE_DAYS = 7;
export const MAX_SHARE_DAYS = 30;
const digest = (token: string) => createHash("sha256").update(token).digest("hex");
export const validToken = (token: string) => /^[A-Za-z0-9_-]{43}$/.test(token);

/** Statement notes and references are the merchant's own text; hide anything that looks like a phone number before sharing. */
export const maskDigits = (text: string) =>
  text.replace(/\+?\d[\d\s-]{6,}\d/g, (run) => (run.replace(/\D/g, "").length >= 9 ? "[hidden]" : run));

export async function createStatementShare(
  actor: { shop: string; actorId: string },
  input: { partyId: string; from: string | null; to: string | null; days?: number },
  now = new Date(),
) {
  const days = input.days ?? DEFAULT_SHARE_DAYS;
  if (!Number.isInteger(days) || days < 1 || days > MAX_SHARE_DAYS) throw new LedgerInputError(`A link can last 1 to ${MAX_SHARE_DAYS} days.`);
  const party = await db.ledgerParty.findUnique({ where: { shop_id: { shop: actor.shop, id: input.partyId } }, select: { id: true } });
  if (!party) throw new LedgerInputError("Party not found.");
  const toDay = input.to ? parseDay(input.to, "To date") : null;
  const fromDay = input.from ? parseDay(input.from, "From date") : `${(toDay ?? karachiToday(now)).slice(0, 4)}-01-01`;
  if (toDay && fromDay > toDay) throw new LedgerInputError("The start date must not be after the end date.");
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(now.getTime() + days * 86_400_000);
  await db.statementShare.create({
    data: { shop: actor.shop, partyId: party.id, digest: digest(token), fromDay, toDay, expiresAt, createdBy: actor.actorId },
  });
  return { token, expiresAt };
}

export async function revokeStatementShare(shop: string, shareId: string, now = new Date()) {
  const result = await db.statementShare.updateMany({ where: { shop, id: shareId, revokedAt: null }, data: { revokedAt: now } });
  return result.count === 1;
}

export async function listStatementShares(shop: string, partyId: string, now = new Date()) {
  const rows = await db.statementShare.findMany({ where: { shop, partyId }, orderBy: { createdAt: "desc" }, take: 20 });
  return rows.map((row) => ({
    id: row.id, createdAt: row.createdAt.toISOString(), expiresAt: row.expiresAt.toISOString(), viewCount: row.viewCount,
    status: row.revokedAt ? ("revoked" as const) : row.expiresAt <= now ? ("expired" as const) : ("active" as const),
  }));
}

/** Public view model. Party display name is the merchant's own record; no phone, phone hint or internal ids. */
export async function loadSharedStatement(token: string, now = new Date(), countView = true) {
  if (!validToken(token)) return null;
  const share = await db.statementShare.findUnique({ where: { digest: digest(token) } });
  if (!share || share.revokedAt || share.expiresAt <= now) return null;
  const store = await db.storeWorkspace.findUnique({ where: { shop: share.shop }, select: { uninstalledAt: true } });
  if (store?.uninstalledAt) return null;
  const to = share.toDay ?? karachiToday(now);
  const statement = await loadStatement(share.shop, share.partyId, share.fromDay, to);
  if (!statement) return null;
  const workspace = await db.storeWorkspace.findUnique({ where: { shop: share.shop }, select: { displayName: true } });
  if (countView) await db.statementShare.update({ where: { id: share.id }, data: { lastViewedAt: now, viewCount: { increment: 1 } } });
  return {
    shop: share.shop, merchant: workspace?.displayName || statement.merchant, partyName: statement.party.displayName, from: statement.from, to: statement.to,
    expiresAt: share.expiresAt, openingMinor: statement.openingMinor, closingMinor: statement.closingMinor,
    rows: statement.rows.map(({ entry, runningMinor }) => ({
      id: entry.id, date: entry.occurredOn, direction: entry.direction, amountMinor: entry.amountMinor, runningMinor,
      details: maskDigits([entry.reference, entry.note].filter(Boolean).join(" · ")),
    })),
  };
}

export async function statementPdfFor(data: { merchant: string; partyName: string; from: string; to: string; openingMinor: bigint; closingMinor: bigint; rows: { date: string; details: string; direction: "GAVE" | "GOT"; amountMinor: bigint; runningMinor: bigint }[] }, generatedAt = new Date()) {
  return renderStatementPdf({ ...data, generatedAt });
}

/** Statement PDF for the signed-in merchant (full, unmasked details). */
export async function loadStatementPdf(shop: string, partyId: string, from: string | null, to: string | null, generatedAt = new Date()) {
  const statement = await loadStatement(shop, partyId, from, to);
  if (!statement) return null;
  const workspace = await db.storeWorkspace.findUnique({ where: { shop }, select: { displayName: true } });
  const bytes = await renderStatementPdf({
    merchant: workspace?.displayName || statement.merchant, partyName: statement.party.displayName, from: statement.from, to: statement.to,
    openingMinor: statement.openingMinor, closingMinor: statement.closingMinor, generatedAt,
    rows: statement.rows.map(({ entry, runningMinor }) => ({
      date: entry.occurredOn, details: [entry.reference, entry.note].filter(Boolean).join(" · "), direction: entry.direction, amountMinor: entry.amountMinor, runningMinor,
    })),
  });
  return { bytes, filename: `statement-${statement.from}-to-${statement.to}.pdf` };
}
