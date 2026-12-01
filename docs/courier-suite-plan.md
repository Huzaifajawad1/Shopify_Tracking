# Courier suite and merchant ledger plan

Started 1 December 2026. This plan covers integrating Pakistani couriers and the features benchmarked from Universal Courier (Devsol PK), DigiKhata, DigiDokaan and Asan Retail. It extends the existing app in `frontend/cod-trust-tracker`. The [full-suite build plan](full-suite-build-plan.md) still governs release.

Research inputs live in `docs/research/`:

- `universal-courier-features.md` covers the competitor feature catalogue.
- `courier-apis-major.md` and `courier-apis-regional.md` cover each courier's API contract and confidence.
- `khata-dokaan-retail-benchmarks.md` covers the ledger, store and POS benchmarks and their adaptation.

## Architecture

### Courier connector framework (`app/services/couriers/`)

Every courier implements one interface and declares what it supports. Unsupported actions fall back to the existing portal batch and CSV workflow.

```ts
type CourierCapability = "book" | "cancel" | "track" | "label" | "cities" | "loadsheet" | "payments";

interface CourierConnector {
  readonly provider: CourierProviderId;
  checkConnection(): Promise<void>;
  cities?(): Promise<CourierCity[]>;
  book?(request: CourierBookingRequest): Promise<CourierBookingResult>;
  cancel?(trackingNumber: string): Promise<void>;
  track?(trackingNumber: string): Promise<CourierTrackingResult>;
  trackMany?(trackingNumbers: string[]): Promise<Map<string, CourierTrackingResult>>;
  label?(trackingNumbers: string[]): Promise<Uint8Array>; // PDF bytes
  loadsheet?(trackingNumbers: string[]): Promise<CourierLoadsheetResult>;
  paymentStatus?(trackingNumber: string): Promise<CourierPaymentResult>;
}
```

- `providers.ts` is the registry. Each entry declares the name, the portal and tracking URLs, the credential fields with labels, secrecy and validation, the non-secret settings, capabilities, API evidence (an official document, a secondary source or none) and the source URL.
- `http.server.ts` provides one hardened request helper with a timeout, response size limit, `redirect: "error"`, JSON or PDF parsing and messages that never echo credentials.
- Each adapter lives in `adapters/<provider>.server.ts`, maps statuses to `ShipmentStatus`, and has fixture tests in `tests/couriers/<provider>.test.ts` built from the documented contract. Adapters receive `fetch` by injection so tests never call the network.
- Credentials are stored as one encrypted JSON object in `CourierAccount.tokenCiphertext`, bound to shop, provider and account id. Non-secret settings such as origin city, service type, default weight and shipper profile go in `CourierAccount.settings` (JSON).
- **Direct booking stays off by default for each account.** The owner enables it after the connection check and a confirmed test booking. This follows the project rule that safe direct booking needs the amount format and duplicate recovery confirmed for each account.

### Booking, fulfilment and sync

- Bulk booking reads the consignee name, address and phone from Shopify at booking time, sends them to the courier, and persists only the tracking number, booking checksum and non-identifying fields. A `CourierBookingAttempt` row is written **before** the courier call (`PENDING`), then marked `BOOKED` or `FAILED`. A `PENDING` attempt older than the timeout goes to review and is never retried automatically, because it may already exist at the courier.
- After booking, an optional Shopify fulfilment uses the existing merchant-managed fulfilment scope with the tracking company and URL. Order tags are written only when the owner enables tagging.
- The worker runs `CourierJob`s: bulk booking, a tracking refresh for active API shipments every 2 hours, and payment status checks.

### Feature modules

| Module | Benchmark | Main files |
| --- | --- | --- |
| Courier connectors (around 22 couriers) | Universal Courier courier setup videos | `app/services/couriers/**` |
| Shipper profiles and courier settings | Shipper profile and app settings | `prisma/shipping-profiles.prisma`, `app/routes/app.couriers.tsx` |
| Bulk booking and auto-fulfilment | Bulk book and auto-fulfil | `app/services/couriers/booking.server.ts` |
| Labels (A4, 4×6 thermal) with Code 128 barcodes | Custom courier labels | `app/services/labels/**`, `app/routes/app.labels*.tsx` |
| Loadsheet and scan-and-dispatch | Loadsheet and Scan & Dispatch | `app/services/dispatch/**`, `app/routes/app.dispatch*.tsx` |
| Own riders (self-delivery) | Self courier for in-store riders | `prisma/riders.prisma`, `app/routes/app.riders*.tsx`, `app/routes/rider.$token.tsx` |
| Return shipments scan-in | Manage return shipments | existing returns module |
| Courier analytics and performance | Courier analytics with bulk filters | `app/services/courier-analytics.server.ts`, `app/routes/app.courier-analytics.tsx` |
| Branded tracking page | Branded customer tracking page | `prisma/tracking-brand.prisma`, `app/routes/track.$token.tsx` |
| Duplicate, fraud and address checks | Detect duplicate and fraud customers | `prisma/order-risk.prisma`, `app/services/order-risk/**` |
| Courier invoices and payment reconciliation | Courier invoices and payment tracking | `prisma/courier-invoices.prisma`, Finance |
| Customer and supplier khata, cash book and reminders | DigiKhata | `prisma/ledger.prisma`, `app/routes/app.khata*.tsx` |

Universal Courier sells shipment credits. This app uses Shopify app billing instead, so it has no credit wallet.

## Rules for every implementation agent

1. Work only in files your task names. To touch a shared file (`app/routes/app.tsx`, `scripts/worker.server.ts`, `prisma/schema.prisma`, `prisma/logistics.prisma` or `prisma/commerce.prisma`), record the change you need in your final report. The lead integrates shared files.
2. Put new models in your own `prisma/<module>.prisma`. Do not add Prisma relations to existing models. Store `shop` with plain id columns, index them, and scope every query by `shop`. Write your migration SQL by hand in the migration folder your task assigns. Do not run `prisma migrate dev` or `migrate reset`. Run `npx prisma validate` and `npx prisma generate`.
3. Authenticate every route with `requireStore(request, <permission>)`. Scope every query, job and export to the shop and the courier account. Public routes such as tracking and rider pages use unguessable tokens and show no buyer phone or full address.
4. Store money as `BigInt` minor units. Convert at the courier boundary and test the conversion, for example PKR 1,250.99 → `125099n` → the courier's documented format.
5. Make imports, webhooks and bookings idempotent through unique keys.
6. Report provider failures with explicit messages. Never log or echo credentials or buyer contact details.
7. Do not persist buyer names, addresses or phones. Risk checks store `protectedReference()` HMACs, scoped to the store.
8. Do not invent API endpoints. Implement adapters only for what research marks as official or secondary. Mark everything else `capabilities: []`, which means portal and CSV.
9. Add `node:test` tests under `tests/` that need no database, plus `*.database.test.ts` only where needed. Run `npm run typecheck` and `npm run lint` and the tests you added. In your final report, name any failure that comes from another agent's in-progress files rather than hiding it.
10. Match the existing UI, which uses Polaris React components (`Page`, `Card`, `BlockStack`) as in `app/routes/app.couriers.tsx`.

## Status on 1 December 2026

> Superseded in part by the [production readiness report of 2 December 2026](production-readiness-2026-12-02.md), which lists the overnight parity build, fixes and founder actions.

All modules in the table above are implemented in development and fixture-tested. 236 tests passed with zero skips on a freshly migrated, disposable PostgreSQL 17 database. Typecheck, lint, the production build and schema parity (an empty `migrate diff`) also passed. **No connector has been run against a real courier account.**

### Courier coverage

| Courier | API evidence | Implemented | Before turning on direct booking |
| --- | --- | --- | --- |
| PostEx | Official guide v4.1.9 | Book, cancel, track (3 at a time), label PDF, payment status, cities | Confirm decimal `invoicePayment`, the cancel body, whether a pickup address code is required, and duplicate `orderRefNumber` handling |
| Leopards | Official eCom API V2 | Book, cancel, track (25 per call), cities, payment status | Confirm the activity-date format, real status strings, and duplicate handling through `getShipmentDetailsByOrderID` |
| M&P | Official manual and Swagger | Book (COD up to 99,999), cancel, track (200 per call), cities | Get the tracking status table, then confirm the empty-window `Payment_Report` and the COD cap |
| Trax | Secondary (open-source code) | Book, cancel, track, label PDF, cities | Confirm the product type, consignee email, status vocabulary and destination city IDs |
| TCS | Secondary (open-source code) | Label PDF and payment status only | Get the TCS user guide or UAT access to add book, cancel and track |
| Call Courier | Public tracking endpoint | Tracking only (buyer fields discarded) | Confirm whether account credentials exist since the PostEx acquisition |
| Swyft, BlueEx, Daewoo, Pakistan Post, CourierX, BlinkEx, Active, Bouraq, Daraz DEX, Do Deliver, AHL, City Line, Run, DigiDokaan, Asan, Dastaq | No public API found | Portal batch, generic or custom CSV export, waybill import, manual tracking | Get API documentation from the courier or from a pilot merchant's portal |
| Own riders | Not applicable | Rider links, delivery outcomes, cash handover | None |

### Decisions and open items for the founder

- **Decided 2026-12-01:** both `write_orders` (order tags) and `write_merchant_managed_fulfillment_orders` (auto-fulfilment) are optional scopes in `shopify.app.toml`. The owner grants each one from a banner on Courier accounts or Booking rules when the feature is on and access is missing. Bookings still succeed without them, and the log records the missing scope. Not yet deployed with `shopify app deploy`.
- Order risk checks, labels, rider pages, CSV exports and API booking read buyer name, phone and address from Shopify at the time of use. They need protected customer data approval for those fields.
- Done: rider cash handovers post one `RIDER_HANDOVER` cash-book entry in the same transaction, keyed by `[shop, sourceType, sourceId]`. Those entries cannot be reversed from the cash book, which keeps the rider balance in step.
- Done: a physical return scan-in accepts DELIVERY_FAILED parcels, but manual return creation does not. If the courier later reports DELIVERED, REATTEMPT_REQUESTED or OUT_FOR_DELIVERY, the return shows **Needs review**, inspection is blocked, and operations or the owner can close it only with a written courier-conflict note.
- Done: the public lookup at `/track/lookup/<slug>` is off by default, and the owner turns it on with a rotatable slug on Tracking brand. The buyer enters the order number and a mobile number, and the phone is read from Shopify at lookup time without being stored. Limits are PostgreSQL buckets: 10 per IP per 15 minutes and 5 attempts per order per hour, with successful lookups refunded. Until `OPERATIONS_TRUSTED_PROXY_HOPS` is set behind a proxy that sets `X-Forwarded-For`, the IP limit falls back to 120 per store slug per 15 minutes. Open founder questions: the production proxy, landline numbers, and showing every shipment on an order.
- Universal Courier's credit wallet was not copied. Billing stays on Shopify app pricing.
- Fixed: the flaky booking-automation test was cross-file job stealing, because the queue claims any shop's job. `claimCourierJob` and `processCourierJob` accept an optional shop filter that tests pass, and the production worker still claims across shops. Three full parallel runs passed 253 of 253.
- An independent security review found no high-severity defects. Four findings were fixed and covered by tests:
  - Unclear PostEx, M&P and HTTP 408/409/425 booking replies now go to review instead of failing.
  - The auto-booking sweep skips any order with an earlier attempt.
  - A retried rider delivery records cash that a partial failure missed, and prepaid parcels reject collected cash.
  - Stored courier messages mask phone and CNIC digits, and the shipment log needs operations access.
- A courier rejection message can still contain consignee name or address text that a courier echoes back. Digits are masked, but text is stored as received (up to 240 characters).
