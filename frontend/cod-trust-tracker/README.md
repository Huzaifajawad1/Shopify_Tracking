# Pakistan Shopify Operations

An embedded Shopify workspace for orders, warehouse operations, courier tracking, returns, customer support, payouts, and reporting. The web application and worker share PostgreSQL. Merchant orders, courier events, reported remittance, and bank settlement have independent states.

## Development

Use a supported Node version from `package.json` and a PostgreSQL 17 database. The Docker Compose file starts a local database on port 5433.

```bash
npm ci
docker compose up -d postgres
cp .env.example .env
npm run setup
```

Set `OPERATIONS_ENCRYPTION_KEY` with a private base64-encoded 32-byte key. Keep this key consistent across the app and worker and store it outside Git. Losing it invalidates stored provider credentials and Shopify sessions. The SQLite database and migrations from the prototype are preserved separately. Use a new PostgreSQL database for the app.

Link a Shopify development app and store using `npm run config:link` and `npm run dev`. Configure the Shopify credentials and public app URL the CLI provides. The full preview uses HTTPS for webhooks. Select Customer data in the app's Dev Dashboard access settings to enable Shopify order sync and order webhooks on the development store. The store owner opens the app first and assigns staff roles in Workspace settings. A staff member appears in Team access after visiting the app. [Shopify protected customer data](https://shopify.dev/docs/apps/launch/protected-customer-data)

Shopify CLI starts the web app and background order worker together with the same configuration. If you run the web app outside the CLI, start its worker separately with the same environment. To load a local `.env` file, run the following from the app directory.

```bash
node --env-file=.env --import tsx scripts/worker.server.ts
```

The Orders page queues the first Shopify backfill and displays its current status. The worker handles authenticated Shopify order notifications. After a successful backfill, it checks for Shopify changes every 15 minutes to recover missed notifications. Failed jobs remain visible and can be requeued from Workspace settings. [Shopify webhook reconciliation](https://shopify.dev/docs/apps/build/webhooks#implement-reconciliation-jobs)

The Overview page shows progress from the first Shopify order to the first courier handoff and bank match. Staff can record a COD buyer contact outcome in Orders. A decline holds the order, and changes to the synced order can require confirmation again. In Inventory, set a per-item and per-location stock threshold, then open or refresh the watchlist to check live available counts.

## Verification

```bash
npm run typecheck
npm run lint
npm test
npm run build
```

The database tests use synthetic data. Set both `DATABASE_URL` and `OPERATIONS_TEST_DATABASE_URL` to a disposable migrated test database and set `RUN_FINANCE_DB_TEST=1` to enable the complete suite. Fixtures exercise Shopify and courier responses without calling external accounts. The core rehearsal imports a Shopify order, verifies the pick, dispatches the parcel, records delivery, and closes its payout against a bank credit.

## Hosting and credentials

Build the app image, run `npm run preflight` in the deployment environment, then run `npm run setup` as a migration step and start separate web and worker processes against the same database. Preflight validates every variable the app reads, plus `application_url` and `redirect_urls` in `shopify.app.toml`, without printing secret values. It warns when `OPERATIONS_TRUSTED_PROXY_HOPS` is unset in production. The web process exposes `/healthz` for database readiness. Configure the live subscription plans in Shopify. The app reads the subscription state and links the owner to Shopify's plan selection.

On a Docker host, [compose.production.yaml](compose.production.yaml) runs preflight and migrations before starting the web and worker services. Set `OPERATIONS_IMAGE` to the versioned release image and `OPERATIONS_ENV_FILE` to the host’s secured runtime configuration. Use `docker compose -f compose.production.yaml run --rm --no-deps migrate npm run preflight` to check that configuration without applying migrations. Route the approved public HTTPS domain through the host’s reverse proxy to the loopback web port. Verify database recovery, both running services and Shopify OAuth against that origin before connecting merchants. Review protected customer data access, plans, and the listing in the Shopify Dev Dashboard. [Shopify review checklist](https://shopify.dev/docs/apps/launch/app-store-review/pass-app-review) · [Shopify App Pricing](https://shopify.dev/docs/apps/launch/billing/shopify-app-pricing)

Connect merchant-owned PostEx credentials from Courier accounts. Use the Shipments booking worksheet to prepare a portal batch, then preview and import the assigned waybills. TCS, Leopards and other manual courier accounts can use authorized exports or portal handoffs. Labels, tracking and courier payment observations are separate provider capabilities. Tracking writeback to an existing Shopify fulfillment is optional and requires the store owner to grant the merchant-managed fulfillment scope. Customer tracking links require a public HTTPS app URL.

### Environment variables

[.env.example](.env.example) lists each one. Required: `DATABASE_URL`, `SHOPIFY_APP_URL`, `SHOPIFY_API_KEY`, `SHOPIFY_API_SECRET`, `SHOPIFY_APP_HANDLE`, `OPERATIONS_ENCRYPTION_KEY`. Recommended: `SCOPES`. Optional: `WHATSAPP_WEBHOOK_SECRET` and `WHATSAPP_WEBHOOK_VERIFY_TOKEN` (both or neither), `OPERATIONS_TRUSTED_PROXY_HOPS` (0 to 3), `SHOP_CUSTOM_DOMAIN`, `PORT`, `HOST`. Set `OPERATIONS_TRUSTED_PROXY_HOPS` to 1 only when exactly one reverse proxy you control overwrites or appends `X-Forwarded-For` (for example nginx `proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;`, or the Caddy default). Never trust it when the app port is reachable directly.

### Production checklist

1. Set the production domain. Put the HTTPS origin in `application_url` and `auth.redirect_urls` in `shopify.app.toml` (both still say `https://example.com`) and in `SHOPIFY_APP_URL`. Preflight fails until they match.
2. Run `npm run preflight` in the deployment environment. Errors block the release. Read the warnings.
3. Apply migrations with `prisma migrate deploy` only (`npm run setup` or the compose `migrate` service). Never run `migrate dev` or `db push` against production.
4. Run the worker (`npm run worker`) next to the web process. It books couriers, refreshes tracking and prunes `RateLimitBucket` hourly.
5. Put one reverse proxy you control in front of the loopback web port. Make it set `X-Forwarded-For`, then set `OPERATIONS_TRUSTED_PROXY_HOPS=1`. Leave it at 0 if the app port can be reached directly. Without it the public tracking lookup uses one shared limit per store.
6. Run `shopify app deploy` after any change to `shopify.app.toml`, including the scope change that adds the optional `write_orders` and `write_merchant_managed_fulfillment_orders` scopes.
7. Get protected customer data approval for name, phone and address in the Shopify Dev Dashboard.
8. Keep direct courier booking off for each account until the connection check and a test booking pass for that account.
9. Back up PostgreSQL and test a restore before connecting merchants.

### Courier suite

The [courier suite plan](../../docs/courier-suite-plan.md) lists each connector's capabilities. In **Courier accounts**, choose the courier and enter the credentials from your own merchant account. You can paste a supported HTTPS API base URL or use the provider default. Create a separate account entry for test and production credentials. Credentials are encrypted per shop and courier account. Save the connection, run **Check connection**, and set the origin city, service type and shipper profile. Turn on direct booking for a controlled test parcel and confirm it in the courier portal before using bulk or automatic booking. A courier reply that is unclear during booking goes to review on Shipments. The app never retries it. **Booking rules**, **City mapping** and the **Shipment log** are linked from Shipments. The auto-booking sweep is off by default.

Use **Courier portal and CSV** when the courier does not have a supported API connector or when you prefer to book in its portal. Call Courier supports public tracking. See the [per-account verification runbook](../../docs/research/courier-live-readiness.md) for the live checks.

**Scan and dispatch** builds numbered loadsheets from barcode scans and links to **Labels**, which prints A4 or thermal labels with Code 128 barcodes. **Own riders** issues expiring rider links. **Order risk** scores duplicates, address quality and buyer history kept within each store, and stores only HMAC references. Finance staff can use **Courier invoices** and **Khata**, the latter covering customer and supplier ledgers, a cash book and payment reminders. **Courier analytics** reports delivery ratios by courier and city. Branding for the tracking page is set from Customer tracking links.

Labels, rider pages, CSV exports, risk checks and API booking read buyer contact details from Shopify when they are used, and never store them. These features need protected customer data access for name, phone and address. Order tags need the optional `write_orders` scope, which the owner grants in the app.

Staff can record inspected item quantities and disposition in Returns, then record the evidence for physical handling and any Shopify stock changes before closing a return. The Shopify returns workbench lists native customer requests and links to the order where authorized staff can approve the return, exchange items or issue a refund. Enable Return actions in Shopify’s current customer accounts and grant the optional `read_returns` scope for return details. [Shopify self-serve returns](https://help.shopify.com/en/manual/fulfillment/managing-orders/returns/self-serve-returns/setup)

In **Stores**, link a second store by creating a ten-minute code in one authenticated Shopify store and redeeming it while signed in to the other store. Each destination opens in Shopify with its own staff permissions.

In **Payments**, finance staff can preview a normalized gateway payout CSV with a masked bank-credit CSV. The preview adds amounts in minor units and checks exact Shopify order references against that store’s prepaid orders. It explains missing order links and why individual payouts have no eligible bank candidate. Bank allocation and period close are available for courier settlements in Finance. Configure the payment gateway in the merchant’s Shopify Payments settings and get the merchant’s report before testing. [Safepay Shopify integration](https://safepay.helpscoutdocs.com/article/125-new-shopify-integration) · [Safepay settlement source](https://safepay.helpscoutdocs.com/article/94-how-settlement-works)

For WhatsApp, set up a sender and an approved utility template under Customer support. The app submits confirmations after staff record opt-in. The setup accepts a template with no variables or a single order-reference variable. Configure the same Meta app for `https://your-production-host/webhooks/whatsapp`, with its app secret in `WHATSAPP_WEBHOOK_SECRET`, a separate random `WHATSAPP_WEBHOOK_VERIFY_TOKEN`, and the `messages` subscription for the authorized WhatsApp Business account. Staff can see delivery receipts and encrypted text or button replies that quote a confirmation directly. Verify delivery and a linked reply with an opted-in test recipient. [Meta webhook verification](https://developers.facebook.com/docs/graph-api/webhooks/getting-started/)

In **Workspace settings → Integration status**, owners can check Shopify’s store country and currency, return-detail access, linked stores for their staff account, and delivery and reply evidence for the current WhatsApp configuration.

## Release status

The local build and PostgreSQL tests cover the core workflow with synthetic data. The Shopify development preview has authenticated and processed genuine order-created and order-updated webhooks using shop-specific subscriptions. API test order #1002 and storefront test order #1003 were imported automatically. The storefront test used Shopify’s Test payment gateway. Live payment provider behavior, PostEx responses, and WhatsApp template delivery still need their respective rehearsals. Availability varies by merchant account and Shopify plan. Direct bookings and unsupported courier actions use the carrier portal. Warehouse receiving records the physical receipt, with Shopify stock correction as a separate explicit operation.

See the [full-suite plan](../../docs/full-suite-build-plan.md), [project memory](../../docs/project-memory.md), and [wake-up checklist](../../docs/wake-up-checklist.md) for launch scope, verification, and remaining account tasks.
