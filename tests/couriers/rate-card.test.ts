import assert from "node:assert/strict";
import test from "node:test";
import { CourierInvoiceError } from "../../app/services/courier-invoices";
import {
  bpsToPercentText, checkFreight, expectedFreight, isSameCity, parsePercentToBps, parseSlabText, roundHalfUp, slabsToText, summarizeFreight,
  type RateCard,
} from "../../app/services/courier-invoices-rate-card";

const slabs = [...parseSlabText("500 = 180\n1000 = 250\n2000 = 400.50", "ALL")];
const card = (extra: Partial<RateCard> = {}): RateCard => ({
  codFeeBps: 0, codFeeMinMinor: 0n, fuelSurchargeBps: 0, toleranceMinor: 1000n, slabs, ...extra,
});
const input = (weightGrams: number, codMinor = 0n, sameCity: boolean | null = null) => ({ weightGrams, codMinor, sameCity });
const freight = (c: RateCard, i: ReturnType<typeof input>) => {
  const result = expectedFreight(c, i);
  assert.ok(result.ok, "expected a price");
  return result;
};

test("slab boundaries: a weight equal to the limit uses that slab, one gram more uses the next", () => {
  assert.equal(freight(card(), input(1)).freightMinor, 18000n);
  assert.equal(freight(card(), input(500)).freightMinor, 18000n);
  assert.equal(freight(card(), input(501)).freightMinor, 25000n);
  assert.equal(freight(card(), input(1000)).freightMinor, 25000n);
  assert.equal(freight(card(), input(2000)).freightMinor, 40050n);
  const heavy = expectedFreight(card(), input(2001));
  assert.equal(heavy.ok, false);
  assert.equal(expectedFreight(card(), input(0)).ok, false);
});

test("COD fee is a percentage rounded half up per line with a minimum, and only on cash parcels", () => {
  const c = card({ codFeeBps: 250, codFeeMinMinor: 5000n });
  // 2.5% of Rs 1,000 = Rs 25 but the minimum is Rs 50.
  assert.equal(freight(c, input(500, 100000n)).codFeeMinor, 5000n);
  // 2.5% of Rs 4,000 = Rs 100.
  assert.equal(freight(c, input(500, 400000n)).codFeeMinor, 10000n);
  // 2.5% of 2,020 paisa = 50.5 paisa, so the half rounds up to 51; the minimum then does not apply.
  assert.equal(freight(card({ codFeeBps: 250 }), input(500, 2020n)).codFeeMinor, 51n);
  assert.equal(freight(c, input(500, 0n)).codFeeMinor, 0n, "prepaid parcels carry no COD fee");
  assert.equal(freight(card({ codFeeMinMinor: 3000n }), input(500, 100000n)).codFeeMinor, 3000n, "a minimum alone applies");
  assert.equal(freight(card(), input(500, 100000n)).codFeeMinor, 0n);
});

test("fuel surcharge applies to freight only and rounds half up", () => {
  const c = card({ fuelSurchargeBps: 1250, codFeeBps: 100 });
  const result = freight(c, input(500, 100000n));
  assert.equal(result.fuelMinor, 2250n); // 12.5% of Rs 180
  assert.equal(result.codFeeMinor, 1000n);
  assert.equal(result.expectedMinor, 18000n + 1000n + 2250n);
  // 18001 * 1 bp is 1.8001 -> 2; 5000 * 1 bp = 0.5 -> 1 (half up)
  assert.equal(roundHalfUp(5000n, 10000n), 1n);
  assert.equal(roundHalfUp(4999n, 10000n), 0n);
  assert.equal(roundHalfUp(15000n, 10000n), 2n);
  assert.throws(() => roundHalfUp(-1n, 10n), CourierInvoiceError);
});

test("tolerance: flagged only when the gap is greater than the tolerance, in either direction", () => {
  const c = card();
  assert.equal(checkFreight(c, input(500), 18000n).status, "OK");
  assert.equal(checkFreight(c, input(500), 19000n).status, "OK", "exactly Rs 10 over is inside the default tolerance");
  assert.equal(checkFreight(c, input(500), 17000n).status, "OK");
  const over = checkFreight(c, input(500), 19001n);
  assert.equal(over.status, "OVERCHARGED");
  assert.equal(over.status === "OVERCHARGED" && over.differenceMinor, 1001n);
  const under = checkFreight(c, input(500), 16999n);
  assert.equal(under.status, "UNDERCHARGED");
  assert.equal(under.status === "UNDERCHARGED" && under.differenceMinor, -1001n);
  assert.equal(checkFreight(card({ toleranceMinor: 0n }), input(500), 18001n).status, "OVERCHARGED");
  assert.equal(checkFreight(card({ toleranceMinor: 5000n }), input(500), 22000n).status, "OK");
});

test("same-city and other-city tables, with the all-cities table as a fallback", () => {
  const zoned = card({ slabs: [...parseSlabText("500 = 120", "SAME_CITY"), ...parseSlabText("500 = 220", "OTHER_CITY")] });
  assert.equal(freight(zoned, input(500, 0n, true)).freightMinor, 12000n);
  assert.equal(freight(zoned, input(500, 0n, false)).freightMinor, 22000n);
  assert.equal(expectedFreight(zoned, input(500, 0n, null)).ok, false, "unknown city cannot pick a table");
  const mixed = card({ slabs: [...parseSlabText("500 = 120", "SAME_CITY"), ...parseSlabText("500 = 180", "ALL")] });
  assert.equal(freight(mixed, input(500, 0n, true)).zone, "SAME_CITY");
  assert.equal(freight(mixed, input(500, 0n, false)).zone, "ALL");
  assert.equal(isSameCity(" Lahore ", "lahore"), true);
  assert.equal(isSameCity("Lahore", "Karachi"), false);
  assert.equal(isSameCity("Lahore", null), null);
});

test("totals compare expected and charged over priced lines and count the rest as unchecked", () => {
  const c = card();
  const lines = [
    { chargedMinor: 18000n, check: checkFreight(c, input(500), 18000n) },
    { chargedMinor: 30000n, check: checkFreight(c, input(500), 30000n) },
    { chargedMinor: 9999n, check: checkFreight(c, input(9000), 9999n) },
  ];
  const totals = summarizeFreight(lines);
  assert.deepEqual(totals, {
    checkedLines: 2, uncheckedLines: 1, flaggedLines: 1, expectedMinor: 36000n, chargedMinor: 48000n, differenceMinor: 12000n,
  });
});

test("rate text parsing: slabs, percentages and round trips", () => {
  assert.deepEqual(parseSlabText("1000, 250.5\n500: 180\n", "ALL").map((s) => [s.upToGrams, s.freightMinor]), [[500, 18000n], [1000, 25050n]]);
  assert.equal(slabsToText(slabs, "ALL"), "500 = 180\n1000 = 250\n2000 = 400.50");
  for (const bad of ["abc", "500", "500 = x", "0 = 10", "500 = 10\n500 = 20", "500 = 1.234", "500 = -5"]) {
    assert.throws(() => parseSlabText(bad, "ALL"), CourierInvoiceError, bad);
  }
  assert.equal(parsePercentToBps("2.5", "x"), 250);
  assert.equal(parsePercentToBps("2.5%", "x"), 250);
  assert.equal(parsePercentToBps("0.05", "x"), 5);
  assert.equal(parsePercentToBps("", "x"), 0);
  assert.equal(parsePercentToBps("100", "x"), 10000);
  for (const bad of ["100.01", "-1", "2.555", "abc"]) assert.throws(() => parsePercentToBps(bad, "x"), CourierInvoiceError, bad);
  assert.equal(bpsToPercentText(250), "2.5");
  assert.equal(bpsToPercentText(5), "0.05");
  assert.equal(bpsToPercentText(1200), "12");
});
