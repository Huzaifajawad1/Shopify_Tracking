# Pakistan Shopify operations product research

27 November 2026 · Founder decision memo · Desktop research, repository review, and proposed field validation

The founder subsequently chose one coordinated build and release of the complete suite. The [full-suite build plan](full-suite-build-plan.md) governs implementation and release sequencing. This memo preserves the research findings and the original recommendation.

## Decision

**Go ahead with a paid-pilot test. Defer investment in the full suite until merchants demonstrate that they will switch and pay.**

The product opportunity is to run the local work around a Shopify order in one place, from order confirmation to dispatch, delivery, returns, and money received. Pakistani apps already offer much of that bundle. The first proposed reason to switch is narrower. A finance or operations lead should be able to trace every in-scope courier payout from a Shopify order through the courier remittance report to an actual bank credit, see what remains outstanding, and hand off an accountant-ready close.

Start with merchants who ship roughly 500–5,000 COD parcels a month, use at least two courier accounts, and reconcile several times a month. Offer assisted onboarding on their existing accounts. Test five live workflows using merchant-authorized exports before committing to booking integrations, a customer messaging platform, or a broad warehouse product. Software review found a prototype that can inform the embedded admin experience. A live merchant rollout needs a data and security readiness pass first.

| Question | Assessment |
| --- | --- |
| Is the pain real? | Credible. Multiple local vendors and public merchant reviews describe the work. The size and recurrence of avoidable loss in the target cohort need direct measurement. |
| Is the market empty? | Crowded. Several products advertise a full COD workflow and there is public competition in reconciliation, accounting, and bank reconciliation. |
| Can the proposed core ship? | Likely. An export-based pilot is feasible with authorized, usable data. API coverage, production approval, matching accuracy, and low-support onboarding remain dependencies. |
| Can it be a profitable standalone Pakistan business? | Plausible with paid retention, repeatable agency distribution, and controlled onboarding and support. No reliable current buyer count or conversion data supports a forecast yet. |
| Does the Cloudways comparison justify an exit or valuation? | The comparison supports a managed-service strategy and says little about valuation. A Pakistan Shopify app must earn expansion through retention, channel economics, and repeatable integration. |

## 1. The Cloudways model applied to Shopify

Disrupt.com's founding partners built Cloudways. DigitalOcean announced the acquisition in August 2022 and completed it on 1 September 2022 at a stated USD 350 million purchase price subject to customary adjustments. Cloudways Flexible currently lists AWS, Google Cloud, DigitalOcean, Linode, and Vultr. Its underlying model is managed hosting on the provider the customer chooses. [Disrupt founder account](https://www.disrupt.com/stories/looking-back-cloudways-exit) · [DigitalOcean completion filing](https://www.sec.gov/Archives/edgar/data/1582961/000158296122000041/docn-20220901.htm) · [Cloudways Flexible](https://www.cloudways.com/en/flexible-hosting.php)

DigitalOcean said the companies had partnered since 2014 and that about half of Cloudways customers used DigitalOcean infrastructure at the time of announcement. Building an integration partnership with a provider whose customers benefit from simpler operations is a relevant acquisition channel to test. [DigitalOcean acquisition announcement](https://investors.digitalocean.com/news/news-details/2022/DigitalOcean-to-Acquire-Cloudways/default.aspx)

| What Cloudways simplified | What this product should simplify |
| --- | --- |
| Choosing and provisioning a cloud provider | Connecting existing courier accounts and importing their data under one setup flow |
| Operating a consistent application stack across providers | Providing the same shipment and settlement workflow across provider-specific statuses, references, and reports |
| Handling operational work every week | Identifying overdue payouts, getting failed deliveries assigned, and providing a daily work queue with clear next actions |
| Making onboarding and migration part of the service | Keeping the merchant's account terms, running alongside existing tools, and importing recent history with a guided first close |
| Bundling recurring value into a subscription | Billing for time saved and operational control, then growing revenue through order volume, locations, and agency workspaces |

The analogy is an operating model. A courier connector or table of statuses is easy for customers to compare. A dependable workflow that survives late reports, duplicate events, payment adjustments, staff handovers, and provider failures is harder to replace. Disrupt's published venture process also gates MVP investment on validation and tracks revenue and retention in the MVP stage. [Disrupt venture process](https://www.disrupt.com/stories/venture-studio-model)

## 2. Demand and market size

- Pakistan Bureau of Statistics' 2024–25 household survey reports that 52% of surveyed online shoppers age 10 and over selected cash on delivery as a payment method used in the prior three months, including 54% in urban areas and 46% in rural areas. The question allowed several payment methods, and the denominator is surveyed online shoppers. [HIES Social Report, table 13](https://www.pbs.gov.pk/wp-content/uploads/2020/07/HIES_Report_2024-25-Social-indicators-Reportupdated.pdf) · [HIES instructions, question 11](https://www.pbs.gov.pk/wp-content/uploads/2020/07/Manual-of-Instruction-HIES-2024-25.pdf)
- The Ministry of Commerce's stakeholder draft estimated that cash on delivery accounted for 60–70% of B2C e-commerce transactions. Use that figure as dated policy context. The Pakistan Code Secretariat described the second policy as a finalized draft in May 2026. Confirm publication and legal status before relying on any policy proposal. [Ministry stakeholder draft](https://www.commerce.gov.pk/wp-content/uploads/2025/06/draft-e-Commerce-Policy-2025-30-for-stakeholders.pdf) · [Government policy update](https://www.pcs.gov.pk/news-detail/pakistan-finalizes-second-national-e-commerce-policy-accelerate-digital-economy-growth)
- SBP's FY26 review puts digital at 92% of formal-channel retail payments by count. Account-based online payments are 96% of e-commerce transactions conducted through banking channels. The banking-channel denominator excludes off-channel COD and includes businesses on many platforms. The October 2026 statistics bulletin reports 23,356 e-commerce merchants accepting cards in FY26 Q4, up from 9,584 in FY25 Q4. That is payment infrastructure evidence. [SBP FY26 release](https://www.sbp.org.pk/assets/documents/press-release/PR-06-October-2026.pdf) · [SBP October 2026 bulletin, table 3.38](https://www.sbp.org.pk/assets/document/publications/MSB_October_2026.pdf)
- Independent storefront indexes report about 22,600 Pakistan-associated live Shopify storefronts in ShopScan and about 50,750 in Store Leads when checked. These are estimates from different coverage and country-matching methods. Multiple storefronts can belong to one merchant. Neither dataset measures active order volume, eligible COD sellers, or subscription demand. Use them to seed research and measure qualification on a deduplicated sample. [ShopScan storefront data](https://www.shopscan.app/shopify-stores) · [Store Leads Pakistan storefront data](https://storeleads.app/reports/shopify/PK/top-stores)

Build a bottom-up sizing model from verified qualified merchants and price. Take a stratified sample of stores from agency referrals and storefront indexes, identify common owners where feasible, then check COD volume, multiple providers, finance effort and ability to pay. Estimate separately how many stores each acquisition channel can reach. The sensitivity below illustrates what a local recurring business could look like. Every input is assumed.

| Scenario | Qualified reachable merchants | Share won | Paying accounts | Monthly revenue per account | Gross MRR | Annualized run rate |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Conservative | 1,000 | 5% | 50 | USD 19 | USD 950 | USD 11,400 |
| Working case | 3,000 | 10% | 300 | USD 29 | USD 8,700 | USD 104,400 |
| Strong local outcome | 6,000 | 15% | 900 | USD 39 | USD 35,100 | USD 421,200 |

The working case requires repeatable acquisition beyond founder referrals. The strong case needs several active distribution channels, supported data formats, and sustained retention. The appropriate unit is a paying merchant account, with additional stores and usage reflected in account revenue. Substituting total e-commerce GMV or storefront count for buyer count would overstate the addressable software market.

## 3. Competitive landscape and switching hypothesis

Public feature claims and advertised USD list prices were checked on 27 November 2026. Capabilities vary by provider, account, and tier. Listings and reviews are evidence of availability and customer anecdotes. They do not disclose installation volumes, revenue, performance, or market share.

| Alternative | Advertised workflow and price signal | Implication |
| --- | --- | --- |
| ShipOps | Courier booking, labels, shipment alerts and interventions, order confirmation, and payout matching. Lists a free Radar tier and paid tiers from USD 9.99 plus usage. Its reconciliation guide focuses on courier receipts and order data. [Shopify listing](https://apps.shopify.com/shipops) · [Reconciliation workflow](https://shipops.app/cod-payment-reconciliation/) | Closest comparison for the combined workflow. Benchmark completed close time and evidence trail in a live account. |
| Kaarobar | Courier booking, non-delivery handling, warehouse return scanning, settlement, tax reporting, and order profitability. Free tier, then USD 7.99, 14.99, and 39.99. [Shopify listing](https://apps.shopify.com/kaarobar) | Profit reporting and accounting exports already face low-price competition. |
| Courierify | Courier booking, customer confirmation, and settlement reporting. Markets deduction audits, withholding detail, and bank-formatted remittance reports. USD 9.99 starter and USD 19.99 for the tier with discrepancy audit, with usage charges. [Shopify listing](https://apps.shopify.com/courierify) · [Settlement features](https://courierifyapp.com/features/cod-settlements.html) | Verify how it handles actual bank-credit evidence and adjustments with users. |
| ShipFox | Dispatch, labels, packing QC, tracking, returns, roles, and courier payment-report reconciliation. Free for up to 50 dispatches and USD 50/month for the first paid volume band. [Shopify listing](https://apps.shopify.com/shipfox) · [ShipFox product](https://www.shipfox.pk/) | A broad dispatch-to-finance product already exists at a higher price point. |
| ShipUp | Multi-store Shopify and WooCommerce, courier settlement uploads, and accounting with bank reconciliation advertised. [ShipUp product](https://shipup.app/) | The bank reconciliation feature itself is also claimed. Test speed, correctness, workflow, onboarding, and total price. |
| Kourify | Pakistan-focused operations suite. Its accounting docs describe bank CSV import and link a bank credit to selected COD parcel lines with shortage or surplus handling. Platform prices include USD 7 at 500 orders, USD 18 at 2,000, and USD 36 at 5,000. Check plan access to specific accounting features. [Accounting guide](https://developers.kourify.com/guides/accounting#cod-settlement) · [Pricing](https://kourify.com/pricing) | Direct evidence that bank-credit matching already exists. Benchmark the embedded Shopify experience, setup, automation, and audit workflow against it. |
| Parcelo | Per-parcel reconciliation, fees and taxes, order checks, and CSV coverage. Public pricing shows free and USD 11.99/19.99 tiers. [Shopify listing](https://apps.shopify.com/parcelo) · [Parcelo product](https://parcelo.pk/) | A smaller scope and aggressive price make it an appropriate finance-workflow benchmark. |
| Wasooli | Courier payment file upload, order matching, aging, withholding and exception review at USD 9.99/month. [Shopify listing](https://apps.shopify.com/wasooli-cod-reconciliation) | Test whether actual bank credit evidence and accountant handoff earn a premium over basic courier-statement matching. |
| Universal Courier Pakistan | Multi-carrier bulk booking, tracking, labels, loadsheets, return management and address checks. Advertises 50+ courier connections and a free plan. [Shopify listing](https://apps.shopify.com/universal-courier-pakistan) | Carrier count and booking alone make weak entry points. |
| Munshi Trust Network | Phone-based COD risk scoring and shared blacklist. Free tier and USD 9.99/24.99 paid plans. [Shopify listing](https://apps.shopify.com/munshi-trust-network) | A trust-score-only product faces direct competition and a separate privacy and accuracy burden. |
| Courier portals, Shopify admin, spreadsheets, and accountants | Existing tools already handle parts of each close. The incumbent workflow can be cheap, flexible, and familiar. Compare actual time and error costs. [TCS COD API](https://envio.tcscourier.com/COD-API-UserManual.pdf) · [Shopify order management](https://help.shopify.com/en/manual/fulfillment/managing-orders) | The product must replace a recurring task without requiring a risky migration or losing the evidence the accountant trusts. |

The proposed position is **“Close your courier payouts in Shopify with proof of what reached your bank.”** Its defensibility comes from reliable ingestion of local statement variations, auditable exception resolution, measured time savings, and distribution relationships. Exact-reference matches, file imports and WhatsApp integrations can be copied. The switching test is how quickly staff can finish a close on their existing accounts, whether they trust the result enough to stop using the parallel spreadsheet after the pilot, and whether they pay and return for the next close.

Benchmark Kourify, ShipOps, and the merchant's current process with the same approved sample. Score time to configure an account, time to close after setup, analyst corrections, evidence for each bank verification, and whether a second person can reproduce the close. Collect availability and cost at the merchant's volume, including setup, usage and manual work. If the proposed workflow matches the incumbent on those outcomes, the feature is insufficient to justify a switch.

## 4. Merchant workflow and rollout scope

One embedded workspace serves the owner, dispatch lead, support agent and finance reviewer. Shared order and consignment references connect their work. Shopify remains the source for orders and inventory while payment providers, carriers and bank records retain authority for their respective events.

| Stage | Merchant job | Useful product capability | Sequence |
| --- | --- | --- | --- |
| Setup | Keep existing provider accounts and data | Guided courier profile, import history, test a real statement, choose paid/settled semantics and permissions | Pilot |
| Orders | Know which COD amount was expected | Read scoped Shopify orders, discounts, refunds, cancellations, tracking IDs, splits and partial shipments | Pilot |
| Payouts | Find what the courier declared and what the bank received | Scheduled report ingestion where approved, CSV fallback, reconcile balances, unresolved amounts, export evidence | Pilot and first release |
| Exceptions | Resolve missing or short payments | Aging queue, assigned owner, source attachment, disputed/recovered status, review log, date filters | First release |
| Before dispatch | Confirm customer intent and delivery address | Store-scoped duplicate and recent-outcome checks, address prompts, transactional WhatsApp templates with consent handling and manual override | After settlement validation |
| Dispatch | Pick and pack, book parcels and print labels | Service eligibility, rate cards, courier assignment rules, booking/void, print labels and manifest, controlled Shopify fulfillment writeback | After settlement validation |
| Delivery | Save failed deliveries before they return | Normalize carrier events, show failed attempts, assign follow-up, record address corrections, reattempt or escalate with provider write access | Expansion |
| Returns | Confirm merchandise actually came back | Scan inbound parcels, inspect and disposition, coordinate exchanges, reflect authorized stock updates and fees | Expansion |
| Finance | Understand net margin and close several stores | Finance approval, cost and withholding categories, accountant exports, workspace separation, provider quality reports, accounting integration | Expansion |
| Payments | Give eligible buyers a prepaid option | Onboard through existing providers, reconcile merchant-approved digital payouts, measure conversion and fees | After provider validation |
| Adjacent work | Scale the same merchant operation | Warehouse workflows, agency workspaces, marketplace connectors, POS integrations and vetted automation | After recurring demand |

The app can surface native Shopify capabilities and integrate with specialized tools where merchants need them. Storefront design, ad buying, email marketing, payroll, general-ledger replacement, first-party payment processing, and lending each introduce their own economics and dependencies. The first release earns adoption by finishing one frequent job.

### The first experience

1. The merchant selects a store, sets up two courier accounts or import templates, and sees their import health and data coverage.
2. Finance imports the latest remittance report and a filtered bank credit export. The app previews columns and totals before saving them.
3. The app identifies couriers owing money, unverified remittances, confirmed bank credits, and mismatches. Each result shows the underlying references and amounts.
4. A finance reviewer approves uncertain matches and assigns disputes. Closing a period produces an export of sums, outstanding items, and evidence references. Adjustments made after close are recorded as new entries.
5. The app handles a subsequent reporting cycle using the same account setup and mappings. An approved import or integration can be paused when its schema, data quality, or credentials change.

### What “settled” means

Treat order amount, parcel disposition, cash collected, courier payment report, and bank credit as separate facts. A delivered parcel is evidence of delivery. A courier report is evidence of the amount the courier says it remitted. Bank credit evidence and a reviewed allocation establish the settlement state used for the finance close. Track cash-in-advance, partial/combined credits, negative adjustments, taxes, fees, and currency independently. A dated receipt without a bank reference still remains visible as unverified.

Illustrative batch in PKR. Order COD sums to 32,000. The courier reports 31,000 collected, then lists 1,650 of freight, fees and tax, and declares 29,350 net. The bank shows 29,000 with a compatible reference. Preserve the 1,000 expected-versus-collected discrepancy and the 350 remittance-versus-bank discrepancy separately. A finance reviewer can record a known split transfer or open a dispute. Never allocate that 350 to individual orders without supporting evidence.

Automatically match strong traceable references and exact currency totals within the documented reference rules. Present weaker matches as candidates. Include batch splits, aggregated credit, reversals, duplicates, prepaid shipments and refunds in fixtures and audits. Show reasons for ineligible records and let users export data and corrections.

## 5. Pakistan integrations and policy

### Courier and payments strategy

Keep merchant-owned courier accounts during validation. Select two providers from the actual pilot files. PostEx and TCS or Leopards are reasonable initial candidates, subject to selected account access and report quality. Prioritize the percentage of pilot settlement value covered, quality of remittance references, operational support and fees over advertised connector counts.

| Candidate | Public evidence | What to validate before promising it |
| --- | --- | --- |
| TCS | First-party COD API manual documents payment status by consignment and payment details by customer and date range. [TCS COD API manual](https://envio.tcscourier.com/COD-API-UserManual.pdf#page=21) | Merchant account permission, payout report and payout reference coverage, manifest/label format, polling limits, and whether corrections can be backfilled. |
| PostEx | Offers COD with upfront payment on certain plans, and a Shopify integration. [PostEx COD](https://postex.pk/cod) · [PostEx Shopify listing](https://apps.shopify.com/postex-official) | Split advances from final settlement, withheld amounts, repayments, cancellations and reversals. Confirm standard and upfront accounts independently. |
| Leopards | Its Shopify FAQ documents account credentials, bulk booking, tracking and dashboard settlements. [Leopards Courier FAQ](https://www.leopardscourier.com/faqs) | Direct account reporting, identifiers, status and callback contract, booking access, event authenticity, retries, and settlement file availability. |
| Trax, M&P, BlueEx and others | Public competitor integrations indicate merchant demand. Review account-specific coverage independently. [ShipOps carrier registry](https://shipops.app/couriers/) | Add by pilot coverage and ability to support shipments and settlements at the feature level. |
| Safepay and alternatives | Safepay provides Shopify setup documentation. XPay advertises Shopify integration. Confirm eligibility in the specific merchant admin. [Shopify payment gateways](https://www.shopify.com/payment-gateways) · [Safepay Shopify guide](https://safepay.helpscoutdocs.com/article/168-integrate-safepay-with-shopify-onsite) · [XPay](https://xpay.postexglobal.com/) | Entity eligibility, pricing and third-party Shopify fees, identifier and payout exports, refund handling, dispute policy and authorized access. |
| Raast P2M | SBP operates the P2M rail. Safepay has a Shopify listing for Raast payment acceptance. [SBP Raast P2M](https://www.sbp.org.pk/our-subsidiaries/raast/raast-person-to-merchant) · [Safepay Raast listing](https://apps.shopify.com/safepay-alternate-payments) | Obtain provider onboarding and test a dynamic reference and settlement workflow. Verify payments with provider or bank evidence. |
| Bank exports | Bank Alfalah and Meezan document corporate online statement downloads. [Bank Alfalah FAQ](https://netbanking.bankalfalah.com/ib/ForgotPassword.aspx) · [Meezan eBiz+](https://www.meezanbank.com/meezan-ebiz-plus/) | Obtain authorized, redacted samples and test reference quality. Begin with export formats merchants already use. |

For each connector record supported account types, bookings, cancellation, labels, tracking/webhooks, shipment history, non-delivery actions, settlement details, file export and live approval. Publish coverage per feature. Set a visible freshness timestamp and a safe statement-import fallback when a provider is unavailable. Use official integrations or authorized exports and retain the merchant's contract with the provider.

### Tax and accounting model

- FBR's Finance Act 2025 introduced the local digitally ordered transaction regime under sections 6A and 153(2A). The June 30, 2026 rate card shows section 153(2A) income withholding for payment intermediaries at 1% on the Active Taxpayers List and 2% outside it, and courier COD at 2% and 4% respectively. Finance Act 2026 amended section 6A's treatment based on seller circumstances. Refer to the consolidated statute and current circulars before implementing calculations. [FBR Finance Act 2025 explanation](https://download1.fbr.gov.pk/Docs/2025841183918948CircularNo01of2025-26IncomeTax.pdf) · [FBR withholding rate card for tax year 2027](https://download1.fbr.gov.pk/Docs/202681113864992WithholdingTaxRatesCard2027.pdf#page=9) · [Consolidated Income Tax Ordinance](https://fbr.gov.pk/Categ/Income-Tax-Ordinance/326)
- The Eleventh Schedule of the Sales Tax Act separately lists 2% of gross supply value for applicable digitally ordered goods. Preserve separate lines for sales tax withheld on goods, tax on courier services, income withholding, freight, collection fees, and advances. Start with amounts providers report and source-linked exceptions. Add expected tax or deductions after an accountant validates the rule, date, coverage, refunds and provider formats. [Consolidated Sales Tax Act, Eleventh Schedule](https://download1.fbr.gov.pk/Docs/20267171373418951SalesTaxAct1990updatedupto30.06.2026.pdf) · [FBR SRO 1429](https://download1.fbr.gov.pk/SROs/2025858833282SRO1429DATED04-08-2025.pdf)
- The 2025 FBR circular describes a PKR 200,000 cash transaction limit in its section 21(s) context and applies the same principle to e-commerce COD. Keep the compliance and product requirements dependent on the updated statute, applicable facts and provider agreement. A static checkout rule would need those verified inputs. [FBR cash transaction circular](https://download1.fbr.gov.pk/Docs/2025813148592598CircularNo.02-2025.pdf)
- Keep the initial product at reporting and workflow. Merchant funds move through the carrier or regulated provider. The merchant supplies a redacted file to confirm a bank credit. Automated bank access, holding funds, and electronic invoicing require their own provider and regulatory assessment. Shopify App Store requirements prohibit apps that offer loans, advances, or purchase of receivables. [SBP digital finance](https://www.sbp.org.pk/our-operations/payments-ecosystem-and-infrastructure) · [FBR digital invoicing provisions](https://www.fbr.gov.pk/di-legal-provisions/173967/173968) · [Shopify App Store requirements](https://shopify.dev/docs/apps/launch/shopify-app-store/app-store-requirements)

## 6. Shopify platform and customer data

- **Plan fit.** Make the core work in the Shopify admin at common non-Plus plans. Manual COD is available as a Shopify payment method and Shopify Payments currently omits Pakistan from its supported countries. Any checkout rules or payment changes need their own plan-level specification. A checkout UI extension on information, shipping or payment steps requires Plus. Shopify Functions in an eligible public app have broader plan coverage, and some APIs or capabilities impose extra limits. Verify the actual store and customization before positioning it. [Manual payments](https://help.shopify.com/en/manual/payments/manual-payments) · [Shopify Payments supported countries](https://help.shopify.com/en/manual/payments/shopify-payments/supported-countries) · [Checkout UI extensions](https://shopify.dev/docs/api/checkout-ui-extensions) · [Shopify Functions](https://shopify.dev/docs/api/functions)
- **Orders and event intake.** Use the Admin GraphQL API, scoped order webhooks, and a reconciliation backfill. Standard order scopes cover the last 60 days by default. Extended history requires `read_all_orders` approval alongside an order scope. Fetch the necessary fields. Version the API, use expiring offline tokens, subscribe to relevant events, and inspect GraphQL errors as well as HTTP status. Shopify's documented standard order CSV omits tracking numbers, so test the order-reference join or get a separate dispatch export for a file-based pilot. [Access scopes](https://shopify.dev/docs/api/usage/access-scopes) · [Shopify webhooks](https://shopify.dev/docs/apps/build/webhooks) · [Expiring offline tokens](https://shopify.dev/docs/apps/build/authentication-authorization/migrate-to-expiring-offline-access-tokens) · [Order CSV fields](https://help.shopify.com/en/manual/fulfillment/managing-orders/exporting-orders)
- **Review and data.** Order and fulfillment data require protected customer data access where they relate to a customer. Individually justify phone, name, email and address where used. Build the privacy policy, merchant data terms, retention, and handling for `customers/data_request`, `customers/redact` and `shop/redact`. Test redacted response behavior and cleanup on uninstall. [Protected customer data](https://shopify.dev/docs/apps/launch/protected-customer-data) · [Privacy law compliance](https://shopify.dev/docs/apps/build/compliance/privacy-law-compliance) · [API terms](https://www.shopify.com/legal/api-terms)
- **Distribution.** Test on development stores, and use authorized exports for the initial pilot. For multiple independent merchants, plan for Shopify public distribution review, including the limited-visibility listing option where appropriate. App distribution selection is permanent for an app registration. Custom distribution is for a single store or stores in one Plus organization. Shopify requires an IP allowlist for new custom installs outside the app organization as of November 20, 2026. [Distribution methods](https://shopify.dev/docs/apps/launch/distribution/select-distribution-method) · [Shopify App Store requirements](https://shopify.dev/docs/apps/launch/shopify-app-store/app-store-requirements)
- **Billing.** Use Shopify-supported billing for the public app and validate merchant acceptance, currency, tier limits and trial behavior. The standard qualifying plan has a USD 19 App Store registration fee, 2.9% billing processing plus applicable sales tax, and 15% revenue share above USD 1 million in qualifying lifetime gross app revenue earned since January 1, 2025. Check associated accounts and eligibility. [Shopify app billing](https://shopify.dev/docs/apps/launch/billing) · [App Store revenue share](https://shopify.dev/docs/apps/launch/distribution/revenue-share)
- **Communications and risk.** Separate delivery and service messages from marketing. For an automated WhatsApp integration, verify template, opt-in, business onboarding and message pricing with the chosen provider and Meta. Keep risk assist limited to the merchant's own store, show reasons and low-history uncertainty, and leave the dispatch decision with staff. A generalized, phone-keyed risk pool introduces a separate terms and legal assessment. Simple phone hashes still permit identification. [WhatsApp Business Messaging Policy](https://business.whatsapp.com/policy) · [WhatsApp pricing](https://business.whatsapp.com/products/platform-pricing) · [Shopify API terms](https://www.shopify.com/legal/api-terms)

Shopify already provides returns and Flow automation. Use those capabilities where they meet a merchant need. Real-time rates in checkout depend on eligible plans and carrier-calculated shipping access, while booking a local provider after the sale is a separate workflow. [Shopify returns](https://help.shopify.com/en/manual/fulfillment/managing-orders/returns) · [Shopify Flow](https://help.shopify.com/en/manual/shopify-flow) · [Carrier-calculated shipping](https://help.shopify.com/en/manual/fulfillment/setup/shipping-rates/third-party-carrier-calculated-shipping/carrier-accounts)

## 7. Repository findings and production design

### Prototype at the time of research

The prototype contained an embedded Shopify React Router project with Prisma/SQLite, a dashboard, customer lookup, courier settings, connector scaffolding and a Leopards webhook route. The following findings came from static inspection at commit `f5d0bab` in the nested Shopify app repository, before this implementation. See [project memory](project-memory.md) for the current state.

| Finding | Evidence | Build implication |
| --- | --- | --- |
| Sync and tracking generated simulated results. | Prototype `app/services/sync.service.ts` and `app/services/couriers/` | Remove demo paths from live screens, and establish a real order and report import with verifiable fixtures. |
| The dashboard retained a template action that created products. App configuration targeted an example URL with `write_products`. | Prototype `app/routes/app._index.tsx` and `shopify.app.toml` | Replace the template action and configure the minimum order permissions, deployment endpoints and selected API version. |
| Customer lookups queried phones globally and lacked direct admin authentication checks. | Prototype `app/routes/app.customers.tsx` and `prisma/schema.prisma` | Authenticate each protected loader and action, and use shop-scoped evidence. Test isolation before any pilot install. |
| Courier credentials were stored directly. Code logged credential details and webhook payloads, and scripts contained credential-like values. | Prototype courier settings, connectors, scripts and Leopards webhook | Encrypt provider credentials, avoid logging secrets, and rotate any credentials that were genuine. |
| Shipment lookup used tracking numbers alone. Replayed notifications could increment counters. Order log amounts used a float. | Prototype Leopards webhook, trust score service and Prisma schema | Scope each lookup, deduplicate source events, derive state consistently, and store integer minor units and currency. |

### Proposed architecture

Keep a single TypeScript app with the embedded Shopify admin surface, a PostgreSQL data store, and a durable background worker. Put a small connector interface between provider-specific mappings and the internal workflow. Use private, encrypted file storage for authorized exports. Persist import and event provenance so a merchant can trace a reported figure back to its source and correct it.

- **Tenant boundary.** Every business record, job and export references the Shopify installation and where relevant the specific provider account. Verify permissions for operations, finance, and owner capabilities. Keep support access time-limited and auditable.
- **Order and fulfillment.** Shopify order IDs identify orders, while provider account plus tracking reference identifies consignments. Model one order to multiple consignments, and store both expected collection and actual statuses as timestamped information.
- **Settlement.** Store courier report, rows and deductions, bank credits, reviewed allocations, and adjustments separately. Keep source references and documented tolerances. Re-check that source sums and allocations balance to the minor unit as part of a close.
- **Ingress and recovery.** Verify platform signatures and provider authentication, deduplicate per source event or file, keep raw references, retry safely, and reconcile missed events with known sources. Use distinct idempotency rules for booking, funding-state transitions and financial imports.
- **Merchant controls.** Start read-only. Preview Shopify writebacks and state transitions before enabling them. Make financial exports available in common table formats, and support rollback or a compensating entry for app-owned changes.
- **Operations.** Track stale feeds, importer errors, match coverage, exception age and worker backlog. Prove restore and source replay on synthetic fixtures. Use a provider pause control to avoid stale or incorrect status being treated as final.

Before live use, demonstrate that duplicate events and files have no duplicate effects, recent and out-of-order provider events converge, one shop cannot access another's data, reinstall/uninstall behaves as documented, and a previously closed report can be reproduced. Exercise unapproved data, failed imports, partial settlements, CSV format drift and provider downtime. Run the repo's build, type check and lint after application changes.

## 8. Pricing, economics, and distribution

### Pricing to test

| Offer | Price hypothesis | What the buyer gets |
| --- | --- | --- |
| COD close audit | Free, one supported statement and tightly capped | One close summary and exception preview. Estimate value before asking for ongoing migration. |
| Core | USD 19–29/month | Two courier accounts, bank credit import, evidence, alerts and export with a volume allowance. Lead the pilot around USD 29. |
| Operations | USD 49–79/month | Higher volume, team workflows and only the dispatch and returns capabilities validated for that segment. |
| Agency/multi-store | Assessed after pilots | Per-store separation, assisted onboarding, aggregated views with authorized access, and transparent per-store costs. |

Treat these as experiments. Existing apps place pressure on the entry tier. Show the approved Shopify charge and any metered messaging shown to the merchant. Price on orders or processed settlement volume bands only if merchants can understand and predict the bill. Preserve a path for merchants who want the finance module while keeping their booking app.

### Illustrative unit economics and merchant return

At USD 29 MRR, assume an illustrative USD 0.84 payment fee, USD 2.50 variable processing/storage, and 20 minutes of monthly support at a loaded USD 12/hour. Contribution is USD 21.66/account/month, or about 75%, before acquisition, fixed expenses, and any applicable revenue share. At USD 4,500 of monthly fixed costs, break-even is about 208 accounts. At one support hour per account the contribution drops to USD 13.66 and break-even rises to about 330 accounts. If acquisition and onboarding cost USD 105 fully loaded, simple payback is about 4.9 months at the first support cost. Taxes, founder time, FX exposure and usage expenses must be reconciled against real bills.

For a merchant, compare subscription cost with measured monthly labor saved, recurring bank-verified money recovered, and later measured avoidable return costs. A merchant who saves six hours at PKR 1,200/hour gains PKR 7,200 of time value before any recovery. Payback depends on the actual subscription and its conversion rate on the merchant invoice. Count only accepted recoveries and cost savings. Track exceptional first-audit recoveries separately from month-to-month gains.

### Distribution and retention

1. **Founder-led pilots.** Approach stores with multiple courier accounts and a regular close. Demonstrate an audit on their approved exports. Record every acquisition and support hour.
2. **Agency and fulfillment channel.** Recruit agencies and fulfillment operators who already support that segment. Validate an onboarding checklist, authorized per-store access, training time and partner economics before creating a channel program.
3. **Pakistani App Store acquisition.** After Shopify approval, target intent around COD payout reconciliation, PostEx and TCS statement checking, and courier exceptions. Provide an Urdu/English walkthrough and a sample close with synthetic data. Publish measured case studies with permission.
4. **Keep merchants across reporting cycles.** Track time to first reconciled payout, second close, paid conversion, 30/90-day active close retention, support cost, and referrals. Use onboarding data to decide whether a provider or workflow deserves more investment.

## 9. Validation gates and staged delivery

| Phase | Deliverable | Decision to proceed |
| --- | --- | --- |
| Weeks 1–2 | 20–25 discovery interviews, 5 design partners, observed close workflow, at least two relevant courier formats | Merchants show data and bookkeepers confirm that verifying bank deposits is meaningful recurring work. |
| Weeks 2–4 | Redacted export pilot with two parallel close cycles and reviewed reference matches | At least 4/5 complete both cycles, 3/5 make a paid commitment at around USD 29 or higher, and the pilot meets the playbook's accuracy, coverage, onboarding and recurring-value gates. |
| Weeks 5–8, conditional | Embedded read-only MVP, authorized imports, settlement workflow, audit export, instrumentation, privacy and review readiness | Merchant data isolation and financial correctness verified, with pilot results reproduced in the embedded app on supported formats. |
| Weeks 9–12, conditional | Limited launch subject to review, agency channel test, continued paid closes | Repeated paid use, support within the model, and two validated acquisition sources. Shopify review and partner access can extend the schedule. |
| Expansion | One adjacent feature at a time, starting with the best evidenced job from pilots | The feature removes recurring manual work and has provider access, an accountable owner and measured adoption. |

The exact measurement protocol, data request, and decision rules are in the [merchant pilot playbook](merchant-pilot.md). The quoted dates and thresholds are planning assumptions. They are meant to be tested, with raw cohort counts and causes of failure reported alongside percentages.

| Primary risk | Early indicator | Response |
| --- | --- | --- |
| Incumbent already solves it well | Operators complete the same close competently and refuse to switch at target pricing | Validate a different target segment or test faster failed-delivery resolution if recurring pain is documented. |
| Merchant cannot provide bank evidence | Owner approval, format coverage or references block two live test cycles | Test a filtered, redacted export and manual attestation. If recurring data remains unavailable, end the bank-verified positioning test. |
| Courier reports are inconsistent | High unmatched share, mismatches attributed to undocumented adjustments | Focus on the supported cohort, preserve source rows and reviewer judgments, and require real data for each added format. |
| High false-positive impact | A material payout gets marked verified without adequate evidence | Keep ambiguous matches in review, use parallel operation during rollout, and block expansion until corrected. |
| Small segment or expensive support | Conversion or retention misses, or manual work consumes contribution | Narrow scope, change the service model, or stop after one measured pricing/coverage revision. |
| COD declines | Prepaid share grows and COD volume falls in retained accounts | Extend the same settlement verification to approved digital providers after merchant demand and provider access are observed. |
| Platform or provider dependencies | Review, data access or usage limits delay capabilities | Offer approved scope and clearly defined file workflows first. Test account availability before announcing commitments. |

The immediate deliverable is five merchants closing two real payout cycles in parallel with their existing tools. The broader product earns investment when the team can show sound matching, verified recurring benefit, willing paying merchants, and a manageable support load.
