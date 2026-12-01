import assert from "node:assert/strict";
import { test } from "node:test";
import { codOverrideCeiling, collectionFor, codToCollect } from "../app/services/cod-amount";
import { rupeesToMinor } from "../app/services/couriers/booking-preferences.server";

const base = { paymentMethod: "COD", paymentStatus: "PENDING", totalMinor: 250000n } as const;

test("a COD override replaces the outstanding amount through collectionFor", () => {
  assert.deepEqual(collectionFor({ ...base, codOverrideMinor: 100000n }), { kind: "COLLECT", amountMinor: 100000n });
  assert.deepEqual(collectionFor({ ...base, outstandingMinor: 150000n, codOverrideMinor: 120000n }), { kind: "COLLECT", amountMinor: 120000n });
  assert.deepEqual(codToCollect({ ...base, name: "#1", codOverrideMinor: 5000n }), { codMinor: 5000n });
});

test("a zero override is treated as paid, and an override above the ceiling is refused", () => {
  assert.deepEqual(collectionFor({ ...base, codOverrideMinor: 0n }), { kind: "PAID" });
  assert.equal(collectionFor({ ...base, outstandingMinor: 150000n, codOverrideMinor: 150001n }).kind, "UNCONFIRMED");
  assert.equal(collectionFor({ ...base, codOverrideMinor: 250001n }).kind, "UNCONFIRMED");
  assert.equal(collectionFor({ ...base, codOverrideMinor: -1n }).kind, "UNCONFIRMED");
  assert.equal(codOverrideCeiling({ totalMinor: 250000n, outstandingMinor: 150000n }), 150000n);
  assert.equal(codOverrideCeiling({ totalMinor: 250000n, outstandingMinor: null }), 250000n);
});

test("an override never rescues an unconfirmed method, a paid order, or an unknown part payment", () => {
  assert.equal(collectionFor({ ...base, paymentMethod: "UNKNOWN", codOverrideMinor: 100n }).kind, "UNCONFIRMED");
  assert.deepEqual(collectionFor({ ...base, paymentStatus: "PAID", codOverrideMinor: 100n }), { kind: "PAID" });
  assert.equal(collectionFor({ ...base, paymentStatus: "PARTIALLY_PAID", codOverrideMinor: 100n }).kind, "UNCONFIRMED");
});

test("rupees convert to integer minor units", () => {
  assert.equal(rupeesToMinor("1250.99"), 125099n);
  assert.equal(rupeesToMinor("1250.5"), 125050n);
  assert.equal(rupeesToMinor("0"), 0n);
  assert.throws(() => rupeesToMinor("12.345"), /rupees/);
  assert.throws(() => rupeesToMinor("-1"), /rupees/);
});
