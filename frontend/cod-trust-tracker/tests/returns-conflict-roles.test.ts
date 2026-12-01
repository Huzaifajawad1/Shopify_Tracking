import assert from "node:assert/strict";
import { test } from "node:test";
import { hasStorePermission } from "../app/services/store-roles";

// The returns route passes `resolveConflict: hasStorePermission(role, "operations")` to closeReturn.
test("only operations and owner roles may resolve a courier conflict", () => {
  for (const role of ["OPERATIONS", "OWNER"] as const) assert.equal(hasStorePermission(role, "operations"), true);
  for (const role of ["WAREHOUSE", "SUPPORT", "FINANCE", "VIEWER", "PENDING"] as const) assert.equal(hasStorePermission(role, "operations"), false);
});
