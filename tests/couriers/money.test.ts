import assert from "node:assert/strict";
import test from "node:test";
import { minorToDecimalString, minorToWholeRupees } from "../../app/services/couriers/money";

test("minor units convert to the decimal string couriers document", () => {
  assert.equal(minorToDecimalString(125099n, "PKR"), "1250.99");
  assert.equal(minorToDecimalString(5n, "PKR"), "0.05");
  assert.equal(minorToDecimalString(0n, "PKR"), "0.00");
  assert.equal(minorToDecimalString(125000n, "PKR"), "1250.00");
  assert.equal(minorToDecimalString(1200n, "JPY"), "1200");
  assert.throws(() => minorToDecimalString(-1n, "PKR"), /negative/);
  assert.throws(() => minorToDecimalString(1n, "XXX"), /cannot book amounts/);
});

test("whole-rupee couriers reject paisa instead of rounding", () => {
  assert.equal(minorToWholeRupees(125000n, "PKR"), 1250);
  assert.equal(minorToWholeRupees(0n, "PKR"), 0);
  assert.throws(() => minorToWholeRupees(125099n, "PKR"), /whole-rupee/);
  assert.throws(() => minorToWholeRupees(1n, "PKR"), /whole-rupee/);
  assert.throws(() => minorToWholeRupees(10n ** 30n, "PKR"), /too large/);
});
