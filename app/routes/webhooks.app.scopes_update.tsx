import type { ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import db from "../db.server";

export const action = async ({ request }: ActionFunctionArgs) => {
    const { payload, shop } = await authenticate.webhook(request);
    if (Array.isArray(payload.current) && payload.current.every((scope: unknown) => typeof scope === "string")) {
        await db.session.updateMany({
            where: { shop, isOnline: false },
            data: { scope: payload.current.join(",") },
        });
    }
    return new Response(null, { status: 204 });
};
