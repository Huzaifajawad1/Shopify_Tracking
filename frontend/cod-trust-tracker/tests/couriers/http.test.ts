import assert from "node:assert/strict";
import test from "node:test";
import { CourierHttp, CourierRequestError, cleanReference } from "../../app/services/couriers/http.server";

const base = "https://api.example.test/v1/";

test("requests refuse redirects, send fixed headers, and keep credentials out of errors", async () => {
  const seen: { url: string; init?: RequestInit }[] = [];
  const http = new CourierHttp("Fixture", base, async (input, init) => {
    seen.push({ url: String(input), init });
    return Response.json({ ok: true });
  }, { token: "super-secret-token" });
  assert.deepEqual(await http.json({ path: "orders/1" }), { ok: true });
  assert.equal(seen[0].url, "https://api.example.test/v1/orders/1");
  assert.equal(seen[0].init?.redirect, "error");
  assert.equal(new Headers(seen[0].init?.headers).get("token"), "super-secret-token");
  assert.ok(seen[0].init?.signal);

  const failing = new CourierHttp("Fixture", base, async () => { throw new TypeError("fetch failed super-secret-token"); }, { token: "super-secret-token" });
  await assert.rejects(failing.json({ path: "x" }), (error: unknown) => {
    assert.ok(error instanceof CourierRequestError);
    assert.equal(error.ambiguous, true);
    assert.equal(error.message, "Fixture is unreachable. Check the connection and try again.");
    assert.ok(!error.message.includes("super-secret-token"));
    return true;
  });
});

test("POST sends JSON and statuses map to provider-named messages", async () => {
  let body = "";
  const ok = new CourierHttp("Fixture", base, async (_input, init) => {
    body = String(init?.body);
    assert.equal(init?.method, "POST");
    assert.equal(new Headers(init?.headers).get("content-type"), "application/json");
    return Response.json({});
  });
  await ok.json({ path: "book", json: { a: 1 } });
  assert.equal(body, '{"a":1}');

  const status = (code: number) => new CourierHttp("Fixture", base, async () => new Response("secret detail", { status: code }));
  await assert.rejects(status(401).json({ path: "x" }), { message: "Fixture did not authorize this merchant account." });
  await assert.rejects(status(404).json({ path: "x" }), /could not find this record/);
  await assert.rejects(status(429).json({ path: "x" }), /rate limiting/);
  await assert.rejects(status(400).json({ path: "x" }), (error: unknown) => error instanceof CourierRequestError && !error.ambiguous);
  await assert.rejects(status(502).json({ path: "x" }), (error: unknown) => error instanceof CourierRequestError && error.ambiguous);
});

test("responses above the size limit, unreadable JSON and non-PDF labels are rejected", async () => {
  const big = new CourierHttp("Fixture", base, async () => new Response("x".repeat(100)));
  await assert.rejects(big.bytes({ path: "x", limit: 50 }), /above the supported size/);
  const html = new CourierHttp("Fixture", base, async () => new Response("<html>"));
  await assert.rejects(html.json({ path: "x" }), /unreadable response/);
  await assert.rejects(html.pdf({ path: "x" }), /did not return a PDF label/);
  const pdf = new CourierHttp("Fixture", base, async () => new Response("%PDF-1.4 body"));
  assert.equal(Buffer.from(await pdf.pdf({ path: "x" })).toString().startsWith("%PDF-"), true);
});

test("paths cannot leave the courier API", async () => {
  const http = new CourierHttp("Fixture", base, async () => Response.json({}));
  await assert.rejects(http.json({ path: "https://evil.test/steal" }), /left the courier API/);
  await assert.rejects(http.json({ path: "/other/path" }), /left the courier API/);
});

test("cleanReference accepts safe numbers and short strings only", () => {
  assert.equal(cleanReference(12), "12");
  assert.equal(cleanReference("  abc "), "abc");
  assert.equal(cleanReference("x".repeat(121)), null);
  assert.equal(cleanReference({}), null);
});
