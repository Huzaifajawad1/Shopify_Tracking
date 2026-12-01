# Pakistan Shopify Operations

Build one embedded Shopify operations app for Pakistani merchants. The founder chose one coordinated full-suite release. Use the [full-suite build plan](docs/full-suite-build-plan.md) for feature scope, workstreams, and release criteria.

## Working context

- Product decisions, current status, and unresolved assumptions live in [project memory](docs/project-memory.md). Update that file when evidence changes a decision, a milestone ships, or a dependency is confirmed.
- For positioning, pricing, competitor or Pakistan-specific evidence, read the [product research](docs/pakistan-shopify-research.md). Recheck Shopify, courier, and regulatory sources when implementing against them.
- For interviews, settlement data, and rehearsal measurements, use the [merchant pilot playbook](docs/merchant-pilot.md). Record evidence with a date and source. Keep merchant files and identifying details out of Git.
- For implementation and verification, start in [the Shopify app](frontend/cod-trust-tracker/README.md). The working runtime is React Router, Prisma/PostgreSQL and an order worker. The Python backend contains a dependency list.

## Implementation guardrails

- Before any live pilot, verify Shopify data approvals, real account behavior and protected routes. If the prototype's historical hard-coded courier credentials were genuine, rotate them before connecting the provider.
- Authenticate every Shopify data entry point and scope data, jobs, lookups, and exports to the shop and provider account. Use minimum scopes and approved fields. Keep buyer history store-scoped.
- Treat shipment delivery, payment collection, courier remittance, and bank verification as distinct states. Preserve source evidence for every settlement match and route ambiguous matches to review.
- Verify each connector against the selected merchant account and its actual data. Keep money in integer minor units, make inbound events and imports idempotent, and report permission or provider failures explicitly.
- Use a disposable migrated database for live PostgreSQL tests. The original SQLite prototype data and migrations remain separate from PostgreSQL.
