# Courier adapter contract

This file tells you how to add a courier connector. The connector foundation is in `frontend/cod-trust-tracker/app/services/couriers/`. Read `types.ts`, `http.server.ts`, `money.ts`, `providers.ts`, `registry.server.ts`, `adapters/postex.server.ts` and `tests/couriers/postex.test.ts` before you write an adapter.

1. Create `app/services/couriers/adapters/<provider>.server.ts` and export `class XConnector implements CourierConnector`. The constructor takes `(credentials: Record<string,string>, request: typeof fetch = fetch, settings?: CourierSettings)`.
2. Set `readonly provider = "<ID>" as const`. Build one `new CourierHttp("<Name>", baseUrl, request, authHeaders)` and call `http.json`, `http.pdf` or `http.bytes` with relative paths. Parse responses with `asRecord` and `cleanReference`. Throw `CourierRequestError`, and pass `{ ambiguous: true }` whenever the courier may have processed a POST (timeouts, 5xx, unreadable replies after a booking or cancel).
3. Implement only the methods the documented API supports. `checkConnection` is required.
   - `book` returns `{ trackingNumber, courierReference?, labelAvailable }`.
   - `track` and `trackMany` return `{ status?: ShipmentStatus, rawStatus, events?: [{ status?, rawStatus, occurredAt, location?, reference }] }`. Event references must stay the same for a given courier event.
   - `label(trackingNumbers)` returns PDF bytes.
4. Convert money only with `minorToDecimalString(minor, currency)` or `minorToWholeRupees(minor, currency)` from `money.ts`. `minorToWholeRupees` throws when the amount has paisa.
5. Add one line to `adapterFactories` in `registry.server.ts`.
6. In `providers.ts`, finalize the provider's entry:
   - `credentialFields`: each field is `{ key, label, secret, pattern?, help?, optional? }`, and its key matches what the constructor reads.
   - `capabilities`: only the methods you implemented.
   - `apiEvidence` (`official` or `secondary`) and `sourceUrl`.
   - `trackingUrl` with `{tracking}`, only if confirmed.
7. Put fixture tests in `tests/couriers/<provider>.test.ts`, with an injected fake `fetch`. Cover:
   - status mapping
   - a mismatched tracking number
   - an authorization failure
   - credentials never echoed in errors
   - money conversion
   - booking success, a definite rejection, and an ambiguous failure
   - success-flag quirks, such as Leopards returning HTTP 200 with `status: 0` on failure
8. Direct booking is enabled by the owner. It requires `book` in capabilities, a VERIFIED connection, a shipper profile and an origin city.

Booking status values are BOOKED, DISPATCHED, IN_TRANSIT, OUT_FOR_DELIVERY, DELIVERY_FAILED, REATTEMPT_REQUESTED, RETURN_IN_TRANSIT, RETURNED, DELIVERED and VOIDED. Leave unmapped courier statuses as `status: undefined` with `rawStatus` set, so they are recorded but never applied.
