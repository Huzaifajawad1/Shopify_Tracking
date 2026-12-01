import type { StorePermission } from "../store-roles";

/** Khata, expenses and invoices expose party names, balances, references and notes: finance (or owner) only. */
export const financeReadPermission: StorePermission = "finance";
