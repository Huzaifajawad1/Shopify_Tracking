import type { LoaderFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import { SyncService } from "../services/sync.service";

export const loader = async ({ request }: LoaderFunctionArgs) => {
    const { session } = await authenticate.admin(request);

    const result = await SyncService.syncStore(session.shop);

    return Response.json(result);
};
