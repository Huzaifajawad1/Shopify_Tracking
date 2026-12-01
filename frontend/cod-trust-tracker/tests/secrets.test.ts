import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import { env } from "node:process";
import { test } from "node:test";

test("protected references use a derived HMAC key, stable and different from the raw key", async () => {
  const previous = env.OPERATIONS_ENCRYPTION_KEY;
  const raw = randomBytes(32);
  env.OPERATIONS_ENCRYPTION_KEY = raw.toString("base64");
  try {
    const { protectedReference, sealSecret, openSecret } = await import("../app/services/secrets.server");
    const first = protectedReference("03001234567", "ctx");
    assert.equal(first, protectedReference("03001234567", "ctx"));
    assert.notEqual(first, protectedReference("03001234567", "other"));
    const legacy = createHmac("sha256", raw).update(JSON.stringify(["lookup-v1", "ctx", "03001234567"])).digest("hex");
    assert.notEqual(first, legacy);
    assert.equal(openSecret(sealSecret("token", "bind"), "bind"), "token");
  } finally {
    if (previous === undefined) delete env.OPERATIONS_ENCRYPTION_KEY; else env.OPERATIONS_ENCRYPTION_KEY = previous;
  }
});
