export const assignableRoles = ["OPERATIONS", "WAREHOUSE", "SUPPORT", "FINANCE", "VIEWER", "PENDING"] as const;
export type StoreRole = "OWNER" | (typeof assignableRoles)[number];
export type StorePermission = "view" | "operations" | "warehouse" | "support" | "finance" | "owner";

const roleAccess: Record<Exclude<StoreRole, "OWNER">, readonly StorePermission[]> = {
  OPERATIONS: ["view", "operations", "warehouse", "support"],
  WAREHOUSE: ["view", "warehouse"],
  SUPPORT: ["view", "support"],
  FINANCE: ["view", "finance"],
  VIEWER: ["view"],
  PENDING: [],
};

export function hasStorePermission(role: StoreRole, permission: StorePermission): boolean {
  return role === "OWNER" || roleAccess[role].includes(permission);
}

export function isAssignableRole(value: unknown): value is (typeof assignableRoles)[number] {
  return typeof value === "string" && assignableRoles.some((role) => role === value);
}
