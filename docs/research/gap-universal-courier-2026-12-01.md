# Gap audit: Universal Courier (Devsol PK) vs cod-trust-tracker, 2026-12-01

Method: read routes, services, providers.ts, label/rules/tracking-brand modules, tests list. Nothing was run. Key caveat: **no connector has run against a real courier account** (plan doc), so "DONE" means code plus fixture tests, not production-proven.

Web refresh: the Shopify listing (apps.shopify.com/universal-courier-pakistan) still shows Free 10/day, Pro $5, Ultimate $25 one-time, 5.0 from 45 reviews, launched 2022-01-14; badges Daraz Dex, DigiDokaan, Leopards, Pakistan Post, PostEx, TCS; fraud and address verification on paid tiers only. Nothing new found. A second search snippet shows a 4.7/115 count on another locale and a "Hexon Soft" vs "Devsol" developer name (same partner profile). The YouTube channel page (@devsolpk) returned only navigation chrome via fetch; search engines surface no video pages. So the video list below is the research doc's, unrefreshed and unverified. Transcripts remain unavailable, so per-courier credential fields and loadsheet/fraud contents are still inferred.

## Table (status: DONE / PARTIAL / MISSING / N/A)

### Couriers (3.4, checklist "34+ couriers")
| Row | Status | Evidence / gap |
|---|---|---|
| PostEx, Leopards, M&P book/cancel/track/cities | DONE (fixtures only) | `couriers/adapters/*.server.ts`, `providers.ts`, `tests/couriers/`. Unverified live; each needs a real test booking before enabling. |
| Trax | PARTIAL | secondary-source adapter; product type, status vocab, city IDs unconfirmed. |
| TCS | PARTIAL | `capabilities: ["label","payments"]` only. No book/cancel/track. Needs TCS API doc or UAT. Size M once doc exists. |
| Call Courier | PARTIAL | track only (public endpoint); no booking. |
| Swyft, BlueEx, Daewoo, Pakistan Post, CourierX, BlinkEx, Active, Bouraq, Daraz DEX, Do Deliver, AHL, City Line, Run, DigiDokaan, Asan, Dastaq | PARTIAL | registered with placeholder credential fields, `capabilities: []`; fall back to portal CSV (generic template only, `dispatch/csv-templates.ts`), tracking CSV import, manual status. No API booking, label, or live tracking. Blocked on API docs (Do Deliver is "secondary" but no adapter). |
| Tranzo, Insta World, Rider TPL, Oshi, Smartlane, Rocket, Barq Raftar, Artex, Ting, NCS, Radipo, TQS, Shooter, Deshi, Ship NOC, Falcomail, Barq Xpress, Courierx Next | MISSING | not in `providers.ts` (only `OTHER`). Registry entry S each, adapter blocked on docs. |
| Per-courier settings (origin city, service type, default weight, shipper profile) | DONE | `app.couriers.tsx` save_settings; `settingKeys`. Per-courier-specific fields (pickup code, MP location/insert type) in credentialFields. |
| Auto city matching | DONE | `automation/city-match.ts`, `app.city-mapping.tsx`, `city-cache.server.ts`. |

### Booking, fulfilment, tags, notifications (3.2, 3.15)
| Row | Status | Evidence / gap |
|---|---|---|
| Single/bulk booking from orders | DONE | `app.shipments.tsx` book_api, `booking.server.ts`, `tests/courier-booking*.database.test.ts`. |
| Edit order details before upload | MISSING | no edit-before-book form (address/phone/COD/weight/pieces override). |
| Cancel at courier | DONE | `automation/cancel.server.ts`. |
| Re-upload/rebook after cancel or failure | PARTIAL | review/resolve exists; no explicit "rebook" action that clears prior attempt (auto-sweep skips orders with earlier attempts). |
| Auto-fulfilment | PARTIAL | `autoFulfill` after booking (`booking.server.ts` ~L251). No partial-fulfilment choice (line-item subset), no manual/auto toggle per order, no confirmation that fulfilment email/notify flag is set. |
| Tracking tags | DONE | `automation/tags.server.ts` (`courier:x`, `cn:y`), optional scope. |
| Fulfilment email with tracking | PARTIAL | depends on Shopify notify flag; not verified in `fulfillmentCreate`. |
| Branded SMS to buyer | MISSING | no SMS provider/service anywhere. Needs vendor choice (Pakistan SMS gateway with masking), consent. L. |
| WhatsApp tracking share | DONE | `tracking-share.server.ts`, `automation/share.server.ts`, shipments "share_tracking" (wa.me text, number not saved). |
| Email tracking share | MISSING | no email send path. M. |
| Auto-booking rules | DONE (beyond UC) | `app.booking-rules.tsx`, `automation/rules.ts` (payment, include/exclude cities, min/max total, max risk, COD-confirmed). |
| Credits purchase | N/A | Shopify billing (founder decided); `shopify-pricing.ts`. |
| Plan limit gating (10/day free) | N/A | own pricing. |

### Labels (3.1)
| Row | Status | Evidence / gap |
|---|---|---|
| Label formats | DONE | `label-settings.ts`: A4 4/2/1-up, thermal 4x6, 4x4; Code 128 (`code128.ts`); `tests/labels.test.ts`. |
| Store logo | DONE | showLogo + https logoUrl. UC likely uses upload; ours is URL only (PARTIAL for upload; S). |
| Order items, weight, pieces, COD big, shipper phone, note, footer | DONE | toggles in `app.labels.tsx`. Weight shows via `formatWeightKg`; no toggle to hide it. |
| Courier-native label PDF | PARTIAL | PostEx, TCS, Trax only; others use own slip. |
| Re-print from log | DONE | `app.shipments_.log.tsx`, labels print route. |
| Custom sizes on request | N/A | UC paid service. Optional custom width/height P2 (S). |
| Shipper profile | DONE | `app.couriers.tsx` profiles; `shipper-profiles.server.ts`. |

### Dispatch, riders, returns (3.6-3.8)
| Row | Status | Evidence / gap |
|---|---|---|
| Loadsheet generate/print/export | DONE | `app.dispatch_.loadsheet.$id.tsx`, `dispatch.server.ts`, tests. |
| Scan and dispatch | DONE | `ScanPanel`, `scan.ts`; hardware scanner via text input. No phone-camera scanning (P2, S/M). |
| Courier-specific loadsheet via courier API | MISSING | `loadsheet` capability unused by adapters. Low value. |
| Self courier / own riders | DONE | `app.riders*.tsx`, `rider.$token.tsx`, cash handover to cashbook, tests. |
| Return shipments | DONE | `app.returns.tsx`, `app.dispatch_.returns-scan.tsx`, Shopify returns. |
| Return analytics by status/city | PARTIAL | analytics covers status/city; confirm return-specific breakdown (not verified in code). |

### Tracking, analytics, reports (3.5, 3.9, 3.10, 3.14)
| Row | Status | Evidence / gap |
|---|---|---|
| Live tracking sync | PARTIAL | `tracking-sync.server.ts` every 2h, only for API-capable couriers; others manual/CSV. 2h interval is slow vs "live". |
| Branded tracking page | DONE | `track.$token.tsx`, `app.tracking-brand.tsx` (name, logo, colour, WhatsApp, email, message, show courier/timeline, upsell), lookup page `track.lookup.$slug.tsx`. Not yet deployed behind proxy (open item). |
| Courier logs | DONE | `app.shipments_.log.tsx`, `automation/log.server.ts`. |
| Courier analytics + filters | DONE | `app.courier-analytics.tsx`: date, courier, account, city, payment, status, channel, min sample; CSV export. |
| Items/sales report download | PARTIAL | `app.reports.tsx` exports operations CSV; no per-line-item (SKU/qty) sales-by-courier report. M, `reports.server.ts`. |
| Checkout shipping rates | MISSING | unconfirmed in UC (one review). Requires Shopify carrier service; P2. |
| Configure checkout for Pakistan | MISSING | no guidance/validation page (phone/city required, COD, province mapping). S-M: setup checklist route. |

### Risk, reconciliation (3.12, 3.13)
| Row | Status | Evidence / gap |
|---|---|---|
| Duplicate/fraud detection | DONE | `app.order-risk.tsx`, `order-risk/*` (phone, name, address, duplicates, blocklist, history, auto-hold), tests. Store-scoped by design. |
| Address verification | PARTIAL | heuristic score (`address.ts`); no "AI"/geocoding verification. P2. |
| Courier invoices and payment tracking | DONE | `app.courier-invoices.tsx` CSV preview/confirm/export, payment status per courier. |

### Guides and other
| Row | Status | Evidence / gap |
|---|---|---|
| Urdu guides / video walkthroughs | MISSING | no help content, no locale/Urdu strings (grep found none). UC is English-only app but offers Urdu videos. |
| In-app onboarding for courier credentials ("how to get API key") | PARTIAL | `courierSignupLinks` for 3 couriers only; help text minimal. |
| Support | DONE | `app.support.tsx`. |

## Prioritised build list

**P0 (daily ops)**
1. Live-account verification of PostEx, Leopards, M&P, Trax (test booking, duplicate handling, status vocab); fix adapters. Acceptance: one real booking, cancel, track per courier recorded as evidence; fixtures updated. L, `adapters/*`, `providers.ts`, docs.
2. Pre-booking edit (name/phone/address/COD/weight/pieces/city override) in shipments booking UI. Accept: edited values reach the adapter request, are not persisted as PII, audit logged; test in `courier-booking.test`. M, `app.shipments.tsx`, `booking.server.ts`.
3. Rebook action after cancel/failed. Accept: new attempt with new idempotency key only when prior attempt FAILED/CANCELLED, never when PENDING/REVIEW. M, `booking.server.ts`, `app.shipments.tsx`.
4. Courier API for the next most-used couriers (TCS, Swyft, BlueEx, Daewoo, Pakistan Post, Daraz DEX) once docs obtained; until then keep CSV templates per courier. Accept per courier: book/cancel/track fixture tests. L each; blocked on docs.
5. Per-courier portal CSV templates (current generic only). M, `csv-templates.ts`.
6. Tracking sync: faster interval and webhook where offered (Leopards webhook route exists `api.webhooks.leopard.tsx`); accept configurable 15-60 min with rate limits. S-M, `tracking-sync.server.ts`.

**P1 (parity)**
7. Partial fulfilment and manual/auto choice; verify notifyCustomer. Accept: fulfil only chosen line items; test with mocked GraphQL. M, `booking.server.ts`.
8. Branded SMS and email tracking notifications. Accept: provider abstraction, per-shop sender, consent and opt-out, send log without storing phone. L / M.
9. Items/sales report by courier (SKU, qty, COD, status) with CSV. M, `reports.server.ts`, route.
10. Pakistan checkout setup checklist page (phone/city/COD/province checks via Admin API). S-M.
11. Extra couriers in registry (the 18 missing) as CSV-only entries with tracking URL. S each batch.
12. Logo upload (vs URL). S.

**P2**
13. Camera barcode scan on dispatch/returns. M.
14. Urdu in-app guides and per-courier "get your API key" help; Urdu UI strings. M.
15. Checkout shipping rates (carrier service). L.
16. Geocoding-based address verification. M.
17. Custom label sizes; hide weight toggle. S.

## YouTube video map (from research doc, not re-verified; channel page not fetchable)
- WkUBp1Ay6lQ Video 19 Custom courier labels: Labels (DONE; logo upload PARTIAL).
- I5DNRYc3qXM Urdu complete guide (13 chapters) and AhZSKkxOW88 English guide: every section above; checkout config (MISSING), credits (N/A), cancel/re-upload (PARTIAL), send tracking Email/SMS (MISSING), sales report (PARTIAL).
- vnK_LK-hIR8 Video 22 Purchase credits: N/A.
- Courier videos: 23H-7agVjPI/wVKfOGQ6EKE/PrvTdjkZbuQ TCS (PARTIAL); hph3Jq4vx2U Leopards (DONE); gwsqJBKkzCM, W6QOubU62II Trax (PARTIAL); y_sNICt3CCA M&P (DONE); 6o5lSB6W6ys Call Courier (PARTIAL); Swyft, BlueEx VD6dKIG-Gq0, VK1vJ89q9Xw PostEx (DONE), jCg5H4pJLSU Daewoo, ut5ojikG9wc CourierX, l1y7IqB36l4 BlinkEx, 66Gt4PVi9Kk Active, ROXwkSZboS4 Bouraq, af-SU50Kw7Q Daraz Dex, TTyQf1Vl_pE AHL, w47_yHde4LM City Line, SsQAzX2q8x4 Pakistan Post, Ep8ObCFkaKI Run, exzwPoAUe0o DigiDokaan, w9s8hZBhWW8 Asan, 5rv8lgXlMFE Dastaq: all PARTIAL (CSV only).
- K-wmY_D_j8w Loadsheet and scanner: DONE.
- m4gJXabsyoU Self courier: DONE.
- Y_MSmzSXCpg Return shipments: DONE.
- uRtlnVtt0Tg Courier analytics bulk filters: DONE.
- iGCXWQvTRkE Tracking page: DONE.
- QMvN26vnGtM App settings / shipper profile: DONE (checkout config MISSING).
- bDxQ-tRE_08 Duplicate/fraud customers: DONE (address verification PARTIAL).
- vnabgDNNM0k Courier invoices and reconcile: DONE.
- Video 26 cBiqfkZvkn0 and Trax/Swyft promos: bulk booking, DONE.
- "Do Deliver" video not found; Do Deliver is PARTIAL.
