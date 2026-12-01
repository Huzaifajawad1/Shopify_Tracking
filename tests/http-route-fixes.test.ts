import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { env } from "node:process";
import { test } from "node:test";
import { BodyTooLargeError, limitedFormData, readLimitedBody } from "../app/services/http/limited-form-data.server";
import { financeReadPermission } from "../app/services/http/finance-read";
import { hasStorePermission, type StoreRole } from "../app/services/store-roles";

const stream = (chunks: Uint8Array[]) => new ReadableStream<Uint8Array>({
  start(controller) { for (const chunk of chunks) controller.enqueue(chunk); controller.close(); },
});
// Chunked upload: a streamed body with no Content-Length header.
const chunked = (chunks: Uint8Array[], headers: Record<string, string> = {}) =>
  new Request("http://localhost/x", { method: "POST", headers, body: stream(chunks), duplex: "half" } as RequestInit);

test("limited body: under, at and over the cap, with no Content-Length", async () => {
  const chunk = new Uint8Array(40).fill(1);
  assert.equal((await readLimitedBody(chunked([chunk, chunk]), 100)).length, 80);
  assert.equal((await readLimitedBody(chunked([chunk, chunk, new Uint8Array(20)]), 100)).length, 100);
  await assert.rejects(readLimitedBody(chunked([chunk, chunk, new Uint8Array(21)]), 100), BodyTooLargeError);
});

test("limited body: an honest or lying Content-Length over the cap is refused", async () => {
  const big = new Request("http://localhost/x", { method: "POST", headers: { "content-length": "5000" }, body: new Uint8Array(10) });
  await assert.rejects(readLimitedBody(big, 100), BodyTooLargeError);
  // A small declared length cannot hide a large chunked body.
  const liar = chunked([new Uint8Array(200)], { "content-length": "10" });
  await assert.rejects(readLimitedBody(liar, 100), BodyTooLargeError);
});

test("limitedFormData parses multipart within the cap and refuses it over the cap", async () => {
  const form = new FormData();
  form.set("intent", "upload_logo");
  form.set("logo", new File([new Uint8Array(500).fill(7)], "logo.png", { type: "image/png" }));
  const source = new Request("http://localhost/x", { method: "POST", body: form });
  const bytes = new Uint8Array(await source.clone().arrayBuffer());
  const type = source.headers.get("content-type") ?? "";
  const parsed = await limitedFormData(chunked([bytes], { "content-type": type }), bytes.length + 10);
  assert.equal(parsed.get("intent"), "upload_logo");
  assert.equal((parsed.get("logo") as File).size, 500);
  await assert.rejects(limitedFormData(chunked([bytes], { "content-type": type }), 200), BodyTooLargeError);
});

test("khata, expenses and invoices pages need the finance permission", () => {
  for (const role of ["VIEWER", "WAREHOUSE", "SUPPORT", "OPERATIONS", "PENDING"] as StoreRole[]) {
    assert.equal(hasStorePermission(role, financeReadPermission), false, role);
  }
  for (const role of ["FINANCE", "OWNER"] as StoreRole[]) assert.equal(hasStorePermission(role, financeReadPermission), true, role);
  const routes = readdirSync("app/routes").filter((name) => /^app\.(khata|expenses|invoices)/.test(name));
  assert.ok(routes.length >= 8);
  for (const name of routes) {
    const source = readFileSync(`app/routes/${name}`, "utf8");
    assert.doesNotMatch(source, /requireStore\(request(, "view")?\)/, `${name} must not allow view-only roles`);
  }
});

test("language toggle offers the store default", () => {
  assert.match(readFileSync("app/components/language-toggle.tsx", "utf8"), /value="default"/);
});

test("public statement limiter: malformed tokens write nothing; IP is keyed", { skip: env.RUN_FINANCE_DB_TEST !== "1" }, async () => {
  const { default: db } = await import("../app/db.server");
  const { checkStatementRate, STATEMENT_LIMITS } = await import("../app/services/http/statement-limit.server");
  const before = await db.rateLimitBucket.count({ where: { scope: { startsWith: "statement-share" } } });
  assert.equal(await checkStatementRate(new Headers(), "not-a-token", 1), null);
  assert.equal(await checkStatementRate(new Headers(), "x".repeat(5000), 1), null);
  assert.equal(await db.rateLimitBucket.count({ where: { scope: { startsWith: "statement-share" } } }), before);
  const token = "A".repeat(43);
  const headers = new Headers({ "x-forwarded-for": `10.9.8.${Math.floor(Math.random() * 200)}` });
  const first = await checkStatementRate(headers, token, 1, new Date("2026-12-02T10:00:00Z"));
  assert.equal(first?.allowed, true);
  assert.equal(first?.limit, STATEMENT_LIMITS.token.limit);
  const keys = (await db.rateLimitBucket.findMany({ where: { scope: { startsWith: "statement-share" } }, select: { key: true } })).map((row) => row.key);
  assert.ok(keys.every((key) => !key.includes(token)));
  await db.rateLimitBucket.deleteMany({ where: { scope: { startsWith: "statement-share" } } });
});
