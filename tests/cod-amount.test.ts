import assert from "node:assert/strict";
import test from "node:test";
import { codToCollect, collectionFor, effectiveMethod, unconfirmedMessage } from "../app/services/cod-amount";

const base = { totalMinor: 250000n };

test("unpaid COD collects the total", () => {
  assert.deepEqual(collectionFor({ ...base, paymentMethod: "COD", paymentStatus: "PENDING" }), { kind: "COLLECT", amountMinor: 250000n });
});
test("fully paid orders collect nothing whatever the method", () => {
  for (const paymentMethod of ["COD", "PREPAID", "UNKNOWN"]) {
    assert.deepEqual(collectionFor({ ...base, paymentMethod, paymentStatus: "PAID" }), { kind: "PAID" });
  }
  assert.deepEqual(collectionFor({ ...base, paymentMethod: "UNKNOWN", paymentStatus: "paid" }), { kind: "PAID" });
});
test("unpaid UNKNOWN and prepaid orders are unconfirmed", () => {
  for (const paymentStatus of ["PENDING", "AUTHORIZED", "PARTIALLY_PAID"]) {
    assert.equal(collectionFor({ ...base, paymentMethod: "UNKNOWN", paymentStatus }).kind, "UNCONFIRMED");
    assert.equal(collectionFor({ ...base, paymentMethod: "PREPAID", paymentStatus }).kind, "UNCONFIRMED");
  }
});
test("override wins over the classified method", () => {
  assert.deepEqual(collectionFor({ ...base, paymentMethod: "UNKNOWN", paymentMethodOverride: "COD", paymentStatus: "PENDING" }), { kind: "COLLECT", amountMinor: 250000n });
  assert.equal(collectionFor({ ...base, paymentMethod: "COD", paymentMethodOverride: "PREPAID", paymentStatus: "PENDING" }).kind, "UNCONFIRMED");
  assert.equal(effectiveMethod({ paymentMethod: "UNKNOWN", paymentMethodOverride: "bogus" }), "UNKNOWN");
});
test("partially paid COD collects the outstanding remainder, and stops when it is not known", () => {
  assert.deepEqual(collectionFor({ ...base, paymentMethod: "COD", paymentStatus: "PARTIALLY_PAID", outstandingMinor: 100050n }), { kind: "COLLECT", amountMinor: 100050n });
  assert.equal(collectionFor({ ...base, paymentMethod: "COD", paymentStatus: "PARTIALLY_PAID" }).kind, "UNCONFIRMED");
  assert.deepEqual(collectionFor({ ...base, paymentMethod: "COD", paymentStatus: "PENDING", outstandingMinor: 0n }), { kind: "PAID" });
  assert.equal(collectionFor({ ...base, paymentMethod: "COD", paymentStatus: "PENDING", outstandingMinor: 250001n }).kind, "UNCONFIRMED");
});
test("outstanding rules: exact remainder, equal to total, negative and above total", () => {
  assert.deepEqual(collectionFor({ ...base, paymentMethod: "COD", paymentStatus: "PARTIALLY_PAID", outstandingMinor: 150000n }), { kind: "COLLECT", amountMinor: 150000n });
  assert.deepEqual(collectionFor({ ...base, paymentMethod: "COD", paymentStatus: "PARTIALLY_PAID", outstandingMinor: 0n }), { kind: "PAID" });
  assert.deepEqual(collectionFor({ ...base, paymentMethod: "COD", paymentStatus: "PENDING", outstandingMinor: 250000n }), { kind: "COLLECT", amountMinor: 250000n });
  assert.equal(collectionFor({ ...base, paymentMethod: "COD", paymentStatus: "PARTIALLY_PAID", outstandingMinor: null }).kind, "UNCONFIRMED");
  assert.equal(collectionFor({ ...base, paymentMethod: "COD", paymentStatus: "PARTIALLY_PAID", outstandingMinor: 250001n }).kind, "UNCONFIRMED");
  assert.equal(collectionFor({ ...base, paymentMethod: "COD", paymentStatus: "PENDING", outstandingMinor: -1n }).kind, "UNCONFIRMED");
  assert.deepEqual(codToCollect({ ...base, name: "#9", paymentMethod: "COD", paymentStatus: "PARTIALLY_PAID", outstandingMinor: 150000n }), { codMinor: 150000n });
});
test("codToCollect never returns zero for an unconfirmed order", () => {
  assert.deepEqual(codToCollect({ ...base, name: "#1002", paymentMethod: "UNKNOWN", paymentStatus: "PENDING" }), { error: unconfirmedMessage("#1002") });
  assert.deepEqual(codToCollect({ ...base, name: "#1", paymentMethod: "UNKNOWN", paymentStatus: "PAID" }), { codMinor: 0n });
  assert.deepEqual(codToCollect({ ...base, name: "#1", paymentMethod: "COD", paymentStatus: "PENDING" }), { codMinor: 250000n });
  assert.match(unconfirmedMessage("#1002"), /Payment method not confirmed for #1002\. Mark it as COD or prepaid on Orders first\./);
});
