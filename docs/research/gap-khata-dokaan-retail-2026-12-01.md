# Gap audit: DigiKhata, DigiDokaan, Asaan Retail vs cod-trust-tracker (2026-12-01)

Code root: frontend/cod-trust-tracker (routes = app/routes, services = app/services, models = prisma/*.prisma).
Sizes: S <1 wk, M 1-3 wk, L >3 wk. "Creds" = founder must supply provider credentials.

## 0. Evidence limits (read first)
- Google Play (com.androidapp.digikhata) page returned truncated content: no feature list, no "What's new", no rating. Play id came from third-party trackers. The earlier id com.digitaldukaan.digikhata gave 404.
- YouTube youtube.com/c/DigiKhata fetched but showed no video titles (JS-rendered). No titles could be listed for any of the three apps. DigiDokaan and Asaan Retail have no YouTube channel found.
- asaanretail.com is a parked "domain for sale" page. Asaan Retail evidence is only the Shopify listing, Capterra snippets, and one Feb 2026 Shopify review (late features).
- No dated 2026 DigiKhata release notes found.
- Not signed in anywhere.

## 1. DigiKhata
Source: digikhata.pk, digikhata.pk blog (languages Urdu, English, Roman Urdu; offline use; free SMS/WhatsApp reminders; web.digikhata.pk; Windows app).

| Feature | Status | Evidence / what is missing |
|---|---|---|
| Party ledger (customer, supplier) | DONE | prisma/ledger.prisma LedgerParty/LedgerEntry; services/ledger/ledger.server.ts; routes app.khata.tsx, app.khata_.$partyId.tsx; tests/ledger*.test.ts. Append-only, reversal entries, integer minor units. |
| Auto-derived receivables from COD orders / purchase receipts | PARTIAL | postOrder and postPurchaseReceipt exist but the merchant picks party + order ref by hand. Missing: auto-post delivered-not-remitted COD orders and PO receipts into party ledgers. |
| Ageing, due dates, credit limit | PARTIAL | ageEntries/bucketFor in ledger.ts, dueOn on entries, creditLimitMinor on party. Missing: shop-wide ageing report; credit-limit enforcement or warning not found in code. |
| Reminders WhatsApp | PARTIAL | sendReminder: consent, opt-out suppression, 24h limit, bilingual text, but only a wa.me link after re-typing the number (channel always WA_LINK). Missing: Cloud API send, editable templates, bulk/automatic runs, delivery status. |
| Reminders SMS | MISSING | No SMS code anywhere. |
| Statement PDF | PARTIAL | app.khata_.statement.$partyId.tsx is a printable HTML page. Missing: generated PDF file, shareable link. CSV export exists (app.khata_.export.ts). |
| Cash book | DONE | CashbookEntry, cashbook.server.ts, app.khata_.cashbook.tsx, daily/monthly totals, opening balances, reversal. Rider handovers auto-post (riders.server.ts). tests/rider-cashbook.database.test.ts. |
| Bank book | PARTIAL | BANK/WALLET accounts exist in the cashbook, manual only. Courier remittances and bank credits (Finance* models) do not post into it. |
| Expense book | PARTIAL | Category EXPENSE in cashbook only. Missing: expense categories, attachments, recurring expenses, expense report. (costs.server.ts is product unit cost, not expenses.) |
| Stock book | SHOPIFY-NATIVE + DONE | Shopify inventory; app has app.inventory.tsx, corrections, InventoryStockWatch. Link, do not rebuild. |
| Staff book, attendance, payroll | NOT-APPLICABLE | Off-scope HR/compliance (benchmarks doc item 18). |
| Bill book (invoices) | MISSING | No invoice model or route. Retail invoices are Shopify-native (order invoice emails, draft orders). B2B invoice PDF is the gap. |
| Multiple businesses | DONE | StoreWorkspace, app.workspaces.tsx, workspace-switch.server.ts, tests/workspace-switch.test.ts. Per Shopify store only; no non-Shopify business. |
| Staff access rights | DONE | store-roles.ts (OWNER, OPERATIONS, WAREHOUSE, SUPPORT, FINANCE, VIEWER), enforced via requireStore. |
| PIN / biometric lock | NOT-APPLICABLE | Shopify admin auth and staff permissions replace it. |
| Audit of edits / undo | PARTIAL | Reversal entries + createdBy done. Missing: audit-log view; no role-gated approval for large reversals. |
| Duplicate-entry check | PARTIAL | nonceKey makes double submits idempotent. Missing: same party+amount+day content-duplicate warning. |
| Automatic backup, export | PARTIAL | Postgres is server-side; CSV exports for parties/entries/cashbook, privacy export. Missing: one-click full per-shop export (ledger, cashbook, imports) and documented backup/restore runbook. |
| Offline mode | NOT-APPLICABLE | Embedded admin app is online. Closest: Shopify mobile admin; rider page (rider.$token.tsx) is token-based mobile. |
| Urdu UI | PARTIAL | workspace.locale exists; Urdu strings only in app.settings.tsx and app._index.tsx. No i18n layer, no RTL, no Roman Urdu. |
| Reports | PARTIAL | app.reports.tsx is operations (orders, shipments, returns, courier by city). Missing receivables, payables, cash-position, expense reports. |
| DigiPOS, DigiQR, lending, airtime, SMEDA | NOT-APPLICABLE | Regulated payments/lending; use Shopify Payments or gateway apps. Link out to SMEDA only. |

## 2. DigiDokaan (digidokaan.pk; Digi COD, Digi Store, gateway, insurance, financing, OS dashboard, Track Parcel)

| Feature | Status | Evidence / gap |
|---|---|---|
| Online store, catalogue, customer list | SHOPIFY-NATIVE | Shopify Online Store, products, customers. Do not rebuild. |
| Catalogue sharing (WhatsApp/links) | SHOPIFY-NATIVE | Shopify product/collection URLs and sales channels. Optional later: copy-link helper. |
| Order management, COD confirmation | DONE | app.orders.tsx, orders.server.ts, CodConfirmation, webhooks.whatsapp.ts, order-risk (app.order-risk.tsx). tests/orders.test.ts, order-risk.test.ts. |
| Courier booking (multi-courier) | DONE | services/couriers (adapters incl. leopards, tcs, trax, postex), booking automation, batches, labels. tests/courier-booking*.database.test.ts. Per-courier credentials are founder items. |
| Courier rate comparison | MISSING | No rate card or quote code. |
| Tracking and public parcel lookup | DONE | track.$token.tsx, track.lookup.$slug.tsx, tracking-brand, tests/tracking-lookup*.test.ts. |
| Auto COD reconciliation | DONE | finance.server.ts (remittance and bank imports, allocations, disputes, close); income/sales withholding fields in finance.ts; courier-invoices. tests/order-to-payout.database.test.ts, finance*.test.ts. |
| Payments / gateway | NOT-APPLICABLE (accept) / PARTIAL (record) | Gateway acceptance is regulated; Shopify checkout does it. app.payments.tsx + prepaid-settlements.ts record prepaid payouts. Missing: confirmed importers per gateway (PayFast etc.). |
| Dashboard | PARTIAL | app._index.tsx, courier-analytics. Missing: revenue/COD-outstanding tiles from ledger. |
| COD financing, advance, insurance, 24h payout | NOT-APPLICABLE | Regulated. Closest: "remittance outstanding" report for a financier. |
| Mobile app | SHOPIFY-NATIVE | Shopify mobile admin hosts embedded apps; riders have token web page. |
| Returns / RTO | DONE | app.returns.tsx, returns-scan, Shopify returns. |

## 3. Asaan Retail (Shopify listing, Capterra snippets; own site unavailable)

| Feature | Status | Evidence / gap |
|---|---|---|
| Multi-channel inventory | DONE (Shopify + marketplace) | inventory.server.ts, marketplace-import.server.ts, app.channels.tsx. |
| Inventory corrections, stock watch | DONE | inventory-adjustments.server.ts, StockCorrection, InventoryStockWatch. |
| Stock alerts | PARTIAL | Threshold watch page only. Missing: outbound alert (email/WhatsApp/admin banner), reorder suggestion. |
| Suppliers, purchase orders, receiving | DONE | purchasing.server.ts, app.purchasing.tsx, Supplier/PurchaseOrder/Receipt models, tests/purchasing.test.ts. |
| Supplier payables | PARTIAL | PO lines have no unit cost/amount; Supplier is not linked to LedgerParty except optional supplierId; receipt posting manual. |
| Barcode | PARTIAL | Dispatch/returns scan of tracking numbers (dispatch/scan.ts); code128 labels. Missing: product barcode scan at receiving and packing, variant barcode lookup. |
| POS and billing | SHOPIFY-NATIVE | Shopify POS. No POS scopes or code. Adaptation: read POS orders already arrive via orders; add POS-channel filter and cash-drawer cashbook post. |
| Invoices | MISSING | See Bill book. |
| Reports | PARTIAL | Operations reports, courier analytics, finance exports. Missing: stock valuation, ageing/dead stock, purchase and supplier reports. |
| Multi-branch / locations | PARTIAL | locationId used in inventory and PO receiving. Missing: per-location dispatch, reports, transfers (Shopify native transfers). |
| Accounting / chart of accounts | NOT-APPLICABLE | Ops app; offer accountant export. |
| Users | DONE | store-roles.ts. |
| Courier label printing | DONE | app.labels.tsx, labels/. |
| Warehouse management | PARTIAL | Roles + loadsheets; no bins/picking lists beyond app.shipments_.pick.tsx. |

## 4. Build list

### P0 daily operations
1. Auto-posting to ledgers (M). Delivered COD orders not yet remitted become receivables; PO receipts become supplier payables; remittance allocations settle them. Accept: a delivered COD order creates exactly one GAVE entry (idempotent on shop+sourceType+sourceId); matching remittance row creates the GOT; reversal on return. Files: ledger.server.ts, finance.server.ts, orders webhooks/worker, tests/order-to-payout.database.test.ts. No external deps.
2. Supplier cost on PO + payables (M). Unit cost on PurchaseOrderLine, supplier payments, due dates, link Supplier to LedgerParty. Accept: receipt of 10 x Rs 250 shows Rs 2,500 payable; payment reduces it. Files: purchasing.prisma, purchasing.server.ts, app.purchasing.tsx.
3. Reports: receivables, payables, cash position, expenses (M). Accept: totals equal sum of party nets and cashbook position; CSV export. Files: reports.server.ts, app.reports.tsx.
4. Bank-book posting (M). Finance bank credits and courier remittances post to BANK account via postCashFromSource (idempotent). Accept: confirming a bank match creates one cashbook IN; undo reverses. Files: cashbook.server.ts, finance.server.ts.
5. Full per-shop export + backup runbook (S). Accept: owner downloads zip of ledger, cashbook, imports with source evidence; restore documented. Files: new export route, docs.

### P1 parity
6. WhatsApp reminders via Cloud API templates, bulk and scheduled (M). Needs Meta-approved template + WhatsApp Business credentials from founder (WhatsAppConnection model exists). Accept: opted-in overdue parties receive one template per interval; status recorded; opt-out honored.
7. Statement and B2B invoice PDF (M). Invoice model with number series, tax fields, optional FBR invoice number hook; Shopify order invoice stays native. No creds.
8. Urdu/Roman Urdu UI (L). i18n layer, RTL, translate khata, cashbook, orders, dispatch first. Needs native-speaker review.
9. Expense book (S). Categories, notes, attachments, recurring; feed cashbook.
10. Product barcode scan at receiving and packing (M). read_products barcode lookup; Accept: scanning a variant barcode adds one received unit; unknown barcode reports explicitly. Files: purchasing receive form, app.shipments_.pick.tsx.
11. Stock alert delivery (S-M). Admin banner plus WhatsApp/email to owner; reorder quantity suggestion.
12. Ledger audit log view and duplicate-entry warning (S). Role-gated reversals above a threshold.
13. Courier rate card, expected vs charged freight (M). Manual rates, compare in courier-invoices.
14. Credit-limit enforcement warnings (S).

### P2 nice-to-have
15. SMS reminders (M) needs SMS gateway, sender ID registration, credentials.
16. Courier rate quotes via APIs (L) needs per-merchant credentials.
17. Per-location dispatch and reports (M); Shopify location transfers link.
18. Shopify POS awareness: POS channel filter, cash-drawer to cashbook (M).
19. Stock valuation, dead-stock reports (M).
20. Gateway payout importers (PayFast etc.) (M) needs sample files.
21. Accountant export of period close (S).
22. FBR POS invoice hook (L) only on pilot evidence (Tier-1 merchants).
Skip: DigiPOS/QR, lending, insurance, financing, payroll, own storefront, own POS.

## 5. YouTube / Play / web evidence list
- DigiKhata Play id com.androidapp.digikhata (third-party trackers); Play page unreadable: no "What's new" captured.
- youtube.com/c/DigiKhata: reachable, titles not rendered. Titles NOT captured.
- digikhata.pk: Party Ledger, Staff Book, Stock Book, Cash Book, Bill Book, Expense Book; Backup, multiple businesses, reports, SMS/WhatsApp reminders, access management, PIN/biometric lock; DigiPOS, DigiQR, lending up to PKR 50,000; SMEDA tools; EN/Urdu toggle; Android, iOS, web.digikhata.pk, Windows.
- digikhata.pk blog "how does digikhata work": Urdu, English, Roman Urdu; offline; free reminders.
- digidokaan.pk: Digi COD (rates, booking, tracking, auto reconciliation), gateway (PayFast, Shopify, WooCommerce, WordPress), Digi Store, Digi Insurance, OS dashboard, Track Parcel, COD financing, daily/instant payments, advance; 15+ couriers; claims 10,000+ sellers, 18M+ orders.
- apps.shopify.com/digidokaan-app (launched 2022-12-14, free install, per-delivery charges, bulk booking, labels, tracking sync, 0 reviews).
- apps.shopify.com/asaanretail, capterra.com/p/10016634/Asaan-Retail: inventory, orders, shipping, accounting, POS, barcode, reorder, alerts, reporting. No FBR integration confirmed.
