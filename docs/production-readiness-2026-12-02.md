# Production readiness report (night of 1–2 December 2026)

This report covers the overnight build of Universal Courier, DigiKhata, DigiDokaan and Asaan Retail parity in the embedded app (`frontend/cod-trust-tracker`). Sonnet subagents built each workstream and the lead reviewed every report, sent fixes back and ran the final checks. Nothing is committed.

## What was verified

- On a fresh PostgreSQL 17 database with every migration applied, the full suite run serially passed 399 of 399 tests twice, with none skipped.
- Typecheck, lint and the production build passed. `prisma migrate diff` showed no difference between the migrations and the schema.
- All migrations up to `20261202002300_review_fixes` are applied to the development database (Docker Desktop, Compose, port 5433).
- Two independent production reviews ran. All blocker, high and medium findings were fixed and covered by tests.
- In the Shopify preview on the QA store, these flows were clicked through:
  - test orders, order sync and marking orders ready
  - the own-riders account, a rider, assignment and the rider link
  - a failed delivery followed by return scan-in
  - loadsheet scanning
  - label printing
  - public order lookup, which now works end to end
  - courier and lookup layout fixes

  The labels and the rider page exposed the COD bug, which is now fixed. Its fix was proven by tests; it has not yet been re-checked in the browser.

## Not yet verified in a browser

The preview was still running the code from before tonight's database changes. The lead was not permitted to stop the founder's preview process. After a restart, check:

- COD labels and the rider page: "COLLECT Rs X", and "PAYMENT NOT CONFIRMED" for unconfirmed orders.
- On Orders, "Treat as COD" or "Treat as prepaid" for orders whose payment method is unknown.
- The rider cash handover appearing in the cash book.
- Khata courier receivables.
- Expenses, invoices and statement PDFs.
- Rate cards and the reports.
- The Urdu right-to-left layout: the Shipments grid, khata rows, and the statement table on a phone.
- Camera scanning is expected to fall back inside the Shopify admin iframe.

## Feature parity built tonight

| Area | Built |
| --- | --- |
| Universal Courier | Edit order before booking (buyer fields written to Shopify, never stored); rebook; fulfilment mode and customer email toggle; tracking refresh 15/30/60/120 min (30 min floor); 18 more couriers (CSV mode); label logo upload; sales-by-courier and return analytics; setup checklist (English/Urdu); go-live checklist per API courier; rate cards with freight overcharge checks; Leopards duplicate lookup before re-booking; TCS/Trax test-host setting |
| COD safety | Unknown or unconfirmed payment methods block booking, assignment, CSV export and readiness; per-order COD/prepaid override; partly paid COD collects only the outstanding amount (`totalOutstandingSet`); labels and the rider page never say "prepaid" for unpaid orders |
| DigiKhata | Courier receivables auto-posted from delivered COD; settlement on bank-verified remittance (once per parcel); bank book posting on bank match; duplicate and credit-limit warnings; audit log; statement PDF and shareable statement links; B2B invoices with gapless numbers; expense book with receipts and recurring expenses; WhatsApp Cloud API reminders (consent, quiet hours, opt-out, bulk and scheduled); Urdu and Roman Urdu UI |
| Asaan Retail / DigiDokaan | Supplier costs, payables and payments; receivables/payables/cash/expense/stock valuation/dead stock reports; stock alerts with reorder suggestions; product barcode scan to receive and to verify packing; Shopify POS awareness, POS cash to cash book (off by default); per-location reports; accountant export pack; full per-shop export ZIP and a [backup and restore runbook](backup-and-restore.md) |

Not rebuilt because Shopify already provides them or they are regulated: the storefront, catalogue and checkout; Shopify POS itself; payment acceptance; lending, insurance and COD financing; payroll.

## Needs the founder

1. **Restart the preview** so the dev server loads tonight's schema. In the `preview.sh` terminal, press Ctrl+C, then run `bash ~/Documents/shopify/frontend/cod-trust-tracker/.shopify/preview.sh`. Then ask Claude to run the browser checks above.
2. **Courier API keys.** Courier accounts and keys can only be created by you. The per-courier steps and live test scripts are in [research/courier-live-readiness.md](research/courier-live-readiness.md). Its key points:
   - **PostEx:** API token and pickup address code from the merchant portal.
   - **Leopards:** API key and password from the corporate account.
   - **M&P:** username, password, account number and location ID from the account manager.
   - **Trax:** API key from the Sonic portal profile.
   - **TCS:** UAT access and the user guide.
   - For each: enter the keys on Courier accounts, run the go-live checklist with one real low-value parcel, and cancel it straight away. Keep direct booking off until the checklist passes.
3. **WhatsApp Business (Meta Cloud API)**, if you want automatic reminders: a phone number ID, an access token, and an approved template whose variables are party name, PKR amount, store name and link.
4. **Production domain.** Set `application_url` and `[auth] redirect_urls` in `shopify.app.toml` and `SHOPIFY_APP_URL`, then run `shopify app deploy`. This also releases the optional `write_orders` scope. `npm run preflight` fails until they match.
5. **Reverse proxy.** Set `OPERATIONS_TRUSTED_PROXY_HOPS=1` only if exactly one proxy you control sets `X-Forwarded-For`.
6. **Native Urdu review** of [urdu-review.md](urdu-review.md) before launch.
7. **Decision.** Should khata postings be instant on delivery? Today they arrive within about 2 minutes through the worker sweep, plus instantly on return intake. Instant posting needs a one-line hook in `app/services/logistics/shipments.server.ts`. An agent's attempt to add it was blocked by a permission check, so it waits for your approval.
8. **Backups.** Set up PostgreSQL backups and keep `OPERATIONS_ENCRYPTION_KEY` backed up separately. Without the key, stored courier credentials and saved numbers cannot be decrypted.

## Known limits

- **PDFs** (statements, invoices) are English only. pdf-lib cannot shape Urdu, so Urdu names print as `???`. The web pages show Urdu correctly.
- **Camera scanning** inside the Shopify admin is blocked by the iframe. USB or Bluetooth scanners work. Phone camera scanning needs the App Bridge Scanner API, which is a follow-up.
- **Courier webhooks and courier-specific upload sheets** are not built, because no courier publishes them. Use the custom CSV template editor with each portal's real sheet.
- **POS cash detection** assumes Shopify reports the gateway as `cash`. Confirm it on a real POS order.
- **Leopards** has not documented its "not found" reply for duplicate lookup. Record it during the first live test.
- **WhatsApp phone-number IDs** are now unique. The migration fails if two stores already share one (there is no production data yet).
- **Untranslated pages**: some page bodies (finance, purchasing, reports and others) are still English. Navigation is translated everywhere.
