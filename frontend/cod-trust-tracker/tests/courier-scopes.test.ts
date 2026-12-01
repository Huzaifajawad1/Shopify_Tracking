import assert from "node:assert/strict";
import { test } from "node:test";
import { fulfillmentScope, orderTagScope, parseCourierScope, scopeNeeded, scopeStatus } from "../app/services/couriers/scopes";

const optional = [fulfillmentScope, orderTagScope];

test("granted scope cannot be requested again", () => {
  const status = scopeStatus({ granted: [orderTagScope], optional }, "OWNER", orderTagScope);
  assert.deepEqual(status, { scope: orderTagScope, granted: true, canRequest: false });
  assert.equal(scopeNeeded(true, status), false);
});

test("owner can request a missing optional scope", () => {
  const status = scopeStatus({ granted: [], optional }, "OWNER", fulfillmentScope);
  assert.equal(status.canRequest, true);
  assert.equal(scopeNeeded(true, status), true);
  assert.equal(scopeNeeded(false, status), false);
});

test("non-owners and non-optional scopes cannot request", () => {
  assert.equal(scopeStatus({ granted: [], optional }, "OPERATIONS", fulfillmentScope).canRequest, false);
  assert.equal(scopeStatus({ granted: [], optional }, null, fulfillmentScope).canRequest, false);
  assert.equal(scopeStatus({ granted: [], optional: [] }, "OWNER", orderTagScope).canRequest, false);
});

test("parseCourierScope only accepts the allow-list", () => {
  assert.equal(parseCourierScope(orderTagScope), orderTagScope);
  assert.equal(parseCourierScope("write_products"), null);
  assert.equal(parseCourierScope(null), null);
  assert.equal(parseCourierScope(orderTagScope, [fulfillmentScope]), null);
});
