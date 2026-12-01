import { data } from "react-router";
import { methods, partyKinds, LedgerInputError, parseDay, parseRupees } from "./ledger";
import type { Direction, Method, PartyKind } from "./ledger";

export const field = (form: FormData, name: string) => {
  const value = form.get(name);
  return typeof value === "string" ? value : "";
};

export function pick<T extends string>(value: string, allowed: readonly T[], label: string): T {
  if (!(allowed as readonly string[]).includes(value)) throw new LedgerInputError(`Choose a valid ${label}.`);
  return value as T;
}

export const partyKind = (form: FormData) => pick<PartyKind>(field(form, "kind"), partyKinds, "party type");
export const direction = (form: FormData) => pick<Direction>(field(form, "direction"), ["GAVE", "GOT"], "direction");
export const method = (form: FormData) => pick<Method>(field(form, "method") || "OTHER", methods, "payment method");
export const optionalRupees = (form: FormData, name: string, label: string) => (field(form, name).trim() ? parseRupees(field(form, name), label) : null);
export const optionalDay = (form: FormData, name: string, label: string) => (field(form, name).trim() ? parseDay(field(form, name), label) : null);

/** Runs a form action, turning validation errors into 400 responses and passing everything else through. */
export async function respond<T extends object>(run: () => Promise<T>) {
  try {
    return await run();
  } catch (error) {
    if (error instanceof LedgerInputError) return data({ error: error.message }, { status: 400 });
    throw error;
  }
}

export const csvResponse = (csv: string, filename: string) => new Response(csv, {
  headers: {
    "Cache-Control": "private, no-store",
    "Content-Disposition": `attachment; filename="${filename}"`,
    "Content-Type": "text/csv; charset=utf-8",
    "X-Content-Type-Options": "nosniff",
  },
});
