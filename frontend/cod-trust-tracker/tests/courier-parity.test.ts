import assert from "node:assert/strict";
import test from "node:test";
import {
  courierProvider, courierProviders, defaultTrackingIntervalMinutes, effectiveTrackingIntervalMinutes,
  isTrackingInterval, trackingIntervalOptions, trackingLink,
} from "../app/services/couriers/providers";
import { LabelInputError, validateLabelSettings, defaultLabelSettings } from "../app/services/labels/label-settings";
import { cleanLogoImage, logoDataUri, maxLogoBytes } from "../app/services/labels/logo-image";

const csvOnly = [
  "TRANZO", "INSTA_WORLD", "RIDER_TPL", "OSHI", "SMARTLANE", "ROCKET", "BARQ_RAFTAR", "ARTEX", "TING",
  "NCS", "RADIPO", "TQS", "SHOOTER", "DESHI", "SHIP_NOC", "FALCOMAIL", "BARQ_XPRESS", "COURIERX_NEXT",
] as const;

test("the 18 missing couriers are CSV-only registry entries", () => {
  for (const id of csvOnly) {
    const entry = courierProviders[id];
    assert.deepEqual(entry.capabilities, [], id);
    assert.equal(entry.apiEvidence, "none", id);
    assert.equal(entry.trackingUrl, "", id);
    assert.ok(entry.name, id);
    assert.match(id, /^[A-Z_]+$/);
  }
  assert.equal(courierProvider("OSHI").merchantPortal, "https://app.oshicourier.pk/login");
  assert.equal(trackingLink("TRANZO", "123"), "");
});

test("tracking intervals are 15, 30, 60 or 120 minutes, default 60", () => {
  assert.deepEqual([...trackingIntervalOptions], [15, 30, 60, 120]);
  assert.equal(defaultTrackingIntervalMinutes, 60);
  assert.ok(isTrackingInterval(30));
  assert.ok(!isTrackingInterval(45));
});

test("no courier is polled more often than every 30 minutes without a documented limit", () => {
  for (const id of Object.keys(courierProviders)) {
    assert.equal(effectiveTrackingIntervalMinutes(id, 15), 30, id);
    assert.equal(effectiveTrackingIntervalMinutes(id, 120), 120, id);
  }
});

// Minimal valid files built by hand.
const crcless = (type: string, data: number[]) => {
  const len = data.length;
  return [len >>> 24, (len >> 16) & 255, (len >> 8) & 255, len & 255, ...[...type].map((c) => c.charCodeAt(0)), ...data, 0, 0, 0, 0];
};
const png = (w: number, h: number, extra: number[][] = []) => new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  ...crcless("IHDR", [0, 0, w >> 8, w & 255, 0, 0, h >> 8, h & 255, 8, 2, 0, 0, 0]),
  ...extra.flat(),
  ...crcless("IDAT", [1, 2, 3]), ...crcless("IEND", []),
]);
const jpeg = (w: number, h: number, withExif: boolean) => new Uint8Array([
  0xff, 0xd8,
  ...(withExif ? [0xff, 0xe1, 0x00, 0x08, 69, 120, 105, 102, 0, 0] : []),
  0xff, 0xc0, 0x00, 0x0b, 8, h >> 8, h & 255, w >> 8, w & 255, 1, 1, 0x11, 0,
  0xff, 0xda, 0x00, 0x08, 1, 1, 0, 0, 63, 0, 9, 9, 0xff, 0xd9,
]);

test("PNG logo: accepted, text chunk stripped, dimensions read", () => {
  const clean = cleanLogoImage(png(200, 100, [crcless("tEXt", [65, 0, 66])]));
  assert.equal(clean.contentType, "image/png");
  assert.deepEqual([clean.width, clean.height], [200, 100]);
  assert.equal(Buffer.from(clean.bytes).includes(Buffer.from("tEXt")), false);
  assert.ok(logoDataUri(clean.contentType, clean.bytes).startsWith("data:image/png;base64,"));
});

test("JPEG logo: accepted and EXIF segment stripped", () => {
  const clean = cleanLogoImage(jpeg(300, 150, true));
  assert.equal(clean.contentType, "image/jpeg");
  assert.deepEqual([clean.width, clean.height], [300, 150]);
  assert.equal(Buffer.from(clean.bytes).includes(Buffer.from("Exif")), false);
  assert.ok(clean.bytes.length < jpeg(300, 150, true).length);
});

test("logo rejections: SVG, wrong bytes, oversize, too many pixels, animation, damage", () => {
  const reject = (bytes: Uint8Array, pattern: RegExp) => assert.throws(() => cleanLogoImage(bytes), (e: unknown) => e instanceof LabelInputError && pattern.test(e.message));
  reject(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>1</script></svg>'), /SVG/);
  reject(new TextEncoder().encode("GIF89a....."), /PNG or JPEG/);
  reject(new Uint8Array(0), /Choose/);
  reject(new Uint8Array(maxLogoBytes + 1), /200 KB/);
  reject(png(1001, 10), /1000/);
  reject(jpeg(10, 1001, false), /1000/);
  reject(png(10, 10, [crcless("acTL", [0, 0, 0, 1, 0, 0, 0, 0])]), /Animated/);
  reject(png(10, 10).subarray(0, 40), /damaged/);
});

test("a PNG named like an image but carrying SVG text is not accepted", () => {
  assert.throws(() => cleanLogoImage(new TextEncoder().encode("<?xml version='1.0'?><svg/>")), LabelInputError);
});

test("label settings accept an uploaded logo in place of an address", () => {
  const input = { ...defaultLabelSettings, showLogo: true, logoDataUri: "data:image/png;base64,AA==" };
  assert.throws(() => validateLabelSettings(input), LabelInputError);
  const saved = validateLabelSettings(input, true);
  assert.equal("logoDataUri" in saved, false);
});
