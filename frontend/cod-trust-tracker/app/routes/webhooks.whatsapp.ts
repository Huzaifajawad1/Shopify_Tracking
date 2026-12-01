import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { receiveWhatsAppCallback, verifyWhatsAppChallenge } from "../services/whatsapp-webhook.server";

export function loader({ request }: LoaderFunctionArgs) {
  const challenge = verifyWhatsAppChallenge(new URL(request.url), process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN);
  return challenge
    ? new Response(challenge, { headers: { "Content-Type": "text/plain", "Cache-Control": "no-store" } })
    : new Response(null, { status: 403 });
}

export function action({ request }: ActionFunctionArgs) {
  if (request.method !== "POST") return new Response(null, { status: 405, headers: { Allow: "GET, POST" } });
  return receiveWhatsAppCallback(request, process.env.WHATSAPP_WEBHOOK_SECRET);
}
