import assert from "node:assert/strict";
import test from "node:test";
import {
  RiderInputError, allowedRiderActions, canReassign, checkCollection, failureNote, isActiveParcel,
  karachiDayStart, mapsLink, outstandingCash, parseCollectedRupees, phoneHint, requireNonce, riderName,
  selfTrackingReference, telLink, tokenExpiry, tokenIsLive, whatsappShareLink,
} from "../app/services/riders/rules";
import { generateToken, hashToken, isTokenShape, verifyToken } from "../app/services/riders/tokens.server";

test("tokens are 32 random bytes, hashed with SHA-256 and verified in constant time", () => {
  const token = generateToken();
  assert.equal(token.length, 43);
  assert.ok(isTokenShape(token));
  assert.notEqual(token, generateToken());
  const hash = hashToken(token);
  assert.match(hash, /^[0-9a-f]{64}$/);
  assert.ok(!hash.includes(token));
  assert.ok(verifyToken(token, hash));
  assert.ok(!verifyToken(generateToken(), hash));
  assert.ok(!verifyToken("short", hash));
  assert.ok(!verifyToken(token, "nothex"));
  assert.ok(!verifyToken(token.slice(0, 42) + (token.endsWith("A") ? "B" : "A"), hash));
});

test("link lifetime defaults to 24 hours, caps at 48 hours and expires or revokes", () => {
  const now = new Date("2026-12-01T00:00:00Z");
  assert.equal(tokenExpiry(now).toISOString(), "2026-12-02T00:00:00.000Z");
  assert.equal(tokenExpiry(now, 48).toISOString(), "2026-12-03T00:00:00.000Z");
  for (const hours of [0, 49, 1.5, Number.NaN]) assert.throws(() => tokenExpiry(now, hours), RiderInputError);
  const expiresAt = new Date(now.getTime() + 1000);
  assert.ok(tokenIsLive({ expiresAt, revokedAt: null }, now));
  assert.ok(!tokenIsLive({ expiresAt, revokedAt: now }, now));
  assert.ok(!tokenIsLive({ expiresAt, revokedAt: null }, expiresAt));
});

test("rupee amounts parse exactly to minor units and zero is allowed", () => {
  assert.equal(parseCollectedRupees("1250"), 125000n);
  assert.equal(parseCollectedRupees("1,250.5"), 125050n);
  assert.equal(parseCollectedRupees("Rs 1250.99"), 125099n);
  assert.equal(parseCollectedRupees("0"), 0n);
  assert.equal(parseCollectedRupees("0.07"), 7n);
  for (const bad of ["", "-5", "12.345", "1e3", "12,50", "abc", "1.", "99999999999"]) {
    assert.throws(() => parseCollectedRupees(bad), RiderInputError, bad);
  }
});

test("collected cash must equal the expected COD or carry a reason", () => {
  assert.deepEqual(checkCollection(125099n, 125099n, ""), { shortfallReason: null });
  assert.throws(() => checkCollection(125099n, 125000n, ""), /Expected Rs 1,250.99/);
  assert.deepEqual(checkCollection(125099n, 100000n, "  customer   short "), { shortfallReason: "customer short" });
  assert.throws(() => checkCollection(100n, 200n, "x".repeat(201)), RiderInputError);
});

test("outstanding cash is delivered collections minus handovers", () => {
  assert.equal(outstandingCash([], []), 0n);
  assert.equal(outstandingCash([100000n, 25050n], [50000n]), 75050n);
  assert.equal(outstandingCash([100n], [100n]), 0n);
});

test("allowed rider actions follow the shipment status", () => {
  assert.deepEqual(allowedRiderActions("BOOKED"), ["OUT_FOR_DELIVERY"]);
  assert.deepEqual(allowedRiderActions("DELIVERY_FAILED"), ["OUT_FOR_DELIVERY"]);
  assert.deepEqual(allowedRiderActions("OUT_FOR_DELIVERY"), ["DELIVERED", "FAILED"]);
  for (const status of ["DELIVERED", "RETURNED", "VOIDED", "RETURN_IN_TRANSIT", "NOPE"]) {
    assert.deepEqual(allowedRiderActions(status), [], status);
    assert.ok(!isActiveParcel(status));
  }
});

test("reassignment is allowed only before out for delivery", () => {
  assert.ok(canReassign("BOOKED"));
  assert.ok(canReassign("DELIVERY_FAILED"));
  assert.ok(!canReassign("OUT_FOR_DELIVERY"));
  assert.ok(!canReassign("DELIVERED"));
});

test("helpers keep only a phone hint, build references and links", () => {
  assert.equal(phoneHint("+92 300 1234567"), "67");
  assert.equal(phoneHint("7"), "");
  assert.equal(selfTrackingReference(12), "SELF-12");
  assert.equal(riderName("  Ali   Raza "), "Ali Raza");
  assert.throws(() => riderName("A"), RiderInputError);
  assert.equal(telLink("+92 300-1234567"), "tel:+923001234567");
  assert.equal(telLink(""), null);
  assert.equal(mapsLink(["12 Road", "Karachi"]), "https://www.google.com/maps/search/?api=1&query=12%20Road%2C%20Karachi");
  assert.equal(mapsLink([null, " "]), null);
  assert.ok(whatsappShareLink("a b").startsWith("https://wa.me/?text=a%20b"));
  assert.equal(failureNote("Ali", "WRONG_ADDRESS", " gate closed "), "Rider Ali: Wrong address - gate closed");
  assert.throws(() => requireNonce("nope"), RiderInputError);
  assert.equal(requireNonce("0F8FAD5B-D9CB-469F-A165-70867728950E"), "0f8fad5b-d9cb-469f-a165-70867728950e");
});

test("Karachi day starts at 19:00 UTC the previous day", () => {
  assert.equal(karachiDayStart(new Date("2026-12-01T10:00:00Z")).toISOString(), "2026-11-30T19:00:00.000Z");
  assert.equal(karachiDayStart(new Date("2026-12-01T20:00:00Z")).toISOString(), "2026-12-01T19:00:00.000Z");
});
