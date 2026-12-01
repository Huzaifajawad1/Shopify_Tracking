# What you need to do next

Use the [pilot and release connections](pilot-connection-links.md) for official onboarding pages, published booking endpoints, and the evidence required for each integration.

## Development test completed

- [x] Create Shopify test order **#1001** for one tracked item, import it through the app's normal sync, and verify that a genuine Shopify order-update webhook refreshes it. Open the [development app](https://cod-trust-tracker.myshopify.com/admin/oauth/redirect_from_cli?client_id=56fc1415ef40ebe3ab6ab70195a0ed58) to find it in Orders.
- [x] Verify automatic order-created delivery. Shopify sent the creation webhook for API test order **#1002**, and the app imported its tracked line in one attempt.
- [x] Complete storefront checkout through Shopify’s Test payment gateway and verify import in the embedded app. Test order **#1003** appeared as **Paid** in Orders without a manual sync or real charge. [Shopify dev store limitations](https://shopify.dev/docs/apps/build/stores/development-stores) · [Test gateway setup](https://help.shopify.com/en/manual/checkout-settings/test-orders/payments-test-mode)
- [x] Create the Pakistan Basic development store, confirm Shopify reports **PKR**, and install the app as a development preview. [Pakistan QA app](https://admin.shopify.com/store/pakistan-store-operations-qa/apps/56fc1415ef40ebe3ab6ab70195a0ed58?dev-console=show)
- [x] Build the release image locally, apply all nine migrations, verify web health and worker retry behavior, and restore a synthetic database backup. [Release connections](pilot-connection-links.md#hosting-billing-and-shopify-review)

## Before the Pakistan merchant pilot

- [ ] Open **Workspace settings → Integration status** to see the current Shopify sync, courier checks, WhatsApp configuration and settlement evidence. The development workspace has verified imports through test order **#1003**, and still needs authorized provider accounts and settlement files.
- [ ] Choose a Pakistan-configured pilot store and nominate the merchant owner who can authorize the install, export files and verify the first payout. The current dev store reports USD. Test PKR and live COD checkout in the authorized Pakistan pilot store. Shopify’s simulated checkout uses a test gateway, and manual COD requires a real order. [Shopify test-order considerations](https://help.shopify.com/en/manual/checkout-settings/test-orders/processing-test-order)
- [ ] Choose two pilot courier accounts. Start with PostEx and whichever of TCS or Leopards the merchant already uses. Connect authorized credentials directly in **Courier accounts** and obtain current booking and recovery documentation from the courier. If historical prototype credentials were genuine, rotate them first. [PostEx’s Shopify guide](https://logistics-shopify.postex.pk/)
- [ ] Share a matched sample through a private channel approved by the merchant. Provide a courier remittance file and the matching bank credit, with waybills, settlement references, dates, fees and amounts preserved. Remove buyer details, unrelated transactions and full account numbers. If the pilot includes prepaid settlement, also provide an authorized sample from the chosen gateway. [Merchant pilot data request](merchant-pilot.md#data-request-template)
- [ ] Connect a merchant-owned WhatsApp Business sender and approved utility template in **Customer support**. Configure the Meta callback for the same account. Verify a delivery receipt and a quoted reply with an opted-in test recipient. Enter credentials in the app or the host’s secret manager. [Meta webhook verification](https://developers.facebook.com/docs/graph-api/webhooks/getting-started/)
- [ ] Pair the original and Pakistan QA development installations through authenticated owner sessions. Rehearse one Shopify customer-account return and its refund or exchange. Enable native Return actions and approve the optional return detail scope. Repeat the live return and refund behavior with the pilot merchant. [Shopify self-service returns](https://help.shopify.com/en/manual/fulfillment/managing-orders/returns/self-serve-returns/setup)

## Before public release

- [ ] Confirm the production host and domain and grant deployment access via the host’s normal account or secret-management flow. Hosting needs a web process, a separate worker, PostgreSQL and backups. [Hosting setup](../frontend/cod-trust-tracker/README.md#hosting-and-credentials)
- [ ] Confirm public pricing and the account owner who can approve Shopify App Store registration and review materials. Use the [review packet](shopify-review-prep.md) to complete distribution, protected-data review, and the release rehearsals. [Shopify distribution](https://shopify.dev/docs/apps/launch/distribution) · [Protected customer data](https://shopify.dev/docs/apps/launch/protected-customer-data) · [Launch gate](full-suite-build-plan.md#launch-gate)

## Work still on the product side

The core operation runs in a Shopify development preview. The app supports portal booking batches, WhatsApp callback handling, native Shopify return handoffs and scoped store switching. Direct courier booking, unattended gateway feeds, pilot payment and payout verification, live refund and exchange acceptance, and multi-store organization reporting remain open. The [build plan](full-suite-build-plan.md) defines the coordinated release and the [project memory](project-memory.md) records what has been verified.
