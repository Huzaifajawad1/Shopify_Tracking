# Universal Courier (Devsol PK) - feature research

Researched 2026-12-01. Courier account setup rechecked 2026-12-04. This note covers Devsol's Universal Courier Pakistan Shopify app.

## Evidence limits (read first)

- **Video evidence comes from titles, descriptions and chapter links.** YouTube search exposed Devsol's descriptions, while direct watch pages and browser playback were unavailable on 2026-12-04. The earlier caption requests returned empty bodies. On-screen settings, spoken instructions and the exact Universal Courier form fields remain unverified. Section 3.4 cites courier documentation where it confirms credentials independently.
- **devsol.pk "written guides" are redirects to YouTube.** `ucp-shopify-app-settings`, `-add-return`, `-courier-analytics`, `-track-page`, `-blueex-courier`, `-digidokaan-courier`, `-run-courier` all 301 to the matching videos. There is no written help text. `devsol.pk/faq/` has no Universal Courier entries.
- **Playlist ID and count are unverified.** The initial search surfaced about 46 Shopify videos on Devsol's channel. The [Devsol product guide](https://devsol.pk/universal-courier-shopify/) links the Do Delivery settings to [video `r6zsUsYg_6w`](https://www.youtube.com/watch?v=r6zsUsYg_6w).
- Confidence tags used below: **C** = confirmed from a source URL; **I** = inferred (no source states it).

Sources (abbreviated as S1-S5):
- S1 App Store listing: https://apps.shopify.com/universal-courier-pakistan
- S2 App Store reviews: https://apps.shopify.com/universal-courier-pakistan/reviews
- S3 Product page: https://devsol.pk/universal-courier-shopify/
- S4 Channel: https://www.youtube.com/@devsolpk (video pages `https://www.youtube.com/watch?v=<ID>`)
- S5 Privacy policy host: hexonsoft.com/universal-courier-privacy-policy/

## 1. App overview

| Item | Value | Tag | Source |
|---|---|---|---|
| Developer | Devsol (partner profile slug `hexon-soft`, Hexonsoft); 29 Block M, Civic Center, Model Town, Lahore | C | S1 |
| Launched | 2022-01-14 | C | S1 |
| Rating | 5.0 from 45 reviews, all 5-star (page 1 reviewed: no complaints, no developer replies) | C | S1, S2 |
| Language | English only | C | S1 |
| Support | WhatsApp +92 323 4152099, hexonsoft@gmail.com, contact@devsol.pk | C | S4 descriptions, devsol.pk/faq |
| Courier count claim | "50+ couriers"; S3 lists 34 names | C | S1, S3 |
| Works with (Shopify badge) | Daraz Dex, DigiDokaan, Leopards, Pakistan Post, PostEx, TCS | C | S1 |
| Sibling apps | Separate single-courier apps (TCS Courier Pakistan, Leopards Courier Pakistan, M&P Courier Pakistan, Swyft Logistics), Universal SMS Pakistan, Universal WhatsApp, WooCommerce plugin | C | S3, S4 |
| Marketing line | "Connect your courier accounts and create shipment booking and order fulfillment directly from store" | C | S1 |

Universal Courier lets the merchant connect their own courier accounts on every plan and manage booking, labels and tracking from Shopify. Devsol publishes separate settings guides for providers including TCS, Leopards, Trax, M&P, PostEx, Call Courier and DigiDokaan. Recent reviews describe using Leopards and Trax together for labels and tracking, using Leopards and PostEx together, and using M&P for booking and tracking updates. Two reviews mention real-time checkout rates. [Universal Courier App Store listing](https://apps.shopify.com/universal-courier-pakistan), [Devsol setup index](https://devsol.pk/universal-courier-shopify/), [merchant reviews](https://apps.shopify.com/universal-courier-pakistan/reviews)

DigiDokaan is one connection option inside Universal Courier. Devsol's DigiDokaan video description directs merchants to connect their own DigiDokaan account. DigiDokaan's separate Shopify app connects a store to the merchant's DigiDokaan booking panel via API, and DigiDokaan advertises rate comparison, COD reconciliation and delivery through its own courier network. In our app, the merchant selects the courier account that owns each booking. A DigiDokaan integration would be an optional connection to the merchant's DigiDokaan account. [Devsol DigiDokaan setup video](https://www.youtube.com/watch?v=exzwPoAUe0o), [DigiDokaan Shopify listing](https://apps.shopify.com/digidokaan-app), [DigiDokaan courier offering](https://digidokaan.pk/)

## 2. Pricing and plan limits (all C, S1)

| Plan | Price (USD) | Limit |
|---|---|---|
| Free ("Trial") | $0 | 10 bookings per day |
| Pro | $5 one-time | 1,000 bookings for 30 days |
| Ultimate | $25 one-time | Unlimited bookings for 12 months |

- Free includes: own courier account, bulk booking in 50+ couriers, live shipment/tracking page sync, branded labels and loadsheet, courier performance report and analytics, WhatsApp sharing of tracking. (S1)
- Pro and Ultimate add fraud detection and address verification (S1). Listing wording is ambiguous: it also repeats "live tracking, branded labels and loadsheet" under the paid tiers.
- Booking credits are purchased separately ("How to Purchase Booking Credits", S4 chapter t=49 in video I5DNRYc3qXM). S3: "Unlimited order bookings", "Buy Premium License" link, no prices on page. Relationship between the credits and the Pro/Ultimate plans is unclear (I: credits may be the in-app way to buy Pro/Ultimate).
- Third-party directory claimed $5-$25/mo across 3 tiers; the Shopify listing says one-time. Trust S1.
- Pricing model takeaway: one-time purchases, not subscriptions. Very low price anchor ($5 / $25).

## 3. Feature-by-feature

Chapter timestamps come from the Urdu "complete guide" video description (I5DNRYc3qXM, 1113 s; also AhZSKkxOW88, 526 s, and ~1113 s chapter list reused on other videos). Chapter titles are C; what happens inside each is not available.

Guide chapter list (C, S4 I5DNRYc3qXM): Install app (0:00) / Purchase booking credits (0:49) / Configure Shopify checkout for Pakistan (1:22) / Shipper profile and label settings (2:17) / Courier-wise settings (4:08) / Single or bulk booking (4:23) / Cancel and re-upload booking (7:22) / Courier logs, live tracking, re-print labels (8:33) / Send tracking via Email/WhatsApp/SMS (9:41) / Download items and sales report (11:24) / What are courier analytics (13:08) / Courier reports (14:28) / Tracking page for customers (16:12).

### 3.1 Custom courier label setup and printing
Videos: "Video 19: How to setup & print custom courier Labels" (WkUBp1Ay6lQ, 126 s); Shipper profile chapter.
- Merchant: opens Shipper Profile / Label Settings, sets store logo and shipper details, then prints labels per booking or in bulk and can re-print from Courier Logs. (C for existence of Shipper Profile / Label Settings and re-print; step order I)
- Label content options (C, S4 descriptions): store logo on slip; print order item details on label; auto-calculated weight; piece count; auto-matched cities.
- Custom label/slip sizes: "custom development service for on demand label / slip size upon request" - implies standard sizes are fixed and others are paid custom work (C wording, I conclusion).
- Devsol's TCS video description mentions A4, A5 and thermal options. It links both Devsol Shopify apps, so format availability in Universal Courier and the exact thermal dimensions remain unverified. [Devsol TCS video](https://www.youtube.com/watch?v=PrvTdjkZbuQ)
- Courier-native label: the app prints its own branded slip with the courier tracking number (I; may also offer the courier's own slip).

### 3.2 Bulk booking and auto fulfillment
Videos: Video 21 Trax (W6QOubU62II, 258 s), Video 17 Leopards (TGsDU5Ob6CE), Video 14/16 promos, Video 26 (cBiqfkZvkn0, 30 s), Video 15/10 Swyft.
- Create single or bulk booking from the Shopify order page; order details are editable before upload to the courier portal. (C)
- Fulfillment: automatic or manual setting; full or partial fulfillment; fulfillment email with tracking; SMS with brand name (C). Description of Video 10 (Swyft): "Once the order is booked..." fulfillment happens automatically (C, truncated).
- Tracking number and link saved to order as searchable tags and in order details (C). Exact tag format unknown.
- Booking can be cancelled and re-uploaded (C chapter). Detailed per-booking logs on success (C).
- Auto-booking on order creation (without a click): NOT stated. Only "auto order fulfillments" after booking is stated.

### 3.3 Purchasing credit for booking
Video 22 (vnK_LK-hIR8, 58 s). Description is boilerplate only. Chapter "How to Purchase Booking Credits". Mechanism (Shopify billing vs external payment page) unknown. (I: likely via the Pro/Ultimate Shopify charge or a Devsol payment link.)

### 3.4 Per-courier configuration
Devsol's Urdu guide links courier settings at 4:08, between shipper profile and label settings at 2:17 and shipment booking at 4:23. Devsol's current product guide links individual courier walkthroughs. The available descriptions cover booking, tracking and labels. [Devsol product guide](https://devsol.pk/universal-courier-shopify/), [older settings guide](https://devsol.pk/3681-2/), [courier settings at 4:08](https://youtu.be/I5DNRYc3qXM?t=248)

The provider sources below verify portal locations and some account requirements. Universal Courier's exact fields, API hosts and whether the merchant can edit a base URL remain unverified. A portal is where the merchant signs in or retrieves a credential. An API base URL is the server address the adapter uses for requests.

| Provider | Account and credentials confirmed by provider | Portal, API URL and walkthrough evidence |
|---|---|---|
| PostEx | Merchant gets an API token from the PostEx account dashboard and enters it in app settings. | [PostEx's Shopify setup guide](https://logistics-shopify.postex.pk/), [merchant dashboard](https://merchant.postex.pk/login), [Devsol setup video](https://www.youtube.com/watch?v=VK1vJ89q9Xw). The [repository API audit](courier-apis-major.md#1-postex) records the host `https://api.postex.pk` from the vendor guide, which was inaccessible in this refresh. |
| Leopards | Leopards provides an API key and API password. Its Shopify onboarding also asks for brand, contact and pickup defaults. | The [repository API audit](courier-apis-major.md#2-leopards-courier) records routes under `https://merchantapi.leopardscourier.com/api/` from a mirrored vendor guide. [Leopards Shopify FAQ](https://www.leopardscourier.com/faqs), [merchant portal](https://ecom.leopardscourier.com/), [Devsol setup video](https://www.youtube.com/watch?v=krGQddADMBo). |
| TCS | The Envio COD API guide documents a TCS-issued client ID and secret for a bearer token, TCS-issued e-commerce credentials for an access token, and a TCS account number for booking. | Envio hosts are `https://devconnect.tcscourier.com` for UAT and `https://ociconnect.tcscourier.com` for production. [TCS environments](https://envio.tcscourier.com/COD-API-UserManual.pdf#page=3), [authorization](https://envio.tcscourier.com/COD-API-UserManual.pdf#page=4), [e-commerce authentication](https://envio.tcscourier.com/COD-API-UserManual.pdf#page=5), [booking](https://envio.tcscourier.com/COD-API-UserManual.pdf#page=6), [Devsol setup video](https://www.youtube.com/watch?v=PrvTdjkZbuQ). |
| Trax | Trax operates the Sonic merchant portal and its own Shopify booking app. The portal confirms merchant sign-in. The current API credential requirements still need confirmation from Trax. | The [repository API audit](courier-apis-major.md#5-trax-sonic-sonicpk) records `https://sonic.pk/api/` and the reported test base `https://app.sonic.pk/api/` from secondary sources and earlier unauthenticated checks. [Sonic portal](https://sonic.pk/cod/login), [Trax Shopify listing](https://apps.shopify.com/sonic-trax), [Devsol setup video](https://www.youtube.com/watch?v=gwsqJBKkzCM). |
| M&P | M&P provides merchant COD accounts and a customer portal. Ask M&P for the active account's API contract. | The [repository live-readiness audit](courier-live-readiness.md#2026-12-02-url-refresh-official-pages-only-nothing-signed-in-to) records the Swagger API base `https://mnpcourier.com/mycodapi`. The Swagger UI was reachable in this refresh and its JSON schema was inaccessible. [M&P corporate COD](https://mail.mulphilog.com.pk/cod.php), [M&P customer portal](https://mnpcourier.com/cplight/), [Swagger UI](https://mnpcourier.com/mycodapi/swagger/ui/index), [Devsol setup video](https://www.youtube.com/watch?v=cFqcefi0pFY). |
| Call Courier | Call Courier's site says it is now PostEx. The legacy COD portal still displays a login ID and password form. Confirm with PostEx which contract applies to an existing account. | The public sources confirm the portal and brand transition. A current booking API contract remains unverified. [Call Courier announcement](https://callcourier.com.pk/), [legacy Call Courier COD portal](https://cod.callcourier.com.pk/Login), [PostEx announcement](https://www.youtube.com/watch?v=BnIMJtaMn4k), [Devsol setup video](https://www.youtube.com/watch?v=6o5lSB6W6ys). |
| DigiDokaan | The merchant connects their DigiDokaan account. DigiDokaan confirms its booking-panel API in its own Shopify listing. Credential format and API URL remain unverified. | [DigiDokaan sign-in](https://web.digidokaan.pk/), [DigiDokaan Shopify listing](https://apps.shopify.com/digidokaan-app), [Devsol setup video](https://www.youtube.com/watch?v=exzwPoAUe0o). |

TCS publishes separate onboarding instructions for its own E-Connect Shopify app and its developer portal. E-Connect calls the COD portal username and password its API key and API password. The developer portal specifies app registration, a client ID and API product subscription, with successful UAT required before production access. Confirm the applicable credential set with TCS. The Envio guide specifies GET for both token calls and illustrates JSON request bodies. Confirm which parameter transport the issued endpoint accepts before changing the adapter or releasing additional direct operations. [TCS E-Connect Shopify instructions](https://www.tcsexpress.com/plugins), [TCS developer portal onboarding](https://uat.tcscourier.com/getting-start), [Envio authorization](https://envio.tcscourier.com/COD-API-UserManual.pdf#page=4), [Envio authentication](https://envio.tcscourier.com/COD-API-UserManual.pdf#page=5)

The historical inventory below lists walkthroughs and possible fields. Treat inferred fields as open questions until a primary source or a merchant's account confirms them.

| Courier | Video (ID) | Notes from source | Likely fields (I) |
|---|---|---|---|
| TCS | 27 (23H-7agVjPI), 73 (wVKfOGQ6EKE), 87 (PrvTdjkZbuQ) | Official TCS COD API guide linked above | Exact Devsol form unverified |
| Leopards | 28 (hph3Jq4vx2U, 8.7k views), 72, 88 | Standalone Leopards Courier Pakistan app also exists | Shipper ID, origin city |
| Trax | 29 (gwsqJBKkzCM), 21 | Sonic merchant account | API key, pickup address ID, service type |
| M&P | 30 (y_sNICt3CCA), 71, 52 promo | M&P COD merchant account | Username/password, account no. |
| Call Courier | 31 (6o5lSB6W6ys) | Legacy COD portal requires a login ID and password | Exact Devsol form unverified |
| Swyft | 32, 10, 15 | Dedicated app swyft-logistics-official too | API key |
| BlueEx | VD6dKIG-Gq0 (82 s) | Redirect page devsol.pk/ucp-shopify-blueex-courier | username, password, account no. |
| PostEx | 34 (VK1vJ89q9Xw) | Official PostEx guide documents the merchant token | Pickup address code |
| Daewoo (Fastex) | 35 (jCg5H4pJLSU) | | username/password |
| CourierX | 36 (ut5ojikG9wc) | "Courierx Next" later | API key |
| BlinkEx | 66 (l1y7IqB36l4, 345 s) | site: blinkex.co | API key |
| Active Courier | 67 (66Gt4PVi9Kk) | site: activecourier.pk | API key |
| Bouraq Express | 68 (ROXwkSZboS4) | site: bouraqcod.com | API key |
| Daraz Dex | af-SU50Kw7Q | | seller/API credentials |
| Do Deliver ("Do Delivery") | [r6zsUsYg_6w](https://www.youtube.com/watch?v=r6zsUsYg_6w) | Linked from the Devsol product guide | Unknown |
| AHL | TTyQf1Vl_pE (62 s, 28 views, no captions) | | |
| City Line | w47_yHde4LM (203 s) | | |
| Pakistan Post | SsQAzX2q8x4 (151 s) | | |
| Run Courier | Ep8ObCFkaKI | | |
| DigiDokaan | exzwPoAUe0o | Description confirms connecting the merchant's DigiDokaan account | Unknown |
| Asan Courier | w9s8hZBhWW8 | | |
| Dastaq Logistics | 5rv8lgXlMFE | | |

Other couriers named on S3: Tranzo, Insta World, Rider by TPL, Oshi, Smartlane, Rocket, Barq Raftar, Artex, Ting Express, NCS Pak, Radipo, TQS, Shooter Delivery, Deshi Express, Ship NOC, Falcomail, Barq Xpress. Newer videos add Courierx Next. (C names, S3 / S1)

Additional (C, S4 descriptions): "auto matched cities" - city matching against each courier's city list.

### 3.5 Bulk upload parcels and live tracking
Video titles of every newer courier video are "Bulk Upload Parcels & Live Tracking" (C). Behavior: bulk selected orders pushed to the courier API, status polled and synced into the app and to the order (C: "update shipment status", "Live Tracking Sync", review: "automatically tracks parcels and updates the latest shipment status directly in Shopify"). Sync interval, status mapping, and whether Shopify fulfillment status or only tags change: unknown.

### 3.6 Loadsheet generation and scan and dispatch
Video K-wmY_D_j8w (181 s, 728 views). C: generates loadsheet; scanner to scan parcels. (S3: "Generate loadsheets and use the scanner"; "parcel scanning".)
- Loadsheet contents: not stated. (I: courier, date, list of CN/tracking numbers, consignee name/city, COD amount, piece count, weight, shipper signature, total counts.)
- Scan and dispatch (I): scan barcode of each label with a scanner/phone to add to a dispatch batch, confirms that the parcel physically handed to the rider, then marks dispatched.

### 3.7 Self-courier delivery for in-store riders
Video m4gJXabsyoU (159 s, 150 views). C: "add a self courier solution ... manage in-store deliveries with your own riders ... Create custom labels, update shipment status, generate loadsheets, and view analytics." "Self Courier" appears in S3 courier settings list. Rider assignment fields and the way status gets updated (manual vs rider link): unknown. (I: rider name/phone, manual status buttons.)

### 3.8 Return shipments
Video Y_MSmzSXCpg (105 s). C (description): "Add or manage return shipment directly from Shopify for detailed insights by shipment status and city to improve courier operational management." S3: returns management. Merchant adds a return shipment against an order; return data feeds analytics by status and city. Form fields unknown.

### 3.9 Courier analytics and performance with bulk filters
Video uRtlnVtt0Tg (118 s); guide chapters "What are courier analytics" and "Courier reports". C: "View and download the courier report to identify the best courier for your online store based on their delivery and return ratios"; items/sales report downloadable. Filters: "bulk filters" (title) - dimensions unknown. (I: date range, courier, status, city, payment type.) (I metrics: delivered %, returned %, in-transit, average delivery days, by courier and city.)

### 3.10 Branded customer tracking page
Video iGCXWQvTRkE (84 s); chapter "Add Tracking Page for customers". C: customer-facing page; review says branded ("branded tracking page provides a professional and reliable customer experience"). Setup likely creates a Shopify page/app-proxy page (I). Branding options (logo, colors, text, courier timeline) unknown. Tracking sharing via Email, WhatsApp, SMS (C).

### 3.11 Shipper profile and app settings
Video QMvN26vnGtM (redirect target of `ucp-shopify-app-settings`; not in search results, so title and description not read). Guide chapters: "Configure Shopify Checkout for Pakistan" (C title only; I: required phone/city fields, COD payment method, province/city mapping) and "Shipper Profile / Label Settings" (C title only; I: shipper name, phone, address, city, logo). Purchased credits and SMS sender brand name referenced (C: "SMS with your brand name").

### 3.12 Duplicate and fraud customers and address verification
Video bDxQ-tRE_08 (79 s, 306 views). C: exists; paid tiers only (S1). Reviews: "AI address verification" (one reviewer, S2). Fraud rules and signals are NOT documented. (I: same phone/address across orders, repeated returns/cancellations, invalid phone format, unmatched city, address-quality score.) Whether data is store-scoped or shared across Devsol merchants: unknown.

### 3.13 Courier invoices and payment tracking for reconciliation
Video vnabgDNNM0k (239 s, 874 views). C title: "Add Courier Invoices & Track Payments For Reconcile". Related sibling: WooCommerce "Upload & Reconcile Courier Finance" (bDAZCRyUtV8) suggests invoice/finance file upload matched to bookings (I). Field list (I): courier, invoice number, date, CN/tracking, COD amount, shipping charge, tax/GST, net payable, payment received date and reference. Whether it matches automatically: unknown.

### 3.14 Complete guides (English and Urdu)
Video 70 Urdu guide (I5DNRYc3qXM, 1113 s, 6.7k views, Urdu title "book shipments in any courier of Pakistan"), Video 50 (AhZSKkxOW88, 526 s, 7.0k views). Chapters in section 3. Also a WooCommerce guide (Video 81), not in scope. Reports: "Download Items / Sales Report" (C chapter).

### 3.15 Other confirmed features
- Cancel and re-upload bookings (C chapter).
- Courier logs / shipment logs (C).
- Customer notification via Email, SMS (brand-name sender), WhatsApp share (C).
- Real-time checkout rates appear in two merchant reviews. Devsol's listing does not confirm the feature. [Merchant reviews](https://apps.shopify.com/universal-courier-pakistan/reviews), [Devsol listing](https://apps.shopify.com/universal-courier-pakistan)
- COD handling: "COD management smooth" (one review).
- Universal Courier lists WhatsApp tracking sharing on all plans. Devsol lists separate WhatsApp and robocall products. Automated COD confirmations and Shopify Flow support remain unverified for Universal Courier. [Universal Courier listing](https://apps.shopify.com/universal-courier-pakistan), [Devsol products](https://devsol.pk/universal-courier-shopify/)

## 4. Automations summary
| Automation | Tag |
|---|---|
| Auto fulfillment after booking (full/partial) | C |
| Fulfillment email with tracking | C |
| SMS (branded sender) and WhatsApp share of tracking | C |
| Tracking number and link saved as searchable order tags | C |
| Live status sync from couriers into Shopify order | C (reviews, descriptions) |
| Auto weight, piece count, city matching | C |
| Auto-booking trigger on new order | Not stated |
| Fraud tag / auto-hold on risky orders | Not stated (I) |

## 5. Comparable Pakistani courier Shopify apps
App Store pages are inconsistent: search snippets listed features, but fetches of some pages returned "not currently available on the Shopify App Store". Verify before relying.

| App | Evidence | Features Universal Courier lacks (per source) |
|---|---|---|
| Courierify: COD Confirm & Ship (GrowZar) - https://apps.shopify.com/courierify | Fetched. 5.0 from 62 reviews, launched 2026-01-30. Starter $9.99/mo (2,000 bookings, 900 WhatsApp msgs), Pro $19.99/mo, GrowZar $99.99/mo | WhatsApp then robo-call COD confirmation with auto-cancel/flag; buyer risk scores from delivery history across its store network; rule-based auto-booking; own-rider delivery; failed-delivery follow-up; return receiving by scan; settlement matching/audit; ERP/WMS and webhooks |
| Courifire - COD & Couriers (TechEx) - https://apps.shopify.com/universal-courier | Search snippet only; page fetch says not available | WhatsApp and AI-call COD confirmation (per snippet) |
| Indus Courier (Indus Apps) - https://apps.shopify.com/indus-courier | Search snippet only; page says not available | WhatsApp COD confirmation with autopilot booking; free tier 200 parcels/month and 1 courier account (snippet, unverified) |
| All In One Courier (Wovrex) | Snippet only; page says not available | Paid from $9.99/mo (snippet, unverified); labels, loadsheets, courier log |

Public sources leave automated COD confirmation, auto-booking rules, cross-store buyer risk, bank-evidence settlement matching, and webhooks unverified. Devsol advertises carrier breadth, one-time pricing, loadsheet scanning, self-courier, and returns analytics. [App Store listing](https://apps.shopify.com/universal-courier-pakistan), [Devsol product guide](https://devsol.pk/universal-courier-shopify/)

## 6. Implications for our app (inferred)
- Connect the merchant's own courier account under the current shop. Show the courier's portal link and the credential fields its contract requires. Use the courier's documented API environment in the adapter and add account-specific endpoints only when the courier confirms them. Verify each account before enabling direct booking. [Courier pilot readiness](courier-live-readiness.md)
- Match baseline: multi-courier bookings, label/loadsheet, tracking sync, tags, returns, analytics, tracking page.
- Beat on: COD confirmation, auto-booking rules, settlement reconciliation with evidence and ambiguous-match review (project guardrails), store-scoped buyer risk.
- Verify before copying: label sizes, fraud signals, reconciliation fields and credential fields need hands-on testing with a trial install (free plan, 10 bookings per day) because no written docs exist.

## 7. Feature checklist

| Feature | Description | Confirmed/Inferred | Source |
|---|---|---|---|
| Own courier account connection | Merchant connects their own provider account. Credential requirements vary by provider. | C (Universal Courier form fields unverified) | [Shopify listing](https://apps.shopify.com/universal-courier-pakistan) and section 3.4 |
| 34+ courier integrations | TCS, Leopards, Trax, M&P, PostEx, BlueEx, Call, Swyft, Daewoo, CourierX, BlinkEx, Active, Bouraq, Daraz Dex, Do Deliver, AHL, City Line, Pakistan Post, Run, DigiDokaan, Asan, Dastaq, others | C | S1, S3, S4 |
| Single and bulk booking | From Shopify order page; editable before upload | C | S4 AhZSKkxOW88 |
| Cancel and re-upload booking | Redo failed or cancelled bookings | C (chapter) | S4 I5DNRYc3qXM |
| Auto fulfillment | Auto or manual; full or partial | C | S4 AhZSKkxOW88 |
| Fulfillment email and branded SMS | Tracking sent on fulfillment | C | S4 AhZSKkxOW88 |
| WhatsApp tracking share | Share link to customer | C | S1 |
| Order tags with tracking | Searchable tracking number and link tags | C | S4 AhZSKkxOW88 |
| Custom label with store logo | Branded slip; item details, weight, pieces | C | S4 AhZSKkxOW88 |
| Label formats (A4, A5, thermal) | Mentioned in Devsol's TCS video description. Available formats and thermal dimensions in Universal Courier are unverified. | C (description only) | [Devsol TCS video](https://www.youtube.com/watch?v=PrvTdjkZbuQ) |
| Re-print labels | From courier logs | C (chapter) | S4 I5DNRYc3qXM |
| Shipment logs | Per-booking success logs | C | S4 |
| Live tracking sync | Courier status pulled into app and order | C | S1, S2 |
| Auto city matching | Match Shopify city to courier city list | C | S4 |
| Loadsheet generation | Batch handover sheet; contents unspecified | C (contents I) | S4 K-wmY_D_j8w |
| Scan and dispatch | Barcode scan to confirm dispatch | C (mechanics I) | S4 K-wmY_D_j8w |
| Self-courier / in-store riders | Own rider deliveries with labels, status, loadsheet | C | S4 m4gJXabsyoU |
| Return shipments | Add and manage returns, by status and city | C | S4 Y_MSmzSXCpg |
| Courier analytics | Delivery and return ratios per courier | C | S4 AhZSKkxOW88 |
| Analytics bulk filters | Filter dimensions unspecified | C (dims I) | S4 uRtlnVtt0Tg |
| Items / sales report download | Export reports | C (chapter) | S4 I5DNRYc3qXM |
| Branded customer tracking page | Public page for buyers | C (options unknown) | S4 iGCXWQvTRkE, S2 |
| Shipper profile / label settings | Shipper identity and label defaults | C (fields I) | S4 I5DNRYc3qXM |
| Shopify checkout config for Pakistan | Checkout fields setup | C (title) | S4 I5DNRYc3qXM |
| Booking credits purchase | Buy credits for bookings | C (mechanics unknown) | S4 vnK_LK-hIR8 |
| Duplicate / fraud customer detection | Paid plans only; signals undocumented | C (rules I) | S1, S4 bDxQ-tRE_08 |
| Address verification | "AI" per one reviewer; paid plans | C | S1, S2 |
| Courier invoices and payment reconciliation | Add invoices, track payments | C (fields I) | S4 vnabgDNNM0k |
| Pricing | Free 10/day; Pro $5 (1,000/30d); Ultimate $25 (unlimited/12mo) | C | S1 |
| Checkout shipping rates | Two merchant reports | Unverified by Devsol | S2 |
| Auto-booking on order create | Not stated | Unknown | - |
| COD confirmation (WhatsApp/call) | Tracking sharing is listed, and Devsol lists separate WhatsApp and robocall products | Unknown for Universal Courier | S1, S3 |
