import assert from "node:assert/strict";
import { test } from "node:test";
import {
  courierTrackingLink, readableTextColor, renderableBrand, trackingStepper, validateBrand,
} from "../app/services/tracking-brand";

const valid = {
  displayName: "Shop", logoUrl: "https://cdn.example.com/logo.png", primaryColor: "#AABBCC",
  supportWhatsapp: "+92 300-1234567", supportEmail: "help@example.com", message: "Thanks",
  showCourierName: true, showTimeline: false, upsellUrl: "https://example.com/shop",
};

test("accepts a valid brand and normalises it", () => {
  const result = validateBrand(valid);
  assert.ok(result.ok);
  assert.equal(result.brand.primaryColor, "#aabbcc");
  assert.equal(result.brand.supportWhatsapp, "923001234567");
  assert.equal(result.brand.showTimeline, false);
});

test("rejects unsafe urls, colours and long messages", () => {
  for (const bad of [
    { logoUrl: "http://example.com/a.png" }, { logoUrl: "javascript:alert(1)" }, { logoUrl: "https://user:pw@example.com/a.png" },
    { logoUrl: "https://127.0.0.1/a.png" }, { logoUrl: "https://localhost/a.png" }, { upsellUrl: "data:text/html,x" },
    { primaryColor: "red" }, { primaryColor: "#fff" }, { primaryColor: "#123456; background:url(x)" },
    { supportWhatsapp: "abc" }, { supportWhatsapp: "123" }, { supportEmail: "a@b" }, { supportEmail: "<x>@e.com" },
    { message: "x".repeat(281) }, { displayName: "" }, { displayName: "x".repeat(81) },
  ]) {
    const result = validateBrand({ ...valid, ...bad });
    assert.equal(result.ok, false, JSON.stringify(bad));
  }
  assert.ok(validateBrand({ ...valid, message: "x".repeat(280) }).ok);
});

test("optional fields may be blank", () => {
  const result = validateBrand({ displayName: "Shop", showCourierName: false, showTimeline: false });
  assert.ok(result.ok);
  assert.equal(result.brand.logoUrl, null);
  assert.equal(result.brand.primaryColor, "#315d47");
});

test("stored values that fail validation fall back to safe defaults", () => {
  const brand = renderableBrand({ ...valid, primaryColor: "red; x" }, "Fallback Store");
  assert.equal(brand.displayName, "Fallback Store");
  assert.equal(brand.logoUrl, null);
  assert.equal(renderableBrand(null, "S").primaryColor, "#315d47");
});

test("stepper maps forward statuses", () => {
  assert.deepEqual(trackingStepper("BOOKED").current, 0);
  assert.equal(trackingStepper("DISPATCHED").current, 1);
  assert.equal(trackingStepper("IN_TRANSIT").current, 1);
  assert.equal(trackingStepper("OUT_FOR_DELIVERY").current, 2);
  assert.equal(trackingStepper("DELIVERED").current, 3);
  assert.deepEqual(trackingStepper("DELIVERED").steps, ["Booked", "In transit", "Out for delivery", "Delivered"]);
});

test("stepper shows exceptions and the returned path", () => {
  const failed = trackingStepper("DELIVERY_FAILED");
  assert.equal(failed.current, 2);
  assert.ok(failed.note);
  const back = trackingStepper("RETURN_IN_TRANSIT");
  assert.equal(back.returning, true);
  assert.equal(back.steps[3], "Returned");
  assert.equal(trackingStepper("RETURNED").current, 3);
  assert.equal(trackingStepper("UNKNOWN").current, 0);
});

test("courier link template", () => {
  assert.equal(courierTrackingLink("https://c.example/t?id={tracking}", "AB 12"), "https://c.example/t?id=AB%2012");
  assert.equal(courierTrackingLink("http://c.example/t?id={tracking}", "1"), null);
  assert.equal(courierTrackingLink("", "1"), null);
});

test("readable text colour", () => {
  assert.equal(readableTextColor("#ffffff"), "#1a1a1a");
  assert.equal(readableTextColor("#000000"), "#ffffff");
});
