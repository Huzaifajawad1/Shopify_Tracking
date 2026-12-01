import type { ActionFunctionArgs } from "react-router";
import { data } from "react-router";
import { isLocale } from "../i18n/locale";
import { clearStaffLocale, saveStaffLocale } from "../i18n/user-locale.server";
import { requireStore } from "../services/store-access.server";

// Personal language choice for the signed-in staff user. Any store role may set their own.
export async function action({ request }: ActionFunctionArgs) {
  const { session: { shop }, actorId } = await requireStore(request, "view");
  const value = (await request.formData()).get("locale");
  if (value === "default") {
    await clearStaffLocale(shop, actorId);
    return { ok: true as const };
  }
  if (!isLocale(value)) return data({ ok: false as const, error: "Choose English, Urdu or Roman Urdu." }, { status: 400 });
  await saveStaffLocale(shop, actorId, value);
  return { ok: true as const };
}
