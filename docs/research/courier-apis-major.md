# Pakistani courier merchant APIs: major couriers

Researched 2026-12-01. Scope: PostEx, Leopards, M&P (Mulphilog), TCS, Trax (Sonic), Call Courier, BlueEx, Swyft, Daewoo FastEx, Pakistan Post. Regional couriers are in `courier-apis-regional.md`.

## How to read this

Confidence labels per endpoint:

- **official-doc**: taken from a vendor-authored API document. For PostEx and Leopards and M&P the PDFs were read in full; they are vendor-issued PDFs that merchants receive, mirrored in public GitHub repos (links below).
- **secondary**: taken from open-source code or a plugin that calls the API, or a third-party summary of the vendor doc. Treat as "probably right, verify against a real merchant account before shipping".
- **probe**: an unauthenticated HTTP request I made to confirm a route exists (HTTP 400/405 "missing token" or "invalid key" means the route exists; 404 means it does not). No credentials were used and nothing was booked.
- **not found**: nothing public. Use the merchant portal, CSV export or ask the courier.

Headline findings:

1. Only **PostEx, Leopards and M&P** have full vendor documents that I could read. Their docs are public only as copies in GitHub repos, not on a vendor developer portal. Every other courier requires an onboarding step that hands the merchant a private PDF or key.
2. **No courier documents webhooks or push callbacks.** Plan for polling (per-CN tracking plus date-range listing) for all of them.
3. **No courier documents rate limits.** Only batch-size limits exist (listed per courier). Build client-side throttling and backoff.
4. **Idempotency is the merchant's job.** No doc states what happens when the same order reference is booked twice. Leopards and M&P offer lookup by merchant order reference, which is the safest pre-booking duplicate check. PostEx does not document one.
5. **Leopards doc vs live host differ**: documented production batch-booking path `batchBookPacketv2` returns 404; `batchBookPackets` works (probe on 2026-12-01, and an open-source MCP server notes the same, verified 2026-11-28).
6. **Success flags are inconsistent across couriers**: Leopards `status: 1` is success, Trax `status: 0` is success, PostEx uses `statusCode: "200"` as a string, M&P uses `isSuccess` as either a string `"true"` or a boolean. Normalise per adapter.
7. **Settlement evidence differs a lot**: PostEx gives a per-CN settled flag and dates but no amount; Leopards gives per-CN payment status plus cheque/invoice number and a slip link; M&P gives payment batches with instrument number and net payable; TCS (secondary) gives per-CN paid flag, paid amount and withholding tax. None of these is bank verification. Keep them as "courier says remitted" and match to bank rows separately.

## Cross-courier summary

| Courier | Auth | Phone format in docs | Amount | Weight | Order ref field | Batch limits |
|---|---|---|---|---|---|---|
| PostEx | `token` header | `03xxxxxxxxx` | `invoicePayment` number, rupees (decimal in responses) | not in v3 create-order (only `items` count) | `orderRefNumber` | airway bill max 10 CNs |
| Leopards | `api_key` + `api_password` in body or query | PHP wrapper example `+923330000000`; official sample responses show `03451234567` | integer rupees (`booked_packet_collect_amount`); status list shows `"1.00"` strings | grams | `booked_packet_order_id` (optional) | payment/charges/EPOD 50 CNs per call |
| M&P | `username`+`password` in body or query, plus `AccountNo`, `locationID`, etc. | `03001234567` | `codAmount`, max 99999 per doc | kg, double | `custRefNo` | bulk tracking 200 CNs; payment report max 31 days |
| TCS (secondary) | Bearer token plus eCom `accesstoken` | free string `mobile` | integer rupees (`codamount`) | kg (`weightinkg`), connector enforces min 0.5 | `referenceno` (connector truncates to 20) | none known |
| Trax (secondary) | `Authorization: <api key>` | `consignee_phone_number_1` (format not documented publicly) | integer rupees (`amount`) | kg (`estimated_weight`) | `order_id` | none known |
| Call Courier | Login ID (booking) | not found | not found | not found | not found | not found |
| BlueEx | not found (2017 plugin used HTTP Basic with portal login) | not found | not found | not found | `ShipperReference` (2017) | not found |
| Swyft | not found | not found | not found | not found | not found | not found |
| Daewoo FastEx | none public | n/a | n/a | n/a | n/a | n/a |
| Pakistan Post | none public | n/a | n/a | n/a | n/a | n/a |

Money rule for our code: all of these are rupee amounts (integer or decimal). Convert at the adapter boundary: `minor = Math.round(rupees * 100)`. Send `rupees = minor / 100` rounded to what the courier accepts (Leopards, M&P, TCS, Trax appear to want whole rupees; PostEx accepts decimals per response types but the request sample shows an integer).

## Proposed status mapping targets

Our statuses: BOOKED, IN_TRANSIT, OUT_FOR_DELIVERY, DELIVERED, DELIVERY_FAILED, RETURN_IN_TRANSIT, RETURNED, CANCELLED. Per-courier tables are in each section. General rules:

- DELIVERY_FAILED means "an attempt was made and failed, parcel still active". Keep the reason text. It can go back to OUT_FOR_DELIVERY or on to RETURN_IN_TRANSIT.
- Never infer DELIVERED from payment fields, and never infer payment collected from DELIVERED.
- Unknown courier strings must map to a held "UNMAPPED" state that keeps the raw string and raises a review item, not silently to IN_TRANSIT.

---

## 1. PostEx

**Documentation:** Merchant API Integration Guide v4.1.9 (33 pages). Public copy: `https://merchant-api-guide.s3.ap-south-1.amazonaws.com/PostEx-COD_API_Integration_Guide_V4.1.9.pdf` (fetched and read in full). Also vendored in `https://github.com/arhumayunarain/shopify-courier-tracking` under `Doc/`. Contact in the guide: `support@postex.pk`. No newer version found by search. A third-party OpenAPI profile exists at `https://artifacts.apis.io/postex/openapi/postex-orders-api-openapi.yml` (covers only create-order v1/v2/v3, track-order, get-unbooked-orders; thin, not authoritative).

**Base URL (production):** `https://api.postex.pk/services/integration/api/order/` (confirmed live: unauthenticated calls return HTTP 400 "Missing request header 'token'"; unknown paths return 404). **Sandbox/staging: not found** in the guide; ask PostEx.

**Auth:** one header `token: <merchant API token>`, issued from the merchant portal. The merchant supplies exactly one credential. Response envelope: `{"statusCode":"200","statusMessage":"...","dist":...}` (note `statusCode` is a string and the payload key is `dist`).

**Confirmation of existing connector (`frontend/cod-trust-tracker/app/services/couriers/adapters/postex.server.ts`):** base URL, `v2/get-operational-city`, `v1/track-order/{n}`, `v1/payment-status/{n}`, `v1/get-invoice` all match guide v4.1.9 and respond live. Booking intentionally not implemented there; this section gives the spec.

### Endpoints (all official-doc, route existence also probe-confirmed unless noted)

| Purpose | Method | Path | Notes |
|---|---|---|---|
| Operational cities | GET | `v2/get-operational-city` | optional query `operationalCityType`: `Pickup`, `Delivery`, or null |
| List pickup addresses | GET | `v1/get-merchant-address` | optional query `cityName` |
| Create pickup address | POST | `v2/create-merchant-address` | `addressTypeId`: 1 Return, 2 Pickup |
| Order types | GET | `v1/get-order-types` | returns `Normal`, `Reversed`, `Replacement` |
| Create order | POST | `v3/create-order` | v1 and v2 also exist per apis.io profile; use v3 per guide |
| List unbooked orders | GET | `v2/get-unbooked-orders` | query `startDate`, `endDate` (yyyy-mm-dd), optional `cityName` |
| Generate load sheet | POST | `v2/generate-load-sheet` | returns a PDF; body `trackingNumbers[]`, optional `pickupAddress` |
| Track order | GET | `v1/track-order/{trackingNumber}` | includes `transactionStatusHistory` |
| Track bulk | GET | `v1/track-bulk-order` | guide shows a JSON body `{"trackingNumber":[...]}` on a GET (odd). Verify the exact call shape on a real account; an unofficial MCP server also sends GET with a body |
| Airway bill | GET | `v1/get-invoice?trackingNumbers=CN1,CN2` | PDF; max 10 tracking numbers |
| Save shipper advice | PUT | `/service/integration/api/order/v2/save-shipper-advice` | NOTE guide path is `/service/` (singular), unlike the rest. Verify. Body: `trackingNumber`, `statusId` (1 Mark Return Requested, 2 Mark Retry Attempt), `remarks` |
| Get shipper advice | GET | `/service/integration/api/order/v1/get-shipper-advice/{trackingNumber}` | same singular `/service/` prefix |
| Cancel order | PUT | `v1/cancel-order` | body `{"trackingNumber": "..."}`; 200 cancelled, 404 not found (the guide does not show the body; it is inferred from the field table and from an unofficial MCP server) |
| **Payment status** | GET | `v1/payment-status/{trackingNumber}` | the remittance signal, see below |
| Order status list | GET | `v1/get-order-status` | status vocabulary |
| List orders | GET | `v1/get-all-order` | guide lists `orderStatusID` (0 = all), `fromDate`, `toDate` but shows them as a JSON block. An unofficial MCP sends `orderStatusId`, `startDate`, `endDate` as query params. Verify before use |

There is **no** documented endpoint for: batch create (one order per call), rates/quotes, invoice/statement listing, bank/remittance batch listing, or webhooks. I probed `v1/get-payment-details` and `v1/get-settlement`: both 404. Alternative for statements: the PostEx merchant portal payment/invoice CSV.

### Create order (v3), POST `v3/create-order`

Request (guide fields; fake values):

```json
{
  "orderRefNumber": "SHOP-1001",
  "invoicePayment": 2500,
  "orderDetail": "1x Blue shirt (SKU B-1)",
  "customerName": "Ali Khan",
  "customerPhone": "03001234567",
  "deliveryAddress": "House 1, Street 2, DHA",
  "transactionNotes": "Call before delivery",
  "cityName": "Lahore",
  "invoiceDivision": 1,
  "items": 1,
  "pickupAddressCode": "001",
  "storeAddressCode": "001",
  "orderType": "Normal"
}
```

Response:

```json
{
  "statusCode": "200",
  "statusMessage": "ORDER HAS BEEN CREATED",
  "dist": { "trackingNumber": "CX-XXXXXXXXXXX", "orderStatus": "UnBooked", "orderDate": "2026-12-01 10:00:00" }
}
```

Required: `orderRefNumber`, `invoicePayment`, `customerName`, `customerPhone`, `deliveryAddress`, `cityName`, `invoiceDivision`, `items`, `orderType`. Optional: `orderDetail`, `transactionNotes`, `pickupAddressCode`, `storeAddressCode`. Guide inconsistencies: `orderType` text says values Normal/Reverse/Replacement while `get-order-types` returns `Reversed`; `deliveryAddress` is described as "Customer's email address" (typo); tracking number sample is `CX-...` but open-source repos show numeric 14-digit numbers, so treat the tracking number as an opaque string. A new order comes back as `UnBooked`; PostEx then books it on pickup. Treat `UnBooked` as "created, not yet picked up" (our BOOKED with a pending-pickup flag, or a separate sub-state), not as handed over.

### Tracking response (track-order, `dist`)

Fields: `customerName`, `customerPhone`, `deliveryAddress`, `invoicePayment`, `orderDetail`, `orderPickupDate`, `orderDeliveryDate`, `orderRefNumber`, `transactionTax`, `transactionFee`, `trackingNumber`, `transactionDate`, `upfrontPayment`, `upfrontPaymentDate`, `merchantName`, `transactionStatus`, `reversalTax`, `reversalFee`, `reservePayment`, `reservePaymentDate`, `balancePayment`, `cityName`, `transactionNotes`, `transactionStatusHistory[] { transactionStatusMessage, transactionStatusMessageCode }`. Bulk track wraps each as `dist[] { trackingResponse, trackingNumber, message }`.

### Payment status response (official-doc)

```json
{
  "statusCode": "200",
  "statusMessage": "SUCCESSFULLY OPERATED",
  "dist": {
    "orderRefNumber": "SHOP-1001",
    "trackingNumber": "CX-XXXXXXXXXXX",
    "settle": true,
    "settlementDate": "2026-12-05",
    "upfrontPaymentDate": "",
    "cprNumber_1": "CPR-123",
    "reservePaymentDate": "",
    "cprNumber_2": ""
  }
}
```

Notes for reconciliation: `settle` is a boolean per CN. There is **no amount** and no bank reference, only CPR (Cash Payment Receipt) numbers and dates for an upfront payment and a reserve payment, plus final `settlementDate`. Amounts live in track-order (`upfrontPayment`, `reservePayment`, `balancePayment`, `transactionFee`, `transactionTax`, `reversalFee`, `reversalTax`), but the guide does not define how they relate to the final payout, so do not compute expected remittance from them without confirming with PostEx. Guide wording for the 404 case: "Order Not Found". Preserve the raw JSON as source evidence per CLAUDE.md.

### Status vocabulary (official-doc)

`get-order-status` list (id where given): Unbooked, Booked, PostEx WareHouse, Out For Delivery, Delivered, Returned, Un-Assigned By Me, Expired, Delivery Under Review, 15 Picked By PostEx, 16 Out For Return, 17 Attempted, 18 En-Route to PostEx warehouse (ids 1-9 are in list order).

History codes in the guide: 0001 At Merchant's Warehouse, 0002 Returned, 0003 At PostEx Warehouse, 0004 Package on Route, 0005 Delivered, 0006 Returned, 0007 Returned, 0008 Delivery Under Review, 0013 Attempt Made: reason. Caution: one open-source tracking widget (`arhumayunarain/shopify-courier-tracking`) maps these codes differently (for example 0003 Refused, 0006 Cancelled, 0010 Out For Delivery). That contradicts the guide, so key mapping on the status **name** and keep codes only as evidence, and check live data.

| PostEx | Our status |
|---|---|
| Unbooked | BOOKED (flag: awaiting pickup) |
| Booked | BOOKED |
| Picked By PostEx, En-Route to PostEx warehouse, PostEx WareHouse | IN_TRANSIT |
| Out For Delivery | OUT_FOR_DELIVERY |
| Delivered | DELIVERED |
| Attempted | DELIVERY_FAILED |
| Out For Return | RETURN_IN_TRANSIT |
| Returned | RETURNED |
| Delivery Under Review | no clean fit: hold previous status, raise review |
| Un-Assigned By Me | no clean fit: shipper unassigned the order from PostEx; treat as CANCELLED only after confirming with a real record |
| Expired | no clean fit: order never picked up in time; likely CANCELLED with reason `expired` |
| (cancel via API) | The cancelled state string is not enumerated; the payment-status param text mentions "unbook order from cancel state", so a cancel state exists. Not found in the vocabulary list |

Limits and behavior: duplicate `orderRefNumber` behavior **not documented**. Rate limits **not documented**. Webhooks **none documented**. Date format yyyy-mm-dd. Phone `03xxxxxxxxx`.

Idempotency approach: persist our own idempotency key to `orderRefNumber` before calling; on timeout, look for the order via `v2/get-unbooked-orders` (date window) or `get-all-order` before retrying, because there is no get-by-reference endpoint.

---

## 2. Leopards Courier

**Documentation:** "API Documentation Version 2.0" (eCom Merchant APIs V2 PDF, 90+ pages) read in full from the public copy at `https://github.com/arhumayunarain/shopify-courier-tracking/blob/main/Doc/eCom-Merchant-APIs-V2.pdf`. Secondary: PHP wrapper `https://github.com/developifynet/leopardscod-php` (Packagist `developifynet/leopardscod-php`), open-source MCP server `https://github.com/Muhammadzainattiq/leopards-mcp` (notes route drift), Odoo module `delivery_leopards`.

**Base URLs:** production `https://merchantapi.leopardscourier.com/api/`, staging `https://merchantapistaging.leopardscourier.com/api/` (official-doc). Production responded to probes; staging host timed out on its root URL when probed (possibly intermittent, so test before depending on it). Append `<endpoint>/format/json/` (or `/format/xml/`). **Always use JSON.**

**Auth:** `api_key` and `api_password` sent in the JSON body (POST) or query string (GET). Merchant generates the key and chooses the password in their Leopards account under API settings > API management. Merchant supplies two fields. Live keys; staging key availability not documented. Invalid credentials return HTTP 200 with `{"status":0,"error":"Invalid API Key"}` (probe), so always check `status`, not the HTTP code. Passing credentials in query strings (GET endpoints) leaks into logs: prefer POST where the host accepts it (the doc titles several as "GET & POST").

### Endpoints (all official-doc; routes probe-confirmed)

| Purpose | Method | Path | Key request fields |
|---|---|---|---|
| Cities | GET & POST | `getAllCities` | creds only |
| Book packet | GET & POST | `bookPacket` | see below |
| Batch book | POST | `batchBookPackets` (doc says `batchBookPacketsv2` on staging, `batchBookPacketv2` on prod; prod v2 path is 404 live) | `packets[]` of the book fields |
| Track | GET & POST | `trackBookedPacket` | `track_numbers` comma separated, 10-digit CNs |
| Cancel | POST | `cancelBookedPackets` | `cn_numbers` comma separated |
| Generate load sheet | POST | `generateLoadSheet` | `cn_numbers[]`, `courier_name`, `courier_code` |
| Download load sheet | POST | `downloadLoadSheet/` (PDF) or `downloadLoadSheet/format/json` | `load_sheet_id`, `response_type` PDF or JSON |
| Last statuses by date range | GET | `getBookedPacketLastStatus` | `from_date`, `to_date` (yyyy-mm-dd) |
| Shipper advice list | POST | `shipperAdviceList` | dates, optional cities, status, `Cn_number`, `start`, `length` |
| Add shipper advice | POST | `updateShipperAdvice` | `data[] { id, cn_number, shipper_advice_status: RA or RT, shipper_remarks }` |
| Activity log | POST | `activityLog` | see doc |
| Shipment by order id | POST | `getShipmentDetailsByOrderID` | `shipment_order_id[]` |
| Banks | GET | `getBankList` | creds |
| Create shipper | POST | `createShipper` | shipper name, phone, address, `bank_id`, `city_id`, optional bank account/IBAN/CNIC/return address |
| Shipper details | GET | `getShipperDetails` | `request_param`, `request_value` |
| **Payment details by CN** | GET | `getPaymentDetails` | `cn_numbers` comma separated, max 50 |
| Shipping charges by CN | GET | `getShippingCharges` | `cn_numbers`, max 50 |
| **Invoices list** | GET | `getInvoices` | creds only |
| Tariff quote | GET | `getTariffDetails` | weight, shipment type id, cities, `cod_amount` |
| Proof of delivery | GET | `getElectronicProofOfDelivery` | `cn_number` (comma separated, 50) |

Label: **no label PDF endpoint**. Booking returns `slip_link` (a URL to open for the slip). Fetching it needs the same session behavior as the browser; test whether it is a public URL or needs login before building label storage. Alternative: Leopards portal bulk print.

Pickup/shipper registration: `createShipper` registers a shipper (with bank details) and returns a `shipment_id` that can be passed on `bookPacket` as `shipment_id`. Origin pickup address is the account's own profile (use `self`).

### Book packet

Request:

```json
{
  "api_key": "<key>", "api_password": "<password>",
  "booked_packet_weight": 500,
  "booked_packet_no_piece": 1,
  "booked_packet_collect_amount": 2500,
  "booked_packet_order_id": "SHOP-1001",
  "origin_city": "self",
  "destination_city": 789,
  "shipment_id": 12345,
  "shipment_name_eng": "self", "shipment_email": "self", "shipment_phone": "self", "shipment_address": "self",
  "consignment_name_eng": "Ali Khan",
  "consignment_email": "",
  "consignment_phone": "03001234567",
  "consignment_phone_two": "",
  "consignment_address": "House 1, Street 2, DHA",
  "special_instructions": "Call before delivery",
  "shipment_type": "overnight",
  "custom_data": [{"key1": "value1"}],
  "return_address": "", "return_city": 0, "is_vpc": 0
}
```

Response success: `{"status":1,"error":0,"track_number":"KI0000000001","slip_link":"https://..."}`. Error: `{"status":0,"error":"string","track_number":null,"slip_link":null}`. Batch success: `{"status":1,"error":0,"data":[{"track_number","booked_packet_order_id","slip_link"}]}`; batch errors come back keyed `"bookPacket - 0"`, `"bookPacket - 1"` with field messages, so map by index.

Rules from the doc: weight in **grams**; amount integer rupees (`booked_packet_collect_amount`); `origin_city`/`destination_city` are Leopards city IDs from `getAllCities` (or `self` for origin); `shipment_type` defaults to "overnight"; `booked_packet_order_id` is optional, and with `is_vpc=1` it must be a CN number (reverse/VPC flow). Required (from error text): weight, pieces, COD amount, origin, destination, shipper name/phone/address, consignee name/phone/address, special instructions (the batch error list marks `special_instructions` required; send a non-empty string).

Cities response: `{"status":1,"error":"0","city_list":[{"id":789,"name":"Lahore","shipment_type":["overnight"],"allow_as_origin":true,"allow_as_destination":true}]}`.

Track response `packet_list[]`: `booking_date` (dd/mm/YY), `track_number`, `booked_packet_weight`, `booked_packet_collect_amount`, `booked_packet_order_id`, `origin_city_name`, `destination_city_name`, `consignment_*`, `booked_packet_status`, `activity_date`, `status_remarks` (receiver name if delivered, reason if pending/return; the doc also misspells it `status_reamrks` and `stauts_remarks` in places), `reverseCN` for VPC, and `"Tracking Detail"[] { Staus [sic], "Reciever Name", "Activity Date", Reason }` (the key `Staus` is misspelled in JSON; accept both `Status` and `Staus`). Bulk tracking = comma separated `track_numbers`; max count not stated for track (50 for the others).

Payment details response:

```json
{ "status": 1, "error": "0",
  "payment_list": [ { "booked_packet_cn": 1234567890, "billing_method": "string", "status": "Paid",
    "invoice_cheque_no": "string", "invoice_cheque_date": "2026-12-05", "payment_method": "string",
    "message": "string", "slip_link": "string" } ] }
```

The documented status values for payment are not enumerated ("Paid" above is illustrative, not documented). `getShippingCharges` returns per CN `weight_charged`, `shipment_charges`, `cash_handling_charges`, `return_charges`, `insurance_charges`, `fuel_surcharge_*`, `gst`, `gst_amount`, `booked_packet_collect_amount`, `billed_charges`, `net_charges`, `gross_charges`, `invoice_cheque_no/date`: useful to compute expected net remittance per CN. `getInvoices` returns `invoice_cheque_no`, `invoice_cheque_date`, `invoice_cheque_holder_name`, `invoice_cheque_amount`, `bank_name`, `payment_method_name`, `pay_status_name`: the statement-level record that a bank credit should match.

### Status vocabulary

The doc does not enumerate `booked_packet_status`. Strings seen in the official `getBookedPacketLastStatus` sample and in an open-source Leopards analytics tool (`MuhammadHaxcan/leopard-courier-tracker`, secondary): "Pickup Request not Send", "Pickup Request Sent", "Arrived at Station", "Dispatched", "Assign to Courier", "Pending", "Delivered", "Being Return", "Ready for Return", "Returned to shipper". Also `shipperAdviceList` carries `pending_reason`, `outcome_status`, `oms_status`, `attempt_counter`, and shipper advice codes `RA` (Re-Attempt), `RT` (Return).

| Leopards string | Our status |
|---|---|
| Pickup Request not Send / Pickup Request Sent | BOOKED |
| Shipment picked, Arrived at Station, Dispatched, Assign to Courier | IN_TRANSIT |
| Out for Delivery (string seen in a widget's keyword list, not in an official sample) | OUT_FOR_DELIVERY |
| Delivered | DELIVERED |
| Pending (with reason) | DELIVERY_FAILED |
| Being Return, Ready for Return | RETURN_IN_TRANSIT |
| Returned to shipper | RETURNED |
| cancelled (after `cancelBookedPackets`) | CANCELLED; the doc does not give the resulting status string, so confirm after a test cancel |

Because the list is open, use case-insensitive matching with an explicit table plus an UNMAPPED fallback, and store `Tracking Detail[]` raw as evidence.

Other behavior: no rate limit documented; no webhooks; no documented duplicate-order protection (use `getShipmentDetailsByOrderID` to look up by `booked_packet_order_id` before re-booking). Cancel failure format: `{"status":0,"error":{"<cn>":"message"}}` (per-CN errors). Phone: sample payloads use `03xxxxxxxxx` (and `+92...` in the PHP wrapper README); normalise to `03xxxxxxxxx`.

---

## 3. M&P (Mulphilog / M&P Express)

**Documentation:** "M&P COD API MANUAL", document version 2025022404, PDF `API_Documentation.pdf` read in full, plus a Swagger file (`swagger.json`, title "Cod" v1), both vendored in `https://github.com/hammadmajid/mulphilog` (an unofficial TypeScript client, npm `mulphilog`, MIT, marked work-in-progress). A live Swagger UI also exists at `https://mnpcourier.com/mycodapi/swagger` (HTTP 200 when probed). The PDF covers a subset; the Swagger lists many more routes (listed below as **swagger-only**, i.e. route exists but fields unconfirmed by prose).

**Base URLs:** booking, reports, locations, branches: `https://mnpcourier.com/mycodapi/api/...`. Tracking: single-CN tracking is documented at `https://tracking.mulphilog.com.pk/api/CNTracking` (GET, params `consignment`, `id=4`), but the bulk tracking endpoint is on `mnpcourier.com/mycodapi/api/Tracking/Bulk_Consignment_Tracking_New`. The Swagger also lists `GET /api/Tracking/Consignment_Tracking` (query `Username`, `password`, `consignment`) on the mycodapi host; prefer this to keep one host and verify. **Sandbox: not found** (the PDF's examples use test user names but no separate host).

**Auth:** credentials go in the request body (or query for GET): `username`, `password`. Many calls also need `AccountNo` (parent account, e.g. "4T154" style), and booking needs `locationID` (sub-account/pickup location), `InsertType` (M&P usage value, e.g. 19), `ReturnLocation`, `subAccountId`. All of these are issued by M&P, so the merchant must supply six fields: username, password, account number, location ID, insert type, return location (plus sub-account id). Password in query strings for GET calls is a logging risk.

### Endpoints

| Purpose | Method | Path | Source |
|---|---|---|---|
| Book single | POST | `Booking/InsertBookingData` | official-doc |
| Book bulk | POST | `Booking/InsertBulkBookingData` | official-doc |
| Void/cancel | POST | `Booking/VoidConsignment` | official-doc |
| Update booking | POST | `Booking/UpdateBooking` | swagger-only |
| Reverse pickup booking | POST | `Booking/InsertBookingDataReversePickup`, `Booking/InsertReverseBookingViaCN` | swagger-only |
| Cities for booking (origin) | GET | `Branches/Get_Cities` | official-doc |
| Cities for delivery | GET | `Branches/Get_Cities_All` | official-doc |
| Pickup locations | GET | `Locations/Get_locations` | official-doc |
| Add location (pickup/return) | POST | `Locations/AddLocation`, `AddLocationWithSubAccount` | official-doc |
| Sub accounts | GET | `Locations/GetSubAccountLocations`, `UserManagement/GetSubAccounts`, `GetAccounts` | official-doc |
| Create sub account | POST | `Locations/CreateSubAccount` | official-doc |
| Track single | GET | `https://tracking.mulphilog.com.pk/api/CNTracking?consignment=<cn>&id=4` | official-doc (also swagger `Tracking/Consignment_Tracking`) |
| Track bulk | POST | `Tracking/Bulk_Consignment_Tracking_New` (also `Bulk_Consignment_Tracking`) | official-doc; max 200 CNs |
| Track by merchant reference | GET | `Tracking/Consignment_ReferenceNo_Tracking` (query `Username`, `password`, `Ref_No`) | swagger-only; also PDF `Reports/CN_Detail_Customer_Order_No` (POST, `CustomerOrderRef`, `AccountNumber`) |
| Label | POST | `AddressLabelShopify/GenerateAddressLabel` (and `GetCNs`, `GetConsignments`) | swagger-only; response format unknown (likely PDF) |
| Load sheet | POST | `Booking/Generate_LoadSheet_Location_API` (`locationID`, `consignmentNumberList`) and `LoadsheetShopify/GenerateLoadsheet` (`RiderCode`, `ConsignmentsData`) | swagger-only |
| Proof of delivery | GET | `Reports/GetProofOfDelivery` | official-doc |
| Shipper advice | GET/POST | `ShipperAdvice/GetShipperAdvices`, `CloseShipperAdvice`, `GetInitData`, `GetAdvices`, `SaveAdvice`, `TicketDetails` | official-doc |
| **Payment report (batches)** | POST | `Reports/Payment_Report` | official-doc |
| **Payment per CN** | POST | `Reports/Payment_Report_Detail_CNWise` (`consignmentNumber`, `AccountNumber`) | swagger-only |
| **Payment recon per CN** | POST | `PaymentReconcilation/GetCNReconDetails` (`LocationId`, `cn`) | swagger-only |
| Payment batch by id | POST | `Reports/GetPaymentReportById` (`PaymentId`, `AccountNo`) | swagger-only |
| Invoice | POST | `Reports/Invoice_Report` (`consignmentNumber`, `accountNumber`) | swagger-only |
| QSR / booking summary | POST | `Reports/QSR_Report`, `QSR_Report_Date_Range`, `BookingSummart_Report` [sic] | official-doc / swagger |
| Tariff | POST | `Tariff/GetTariff` | swagger-only |

### Book single

```json
{
  "username": "<user>", "password": "<password>",
  "consigneeName": "Ali Khan",
  "consigneeAddress": "House 1, Street 2, DHA Karachi",
  "consigneeMobNo": "03001234567",
  "consigneeEmail": "",
  "destinationCityName": "Karachi",
  "pieces": 1,
  "weight": 0.5,
  "codAmount": 2500,
  "custRefNo": "SHOP-1001",
  "productDetails": "Blue shirt",
  "fragile": "NO",
  "service": "Overnight",
  "remarks": "Call before delivery",
  "insuranceValue": "0",
  "locationID": "41",
  "AccountNo": "<account>",
  "InsertType": 19,
  "ReturnLocation": 41,
  "subAccountId": 2
}
```

Response (array with one object): `[{"isSuccess":"true","message":"Order saved successfully!","orderReferenceId":"544794010101495"}]`: `orderReferenceId` is the consignment number (15 digits). Bulk: `BulkConsignmentList[]` (with an `id` per row) and response `[{"isSuccess":true,"message":"...","orderReferenceIdList":[{"orderRefNum":"<custRefNo>","success":true,"message":"<CN>"}]}]` (the CN is in `message`, matched by `orderRefNum`). Void: body `Username, password, locationID, consignmentNumberList[]`, response `orderReferenceIdList[] { consignmentNumber, success, message: "CN marked void" }`.

Field rules from the doc: mobile `03001234567`; `pieces` max 99; `weight` in kg, double (max 9999 on road/rail, special limit 99); `codAmount` "Max Amount: 99999" (a hard cap, important for high-value orders: route larger COD to another courier or ask M&P); `custRefNo` max 50 chars (the single-booking table says 50, bulk says 100/50, treat 50 as the limit); `consigneeAddress` 255 chars; `consigneeName` 50; `destinationCityName` must match M&P's city list text; `service` "Overnight"/"O" or "Second Day"/"S"; `fragile` Yes/No; `remarks` max 400 (single) / 200 (bulk); `insuranceValue` string "0" or amount. The PDF table marks `codAmount` as "integer" in single booking and "double" in bulk; send whole rupees.

Cities: `[{"City": ["ABDUL HAKIM /TULAMBA", "ALI ABAD ", ...]}]`: plain names with inconsistent spacing and casing, so match case-insensitively on trimmed names; the delivery list (`Get_Cities_All`) is distinct from the booking-origin list.

### Tracking response

`[{"isSuccess":"true","message":"Consignment Number Valid","tracking_Details":[{"ConsignmentNumber","OrderId" (the custRefNo),"OriginCity","BookingDate" ("20 Feb 2025"),"CODAmount","Weight","Pieces","ConsigneeName","DestinationCity","DeliveryAddress","ServiceType","PaymentID","InstrumentNumber","PaymentDate","AmountPaid","AdjustedPaymentID","AdjustedPaymentDate","CNTrackingDetail":[{"TrackingTagID","TransactionTime" ("02/20/2025 11:49:14"),"Location","TrackingStatus","TrackingNarration","Event"}],"CNTrackingInvDetail":[{"InvoiceNumber","InvoiceDate","AmountInvoiced","InvoiceType"}]}]}]`. Note the tracking payload already carries `PaymentID`, `InstrumentNumber`, `PaymentDate`, `AmountPaid`: a per-CN remittance signal without a separate call (values are null until paid). Dates are `MM/dd/yyyy HH:mm:ss` (month first) and `dd Mon yyyy`: parse explicitly.

### Payment report (official-doc)

POST `Reports/Payment_Report`, body `{ "UserName", "Password", "dateFrom": "2026-11-02T00:00:00Z", "dateTo": "...", "locationID": "..." }`, **max window 31 days**. Response: `[{ "isSuccess": true, "message": "Success", "ZoneName", "BranchName", "CreditClientID", "AccountNo", "AcccountName" [sic], "BeneficiaryName", "BeneficiaryBankAccount" (IBAN), "BankName", "sbpcode", "Details": [ { "serial_no", "PaymentID", "PaidOn", "RRAmount", "InvoiceAmount", "NetPayable", "InstrumentMode": "IBFT", "InstrumentNumber" } ] }]`. `Details` rows are per payment line (a payment ID can span many CNs). The PDF sample shows a different merchant's bank details: do not store the sample. Real responses return the merchant's own beneficiary account and IBAN: treat as sensitive.

### Statuses

`TrackingStatus` strings are not enumerated; only "Booked" appears in the PDF. Other vocabulary in the PDF: proof of delivery `DeliveryStatus` "DELIVERED", `DeliveryReason` "D-DELIVERED"; return report `RRStatus` "RS-Return to Shipper"; shipper advice `CNStatus` "UNDELIVERED", `CallStatus` "Advised for Re-Attempt", "Phone not Responding", "Refused, Advised for Return". Mapping proposal (verify with live samples; treat all as case-insensitive substring rules): Booked -> BOOKED; any intermediate hub/dispatch event -> IN_TRANSIT; "Out for delivery"/rider assigned -> OUT_FOR_DELIVERY; DELIVERED / `D-DELIVERED` -> DELIVERED; UNDELIVERED with reason, re-attempt advice -> DELIVERY_FAILED; return-in-progress -> RETURN_IN_TRANSIT; `RS-Return to Shipper` complete -> RETURNED; void result "CN marked void" -> CANCELLED. Event names for the middle states: **not found**. Ask M&P for the TrackingTagID table.

Other behavior: no rate limits documented; no webhooks; duplicate `custRefNo` behavior not documented, but lookup by reference exists (swagger-only), so use it before retrying a booking.

---

## 4. TCS (including TCS Envio / eCom COD API)

**Documentation:** the official "TCS COD API User Guide v1.0" is issued privately to approved TCS account holders (UAT is required before production, per third-party summaries); **not publicly available**. A user-uploaded copy of a "COD API User Manual" exists on Scribd (`https://www.scribd.com/document/464580512/COD-API-UserManual`) and could not be read. All endpoint detail below is **secondary**, taken from a working open-source connector, `https://github.com/Aitzazbakht/tcs-courier-connector` (`lib/tcs.js`, header says it was built from the "TCS COD API User Guide v1.0"; it includes tests with real response shapes). That repo also embeds one real merchant's account identifiers and shipper details in source (not reproduced here); this is a public-repo leak of account identifiers, so do not copy its defaults. TCS has developer-looking hosts (`developer.tcsexpress.com`, `www.tcsexpress.com`) that serve only the marketing site; no public API portal was found. Aggregators (ClickPost, AfterShip) list TCS API support but are paid middlemen.

**Base URLs (secondary):** sandbox `https://devconnect.tcscourier.com`, production `https://ociconnect.tcscourier.com`. Both returned HTTP 502 on their roots when probed, which says nothing about the API paths; confirm with the merchant's UAT access.

**Auth (secondary), two layers:**

1. Bearer token: either issued directly by TCS (a long JWT starting `eyJ`) or fetched with `GET /auth/api/auth?clientid=...&clientsecret=...` returning `result.accessToken` and `result.expiry`. Sent as `Authorization: Bearer ...`.
2. eCom access token: `GET /ecom/api/authentication/token?username=...&password=...` returns `accesstoken` and `expiry`; passed as a body field `accesstoken` on POST calls and a query param `accesstoken` on GET calls. Tokens last about an hour in the connector's caching logic; refresh when TCS returns 401/403.

Merchant-supplied credential fields: bearer token (or client id and client secret), eCom username and password, TCS account number, customer number (`customerno`), cost center code (pickup location, list available via `costcenterinquiry`).

### Endpoints (all secondary; prefix with the base URL)

| Purpose | Method | Path | Notes |
|---|---|---|---|
| Create booking | POST | `/ecom/api/booking/create` | body below; response contains the CN (field name not captured; confirm in UAT) |
| Cancel | POST | `/ecom/api/booking/cancel` | `{ "consignmentNumber": "...", "accesstoken": "..." }`; only before pickup |
| Track | GET | `/tracking/api/Tracking/GetDynamicTrackDetail?consignee=<CN>` | bearer only (no accesstoken); response keys `deliveryinfo[]`, `checkpoints[]`, `shipmentinfo[]`, `shipmentsummary` |
| Label PDF | GET | `/ecom/api/print/label?consignmentno=<CN>&shipperdetail=true&accesstoken=...` | returns `application/pdf` |
| Cities | GET | `/ecom/api/setup/citylistbycountry?countrycode=PK` | city codes such as `ISB` |
| Area codes | GET | `/ecom/api/setup/areacode?citycode=&area=` | |
| Delivery status codes | GET | `/ecom/api/setup/deliverystatuslist` | the authoritative status code list; fetch once and store |
| Cost centers (pickup) | GET | `/ecom/inquiry/costcenterinquiry?customerno=` | note path has no `/api/` |
| Bulk inquiry | GET | `/ecom/api/inquiry/cnbulkinquiry?customerno=&fromdate=&todate=` | every CN booked in a range with `cnstatus`, `cnno`, `bookingdate`, `destinationcode`, `codamount`; date windows may need splitting (connector halves failing windows down to 4 days) |
| Load sheet logs | GET | `/ecom/api/report/loadsheetlogs?customerno=&fromdate=&todate=` | |
| **Payment detail (range)** | GET | `/ecom/api/Payment/detail?customerno=&fromdate=&todate=&accesstoken=` | `detail[]` rows |
| **Payment status (CN)** | GET | `/ecom/api/Payment/status?customerno=&cnno=&accesstoken=` | `detail[]` |
| Payment invoice | GET | `/ecom/api/booking/paymentinvoice?invoicenumber=&accesstoken=` | lists CNs on an invoice; param name must be `invoicenumber` (`invoiceno` was rejected) |
| Shipper advice | GET/POST | `/ecom/api/shipperadvice/pendingtickets`, `getactions`, `getactiondetailsbyactionid?actionid=`, POST `update` (`customerno`, `shipperadvice`) | re-forward or return decisions |
| Other reports | GET | `/ecom/api/report/consigneesuccessratio` etc. | |

No bulk-create endpoint found (booking is one CN per call). No rates endpoint captured.

### Create booking request (secondary, fake values)

```json
{
  "consignmentno": "",
  "shipperinfo": { "tcsaccount": "123456", "shippername": "Shop", "address1": "Address", "countrycode": "PK", "countryname": "Pakistan", "citycode": "LHE", "cityname": "Lahore", "mobile": "03001234567" },
  "consigneeinfo": { "firstname": "Ali", "middlename": "Khan", "lastname": "", "address1": "House 1", "address2": "", "countrycode": "PK", "countryname": "Pakistan", "citycode": "KHI", "cityname": "Karachi", "email": "", "areacode": "", "areaname": "", "landmark": "", "mobile": "03001234567" },
  "vendorinfo": {},
  "shipmentinfo": { "costcentercode": "01", "referenceno": "SHOP-1001", "contentdesc": "Shirt", "servicecode": "O", "shipmentdate": "01/12/2026", "currency": "PKR", "codamount": 2500, "weightinkg": 0.5, "pieces": 1, "fragile": false, "remarks": "Call before delivery", "skus": [ { "description": "Shirt", "quantity": 1, "weight": 0.5, "uom": "KG", "unitprice": 2500 } ] },
  "accesstoken": "<token>"
}
```

Constraints learned by the connector author (secondary): `firstname` and `middlename` each at least 3 characters; `address1` 120; `referenceno` 20; `contentdesc` 999; `remarks` 500; `shipmentdate` is `dd/mm/yyyy`; weight minimum 0.5 kg; `servicecode` "O" is Overnight (Express in the portal). Weight in kg, amount integer rupees.

### Payment detail row keys (secondary; odd, space-separated keys)

`"cn by courier"`, `"order no"`, `"booking date"`, `"delivery date"`, `"city"`, `"cn status"`, `"payment status"` (`Y` = paid), `"amount paid"`, `"delivery charges"`, `"fuel surcharge"`, `"osa charges"`, `"sales tax"`, `"payment date"`, `"parcel weight"`, `"whit"` (withholding income tax). The connector notes TCS withholds tax at about 2% of COD and that, until a parcel is settled, `amount paid` is 0, so a COD figure for unpaid delivered parcels may need the booking value instead. Treat `payment status = Y` plus `amount paid` plus `payment date` as the remittance record, and invoice number via `paymentinvoice` as the statement link.

### Statuses (secondary)

Final CN status codes in payment/bulk rows (`cn status`/`cnstatus`): `OK` Delivered, `RO` Returned to origin, `RT` Return in transit, `RS` Returned to sender, `CN` Cancelled, `SC` Awaiting receiver collection. Anything else (including "in process") means not final. Checkpoint delivery codes seen in code: normal `OD` Out for delivery, `SC`/`HF` held for self-collection, `DR`/`ND` rescheduled; issue codes (failed attempt) include `HN` consignee not home, `MO` mobile off, `NM`/`NR` no response, `RD` refused, `CN` receiver not available, `BA`/`BD`/`WA`/`IA` bad or incomplete address, `UL` unable to locate, `NP`/`CS` shifted, `RC`/`CA`/`HC` premises closed, `WM`/`WP`/`NT`/`AN` wrong phone, `NS`/`OS` out of service area, `ST`/`SS` delivery stopped, `DM` damaged, `LS` lost, `OH`/`TH`/`HP` on hold, `PC`/`CSR`/`CSC` contact TCS. The authoritative list is `/ecom/api/setup/deliverystatuslist`; fetch it per account and store it, rather than hard-coding.

| TCS | Our status |
|---|---|
| booked checkpoint ("Booked", pickup pending) | BOOKED |
| other non-final, non-issue checkpoints | IN_TRANSIT |
| `OD` | OUT_FOR_DELIVERY |
| `OK` | DELIVERED |
| issue codes above (attempt made) | DELIVERY_FAILED |
| `RT` (and in-process return checkpoints) | RETURN_IN_TRANSIT |
| `RO`, `RS` | RETURNED |
| `CN` | CANCELLED |
| `SC` (awaiting collection) | no clean fit: keep IN_TRANSIT or DELIVERY_FAILED with reason `awaiting_collection` |
| `LS` lost, `DM` damaged | no fit: manual review, claim flow |

Tracking limits: connector caps tracking requests at 20 CNs per tool call and uses 12 s timeouts; this is the connector's choice, not a documented API limit. No rate limit, webhook or duplicate-reference behavior documented. A TCS tracking call needs only the bearer token, so keep the eCom credentials out of tracking jobs.

---

## 5. Trax (Sonic, `sonic.pk`)

**Documentation:** "API Document - SONIC" v1.8 (Oct 2019) and "Version 2.0" exist as Scribd uploads (`https://www.scribd.com/document/485606838/APIDocumentation-SONIC`, `https://www.scribd.com/document/599430972/API-Document-SONIC-Version-2-0-1`). Scribd content was not readable in full (only overview text). Substantive detail below comes from a TypeScript implementation written against v2.0 (secondary): `https://github.com/scientist444/battery-hub` (`backend/src/lib/shipping/trax.ts` and PR #15 "Align Trax integration with the official Sonic API v2 document"). Merchants get API details by logging in at `sonic.pk` (profile screen shows the key); Asaan Retail's guide (`asaanretail.freshdesk.com`, "Trax COD integration and booking") confirms that flow. The official Shopify app is "Sonic - Trax" (`apps.shopify.com/sonic-trax`).

**Base URLs:** live `https://sonic.pk/api`, testing `https://app.sonic.pk/api` (per the Scribd overview summary; both hosts answer `{"status":1,"message":"API Token (Authorization) is Missing."}` on `/cities` when probed). The Odoo module `sl_delivery_trax` also uses separate live and sandbox API keys.

**Auth:** header `Authorization: <api key>` with the raw key (no `Bearer` prefix, per the working implementation). Merchant supplies one credential (live key; separate sandbox key if testing). Response envelope: `status` **0 = success**, non-zero = error with `message`. The probe error above returned `status: 1` with HTTP 200, so check the body.

### Endpoints

| Purpose | Method | Path | Source |
|---|---|---|---|
| Cities | GET | `/cities` | secondary + probe; returns `cities[] { id, name, delivery: { Regular: [mode names] } }` |
| List pickup addresses | GET | `/pickup_addresses` | secondary + probe; `pickup_addresses[] { id, person_of_contact, address, city }` |
| Add pickup address | POST | exact path **not confirmed** (v1.8 doc says an "add pickup address" call exists; `/pickup_address` on the live host did not behave as an API route) | not found |
| Book shipment | POST | `/shipment/book` | secondary; v1.8 overview also names this path; probe: route exists (GET returns 405) |
| Track | GET | `/shipment/track?tracking_number=<n>&type=0` | secondary + probe |
| Airway bill | GET | `/shipment/air_waybill?tracking_number=<n>&type=1` | secondary + probe; `type` 1 = PDF, 0 = JPEG; response is the file |
| Cancel | POST | `/shipment/cancel` body `{ "tracking_number": "..." }` | secondary + probe |
| Rate/charges | POST | `/charges_calculate` | secondary + probe |
| Shipment list by status, "shipment statuses" call | exists per the v2.0 overview ("retrieving shipment statuses") | path not obtained | not found |
| Payment/COD remittance details | the v1.8 overview lists "payment details" among its 15 endpoints | path **not obtained** | not found; use the portal payment reports / CSV |
| Bulk booking | not found (one shipment per call) | | not found |
| Load sheet | not found | | not found |

### Book shipment (secondary, fake values)

```json
{
  "service_type_id": 1,
  "pickup_address_id": 123,
  "information_display": 0,
  "consignee_city_id": 1,
  "consignee_name": "Ali Khan",
  "consignee_address": "House 1, Street 2, DHA",
  "consignee_phone_number_1": "03001234567",
  "consignee_email_address": "ali@example.com",
  "order_id": "SHOP-1001",
  "item_product_type_id": 5,
  "item_description": "Blue shirt",
  "item_quantity": 1,
  "item_insurance": 0,
  "pickup_date": "2026-12-02",
  "special_instructions": "Call before delivery",
  "estimated_weight": 0.5,
  "shipping_mode_id": 1,
  "amount": 2500,
  "payment_mode_id": 1,
  "charges_mode_id": 4,
  "open_shipment": 0
}
```

Response (success): `{"status":0, "tracking_number": "..."}`; the v2.0 doc's sample spells the key `"tracking number"` (with a space), so accept both. Appendix IDs confirmed by the implementation against the v2.0 doc: service type 1 Regular; shipping modes 1 Rush, 2 Saver Plus, 3 Swift; payment mode 1 COD (prepaid is booked as COD with amount 0); charges mode 4 Reimbursement (Trax deducts its charges from the COD it pays); product type 5 Electronics Accessories (the product type list is an appendix; fetch it from the doc for the merchant's categories). Length caps: name 100, address 190, description 190. Consignee email appears required (the implementation substitutes a store email). City must be a Trax city ID with `delivery.Regular` modes covering the chosen `shipping_mode`.

`charges_calculate` request: `service_type_id`, `origin_city_id`, `destination_city_id`, `estimated_weight`, `shipping_mode_id`, `amount`. Response `information.charges { total_charges, gst }`; implementation note: net payable = COD - total_charges - gst.

Track response: `details.tracking_history[] { status, status_reason, date_time ("DD/MM/YYYY hh:mm AM", not parseable by `Date`), timestamp (unix seconds) }`: use `timestamp`.

### Statuses

Official status list **not found**. The reference implementation matches substrings, which is the only evidence available: "delivered", "out for delivery", "picked", "arrived", "transit", "dispatched", "departed", "booked", "return" (with "delivered" or "received by shipper" meaning returned), "cancel". Proposed mapping: booked -> BOOKED; picked/arrived/dispatched/in transit -> IN_TRANSIT; out for delivery -> OUT_FOR_DELIVERY; delivered -> DELIVERED; a status with a `status_reason` that is a failed-attempt reason -> DELIVERY_FAILED; any "return" without delivered/received -> RETURN_IN_TRANSIT; "return ... delivered/received by shipper" -> RETURNED; cancel -> CANCELLED. Note: "delivered" must be checked after the return rules, since "Return Delivered" contains both words. Capture real status strings from the merchant's account before finalising.

No rate limits, webhooks or duplicate-order behavior documented. Phone format not documented in what I could read; send `03xxxxxxxxx`. `pickup_date` is `YYYY-MM-DD` in Pakistan time.

---

## 6. Call Courier (`cod.callcourier.com.pk`)

**Documentation:** no official public API doc found. A Scribd "CallCourier API: SaveBooking Guide" exists (`https://www.scribd.com/document/533948479/APIConfiguration`, content not readable beyond a summary: SaveBooking takes login ID, consignee name and address, origin, destination city ID, service type ID, item count and weight; companion calls list areas, cities and service types; response JSON). Per Asaan Retail's guide, a merchant connects with their Call Courier **Login ID** only. Unicommerce docs say credentials are provisioned by the Call Courier team per seller. Company note (secondary news: ProPakistani, Aug 2022): PostEx acquired Call Courier; check whether API ownership has moved. Open-source WordPress tracking plugin: `https://github.com/HuzaifaIrfan-Web/callcourier_com_pk-api-plugin`.

**Confirmed public endpoints (probe, no credentials):**

- `GET https://cod.callcourier.com.pk/api/CallCourier/GetTackingHistory?cn=<CN>` (note the spelling "Tacking", used by the live API) returns HTTP 200 JSON with **no authentication**. Response is an array of events: `ConsignmentNo`, `ConsigneeName`, `ConsigneeAddress`, `ConsigneeCity`, `ContactNo`, `ShipperName`, `ShipperAddress`, `TransactionDate`, `OperationDesc` (e.g. "Booked"), `ProcessDescForPortal` (e.g. "CONSIGNMENT BOOKED"), `ReceiverName`, `Relation`, `ReasonDesc`, `IsPortalBooking`, `HomeBranch`, `DestBranch`, `codAmount`, `Weight`, `Pcs`, `ServiceType` ("COD"), `OriginCity`, `MDNNo`, `CallDate`, `CallTime`, `CallStatus`, `CallRemarks`. Observed fields can contain consignee name, phone and address for any CN, so anyone holding a CN can read PII. Use only for CNs belonging to the merchant and treat the response as personal data (minimise, do not log).
- `GET .../api/CallCourier/GetCityList` returns a city list including `CityID`, `CityName`, `CityShortDesc` (probe).
- Other guessed routes (`GetCities`, `GetServiceType`, `GetAreaList`) return 404, so do not assume those names. The real SaveBooking route and the service-type route are **not found**.

| Need | Status |
|---|---|
| Book, bulk book, cancel, label, load sheet, pickup address, payment/remittance, invoice | not found; use the Call Courier COD portal (bookings under its reports section) and portal exports |
| Track | secondary + probe, as above |
| City list | probe |

Status vocabulary: not enumerated. Only `OperationDesc`/`ProcessDescForPortal` samples ("Booked", "CONSIGNMENT BOOKED"). Capture live values; use the same substring-with-UNMAPPED approach. No webhooks, rate limits or idempotency info.

---

## 7. BlueEx (`blue-ex.com`)

**Documentation:** none public. The BlueEx site markets "Open API (JSON/XML)", Shopify, WooCommerce, Magento, OpenCart, PrestaShop integrations (assets named `openapijson.png`, `openapixml.png`, `shopifyapi.png`), but no developer portal or docs link. Customer portal: `https://app.blue-ex.com/`.

**Only technical evidence (secondary, dated 2017):** `https://github.com/virtualforce/blueex_wordpress_plugin` posts XML to `http://benefitx.blue-ex.com/api/post.php` as a form field named `xml`, using HTTP Basic authentication with the merchant's customer portal username and password. Document shape `<BenefitDocument><AccessRequest><DocumentType>1</DocumentType><ShipmentDetail>...`, with fields such as ConsigneeName, ConsigneeAddress, ConsigneeContact, ProductValue, CollectionRequired (Y/N), Peices [sic], OriginCity (airport-style code e.g. LHE), DestinationCity, ServiceCode (e.g. BG), Weight, ShipperReference; the reply's `<message>` holds the tracking number. The host did not resolve from this environment and the format is almost certainly legacy, so **do not build against it**.

Not found: sandbox, current endpoints, JSON API, tracking, cancel, label, load sheet, payment or remittance endpoints, statuses, webhooks. Alternative: BlueEx portal exports (CSV) and onboarding request to their integration team. Credentials a merchant would likely supply: portal login plus whatever key BlueEx issues (unconfirmed).

---

## 8. Swyft Logistics

**Documentation:** none found. Public search results are aggregator pages (TrackingMore, AfterShip, Track123, Parcel Monitor) and shipping platforms (ShipEngine, ShipStation, EasyPost) listing a carrier called "Swyft"; I could not tie those to the Pakistani Swyft Logistics, and they may refer to a different company, so do not reuse them. A Shopify app listing says Swyft Logistics provides separate API details to each shipper and the app uploads bulk bookings via API. Guessed domains (`swyftlogistics.com`, `swyft.pk`, etc.) did not resolve from this environment. Everything is **not found**: base URL, auth, booking, tracking, label, cancel, payments, statuses. Alternative: portal bulk upload and export; ask Swyft for the merchant API PDF.

---

## 9. Daewoo FastEx (Daewoo Express cargo)

**Documentation:** none found. `https://www.fastex.pk/` has consignment tracking pages (route `/trackingDetail`) and nothing about merchant API access. TrackingMore markets a "Daewoo FastEx tracking API" but that is a reseller feature, not a Daewoo API. Not found: booking, cancel, label, payments, base URLs, auth. Alternative: bulk booking and COD settlement via the FastEx counter or customer portal, tracking by CN on the website. Do not scrape the website's internal calls; they are undocumented and unauthenticated-by-design for consumers, not a merchant contract.

---

## 10. Pakistan Post

**Documentation:** none found for merchant or e-commerce integration. `https://ep.gov.pk/` hosts the "EMTTS - Express Mail Track & Trace System" (consumer tracking, with reCAPTCHA); international tracking page `ep.gov.pk/international_tracking.asp`. TrackingMore describes a Pakistan Post tracking API (reseller marketing only; EMS/express IDs of 11 to 13 characters per that page, unverified). Not found: booking, bulk, cancel, label, COD (Value Payable) remittance, base URLs, auth. Alternative: counter/bulk booking with post-office manifests, EMTTS web tracking by article number, and manual or CSV reconciliation of value-payable money orders. Do not scrape EMTTS (reCAPTCHA-protected, not an API).

---

## Webhooks, rate limits and idempotency (all couriers)

| Courier | Webhook/push | Rate limit | Duplicate order-ref protection | Safe pre-booking lookup |
|---|---|---|---|---|
| PostEx | none documented | none documented | not documented | none by reference; scan `get-unbooked-orders` / `get-all-order` |
| Leopards | none documented | none; payment/charges/EPOD 50 CNs per call | not documented | `getShipmentDetailsByOrderID` |
| M&P | none documented | none; bulk tracking 200 CNs, payment report 31 days | not documented | `Consignment_ReferenceNo_Tracking` / `Reports/CN_Detail_Customer_Order_No` |
| TCS | none documented | none documented | not documented; `referenceno` is the merchant ref | `cnbulkinquiry` date scan (includes order ref in payment detail `order no`) |
| Trax | none documented | none documented | not documented | not found |
| Call Courier | not found | not found | not found | not found |
| BlueEx, Swyft, Daewoo FastEx, Pakistan Post | not found | not found | not found | not found |

Recommended adapter behavior regardless of courier: (1) generate and persist our own idempotency record `(shop, courier account, order id, attempt)` before calling book; (2) on timeout or 5xx, do a lookup by reference where one exists, otherwise mark the shipment `BOOKING_UNCERTAIN` and put it in review rather than blind-retrying; (3) treat the tracking number as an opaque string; (4) store every raw payment/tracking response as source evidence; (5) apply per-account concurrency limits and exponential backoff since no limits are published; (6) poll tracking and payment status on a schedule (no webhooks), staggering by account.

## Settlement and remittance evidence summary

| Courier | Endpoint | What it proves | What it does not prove | Alternative |
|---|---|---|---|---|
| PostEx | `v1/payment-status/{cn}` | per-CN `settle` flag, `settlementDate`, CPR numbers for upfront and reserve payments | amount paid, payout batch, bank credit | portal payment CSV |
| Leopards | `getPaymentDetails`, `getShippingCharges`, `getInvoices` | per-CN payment status, cheque/invoice number and date, charges breakdown; invoice list with amount and payment method | bank credit; status strings are not enumerated | portal invoices |
| M&P | `Reports/Payment_Report` (+ swagger-only per-CN routes); tracking `AmountPaid`, `PaymentID`, `InstrumentNumber`, `PaymentDate` | payout lines with payment ID, paid-on date, net payable, instrument mode (IBFT) and number | bank credit; each payment line is not tied to a CN in the documented response | portal payment reports |
| TCS | `Payment/status`, `Payment/detail`, `booking/paymentinvoice` | per-CN paid flag, amount paid, payment date, charges, withholding tax; invoice-to-CN list | bank credit; secondary evidence only | portal payment advice |
| Trax | not found | | | portal payment report |
| Call Courier, BlueEx, Swyft, Daewoo FastEx, Pakistan Post | not found | | | portal or CSV |

Remember: delivery, payment collected by the courier, courier remittance and bank verification are four separate states. These endpoints can at most evidence "courier reports remitted"; bank verification requires a bank statement match, and ambiguous matches go to review.

## Source index

Official or vendor-issued documents (public mirrors):

- PostEx Merchant API Integration Guide v4.1.9: `https://merchant-api-guide.s3.ap-south-1.amazonaws.com/PostEx-COD_API_Integration_Guide_V4.1.9.pdf`
- Leopards eCom Merchant API V2 PDF (public mirror): `https://github.com/arhumayunarain/shopify-courier-tracking` (`Doc/eCom-Merchant-APIs-V2.pdf`)
- M&P COD API Manual 2025022404 and Swagger (public mirror): `https://github.com/hammadmajid/mulphilog` (`vendor/API_Documentation.pdf`, `vendor/swagger.json`); live Swagger UI `https://mnpcourier.com/mycodapi/swagger`

Secondary (open-source code, plugins, summaries):

- PostEx OpenAPI profile `https://artifacts.apis.io/postex/openapi/postex-orders-api-openapi.yml`; unofficial MCP `https://github.com/faizan45640/PostEx-MCP-Server`
- Leopards: `https://github.com/developifynet/leopardscod-php`, `https://github.com/Muhammadzainattiq/leopards-mcp`, `https://github.com/MuhammadHaxcan/leopard-courier-tracker`, Odoo `delivery_leopards`
- TCS: `https://github.com/Aitzazbakht/tcs-courier-connector`; Scribd `https://www.scribd.com/document/464580512/COD-API-UserManual` (unreadable); `https://www.clickpost.ai/tracking-api/tcs` (aggregator)
- Trax: `https://github.com/scientist444/battery-hub` (PR 15), Scribd docs listed in section 5, `https://asaanretail.freshdesk.com/support/solutions/articles/150000004127-trax-cod-integration-and-booking`, `https://apps.odoo.com/apps/modules/16.0/sl_delivery_trax`
- Call Courier: `https://github.com/HuzaifaIrfan-Web/callcourier_com_pk-api-plugin`, Scribd `https://www.scribd.com/document/533948479/APIConfiguration`, `https://asaanretail.freshdesk.com/support/solutions/articles/150000004255-how-to-integrate-and-ship-your-order-with-call-courier`
- BlueEx: `https://github.com/virtualforce/blueex_wordpress_plugin`, `https://www.blue-ex.com/`
- Daewoo FastEx: `https://www.fastex.pk/`; Pakistan Post: `https://ep.gov.pk/`

Probes run on 2026-12-01 (unauthenticated, fake values, nothing booked): PostEx route existence, Leopards `/format/json/` routes, Trax `/api/*` routes, Call Courier `GetTackingHistory` and `GetCityList`, M&P Swagger UI. No credentials were used or recorded.

## Open items before building each connector

1. PostEx: confirm `track-bulk-order` call shape, `get-all-order` parameter names, `cancel-order` body, and the `/service/` vs `/services/` shipper-advice path on a real account; ask PostEx for a sandbox and for the statement/settlement CSV schema.
2. Leopards: use `batchBookPackets` (not v2); test whether `slip_link` is fetchable without a browser session; capture real `booked_packet_status` strings and `getPaymentDetails.status` values from a pilot merchant.
3. M&P: confirm tracking host for single-CN (mycodapi vs `tracking.mulphilog.com.pk`), obtain the TrackingTagID table, confirm the swagger-only payment/label/load-sheet routes, and confirm the COD cap of 99999.
4. TCS: obtain the official COD API User Guide v1.0 and UAT credentials; fetch `deliverystatuslist`; capture the create-booking response field for the CN.
5. Trax: obtain the v2.0 PDF from the merchant's `sonic.pk` account; capture the status vocabulary, the pickup-address create path and the payment-details path.
6. Call Courier, BlueEx, Swyft, Daewoo FastEx, Pakistan Post: request merchant API documents from each courier, or support CSV/portal import as the connector for these.
