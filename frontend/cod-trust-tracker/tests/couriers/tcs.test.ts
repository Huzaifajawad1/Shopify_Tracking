import assert from "node:assert/strict";
import test from "node:test";
import { TcsConnector } from "../../app/services/couriers/adapters/tcs.server";
import { CourierRequestError } from "../../app/services/couriers/http.server";
import { courierProviders } from "../../app/services/couriers/providers";

const credentials = {
  bearerToken: "bearer-secret-token", username: "ecom-user", password: "ecom-pass-1",
  customerNo: "C100",
};

type Call = { url: URL; auth: string | null };

function connector(respond: (call: Call) => Response, creds: Record<string, string> = credentials) {
  const calls: Call[] = [];
  const fake = (async (input: URL | string, init?: RequestInit) => {
    const call = { url: new URL(String(input)), auth: new Headers(init?.headers).get("authorization") };
    calls.push(call);
    return respond(call);
  }) as typeof fetch;
  return { calls, tcs: new TcsConnector(creds, fake) };
}

const ecomToken = (call: Call) => call.url.pathname.endsWith("authentication/token")
  ? Response.json({ accesstoken: "ecom-token-1", expiry: "x" }) : undefined;

test("TCS asks for credentials used by label and payment operations", () => {
  const entry = courierProviders.TCS;
  assert.equal(entry.apiEvidence, "secondary");
  assert.deepEqual([...entry.capabilities], ["label", "payments"]);
  assert.deepEqual(entry.credentialFields.map((field) => field.key), ["bearerToken", "clientId", "clientSecret", "username", "password", "customerNo"]);
  assert.match(entry.credentialFields.find((field) => field.key === "username")?.help ?? "", /Envio COD API/);
});

test("TCS signs in with both token layers", async () => {
  const { tcs, calls } = connector((call) => ecomToken(call)!);
  await tcs.checkConnection();
  assert.equal(calls[0].url.origin, "https://ociconnect.tcscourier.com");
  assert.equal(calls[0].auth, "Bearer bearer-secret-token");
  assert.equal(calls[0].url.searchParams.get("username"), "ecom-user");
});

test("TCS fetches the bearer token from client credentials when none is stored", async () => {
  const { tcs, calls } = connector((call) => call.url.pathname === "/auth/api/auth"
    ? Response.json({ result: { accessToken: "jwt-1", expiry: "x" } }) : ecomToken(call)!,
  { username: "u", password: "p", customerNo: "C", clientId: "cid", clientSecret: "csec" });
  await tcs.checkConnection();
  assert.equal(calls[1].auth, "Bearer jwt-1");
});

test("TCS payment status maps the Y flag and rows with space-separated keys", async () => {
  const { tcs, calls } = connector((call) => ecomToken(call) ?? Response.json({
    detail: [{ "cn by courier": "7001", "payment status": "Y", "amount paid": 2450, "payment date": "2026-11-20" }],
  }));
  const paid = await tcs.paymentStatus("7001");
  assert.deepEqual(paid, { settledByProvider: true, settlementDate: "2026-11-20", upfrontReference: null, reserveReference: null });
  const status = calls.find((call) => call.url.pathname.endsWith("Payment/status"))!;
  assert.equal(status.url.searchParams.get("cnno"), "7001");
  assert.equal(status.url.searchParams.get("accesstoken"), "ecom-token-1");
  const unpaid = connector((call) => ecomToken(call) ?? Response.json({ detail: [{ "cn by courier": "7001", "payment status": "N", "payment date": "2026-11-20" }] }));
  assert.equal((await unpaid.tcs.paymentStatus("7001")).settlementDate, null);
  const empty = connector((call) => ecomToken(call) ?? Response.json({ detail: [] }));
  assert.equal((await empty.tcs.paymentStatus("7001")).settledByProvider, false);
});

test("TCS rejects a mismatched consignment and a bad payment flag", async () => {
  const wrong = connector((call) => ecomToken(call) ?? Response.json({ detail: [{ "cn by courier": "9999", "payment status": "Y" }] }));
  await assert.rejects(wrong.tcs.paymentStatus("7001"), /different consignment/);
  const flag = connector((call) => ecomToken(call) ?? Response.json({ detail: [{ "cn by courier": "7001", "payment status": "?" }] }));
  await assert.rejects(flag.tcs.paymentStatus("7001"), /valid payment flag/);
});

test("TCS refreshes cached tokens once after an authorization failure", async () => {
  let paymentCalls = 0;
  const { tcs } = connector((call) => {
    const token = ecomToken(call);
    if (token) return token;
    paymentCalls += 1;
    return paymentCalls === 1 ? new Response("expired", { status: 401 })
      : Response.json({ detail: [{ "cn by courier": "7001", "payment status": "Y", "payment date": "d" }] });
  });
  await tcs.checkConnection();
  assert.equal((await tcs.paymentStatus("7001")).settledByProvider, true);
  assert.equal(paymentCalls, 2);
});

test("TCS authorization failures are definite and never echo credentials", async () => {
  const { tcs } = connector(() => new Response("no", { status: 401 }));
  await assert.rejects(tcs.checkConnection(), (error: unknown) =>
    error instanceof CourierRequestError && !error.ambiguous && /did not authorize/.test(error.message)
    && !/ecom-pass-1|bearer-secret-token/.test(error.message));
  const missing = connector((call) => ecomToken(call) ? Response.json({}) : Response.json({}));
  await assert.rejects(missing.tcs.checkConnection(), /eCom access token/);
});

test("TCS labels require a PDF and one parcel", async () => {
  const pdf = connector((call) => ecomToken(call) ?? new Response("%PDF-1.4 label"));
  assert.ok((await pdf.tcs.label(["7001"])).byteLength > 0);
  await assert.rejects(pdf.tcs.label(["1", "2"]), /one parcel at a time/);
  const html = connector((call) => ecomToken(call) ?? new Response("<html>"));
  await assert.rejects(html.tcs.label(["7001"]), /did not return a PDF/);
  assert.equal("book" in pdf.tcs, false);
  assert.equal("track" in pdf.tcs, false);
});
