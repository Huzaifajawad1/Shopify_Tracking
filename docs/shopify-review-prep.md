# Shopify review preparation

This is a draft for Pakistan Store Operations. Confirm the production configuration and complete the pilot evidence before submitting it. [Shopify App Store review](https://shopify.dev/docs/apps/launch/app-store-review/pass-app-review)

The Pakistan QA development store is available for rehearsal. Shopify confirmed PKR and the app's development installation. Set up the production reviewer access and complete the walkthrough before submission. [Pakistan QA app](https://admin.shopify.com/store/pakistan-store-operations-qa/apps/56fc1415ef40ebe3ab6ab70195a0ed58?dev-console=show)

## Draft listing

**Title**  
Pakistan Store Operations

**Summary**  
Manage Shopify orders, courier handoff, returns, and payout reconciliation for Pakistani stores.

**Description**  
Review COD and prepaid orders in one workspace. Verify picked items, prepare an account-specific courier booking batch, and register the waybills returned by your courier. Track parcels and returns, record warehouse inspection, and connect courier statements to independently imported bank credits. Give staff access by role. Connect an approved WhatsApp Business sender to send opted-in confirmation templates and review linked buyer replies.

Confirm the connection matrix before publishing the listing. The courier booking flow uses provider portals. WhatsApp delivery and replies require a configured Meta callback and a live acceptance test. Shopify’s customer accounts and return settings govern customer requests. The Pakistan pilot must validate prepaid payments and settlement reports before those claims go into the listing.

## Access to explain in review

| Access | Merchant workflow | Rehearsal |
| --- | --- | --- |
| Shopify orders and protected customer data | Import order, line, payment and shipment context for operations and reconciliation. Verify the exact currently approved fields against the production data request. | Use a synthetic order and show the order sync and deletion flow. Shopify’s Test payment gateway imported order #1003 in development. |
| Shopify products, inventory and locations | Display catalog and availability. Staff make explicit, permission-checked stock corrections. | Use a tracked SKU with known starting quantity. Check retry behavior and confirm the adjustment evidence. |
| Shopify discounts | Read and create merchant-authorized discounts in the marketing workspace. | Create a test discount and demonstrate the plan’s checkout behavior. |
| Optional Shopify fulfillment and returns access | Read native return details when approved. Write shipment tracking when the merchant enables fulfillment access. | Verify each optional grant independently and verify how the app behaves after revocation. |
| Merchant courier and WhatsApp accounts | Use encrypted provider credentials for selected capabilities. Store WhatsApp replies attached to a known confirmation in encrypted form and expose them to authorized staff. | Use authorized provider sandboxes or pilot accounts. Test provider rejection, duplicate callbacks, data export and deletion. |

## Release evidence still needed

1. Configure the production HTTPS origin, Shopify OAuth callback, PostgreSQL, backups, web process and worker. Run the production build and verify both services on that deployment. [Hosting configuration](../frontend/cod-trust-tracker/README.md#hosting-and-credentials)
2. Confirm the production app’s distribution path, supported plans, pricing, emergency contact, public privacy information, and protected data request. Fill the listing and prepare a reviewer store, test instructions and recording. [Shopify distribution](https://shopify.dev/docs/apps/launch/distribution) · [Protected customer data](https://shopify.dev/docs/apps/launch/protected-customer-data) · [Shopify App Pricing](https://shopify.dev/docs/apps/launch/billing/shopify-app-pricing)
3. Rehearse the end-to-end PKR flows using the merchant’s courier, gateway, and bank evidence. Verify opt-in WhatsApp delivery and a linked reply, a second authorized store, and a Shopify buyer return through refund or exchange. [Release acceptance](full-suite-build-plan.md#launch-gate)
4. Review pricing and the listing with the owner. Run Shopify’s automated checks, then submit once the release evidence is complete. [Shopify submission requirements](https://shopify.dev/docs/apps/launch/app-store-review/submit-app-for-review)
