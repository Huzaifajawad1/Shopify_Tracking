import db from "../db.server";
import { authenticate } from "../shopify.server";
import { hasStorePermission, type StorePermission, type StoreRole } from "./store-roles";

export async function requireStore(request: Request, permission: StorePermission = "view") {
  const context = await authenticate.admin(request);
  const { session } = context;
  const user = session.onlineAccessInfo?.associated_user;
  if (!user || !session.isOnline) {
    throw new Response("An authenticated Shopify staff session is required.", { status: 403 });
  }

  const actorId = context.sessionToken?.sub ?? String(user.id);
  const { shop } = session;
  let role: StoreRole;

  if (user.account_owner) {
    await db.storeWorkspace.upsert({
      where: { shop },
      create: { shop },
      update: { uninstalledAt: null },
    });
    role = "OWNER";
  } else {
    const workspace = await db.storeWorkspace.findUnique({ where: { shop, uninstalledAt: null }, select: { shop: true } });
    if (!workspace) {
      throw new Response("Ask the Shopify store owner to open the app first.", { status: 403 });
    }

    const member = await db.storeMember.upsert({
      where: { shop_userId: { shop, userId: actorId } },
      create: { shop, userId: actorId, displayName: [user.first_name, user.last_name].filter(Boolean).join(" ").slice(0, 160) || null },
      update: {},
      select: { role: true },
    });
    // Shopify is the source of truth for who owns the store.
    role = member.role === "OWNER" ? "PENDING" : member.role;
  }

  if (!hasStorePermission(role, permission)) {
    throw new Response(
      role === "PENDING"
        ? "Your access request is waiting for the Shopify store owner."
        : "Your store role does not grant access to this action.",
      { status: 403 },
    );
  }

  return { ...context, actorId, role };
}
