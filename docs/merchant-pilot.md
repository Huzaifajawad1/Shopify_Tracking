# Merchant pilot playbook

27 November 2026. Use this protocol to measure the settlement workflow during the [full-suite build and launch rehearsal](full-suite-build-plan.md). Use the [product research](pakistan-shopify-research.md) for market evidence and [project memory](project-memory.md) to record results.

## What the pilot must establish

Can a Pakistani Shopify merchant close a COD payout materially faster, trace the money to their bank, and justify paying for the process every month? Compare against the merchant's current app and spreadsheet on the same payouts. Measure new findings confirmed by the merchant and track whether an actual dispute recovered money.

## Weeks 1–2 · Find merchants and watch the work

1. Build a shortlist of 60–80 stores and five Shopify agencies or fulfillment firms across Karachi, Lahore, and Islamabad/Rawalpindi. Start with apparel, beauty, accessories, and home brands. Use public business contact channels and founder referrals. Track screened stores by source to reduce bias.
2. Interview 20–25 qualified owners, operations leads, and bookkeepers. Aim for at least eight merchants who already use a COD or shipping app. Start at 500–5,000 monthly COD shipments, two or more courier accounts, and recurring settlement work. Talk to a few smaller and larger stores to test the boundary.
3. Ask the operator to walk through the most recent completed close and one disputed batch. Take timings for the actual tasks they perform. Record their volume, COD share, settlement cycles, courier mix, tool cost, and who approves budget. Compare apps they already pay for.
4. Recruit five merchants who can provide useful exports and run the next two close cycles with the team. Record agreement on trial scope, data handling, the proposed subscription, and the date of the paid decision.

### Interview questions

- When was your last courier payout? Show how you confirmed it reached the bank and which orders it covered.
- What took the longest? How many people work on it? What happens when a payout is late or a bank credit combines batches?
- Show one return charge, tax deduction, split payment, or disputed parcel that the current process struggled with.
- Which booking, confirmation, and reporting tools do you use today? Which one would this replace, and which feature must stay?
- Who owns reconciliation and who can approve a subscription? Would they pay the quoted price for the result you just saw?
- Which courier account, report format, and bank export can you supply every week? Who can export each one?

## Weeks 2–4 · Run a parallel close

1. Collect 30–60 days of merchant-authorized orders, courier remittance reports, and bank credit evidence over an approved private channel. Limit columns to merchant account alias, order/reference, waybill, dates, amounts, currency, fees, deductions, and settlement reference. Redact unrelated bank rows, full account identifiers, names, phone numbers, and addresses. Record each file's source and reporting period. Use synthetic fixtures for engineering and demos.
2. Start with two courier report formats supplied by the cohort. Verify whether the courier report contains a Shopify order reference. When it does not, get a separate dispatch or fulfillment export with the tracking number. Profile reference coverage, duplicate waybills across accounts, batch allocations, partial credits, reversals, advance cash, and fees. Document every mapping rule.
3. Build a manual reference set with the bookkeeper. Run the same inputs through the proposed matching workflow and compare. Review a stratified sample of at least 300 automated order-level matches across stores and both couriers, plus every ambiguous or high-value batch. Label final bank matches and order attribution independently.
4. Deliver an aging list and accountant export for each close. Have a merchant reviewer confirm every batch total and verify each discrepancy counted as a saving. Record each cause and owner, and log when an issue is resolved or recovered.
5. Time the next two live closes in parallel, with the existing booking and accounting process running normally. Offer a price and record written purchase intent or a permitted paid commitment. Delete working copies according to the documented merchant agreement at exit.

### Compare against competitors

Ask which parts the incumbent already automates and test the merchant's actual workflow. Use synthetic or authorized redacted files for any separate vendor demo. Run the same batch through the pilot, Kourify where accessible, and one receipt-based alternative. Include a split bank deposit, a repeated bank amount with a different reference, an advance against COD, and a correction after close. Count how many operator decisions each workflow needs, how long it takes, and whether the accountant can independently trace or reproduce the final result.

### Data request template

> To test the next two COD closes, please share your Shopify order and tracking reference export, courier remittance report, and a redacted statement showing the related bank credits. We need references, dates and amounts to check what reached the bank and which orders each payout covered. Please remove buyer details, unconnected transactions, and full bank identifiers. We'll review the resulting discrepancies with your bookkeeper and agree on access and deletion dates before receiving files.

## Measurement and decision

| Metric | Definition | Proposed gate |
| --- | --- | --- |
| Recruitment | Qualified merchants who actively show the payout process and enroll | 5 of 20–25 interviewed, including 2 using a current alternative |
| Repeat use | Merchant completes two live close cycles and reviews the output | At least 4 of 5 |
| Order match coverage | Automatically matched eligible courier rows ÷ all eligible courier rows. Track excluded rows and reasons. | ≥90% of eligible rows across selected formats. Report coverage of all rows too. |
| Match quality | Independently verified correct automatic order matches ÷ audited automatic order matches | ≥99%, with zero material false matches and zero unaccounted rounding or batch drift |
| Bank verification | Remittance amounts supported by merchant-confirmed bank matches ÷ reported courier net remittance due in the pilot window | ≥90% by value across in-scope inputs, with unresolved balances shown as open |
| Close time | Minutes spent by all merchant staff on the same close tasks, including import and exception resolution. Record founder assistance separately. | Median merchant time improves ≥50%, with ≥2 hours saved per month or merchant-verified recurring net financial benefit worth ≥3× the quoted fee |
| Willingness to pay | Merchant makes a permitted paid commitment at the price it will see after the pilot | ≥3 of 5 at a target price around USD 29 or more monthly |
| Onboarding | Median install or file setup to first useful bank-verification result, measured with access and files ready | ≤30 minutes of merchant time for supported formats after first setup iteration |

Treat the thresholds as product decisions and the cohort as directional evidence. Report counts and failed cases with percentages. Discount one-time recoveries when projecting monthly value. Obtain provider access for both first integrations or prove the CSV route is repeatable at the quoted price. Keep support time visible in the economics.

Use outcomes to refine settlement coverage, onboarding and positioning for the full release. If one provider format fails, fix or adjust coverage and repeat the measurement. If payment commitments fall short or access to bank evidence is inconsistent, investigate the segment, price and setup before using settlement as the lead sales message. The full-suite plan defines the shared release criteria.

## Launch evidence to collect

- Before-and-after close time and match coverage for each cohort store.
- Accountant-approved example export and one redacted discrepancy trace.
- One page per provider with account type, capabilities, file/API versions, access approval, and fallback.
- Baseline CAC, assisted onboarding time, monthly support and data ingestion cost, and billing acceptance.
- Permission to publish any named customer result. Use anonymized aggregate results by default.
