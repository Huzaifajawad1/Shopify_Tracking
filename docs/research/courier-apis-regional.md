# Regional Pakistani courier APIs: research for the TypeScript connectors

Researched 2026-12-01 (web search plus page fetches; no authenticated portals opened).
Scope: CourierX, BlinkEx, Active Courier, Bouraq Express, Daraz Express (DEX), Do Deliver, AHL, City Line / City Courier, Run Courier, DigiDokaan, Asan Courier, Dastaq, Rider (withrider.com), and notable extras (MoveX, Karachi Courier, Oshi Courier, Bykea, Asia Parcel). Trax is out of scope.

## 1. Headline finding

**None of these couriers publishes a public, citable API reference.** For every courier in this share, I found no official developer portal, no public Postman collection, no OpenAPI spec and no open-source wrapper (npm, Packagist, GitHub or WooCommerce). Where documentation exists it is almost certainly behind the merchant login (MoveX says so explicitly, see 3.12) or is shared by the courier's sales or integration team on request.

Consequences for the build plan:

- **Endpoint paths, field names, status vocabularies, amount/phone formats, rate limits and webhooks are "not found" for every courier below.** I have not invented any. Section 5 gives the *request list to send each courier* and a *proposed mapping approach* that is explicitly unverified.
- Everything verified is listed in section 2 (evidence table) and is limited to: URLs, credential *types* (API key, or login inside the app), and which features the courier's own Shopify app advertises.
- Because the Shopify app store listings are the only first-party evidence, treat "the courier has a Shopify app that books via API" as proof an API exists, not as proof of its shape.

## 2. Evidence table (what was actually verified)

| Courier | What exists publicly | Credential evidence | Source |
|---|---|---|---|
| Daraz Express (DEX) | Official Shopify app "Daraz Logistics" by Daraz (launched 2025-03-07): book DEX shipments, tracking number, AWB label, modify or cancel by status, status sync from Daraz, optional Daraz address format at checkout. Weak ratings (about 1.3) citing wrong COD amounts in bookings, no city selection, one label per page. | None listed. Merchant authorises inside the app. No API key described. | https://apps.shopify.com/darazlogistics |
| Daraz Express (DEX) | TrackKaro (WooCommerce SaaS) lists DEX as **tracking only**, i.e. no public booking API is used by a third party. | n/a | https://wordpress.org/plugins/dango-trackkar/ |
| Do Deliver | WooCommerce plugin "Do Deliver Orders" posts orders (name, address, phone, optional email, SKU, qty, price, total, shipping) over HTTPS to `https://portal.dodeliver.com.pk/api/`. Trigger: order placed and dispatch conditions met. Config: an API key in plugin settings. Auth header name, paths, methods and response shape are not stated. | Single API key. | https://wordpress.org/plugins/do-deliver-orders/ (retrieved via the WordPress.org plugin page; secondary evidence, vendor's own plugin) |
| Do Deliver | Shopify app listing exists but "not currently available"; privacy policy hosted on `do-deliver-be.ozeefy.com`, so the backend is built by or shared with a vendor called Ozeefy. | none | https://apps.shopify.com/do-deliver |
| Rider (withrider.com) | Shopify app "Rider Logistics" by Mean3 Pvt Ltd (launched 2021-10-13): single and bulk booking, tracking ID assignment, order lifecycle tracking. A screenshot caption mentions a "Rider Logistics portal Api Setting" page, so credentials are generated in the Rider portal. Pricing per delivery by weight. | Portal-generated API setting (fields unknown). | https://apps.shopify.com/rider-logistics |
| DigiDokaan | Shopify app by DigiKhata (Faisalabad, launched 2022-12-14): "connect your store with the DigiDokaan booking panel via API", bulk booking, label printing, tracking data saved to the order. Also supported by Universal Courier Pakistan ("Works with" list) and Pak Shipping Recon (invoice reconciliation). | Not listed. | https://apps.shopify.com/digidokaan-app |
| Dastaq Logistics | Shopify app by Huxnest (Faisalabad, launched 2025-07-04): one-click booking, real-time tracking, automated status updates, bulk labels, return labels, proof of delivery tags. No COD wording. | None listed. | https://apps.shopify.com/dastaq |
| AHL (AHLogistic) | Shopify app "AHL Courier (PVT) LTD" by Ez tech (Lahore, atsol.io; launched 2022-10-17): consignment number generation, fulfilment, bulk invoice/label download, tracking. Courier site shows Shopify/WooCommerce logos under "Integration Platform" but no API text. Partner portal `vendor.ahlogistic.pk/dashboard`, tracking `tracking.ahlogistic.pk`. | None listed. | https://apps.shopify.com/ahlogistic-ahl , https://www.ahlcourier.com |
| City Courier (Islamabad; "City Line" not found as a distinct courier) | Shopify app by CityCourier (launched 2026-10-20): dispatch selected orders, AWB and label, Shopify fulfilment with tracking link, COD detected from gateway name, city mapping, update or cancel consignment when the order changes, receives delivery status updates (the listing says the app *receives* them, which hints at a webhook or push from City Courier; not confirmed). Billing page `citycourier.pk/billing-info`. | None listed. | https://apps.shopify.com/citycourier_app |
| Run Courier | Run Connect Shopify app by Run Technologies (Lahore, launched 2026-11-04). RunCourier is an **aggregator**: it books TCS, Leopards, Daewoo, Trax, M&P through the merchant's Run Courier login, prints 4x6 AWB and load sheets, sets COD in PKR. | "Connect your Run Courier login inside the app" (login-based, not an API key as far as stated). | https://apps.shopify.com/run-connect |
| Bouraq Express | Official site only: General and COD-only tracking inputs, Domestic/International/COD/Freight services. No developer content. Also named in Universal Courier Pakistan's supported list. | none | https://bouraqexpress.com , https://apps.shopify.com/universal-courier-pakistan |
| Active Courier | Named only in Universal Courier Pakistan's supported list. Not supported by TrackKaro or the ECOSIRE suite. Official domain could not be located (a guessed domain did not resolve). | none | https://apps.shopify.com/universal-courier-pakistan |
| BlinkEx | Nothing found. The official site could not be located (guessed domain did not resolve) and no integration or app mentions it. Searches return unrelated "Blink" results. | none | not found |
| CourierX | Nothing found. | none | not found |
| Asan Courier | Nothing found for a courier by that name. Search results surface **Asaan Retail** (asaanretail.freshdesk.com), a retail POS/ecommerce platform that integrates PostEx, MoveX, TCS, Leopards, M&P, Call Courier and Swyft by API keys; this is likely a different company. Confirm the intended name with the founder. | n/a | https://asaanretail.freshdesk.com |
| MoveX (extra) | Merchant admin `tracking.movexpk.com/admin/login` has Resources > API Integration, where the merchant copies an API key and downloads the API documentation; booking returns a tracking ID; cancel and status from the order's Courier tab. CloudPOS also integrates it. Documentation is therefore **merchant-login-gated**. | API key. | https://cloudpos.pk/movex (help article at asaanretail.freshdesk.com/support/solutions/articles/150000004253 returned 404 when fetched) |
| Karachi Courier (extra) | Shopify app: book from Shopify admin, COD, bulk, tracking numbers. Needs a Karachi Courier API key entered at setup. | API key. | https://apps.shopify.com/karachi-courier |
| Oshi Courier (extra, aggregator) | Aggregator with REST API (page shows "POST /v3/book" returning tracking ID, courier, label URL), webhooks, WooCommerce plugin, Shopify app. Public docs not linked; credentials obtained by registering. Lists 14+ carriers. Probably a competitor or a possible single multi-courier gateway rather than a courier. | API credentials on registration. | https://oshicourier.pk/ |
| Bykea (extra, not a Shopify courier) | "Bykea Open API v2" Google Doc listing SwaggerHub OpenAPI 3 specs: Authentication v2, Delivery v2, Delivery Cancel v2, Cancellation v1, Fare Estimate v2, Live Tracking v1 and others. The PDF body could not be decoded; only the table of contents was readable. This is the only candidate in this research with a published OpenAPI spec. | Unknown (an Authentication v2 spec exists). | https://docs.google.com/document/d/1fM8zXZ1pWxHyRCtyG3aOjcjoEFdcFSJUYvpMjO2-Jdc (note: redirects to a googleusercontent export; SwaggerHub links inside the doc not captured) |
| Asia Parcel (extra, out of requested list) | Public Google Doc "ASIA PARCEL API Documentation": `POST /api/login` with email and password returns a JWT, then Bearer auth; `POST /api/register_pickup_address` etc. Example data uses Indian pincode/state fields (Patna, Bihar), so it may be a template from an Indian white-label SaaS rather than a Pakistan-specific API. Live URL given as `https://asiaparcelservice.com/`. | email + password -> JWT. | https://docs.google.com/document/d/1H0RCb_6RmiswbyvGS36faL2ZSoFAMU1buruA07GE9o4 (full endpoint list not reviewed here) |

No real credentials were encountered in any of the pages read. (The Asia Parcel doc contains only placeholder strings.) Another agent's share covers the prototype's hard-coded courier credentials; nothing new to report here.

## 3. Per-courier sections

For each courier all items 1 to 5 of the brief that are not in the table above are **"not found"**. They are stated once here to avoid repetition.

Common "not found" block (applies to every courier in this document unless a line below says otherwise):
- Base URLs production/sandbox: not found (exception: Do Deliver prod host, Asia Parcel, below).
- Book single/bulk, cancel, track single/bulk, label, city list, load sheet/pickup, COD settlement status: not found.
- Status vocabulary, amount format, weight units, phone format, duplicate protection, rate limits, webhooks: not found.
- Confidence: "not found" for endpoints; "secondary" or "first-party app listing" for the existence of an API.

### 3.1 Daraz Express (DEX)
- Existence of integration: official Shopify app (above). Credentials: the app handles authorisation; merchants do not supply an API key per the listing.
- Implication: the only "connector" is probably the Daraz Logistics Shopify app (or a Daraz seller-centre API, not found). We cannot build a first-class connector without the DEX integration team's documentation. Option: use Daraz's own Shopify app for booking and read tracking from DEX's public tracking page (no stable API; do not scrape without permission). Reviewers report wrong COD amounts in bookings, a data-quality risk worth testing in the pilot.
- Third-party sign: TrackKaro treats DEX as tracking-only.
- Confidence: not found (API), first-party app evidence (https://apps.shopify.com/darazlogistics).

### 3.2 Do Deliver
- Verified: production host `https://portal.dodeliver.com.pk/api/`, one API key, order push on order placement from WooCommerce. Source: https://wordpress.org/plugins/do-deliver-orders/ (secondary).
- Not stated: how the key is sent (header vs body), paths, response, tracking, cancel. The plugin sends "SKU, quantity, price, order total and shipping information" plus customer fields, which implies the booking record carries line items (unusual among Pakistani couriers) and may suggest a more OMS-like system than a bare AWB generator.
- Shared platform hint: privacy policy on `do-deliver-be.ozeefy.com` suggests a vendor (Ozeefy). Nothing else found on Ozeefy; ask Do Deliver whether Ozeefy hosts other couriers' APIs.
- Confidence: secondary for host and credential type; not found otherwise.

### 3.3 Rider (withrider.com, Mean3 Pvt Ltd)
- Verified: API exists (portal API settings), single/bulk booking, tracking ID returned, lifecycle tracking. Fields unknown.
- The Shopify listing text matches the DigiDokaan and Leopards template ("connect your store with the X booking panel via API" and USD per-delivery charges "varying by weight, city or client"), which indicates a **common Shopify-app template**, not necessarily a shared backend. See section 4.
- Confidence: first-party app evidence; endpoints not found.

### 3.4 DigiDokaan
- Verified: API-based booking panel connection, bulk booking, label printing, tracking write-back, branded tracking page. Also appears in Universal Courier Pakistan and Pak Shipping Recon, so a third party (Devsol) has integrated it, which is evidence an API exists that can be obtained.
- Confidence: first-party app evidence; endpoints not found.

### 3.5 Dastaq Logistics
- Verified: booking, tracking, automated status updates, label/return label/pick list/proof-of-delivery features via the Huxnest-built Shopify app. No API key mentioned; no COD wording. Mark COD support as unconfirmed until asked.
- Confidence: first-party app evidence only.

### 3.6 AHL (AHLogistic)
- Verified: consignment (CN) number generation, fulfilment update, bulk invoice/label download, tracking, via an app by a third-party developer (Ez tech / atsol.io), not by AHL. Partner portal at `vendor.ahlogistic.pk`.
- Contact on site for integration enquiries (their published contact page lists an email and phone; ask for API docs and an API key via that channel).
- Confidence: first-party-adjacent (third-party developer) listing; endpoints not found.

### 3.7 City Courier ("City Line")
- No courier called "City Line" or "Cityline" was found. The closest is **City Courier** (citycourier.pk, Islamabad). Related unrelated hits: CityMail Pakistan (tracking aggregators only) and City Link Express (a ClickPost-listed carrier, not confirmed to operate in Pakistan). Confirm the intended name.
- Verified for City Courier: dispatch, AWB, label, COD detection from gateway names, update/cancel of consignments, inbound delivery status updates (possibly webhook).
- Confidence: first-party app listing; endpoints not found.

### 3.8 Run Courier
- Aggregator that books other couriers (TCS, Leopards, Daewoo, Trax, M&P). Login-based credential inside the app. If we integrate Run Courier it is a **meta-courier**; the shipment's real carrier would be a sub-field and statuses would be those of an underlying carrier. Avoid double integration: a merchant using both Run Courier and a direct TCS account would create duplicate shipments for the same order unless we enforce one active shipment per order.
- Confidence: first-party app listing (https://apps.shopify.com/run-connect); endpoints not found.

### 3.9 Bouraq Express
- No developer content on the site. Named in Universal Courier Pakistan, so some third party can book it (by API or CSV). COD-only tracking input exists on the site, which suggests COD is a first-class product.
- Confidence: not found.

### 3.10 Active Courier, BlinkEx, CourierX, Asan Courier
- Not found beyond name mentions (Active Courier in Universal Courier Pakistan). Treat each as "contact the courier" plus "CSV/portal fallback". Verify the courier names with the founder because three of four returned nothing real (BlinkEx and CourierX may be rebrands; "Asan Courier" may be Asaan Retail).

### 3.11 Oshi Courier (aggregator, not in scope but relevant)
- REST API (v3) with webhooks and tracking, WooCommerce plugin and Shopify app. If a merchant already uses Oshi, we would be competing with it rather than integrating.

### 3.12 MoveX
- Docs only inside the merchant admin (Resources > API Integration, API key plus downloadable PDF). The right action is to ask a pilot merchant who has a MoveX account to export the PDF to us (do not commit it if it contains their key).

## 4. Shared platform analysis

What I could establish:

1. **Universal Courier Pakistan (Devsol)** already integrates about 20 couriers including Daraz Dex, Bouraq Express, DigiDokaan, Run Courier, AHL Courier, Active Courier, Oshi Courier and Rocket Courier, with single/bulk booking, labels, loadsheets, live tracking and returns. That is strong evidence that **a booking API exists for each of those** (or that Devsol uses CSV/portal automation; unverified). Source: https://apps.shopify.com/universal-courier-pakistan
2. **Shopify app template.** Do Deliver, Rider, DigiDokaan, Leopards and BlueEx (the last two outside this share) all use almost identical listing copy ("connect your store with the X booking panel via API", "delivery billed in USD varying by weight, city or client"). That might reflect a shared Shopify app *vendor/template* that talks to each courier's own API, not a shared courier API. **I cannot confirm that any two couriers share an API shape.** No evidence of COD.pk, Couriersoft, Logixsy or Fleet platforms on any of these couriers.
3. **Possible shared backend:** Do Deliver's privacy page is on `ozeefy.com`. Unknown whether Ozeefy serves other couriers.
4. **Asia Parcel** documents a classic "login -> JWT -> Bearer" SaaS with Indian-style address fields; a Pakistani courier built on the same white-label would look similar. Nothing links it to the couriers here.

Recommendation: do **not** commit to a shared adapter on this evidence. Design one internal `CourierConnector` interface (section 5) and implement per courier only after receiving docs. Re-assess sharing once you have two real documents side by side.

## 5. What the build should assume until docs arrive

### 5.1 Request this from each courier (one email/WhatsApp template)

1. Production and sandbox base URLs, and how to get a sandbox account.
2. Auth scheme and exact credential fields (API key/secret/account number/login/pickup location code).
3. Endpoints: book (single and bulk), cancel, track (single and bulk), label/AWB, city list and city codes, load sheet or pickup request, COD payment/remittance status or report.
4. Status vocabulary with codes, including failed-delivery reasons and return statuses.
5. Amount format (PKR integer vs decimal string), weight unit, phone format, max lengths.
6. Duplicate-protection behaviour (reference number uniqueness), rate limits, webhooks and retry policy.
7. Whether COD remittance is available by API or only by CSV/PDF statement, and the cadence.

### 5.2 Internal connector interface (proposed, courier-agnostic)

- `book(order) -> { trackingNumber, labelRef?, rawResponse }`, with an idempotency key stored locally (shop + order id + courier account). Never rely on the courier to reject duplicates until documented.
- `cancel(trackingNumber)`, `track(trackingNumbers[])`, `label(trackingNumber)`, `cities()`.
- `settlement()` is **optional per connector** and separate from delivery status, per CLAUDE.md (delivery, collection, remittance and bank verification are distinct states).
- Persist the raw provider payload for every status event as evidence.
- Fallback for unknown couriers: manual tracking-number entry plus portal or CSV import of delivery status and COD statements, with ambiguous matches routed to review.

### 5.3 Proposed status mapping (UNVERIFIED, for design only)

Because no vocabulary was found, the table shows the canonical statuses and the *kind* of provider text to expect. Do not hard-code provider strings from this table; fill them from the docs.

| Canonical | Typical provider phrasing in the region (assumed, not sourced) |
|---|---|
| BOOKED | booked, consignment created, pending pickup |
| IN_TRANSIT | picked up, in transit, arrived at hub, dispatched |
| OUT_FOR_DELIVERY | out for delivery, with rider |
| DELIVERED | delivered |
| DELIVERY_FAILED | delivery attempt failed, consignee refused/not available, address issue |
| RETURN_IN_TRANSIT | return initiated, returning to shipper |
| RETURNED | returned to shipper |
| CANCELLED | cancelled |

Unmapped provider text must map to a held "UNKNOWN" state that raises a review item, never silently to a canonical status.

## 6. Open questions for the founder

1. Confirm real names/URLs for BlinkEx, CourierX, Active Courier, "City Line" (City Courier?) and "Asan Courier" (Asaan Retail?).
2. Which of these couriers do pilot merchants actually use? Prioritise those with a merchant who can export API documentation from their own login.
3. Is a Daraz Logistics Shopify app already installed for pilot stores? If yes, our DEX connector would conflict with its fulfilment write-back.
4. Is integrating through an existing aggregator (Oshi, Run Courier, Universal Courier Pakistan) acceptable for the long tail instead of per-courier connectors? They have no public APIs either.

## 7. Sources

- https://apps.shopify.com/darazlogistics
- https://wordpress.org/plugins/do-deliver-orders/ (also mirrored as https://azb.wordpress.org/plugins/?p=241204)
- https://apps.shopify.com/do-deliver
- https://apps.shopify.com/rider-logistics
- https://apps.shopify.com/digidokaan-app
- https://apps.shopify.com/dastaq
- https://apps.shopify.com/ahlogistic-ahl , https://www.ahlcourier.com
- https://apps.shopify.com/citycourier_app
- https://apps.shopify.com/run-connect
- https://bouraqexpress.com
- https://apps.shopify.com/universal-courier-pakistan
- https://apps.shopify.com/pak-shipping-recon
- https://apps.shopify.com/karachi-courier
- https://oshicourier.pk/
- https://wordpress.org/plugins/dango-trackkar/ (TrackKaro; SaaS that connects the courier APIs on its own servers)
- https://cloudpos.pk/movex
- https://docs.google.com/document/d/1fM8zXZ1pWxHyRCtyG3aOjcjoEFdcFSJUYvpMjO2-Jdc (Bykea Open API v2 table of contents)
- https://docs.google.com/document/d/1H0RCb_6RmiswbyvGS36faL2ZSoFAMU1buruA07GE9o4 (Asia Parcel API doc)

## 8. Summary table

| Courier | API documented? | Shared platform? | Booking | Tracking | Label | Cancel | Payments | Confidence |
|---|---|---|---|---|---|---|---|---|
| CourierX | No | Unknown | not found | not found | not found | not found | not found | not found |
| BlinkEx | No | Unknown | not found | not found | not found | not found | not found | not found |
| Active Courier | No (only in Universal Courier list) | Unknown | not found | not found | not found | not found | not found | not found |
| Bouraq Express | No (in Universal Courier list) | Unknown | not found | web tracking only | not found | not found | not found | not found |
| Daraz Express (DEX) | No (official Shopify app exists) | No evidence | app only | app status sync | app AWB | app only | wrong-COD reports | first-party app listing |
| Do Deliver | No (prod host + API key known) | Possibly Ozeefy backend | POST to `portal.dodeliver.com.pk/api/` (path unknown) | not found | not found | not found | not found | secondary |
| AHL | No (third-party Shopify app) | Unknown | via third-party app | via app | invoice/label via app | not found | not found | first-party-adjacent listing |
| City Line / City Courier | No (Shopify app exists) | Unknown | via app | status pushed to app | AWB via app | via app | COD detected, no settlement | first-party app listing |
| Run Courier | No (aggregator, login-based) | Aggregator over TCS/Leopards/etc. | via app | via app | 4x6 AWB, load sheet | not found | COD amount in PKR | first-party app listing |
| DigiDokaan | No (API exists per app) | Shopify template shared with others, not an API | via app/API | via app | via app | not found | not found | first-party app listing |
| Asan Courier | No (name unresolved) | n/a | not found | not found | not found | not found | not found | not found |
| Dastaq Logistics | No (Shopify app only) | Unknown | via app | via app | via app | not found | not found | first-party app listing |
| Rider (withrider.com) | No (portal API settings exist) | Template only | via app/API | via app | not found | not found | not found | first-party app listing |
| MoveX (extra) | Gated behind merchant login | Unknown | API key + PDF | yes (portal) | not found | portal | not found | secondary |
| Karachi Courier (extra) | No (API key required) | Unknown | via app | tracking numbers | not found | not found | COD yes | first-party app listing |
| Oshi Courier (extra) | Not public (API exists) | Aggregator | `POST /v3/book` (landing page only) | yes | label URL | not found | not found | first-party site claim |
