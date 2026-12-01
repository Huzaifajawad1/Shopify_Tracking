import assert from "node:assert/strict";
import test from "node:test";
import { courierProviders, courierProvider, courierSignupLinks, isCourierProvider, trackingLink, settingKeys } from "../../app/services/couriers/providers";
import { courierProviders as legacy, courierProvider as legacyLookup } from "../../app/services/couriers/courier.interface";
import { adapterFactories, connectorFor } from "../../app/services/couriers/registry.server";

const allCapabilities = ["book", "cancel", "track", "label", "cities", "loadsheet", "payments"];
const required = [
  "POSTEX", "TCS", "LEOPARDS", "TRAX", "MP", "CALL_COURIER", "SWYFT", "BLUEEX", "DAEWOO", "PAKISTAN_POST", "COURIERX",
  "BLINKEX", "ACTIVE", "BOURAQ", "DARAZ_DEX", "DODELIVER", "AHL", "CITYLINE", "RUN", "DIGIDOKAAN", "ASAN", "DASTAQ", "SELF", "OTHER",
];

test("every required provider is registered with a well-formed entry", () => {
  for (const id of required) assert.ok(isCourierProvider(id), id);
  for (const [id, provider] of Object.entries(courierProviders)) {
    assert.ok(provider.name.trim(), `${id} name`);
    assert.ok(["official", "secondary", "none"].includes(provider.apiEvidence), `${id} evidence`);
    assert.ok(provider.trackingUrl === "" || provider.trackingUrl.includes("{tracking}"), `${id} tracking url`);
    const keys = new Set<string>();
    for (const field of provider.credentialFields) {
      assert.match(field.key, /^[A-Za-z][A-Za-z0-9]*$/, `${id} key`);
      assert.ok(field.label.trim(), `${id} label`);
      assert.equal(typeof field.secret, "boolean");
      assert.ok(!keys.has(field.key), `${id} duplicate ${field.key}`);
      keys.add(field.key);
      if (field.pattern) assert.doesNotThrow(() => new RegExp(field.pattern!));
    }
    for (const capability of provider.capabilities) assert.ok(allCapabilities.includes(capability), `${id} ${capability}`);
    for (const key of provider.settingsFields) assert.ok((settingKeys as readonly string[]).includes(key));
    // A provider with capabilities needs credentials, a source and a registered adapter.
    if (provider.capabilities.length) {
      assert.ok(provider.credentialFields.length > 0, `${id} credentials`);
      assert.notEqual(provider.apiEvidence, "none", `${id} evidence`);
      assert.ok(provider.sourceUrl, `${id} source`);
      assert.ok(adapterFactories[id as keyof typeof courierProviders], `${id} adapter`);
    }
  }
});

test("SELF and OTHER have no capabilities or credentials, and POSTEX keeps today's capabilities", () => {
  for (const id of ["SELF", "OTHER"] as const) {
    assert.deepEqual(courierProviders[id].capabilities, []);
    assert.deepEqual(courierProviders[id].credentialFields, []);
  }
  assert.deepEqual([...courierProviders.POSTEX.capabilities].sort(), ["book", "cancel", "cities", "label", "payments", "track"]);
});

test("compatibility exports and lookups", () => {
  assert.equal(legacy, courierProviders);
  assert.equal(legacyLookup("POSTEX").name, "PostEx");
  assert.equal(courierProvider("nope").name, "Other courier");
  assert.equal(isCourierProvider("constructor"), false);
  assert.ok(courierSignupLinks.every(({ provider }) => isCourierProvider(provider)));
  assert.equal(trackingLink("TRAX", "A 1"), "");
});

test("connectorFor sends providers without an adapter to the portal batch", () => {
  assert.throws(() => connectorFor({ id: "a", shop: "s", provider: "SWYFT", status: "ACTIVE", tokenCiphertext: "x" }), /portal batch/);
  assert.throws(() => connectorFor({ id: "a", shop: "s", provider: "SELF", status: "ACTIVE", tokenCiphertext: null }), /portal batch/);
  assert.throws(() => connectorFor({ id: "a", shop: "s", provider: "POSTEX", status: "PAUSED", tokenCiphertext: "x" }), /active courier account/);
});
