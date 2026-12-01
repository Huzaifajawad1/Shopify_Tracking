# Pakistan Shopify full-suite build plan

27 November 2026 · Founder direction · One coordinated build and launch

## Product and release

Build one embedded Shopify app where a Pakistani merchant can set up a store's operations, confirm and fulfill orders, resolve delivery failures and returns, and reconcile what the business earned and received. Merchants keep their Shopify stores, courier accounts, payment providers, and negotiated rates. The app gives them one setup flow and one place to work across those providers.

The founder chose to build the complete suite in one go. All launch workstreams start as part of the same program and ship together. Engineering milestones, development-store demos, and a limited full-suite rehearsal help validate workflows before the public release. COD settlement remains a major selling point and one of several complete launch workflows.

The [market research](pakistan-shopify-research.md) provides the evidence and original strategy. This plan governs the build and release scope for Pakistan. The [international feature benchmarks](pakistan-feature-benchmarks.md) identify capabilities to adapt for Pakistani stores. The [merchant pilot playbook](merchant-pilot.md) supplies research and measurement methods that can run alongside implementation.

### Launch customer

Design around a Pakistan-based direct-to-consumer merchant with approximately 500–5,000 monthly COD orders, prepaid orders in the same store, two or more courier accounts, and operations, support, and finance work shared across several staff. Keep single-store setup simple and support agencies and multi-store operators through authorized workspaces. Test common non-Plus plans and document additional capabilities available on Plus.

## Feature scope

Use the [product demo references](product-demo-references.md) for workflow and UI details across support, delivery exceptions, returns, payment setup, bulk imports and reconciliation. Validate the local provider and Shopify-plan requirements in the acceptance cases below.

The release includes each workflow below. Every action has an owner, source, permission, and visible outcome. Shopify or provider features can appear through a supported extension, integration, or contextual handoff. The app settings display how each capability works for the merchant's plan, region, and connected account.

| Workstream | Launch features | Acceptance example |
| --- | --- | --- |
| **1. Installation and setup** | Shopify installation, authorized recent history import, existing courier migration, store and warehouse setup, guided provider connection, sample imports, connection health, English and Urdu onboarding, PKR display, and Asia/Karachi reporting time | A store owner connects two existing accounts, imports sample files, and sees a genuine order and each provider's supported actions. Setup can be resumed after an expired credential. |
| **2. Workspace and access** | Owner, operations, warehouse, support, finance, and read-only roles. Multi-store switcher and agency access per authorized store. Approval controls for money and inventory changes. Subscription, usage, support and audit screens. | A finance user can verify a payout and an operations user can assign an exception. The agency owner sees only explicitly linked stores. |
| **3. Catalog and stock** | Shopify product and variant sync, SKU list, location stock, low-stock alerts, stock transfer and adjustment workflows supported by Shopify, receiving, supplier records, purchase-order tracking, and inventory aging views | A buyer records a purchase order and warehouse staff receive a partial delivery to the right Shopify location. Retrying the receipt leaves the correct stock. |
| **4. Order inbox and verification** | COD, prepaid and partial-payment labels, aliases for merchant-specific payment methods, split fulfillment, readiness checks, duplicate orders, address/city validation, store-specific buyer history, manual review, notes, staff assignment, and reasoned overrides | A repeated buyer order with an incomplete address is routed to a review queue and moves to ready after a staff member verifies the correction. |
| **5. Customer communications and support** | Merchant-owned WhatsApp connection, approved confirmation and shipment templates, consent and opt-out handling, configurable messaging rules, order and tracking inquiries, delivery prompts, agent reply and handoff, order-linked conversation history, optional SMS or voice via approved provider | One authorized COD confirmation is sent on a new order. A reply drives the correct order action, duplicate events send no duplicate message, and opted-out marketing recipients stay suppressed. |
| **6. Checkout and prepaid** | Native manual COD and bank-deposit setup guidance, Shopify-supported COD availability rules where compatible, approved payment-provider onboarding, payment status and refund visibility, and checkout/order-status extensions where the plan permits | A Pakistan-configured merchant can run COD and prepaid orders. Both enter the same order queue with correct payment state. The checkout capability screen explains exactly which rules can be enabled. |
| **7. Picking, packing and dispatch** | Pickup origins, pick lists, barcode verification, split and multi-carton packing, courier serviceability, rules based on city/weight/rates/account, bulk booking, label printing, manifests and pickup handoff, safe reprinting/voids, Shopify fulfillment and tracking writeback | A warehouse operator confirms the correct items, books a bulk batch on authorized accounts, prints the labels and manifest, then replays one timed-out response without an extra booking. |
| **8. Tracking and exceptions** | Unified tracking, shipment milestones, branded buyer tracking surface, courier dashboards, stale/failed delivery inbox, support follow-up, address update and reattempt where supported, escalation, and carrier portal handoff with outcome recording | A failed delivery creates one actionable exception, an operator requests a reattempt, and subsequent courier events update the same shipment and close the task. |
| **9. Returns, exchanges and refunds** | Buyer return intake using Shopify capabilities, separate failed-delivery returns and post-delivery customer returns, reverse labels with supported carriers, inbound barcode scan, inspection, stock disposition, exchanges, refunds and approvals | A returned parcel is scanned and inspected. Staff can restock or quarantine items. An authorized partial refund is recorded once and reflected in finance. |
| **10. COD and prepaid settlement** | COD receivables, courier and gateway statement ingestion, bank credit import, three-way reconciliation, pending/short/overpaid/duplicate states, partial/batched credits, advances and netting, reversals, approvals, dispute evidence, accountant close and exports | Finance matches an actual deposit to several remittance rows while an unresolved short payment remains open. A later bank reversal reopens the reconciliation through a visible adjustment. |
| **11. Costs, taxes and profit** | Product cost snapshots, packaging and shipping costs, COD collection charges, returns, discounts, reported withholding and sales tax fields, invoice/export evidence, per-order contribution and close reports, accountant export | An accountant can trace each deduction and tax line to the source, see missing costs explicitly, and reproduce a closed export to the minor unit. |
| **12. Marketing and customer retention** | Consent-aware customer segments, recovery workflows where access permits, coupons and discounts through Shopify, win-back and repeat purchase segments, campaign exports and reporting, and suppression across connected channels | A merchant reviews an eligible abandoned-cart or win-back segment, sends through an approved channel, and can audit recipient eligibility and the link back to Shopify. |
| **13. Reporting and growth** | Operational dashboards, courier performance by city and service, return reasons, outstanding cash, margins, funnel and campaign summaries where data exists, store/brand comparison, scheduled exports, and data freshness | The owner can drill from overall delivery and cash numbers into an individual parcel and its statement row. Finance can reproduce period reports and filter by store. |
| **14. Sales channels and integrations** | Storefront and Shopify POS order sources, multi-location operation, partner access, accounting exports, and import adapters for merchant-owned marketplace files. Use approved provider APIs where access can be demonstrated. | A Shopify POS order enters the shared reporting timeline alongside an online order. A marketplace-file sample imports with its source identifier and cannot be counted twice on retry. |

Provider coverage is part of the deliverable. Target PostEx, TCS and Leopards, with additional carriers added when real merchant accounts, sample data and support are available. The proposed minimum is two live courier accounts covering bulk booking, labels, tracking and settlement, and a demonstrated failed-delivery/return workflow with provider support or an explicit operator action. Standardize a CSV fallback for every announced settlement format. Validate a merchant-approved digital payment provider, such as Safepay, and one production-approved WhatsApp route. Include a redacted bank-statement export format and a guided mapping for a second format. Record these as engineering targets until contracts and sample data are verified.

| Capability with external requirements | Plan |
| --- | --- |
| Checkout and COD rules | Keep core workflows usable from Shopify admin. Verify supported Payment Customization behavior by plan and region. Use eligible checkout UI placements and feature availability checks. [Shopify checkout technologies](https://shopify.dev/docs/apps/build/checkout/technologies) · [Shopify payment customization](https://shopify.dev/docs/apps/build/checkout/payments) |
| Payments and Raast | Payments flow through authorized providers and native Shopify checkout. Store provider references and reconciliation records. Treat gateway installation, approved refunds and settlement data as separate provider capabilities. [Shopify payments extensions](https://shopify.dev/docs/apps/build/payments) · [Safepay Raast listing](https://apps.shopify.com/safepay-alternate-payments) |
| Statutory invoices and tax filing | Include evidence and accountant export in the release. Enable transmission through a licensed integrator after the merchant's requirements and integration approval are verified. Keep reported deductions distinct from any calculated estimate. [FBR digital invoicing provisions](https://www.fbr.gov.pk/di-legal-provisions/173967/173968) |
| Cash advances and funding | Model merchant advances already received through their carrier, with settlement adjustments and reconciliation. Shopify App Store rules prohibit apps offering loans, cash advances, or receivable purchases. [App Store requirements](https://shopify.dev/docs/apps/launch/shopify-app-store/app-store-requirements) |
| Checkout messaging and customer identity | Use approved data fields and purpose-specific consent. Keep order checks within the merchant's own store. Start with attributes staff can explain and correct. [Protected customer data](https://shopify.dev/docs/apps/launch/protected-customer-data) · [WhatsApp Business policy](https://business.whatsapp.com/policy) |
| Store creation, themes and ads | Provide setup guidance and direct access to supported Shopify and provider actions. Scope the app's own storefront surface to order tracking, returns, and any approved extensions. Keep paid ad account billing and creative delivery with the connected platform. |

## Shared architecture

Use one embedded React Router application, TypeScript, PostgreSQL, a durable worker, and private object storage. Reuse sound authentication and embedded UI scaffolding after a readiness review. Split application modules by business workflow, with a common database and a small integration contract. Keep UI routes, worker queues and provider adapters independently testable.

| Module | Owns | Dependencies |
| --- | --- | --- |
| Installation and workspace | Shopify installations, permissions, organization access, subscriptions, provider credentials, settings, audit and data access lifecycle | Shopify authentication, app billing, private storage, secret management |
| Shopify and channel ingestion | Orders, products, customers accessed for an approved purpose, fulfillment and inventory statuses, authoritative channel identifiers and checkpoints | Approved scopes, Shopify GraphQL, webhook processing, authorized file imports |
| Orders and customer support | Order readiness, verification reasons, action queue, consent checks, messaging interactions and staff decisions | Shopify snapshots, provider messaging, outbound effects queue |
| Inventory and shipments | Stock observations, purchase records, pick/pack operations, parcels, labels, manifests, tracking events, exceptions, returns and receipts | Shopify inventory and fulfillment, courier adapter and status maps |
| Finance | Cash expected, courier/gateway claims, bank credit, deductions, allocations, disputes, close and exports | Order and consignment IDs, confirmed or imported provider records, audit and source files |
| Reporting and automation | Aggregated metrics, scheduled reports, per-store rules and actions, cross-store views | Module events, role/consent checks and data scope |

### Contracts to agree before parallel implementation

1. **Identity.** Every record and job carries the workspace and store or installation scope. Courier account plus consignment reference identifies a shipment. Shopify order and fulfillment IDs are separate and can link to several parcels. Imports preserve the originating provider and account, merchant reference, row and checksum.
2. **Sources of truth.** Shopify owns catalog, order and inventory records. Carrier events establish shipment state. PSP records establish prepaid payment events. Courier reports establish remittance claims and their deductions. Bank evidence establishes receipt of money, with allocations made by exact reference or reviewed by finance.
3. **Lifecycle.** Maintain independent order readiness, fulfillment, shipment, return, buyer payment, remittance and bank verification states. Cancellations, partial shipments, writeoffs, exchanges and reversals leave traceable history. Derive customer history and aggregates from verified transitions.
4. **Money.** Store amounts in integer minor units with currency. Model gross order amount, cash collected, fees, deductions, net remittance, deposits and adjustments as separate entries. Document rules for allocation, tolerance, reported withholding, refunds, period close and subsequent adjustments.
5. **Inbound events and imports.** Authenticate incoming events, save durable ingress, and deduplicate per store/provider/account. Handle out-of-order events and stale or missing notifications with reconciliation jobs. Validate file type and required fields, preview totals, isolate errors to identifiable rows when possible, and retain attachment references per the retention policy.
6. **Outbound effects.** Assign a stable business operation identifier to bookings, messages, Shopify writes, refunds and adjustments. Use provider idempotency where offered. After an ambiguous timeout, look up the merchant reference or send the operation to manual verification before a second write. Track who initiated each effect and its result.
7. **Access and privacy.** Require authenticated shop context and server-side role checks. Scope support access, jobs, exports, and aggregate views. Encrypt credentials and uploads, redact logs, verify webhook authenticity, and cover deletion across the database, files, jobs, caches and exports. Test uninstall, reinstall and revocation. [Shopify privacy compliance](https://shopify.dev/docs/apps/build/compliance/privacy-law-compliance)
8. **Connector capabilities.** Declare serviceability, booking, void, label, pickup, tracking, failed-delivery response, reverse pickup, statements, and history per provider and account. Connectors must describe authentication, limits, timeouts, retry behavior, replay/manual recovery, and file fallback. A screen only offers actions available to that account.

## Build sequence and parallel tracks

One shared integration branch is continuously brought to a working state. Development stores, synthetic data and approved provider sandboxes are used throughout. Customer-facing release waits for the integrated launch gate.

| Milestone | Work started or delivered | Exit evidence |
| --- | --- | --- |
| **A. Foundation and access** | Audit existing tracked and untracked files, remove or isolate demo paths for production, agree tenant/session model, scaffold migrations, queue, file storage and CI. Start Shopify distribution and scope work and all provider access requests concurrently. Collect statement formats and create synthetic equivalents. | A clean development install, runnable PostgreSQL migrations, CI build/lint/type check, scope plan, data model and named ownership for every external dependency. |
| **B. End-to-end backbone** | Connect a real development-store order to an authorized courier sandbox or controlled fixture, write a valid tracking reference, resolve one failed delivery, match a simulated remittance to a synthetic bank credit, and export it. In parallel, build the 14 feature workstreams on the same identity and state contracts. | An integrated demonstration traces one specific order and amount through all central records. Every provider and workflow distinguishes fixture, sandbox and production readiness. |
| **C. Complete the feature matrix** | Finish order and catalog controls, checkout and payment, dispatch, messaging, returns, finance and reporting in parallel. Add required variants, approvals, mobile warehouse operations and Urdu merchant onboarding. Where available, test all planned provider paths on authorized accounts. | Each workstream acceptance example passes and no publicly marketed feature depends on mock values. Provider support mapping matches the release configuration. |
| **D. Full-suite rehearsal** | QA runs buyer-to-bank flows on common Shopify plans and verifies data and support readiness. Rehearse on authorized merchant accounts when distribution and data permissions permit. Run the fit and pricing measurements from the pilot playbook alongside the rehearsal. | Two completed payout cycles, representative booking and return cases, independently checked finance totals, a verified rollback, support readiness, and review submission artifacts. |
| **E. One public launch** | Complete Shopify review and required provider approvals, confirm pricing and tax display, publish one listing and enable the complete suite of approved workflows. Start onboarding and watch operational, billing and support metrics. | The release owner signs the launch criteria below and confirms the first merchant rollout and support rota. |

Parallel staffing can combine roles if one person is building. Assign one decision-maker per workstream and one overall release owner. A practical split is platform and privacy, order and merchant experience, logistics and inventory, finance and data ingestion, and review/support readiness. Estimate staff time after the first integration contract and provider samples are assessed. Shopify review and credentials have external lead times, so track them separately from coding progress.

## Build backlog to start

| Order | Issue | Completion criterion |
| --- | --- | --- |
| 1 | Inventory prototype files, credentials and demo dependencies | A change list identifies reusable components, data requiring retirement or migration, and credentials requiring rotation. Repository ignores and staged changes are verified before any push. |
| 2 | Shopify app registration and permission matrix | Development app and plan matrix documented, with a minimal scope per feature, requested protected fields, review evidence and expected redaction behavior. |
| 3 | Tenant schema and async infrastructure | PostgreSQL migration runs on a new environment. A development store creates its own workspace, roles, job cursor and event history. Cross-store data access tests pass. |
| 4 | Source fixtures and integration capability register | Synthetic order, shipment, return, payout and bank reference fixtures reproduce real format shapes. Each launch provider has a capability and approval owner. |
| 5 | Order-to-cash backbone | A development-order journey produces parcel, receipt, reviewed allocation and export. Replaying the same events keeps values and effects stable. |
| 6 | Parallel feature workstreams | Each scope row has owned implementation and acceptance issues. Screens consume the shared data model and approval rules. |
| 7 | Billing, review, and operational readiness | Install, upgrades, usage charges, cancellation, compliance webhooks, isolation, rollback, and review materials pass the release checklist. |

## Launch gate

The full suite is releasable when every announced capability meets its acceptance case and the following integrated scenarios pass. Demonstrate the promised couriers and payment methods on supported merchant account types. A sandbox or fixture verifies engineering behavior and has its own readiness status.

| Scenario | Required result |
| --- | --- |
| **COD to bank** | Install, sync, check and confirm an order, pack and book it once, print a label and manifest, recover a failed attempt, record delivery, import the courier remittance and bank credit, approve the allocation, open or resolve a discrepancy, and reproduce the close export. |
| **Prepaid to return** | Import a gateway-paid order, ship a subset, process a return or exchange, receive and disposition each parcel, handle an approved partial refund, and reconcile the gateway payout or refund effect without duplicating stock or payment changes. |
| **Exception recovery** | A booking timeout, invalid file, duplicate callback, stale token, and courier outage produce visible, recoverable states. Redrive an operation without double booking, sending twice, or marking bank money received without evidence. |
| **Financial accuracy** | Include invalid references, partial and combined deposits, repeat amounts, advances, fee and tax rows, an open shortage and a bank reversal. Match totals to the source in minor units, route ambiguous matches to review, and record approver and adjustment history. |
| **Access and privacy** | Prove tenant isolation across API, worker, reports and attachments. Verify roles, protected field redaction, messaging consent, audit trails, and Shopify data access and redaction requests after uninstall. |
| **Onboarding and billing** | An operator can configure accounts on a supported Shopify plan, import history within approved access, understand feature availability, agree to charges, and cancel or export their data. A second authorized store can be added without exposing its data to other staff. |
| **Support and platform review** | Shopify review and data approvals complete. Provider templates and access verified. Monitoring shows source freshness and failed operations. Staff can pause a connector, recover from backups, and communicate what an affected merchant can do. |

The first 30 days measure time to setup, first dispatch and first reconciled payout, fraction of orders requiring manual intervention, failed-delivery resolution time, unresolved settlement value, exact-match error rate, active stores, conversion, and support minutes per store. Monitor booking duplicates, duplicate communications and false settled states as release incidents. Collect case studies only with the merchant's permission.

## Decisions to verify during implementation

| Dependency | Proof needed | Responsible role |
| --- | --- | --- |
| Courier access | Account-specific production and sandbox access, capabilities, exact statement formats, operational contact, and approval for use | Logistics lead |
| Shopify distribution and review | App distribution path, data approval, feature-to-scope matrix, Shopify plan behavior, and approved billing | Platform lead |
| Bank and gateway formats | Minimized real schemas, transaction-reference quality, treatment of refunds and settlement offsets, and provider agreement | Finance lead |
| Messaging | Approved WhatsApp provider, merchant onboarding, templates, unit costs, opt-outs, and sender ownership | Merchant experience lead |
| Accounting and tax | Accountant-reviewed report logic, handling of reported deductions and missing values, and licensed partner for any direct invoicing | Finance lead |
| Pricing and channel | Customer evidence for price and volume tiers, fixed and usage costs, verified agency economics, and agreed support hours | Founder |

The first engineering milestone starts with repository readiness, shared data contracts, and provider access. The first customer-facing release is the full suite.
