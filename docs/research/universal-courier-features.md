# Universal Courier (Devsol PK) - feature research

Researched 2026-12-01. Target: "Universal Courier Pakistan" Shopify app by Devsol (hexonsoft.com / devsol.pk), Lahore.

## Evidence limits (read first)

- **Video transcripts could not be fetched.** The YouTube caption tracks exist (auto-generated, `hi` and some `en-US`) but the timedtext endpoint returned empty bodies for every video. No spoken or on-screen content from the videos is known.
- **Video detail comes from titles, durations, view counts and descriptions only.** Per-courier videos have near-identical boilerplate descriptions, so the exact credential fields shown on screen are NOT confirmed. Credential fields in this file are marked inferred (from each courier's public API norms).
- **devsol.pk "written guides" are redirects to YouTube.** `ucp-shopify-app-settings`, `-add-return`, `-courier-analytics`, `-track-page`, `-blueex-courier`, `-digidokaan-courier`, `-run-courier` all 301 to the matching videos. There is no written help text. `devsol.pk/faq/` has no Universal Courier entries.
- **Playlist ID unknown.** I found about 46 Shopify videos on channel `@devsolpk` through YouTube search (plus WooCommerce, Shopify Flow and WhatsApp videos, which are out of scope). A "Do Deliver" video was not found in search; the website lists "Do Delivery" settings video. Playlist order and the "43" count are not verified.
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

Model: merchant connects their OWN courier account credentials (S1 "Connect your own courier account"), so Devsol is a booking/label/tracking layer, not a rate-shopping reseller. Reviews also mention real-time checkout rates (one review; unconfirmed elsewhere).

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
- Formats A4 / thermal 4x6 / airway bill: NOT stated anywhere found. Unknown.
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
Each video is 60-400 s. Descriptions confirm only the courier and capabilities: bulk parcel upload, live tracking sync, branded label, tracking via Email/SMS/WhatsApp, shipment logs, loadsheet, analytics. Newer ones say: "Connect your <X> account ... create custom labels, update shipment status, generate loadsheets, and view analytics directly from Shopify." (C)

Generic credential fields (ALL I, not shown in sources): API key / token or username + password, account/customer/shipper ID, pickup/origin city or branch, service type (e.g. COD/overnight/standard), optional default weight and piece count, order-status-to-courier mapping. Per courier:

| Courier | Video (ID) | Notes from source | Likely fields (I) |
|---|---|---|---|
| TCS | 27 (23H-7agVjPI), 73 (wVKfOGQ6EKE), 87 (PrvTdjkZbuQ); API-key how-to fHz7td2KFfs referenced | A TCS API key is required (C, "To get TCS API Key" video link) | API key, username/password, cost center code, pickup city |
| Leopards | 28 (hph3Jq4vx2U, 8.7k views), 72, 88 | Standalone Leopards Courier Pakistan app also exists | API key + password, shipper ID, origin city |
| Trax | 29 (gwsqJBKkzCM), 21 | | API key, pickup address ID, service type |
| M&P | 30 (y_sNICt3CCA), 71, 52 promo | | username/password, account no. |
| Call Courier | 31 (6o5lSB6W6ys) | | login ID, key, shipper details |
| Swyft | 32, 10, 15 | Dedicated app swyft-logistics-official too | API key |
| BlueEx | VD6dKIG-Gq0 (82 s) | Redirect page devsol.pk/ucp-shopify-blueex-courier | username, password, account no. |
| PostEx | 34 (VK1vJ89q9Xw) | | API token, pickup address code |
| Daewoo (Fastex) | 35 (jCg5H4pJLSU) | | username/password |
| CourierX | 36 (ut5ojikG9wc) | "Courierx Next" later | API key |
| BlinkEx | 66 (l1y7IqB36l4, 345 s) | site: blinkex.co | API key |
| Active Courier | 67 (66Gt4PVi9Kk) | site: activecourier.pk | API key |
| Bouraq Express | 68 (ROXwkSZboS4) | site: bouraqcod.com | API key |
| Daraz Dex | af-SU50Kw7Q | | seller/API credentials |
| Do Deliver ("Do Delivery") | video not found in search | Named on S3 | unknown |
| AHL | TTyQf1Vl_pE (62 s, 28 views, no captions) | | |
| City Line | w47_yHde4LM (203 s) | | |
| Pakistan Post | SsQAzX2q8x4 (151 s) | | |
| Run Courier | Ep8ObCFkaKI | | |
| DigiDokaan | exzwPoAUe0o | | |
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
- Checkout rates at checkout: one review only (S2); not on S1 feature list. Treat as unconfirmed.
- COD handling: "COD management smooth" (one review).
- No Shopify Flow/WhatsApp/robo-call inside this app; those are separate Devsol products (Universal WhatsApp, Robo Calls) shown in S4.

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

Gap summary: Universal Courier appears to lack COD order confirmation (WhatsApp/call), auto-booking rules, cross-store buyer risk, settlement matching with bank evidence, and webhooks. Its edge is breadth (34+ couriers), one-time low price, loadsheet scan, self-courier, and returns analytics.

## 6. Implications for our app (inferred)
- Match baseline: multi-courier bookings with credentials per shop, label/loadsheet, tracking sync, tags, returns, analytics, tracking page.
- Beat on: COD confirmation, auto-booking rules, settlement reconciliation with evidence and ambiguous-match review (project guardrails), store-scoped buyer risk.
- Verify before copying: label sizes, fraud signals, reconciliation fields and credential fields need hands-on testing with a trial install (free plan, 10 bookings per day) because no written docs exist.

## 7. Feature checklist

| Feature | Description | Confirmed/Inferred | Source |
|---|---|---|---|
| Own courier account connection | Merchant enters own courier credentials per courier | C (fields I) | S1 |
| 34+ courier integrations | TCS, Leopards, Trax, M&P, PostEx, BlueEx, Call, Swyft, Daewoo, CourierX, BlinkEx, Active, Bouraq, Daraz Dex, Do Deliver, AHL, City Line, Pakistan Post, Run, DigiDokaan, Asan, Dastaq, others | C | S1, S3, S4 |
| Single and bulk booking | From Shopify order page; editable before upload | C | S4 AhZSKkxOW88 |
| Cancel and re-upload booking | Redo failed or cancelled bookings | C (chapter) | S4 I5DNRYc3qXM |
| Auto fulfillment | Auto or manual; full or partial | C | S4 AhZSKkxOW88 |
| Fulfillment email and branded SMS | Tracking sent on fulfillment | C | S4 AhZSKkxOW88 |
| WhatsApp tracking share | Share link to customer | C | S1 |
| Order tags with tracking | Searchable tracking number and link tags | C | S4 AhZSKkxOW88 |
| Custom label with store logo | Branded slip; item details, weight, pieces | C | S4 AhZSKkxOW88 |
| Label formats (A4/thermal/AWB) | Sizes unspecified; custom sizes paid | Unknown | S4 |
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
| Checkout shipping rates | Single review claim | I | S2 |
| Auto-booking on order create | Not stated | Unknown | - |
| COD confirmation (WhatsApp/call) | Not in this app; separate Devsol products | C (absence) | S1, S4 |
