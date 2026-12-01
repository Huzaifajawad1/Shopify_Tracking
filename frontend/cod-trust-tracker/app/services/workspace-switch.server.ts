import { createHash, randomBytes } from "node:crypto";
import type { Prisma } from "@prisma/client";
import db from "../db.server";
import { workspaceShop } from "./workspace-switch";

type Staff = { shop: string; actorId: string };

const switchCode = /^[A-Za-z0-9_-]{24}$/;
const codeLifetimeMs = 10 * 60_000;

function codeDigest(code: string) {
  return createHash("sha256").update(code).digest("hex");
}

function linkAccess(staff: Staff) {
  return {
    OR: [
      { leftShop: staff.shop, leftActor: staff.actorId },
      { rightShop: staff.shop, rightActor: staff.actorId },
    ],
  };
}

function lockWorkspace(tx: Prisma.TransactionClient, shop: string) {
  // Serialize with Shopify uninstall and redaction before reading installation state.
  return tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${shop}, 1))`;
}

export async function issueWorkspaceCode(staff: Staff, destinationInput: string) {
  const destinationShop = workspaceShop(destinationInput);
  if (!destinationShop || destinationShop === staff.shop) return null;
  const code = randomBytes(18).toString("base64url");
  const source = { sourceShop: staff.shop, sourceActor: staff.actorId };
  return db.$transaction(async (tx) => {
    await lockWorkspace(tx, staff.shop);
    const active = await tx.storeWorkspace.findUnique({
      where: { shop: staff.shop, uninstalledAt: null }, select: { shop: true },
    });
    if (!active) return null;
    const record = { codeHash: codeDigest(code), destinationShop, expiresAt: new Date(Date.now() + codeLifetimeMs) };
    await tx.workspaceSwitchCode.upsert({
      where: { sourceShop_sourceActor: source }, create: { ...source, ...record }, update: record,
    });
    return { code, destination: destinationShop };
  });
}

export async function redeemWorkspaceCode(staff: Staff, input: string) {
  const code = input.trim();
  if (!switchCode.test(code)) return false;
  const codeHash = codeDigest(code);
  const pending = await db.workspaceSwitchCode.findUnique({
    where: { codeHash, destinationShop: staff.shop, expiresAt: { gt: new Date() } },
    select: { sourceShop: true, sourceActor: true },
  });
  if (!pending) return false;

  const [left, right] = [
    { shop: pending.sourceShop, actorId: pending.sourceActor },
    staff,
  ].sort((a, b) => a.shop < b.shop ? -1 : 1);
  return db.$transaction(async (tx) => {
    await lockWorkspace(tx, left.shop);
    await lockWorkspace(tx, right.shop);
    const active = await tx.storeWorkspace.count({ where: { shop: { in: [left.shop, right.shop] }, uninstalledAt: null } });
    if (active !== 2) return false;
    const claimed = await tx.workspaceSwitchCode.deleteMany({
      where: { codeHash, destinationShop: staff.shop, expiresAt: { gt: new Date() } },
    });
    if (!claimed.count) return false;

    const pair = { leftShop: left.shop, leftActor: left.actorId, rightShop: right.shop, rightActor: right.actorId };
    await tx.workspaceSwitchLink.upsert({
      where: { leftShop_leftActor_rightShop_rightActor: pair }, create: pair, update: {},
    });
    return true;
  });
}

export async function listWorkspaceLinks(staff: Staff) {
  const links = await db.workspaceSwitchLink.findMany({
    where: { ...linkAccess(staff), left: { uninstalledAt: null }, right: { uninstalledAt: null } },
    select: { id: true, leftShop: true, rightShop: true },
  });
  return links.map((link) => ({
    id: link.id, shop: link.leftShop === staff.shop ? link.rightShop : link.leftShop,
  })).sort((a, b) => a.shop.localeCompare(b.shop));
}

export async function removeWorkspaceLink(staff: Staff, id: string) {
  const deleted = await db.workspaceSwitchLink.deleteMany({ where: { id, ...linkAccess(staff) } });
  return deleted.count > 0;
}

export async function deleteWorkspaceNavigation(tx: Prisma.TransactionClient, shop: string) {
  await tx.workspaceSwitchCode.deleteMany({ where: { OR: [{ sourceShop: shop }, { destinationShop: shop }] } });
  await tx.workspaceSwitchLink.deleteMany({ where: { OR: [{ leftShop: shop }, { rightShop: shop }] } });
}
