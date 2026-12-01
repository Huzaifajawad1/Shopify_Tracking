import type { Session as SessionRow } from "@prisma/client";
import { Session } from "@shopify/shopify-app-react-router/server";
import db from "../db.server";
import { openSecret, sealSecret } from "./secrets.server";

function tokenContext(row: Pick<SessionRow, "shop" | "id">, kind: "access" | "refresh") {
  return JSON.stringify(["shopify", row.shop, row.id, kind]);
}

function restoreSession(row: SessionRow) {
  const session = new Session({
    id: row.id,
    shop: row.shop,
    state: row.state,
    isOnline: row.isOnline,
    scope: row.scope ?? undefined,
    expires: row.expires ?? undefined,
    accessToken: row.accessToken ? openSecret(row.accessToken, tokenContext(row, "access")) : undefined,
    refreshToken: row.refreshToken ? openSecret(row.refreshToken, tokenContext(row, "refresh")) : undefined,
    refreshTokenExpires: row.refreshTokenExpires ?? undefined,
    onlineAccessInfo: row.isOnline && row.userId !== null
      ? {
          associated_user: {
            id: Number(row.userId),
            first_name: row.firstName ?? "",
            last_name: row.lastName ?? "",
            locale: row.locale ?? "",
            account_owner: row.accountOwner,
            collaborator: row.collaborator ?? false,
          },
          associated_user_scope: row.userScope ?? "",
          expires_in: row.onlineExpiresIn ?? 0,
        }
      : undefined,
  });
  return session;
}

export const encryptedSessionStorage = {
  async storeSession(session: Session) {
    const online = session.onlineAccessInfo;
    const user = online?.associated_user;
    const row = {
      id: session.id,
      shop: session.shop,
      state: session.state,
      isOnline: session.isOnline,
      scope: session.scope ?? null,
      expires: session.expires ?? null,
      accessToken: session.accessToken ? sealSecret(session.accessToken, tokenContext(session, "access")) : "",
      refreshToken: session.refreshToken ? sealSecret(session.refreshToken, tokenContext(session, "refresh")) : null,
      refreshTokenExpires: session.refreshTokenExpires ?? null,
      userId: user?.id === undefined ? null : BigInt(user.id),
      firstName: user?.first_name ?? null,
      lastName: user?.last_name ?? null,
      accountOwner: user?.account_owner ?? false,
      locale: user?.locale ?? null,
      collaborator: user?.collaborator ?? false,
      userScope: online?.associated_user_scope ?? null,
      onlineExpiresIn: online?.expires_in ?? null,
    };
    await db.session.upsert({ where: { id: row.id }, update: row, create: row });
    return true;
  },
  async loadSession(id: string) {
    const row = await db.session.findUnique({ where: { id } });
    return row ? restoreSession(row) : undefined;
  },
  async deleteSession(id: string) {
    await db.session.deleteMany({ where: { id } });
    return true;
  },
  async deleteSessions(ids: string[]) {
    await db.session.deleteMany({ where: { id: { in: ids } } });
    return true;
  },
  async findSessionsByShop(shop: string) {
    const rows = await db.session.findMany({ where: { shop }, orderBy: { expires: "desc" } });
    return rows.map(restoreSession);
  },
};
