# Courier live-readiness audit (2026-12-01, read-only; no courier endpoint called)

Headline: only PostEx, Leopards, M&P have vendor docs we can read. TCS and Trax are code-derived (secondary). My web pass found NO new official public docs for any courier and NO publicly documented sandbox for PostEx, Leopards, M&P. Every unresolved contract question below still needs a real account or the courier's private PDF. First live run = a real low-value parcel (PKR 100-500 COD, own address), cancelled straight away.

## Table
| Courier | Adapter today (evidence) | Newer docs? | Open contract questions (plan doc) | Founder must supply / sandbox | Code change |
|---|---|---|---|---|---|
| PostEx | book, cancel, track, label, payments, cities (official v4.1.9) | None. S3 PDF https://merchant-api-guide.s3.ap-south-1.amazonaws.com/PostEx-COD_API_Integration_Guide_V4.1.9.pdf; third-party OpenAPI https://artifacts.apis.io/postex/openapi/postex-orders-api-openapi.yml | decimal invoicePayment; cancel body; pickup address code required?; duplicate orderRefNumber. NOT answered publicly | Merchant account at merchant.postex.pk, API token (token header), pickup address code from portal. No sandbox found; ask support@postex.pk | Point sourceUrl at S3 PDF not Scribd (providers.ts) |
| Leopards | book, cancel, track, cities, payments (official V2 PDF) | None. Third-party wrapper developifynet/leopardscod-php has an `enable_test_mode` flag (unverified) | activity-date format; real status strings; duplicate via getShipmentDetailsByOrderID. Not answered | Corporate account, API key + API password from ecom.leopardscourier.com. Sandbox: ask account manager | Add pre-retry duplicate lookup; no label (slip_link only) |
| M&P | book (COD<=99,999), cancel, track, cities (official manual + Swagger) | Swagger https://mnpcourier.com/mycodapi/swagger is live | tracking status table; empty-window Payment_Report; COD cap. Not answered | Username, password, AccountNo, locationID, InsertType, ReturnLocation from M&P account manager. No sandbox | Add status table when obtained; label/payments routes are swagger-only |
| Trax | book, cancel, track, label, cities (secondary) | Sonic API doc v1.8/2.0 on Scribd (unreadable): https://www.scribd.com/document/485606838/APIDocumentation-SONIC ; doc has a "Testing URL" section | product type, consignee email, status vocabulary, destination city IDs | Sonic portal login (sonic.pk/cod/login), Profile > API key; product type ID from doc appendix. Test URL: ask Trax (guess app.sonic.pk, unconfirmed) | Add optional base-URL override for test env |
| TCS | label, payments only (secondary) | Developer portal per third-party text: uat.tcscourier.com (UAT), developer.tcscourier.com (prod); products COD, Ship4Me, Tracking, TTC. Unverified | User guide / UAT to add book, cancel, track; CN response field | TCS eCom account + customer no + cost centre; developer-portal API key, UAT credentials from TCS account manager | Add book/cancel/track after UAT (tcs.server.ts); see note |
| Call Courier | track only (public endpoint, secondary) | None | credentials since PostEx acquisition | Login ID from Call Courier team; booking doc via Scribd SaveBooking guide unreadable | checkConnection cannot verify account: label connection as reachability only |
| Swyft | none (no docs) | None | all | API PDF/key from Swyft sales | none; CSV |
| BlueEx | none | Shopify apps (Devsol/Hexon) prove API exists, no docs https://apps.shopify.com/blueex-courier-pakistan; site markets "Open API JSON/XML" | all | Request Open API doc + portal login | none |
| Daewoo FastEx | none | None | all | Ask for API; likely CSV only | none |
| Pakistan Post | none | None | all | Counter/CSV | none |
| Rider (withrider.com) | not in providers.ts | Shopify app, portal "API Setting" page | all | Rider portal API settings | do not add without doc |
| CourierX, BlinkEx, Active, Bouraq, AHL, City Line, Run, DigiDokaan, Asan, Dastaq, Daraz DEX, Do Deliver | none (Do Deliver: host portal.dodeliver.com.pk/api + API key only) | None public; names unresolved (City Line = City Courier?, Asan = Asaan Retail?) | all | Send request template from courier-apis-regional.md section 5.1 to each; ask pilot merchant to export PDF | none; confirm names with founder |
| Own riders / Other | n/a | n/a | n/a | n/a | n/a |

Note for TCS: TCS's own developer portal (API key + product subscription, APIM style) may differ from the bearer+eCom token pair in tcs.server.ts. Treat the checkConnection result as the first real test of this.

## Live verification scripts (app UI: Courier accounts, Shipments, Labels, Courier invoices)
General set-up: use a disposable/pilot shop. Create a shipper profile with a real origin city (Courier accounts > Add shipper profile). Add the courier account, Save credentials, then Check connection. Leave Direct booking OFF until step 2 passes. Book ONE order whose consignee is your own mobile and address, COD PKR 100-500, whole rupees.

### PostEx
1. Check connection (calls get-operational-city). Expect VERIFIED. Failure: "PostEx did not authorize this merchant account" (bad token) or "did not return an operational city list".
2. Cities: confirm your destination city is spelled as PostEx lists it.
3. Turn Direct booking on; book the test order. Expect tracking number and BOOKED. Watch: a rejection citing amount (decimal question), pickup address ("code required"), or the attempt landing in Needs review (unclear reply).
4. Re-submit the same order reference once (via booking review, not blind retry): record whether PostEx rejects or creates a duplicate. This answers the duplicate question; cancel any duplicate.
5. Cancel from Shipments. Expect VOIDED; failure message shows the PostEx statusMessage (cancel body question). Check the PostEx portal shows cancelled.
6. Track a live parcel (book a second one first): status maps (e.g. "Booked" -> BOOKED). Unknown status shows rawStatus with no applied status.
7. Label: Labels page, expect a PDF with barcode. Failure: "did not return a PDF".
8. Payment status: after real delivery + settlement, run payment status; expect settle flag and cprNumber. Never treat as bank verification.

### Leopards
1. Check connection (getAllCities). HTTP 200 with status 0 + "Invalid API" shows as "did not authorize".
2. Cities: pick origin and destination names; ambiguity shows "no single destination city matching".
3. Book test order (COD whole rupees, weight set). Expect track_number. Failure: "Leopards rejected the booking request. <error>".
4. Cancel (cancelBookedPackets). Note whether Leopards allows cancel after pickup request.
5. Track: compare Activity Date parse against the Leopards portal timeline; mismatch means date-format question not resolved. Record raw booked_packet_status strings (unmapped ones appear as rawStatus only).
6. Label: not supported (slip_link only). Use portal slip; note whether slip_link opens without login.
7. Payment status after settlement: status string must equal "Paid"; record real strings seen.

### TCS (only label + payments today)
1. Check connection (two-step token login). Failure "did not issue a bearer token / eCom access token" tells which layer is wrong. If the portal gives only an API key, record that for a code change.
2. Book in TCS portal (no API booking). Enter the CN into the app (manual tracking).
3. Label: Labels page for that CN. Expect PDF. Failure: non-PDF response.
4. Payment status after settlement: expect payment status Y/N row keyed "cn by courier".
5. Ask TCS for the user guide + UAT; until then do not enable book/cancel/track.

### Trax
1. Check connection (cities). Auth failure shows "Trax rejected the request: <message>" (HTTP 200, status != 0).
2. Settings: fill product type ID and default email; ensure exactly one pickup address for the origin city in the Sonic portal.
3. Book test order: failure modes are missing city name ("no delivery city named"), service mode not offered, pickup address ambiguity. Record whether a consignee email is mandatory (try with default email).
4. Cancel; confirm in portal.
5. Track: events from timestamp; record status vocabulary; unmapped rawStatus are logged.
6. Label: expect PDF; JPEG is reported explicitly ("returned the label as a JPEG").
7. Payments: no API; reconcile from Trax portal report via Courier invoices import.

### M&P
1. Check connection (one-day Payment_Report). Failure: "rejected the connection check" plus auth message.
2. Cities (Get_Cities_All): choose destination from list.
3. Book test order under PKR 99,999. Expect orderReferenceId. isSuccess ambiguity routes to Needs review.
4. Cancel (VoidConsignment): expect row success; failure shows M&P message.
5. Track single (tracking.mulphilog.com.pk) and bulk: capture the TrackingStatus strings/TrackingTagID values for the status table.
6. Label/payments: not API; use portal. Request label and Payment report routes from M&P.

## Code changes, ranked
1. app/services/couriers/providers.ts: add a non-secret `baseUrl`/environment setting (settingKeys) and use it in tcs.server.ts (devconnect vs ociconnect), trax.server.ts (test vs live), so UAT can be exercised without production. Only after the courier confirms the URL.
2. app/services/couriers/adapters/tcs.server.ts + tests/couriers/tcs.test.ts: add book/cancel/track/cities from the official guide (secondary routes in courier-apis-major.md section 4) once UAT confirms CN response field; update providers.ts capabilities.
3. adapters/leopards.server.ts: use getShipmentDetailsByOrderID as pre-retry duplicate check; add `batchBookPackets` only if bulk needed (documented path 404s).
4. adapters/postex.server.ts: after step 4 evidence, add duplicate-reference lookup (get-all-order scan) and cancel-body fix if rejected.
5. adapters/mp.server.ts: replace substring status mapping with the vendor table once received.
6. adapters/call-courier.server.ts + UI copy: checkConnection says reachability only; ensure UI does not mark VERIFIED account.
7. providers.ts: PostEx sourceUrl to the S3 PDF; add signup links for M&P and Trax (sonic.pk) in courierSignupLinks.
8. No new adapters justified: no official docs for any other courier.
