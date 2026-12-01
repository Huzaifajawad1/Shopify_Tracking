# Handoff: Pakistan Shopify operations app (session ending 2 December 2026)

> **Superseded repository layout (later on 2 December 2026):** there is now one repository, `Huzaifajawad1/Shopify_Tracking`, with the app at `frontend/cod-trust-tracker`. A single pull request covers code and docs, and there is no submodule pointer to update. Branch and commit details below are history.

The committed docs hold the detail. Read them in this order, and don't re-derive what they say:

1. `/home/huz/Documents/shopify/CLAUDE.md`: project rules.
2. `/home/huz/Documents/shopify/docs/handoff-2026-12-02.md`: the repo-level handoff. It covers repo and branch state, how to re-run verification, rules that are easy to miss, open decisions and suggested skills.
3. `/home/huz/Documents/shopify/docs/production-readiness-2026-12-02.md`: what was built, what is verified, known limits and "Needs the founder".
4. `/home/huz/Documents/shopify/docs/courier-suite-plan.md` (agent rules) and `/home/huz/Documents/shopify/docs/research/courier-live-readiness.md` (live courier scripts).

Code and docs are pushed to branch `feature/pakistan-courier-suite` in both repos:

- `Huzaifajawad1/cod-trust-tracker` at commit `d820bf8`.
- `Huzaifajawad1/Shopify_Tracking` at commit `d0b4029`, with the app as a submodule.

`main` is untouched and no pull request is open.

## What this file adds (not in the committed docs)

### How the founder works

- **Agents and review.** The founder asked for **Sonnet 5.5 subagents** for all build work. This session acted as lead and reviewer: it briefed each agent with owned files, a disposable Postgres on its own port, and verification steps. It then checked each report against the code, sent findings back, and made the shared-file edits itself: `app/routes/app.tsx` nav, `app/services/privacy.server.ts` and `scripts/worker.server.ts`. Keep that pattern.
- **Shared database.** Agents ran concurrently in one working tree. Each needed its own Docker Postgres port. Ports 5496–5523 were used; any is free once its container stops. Use `DOCKER_HOST=unix:///var/run/docker.sock` for those containers. The founder's dev DB runs in the **Docker Desktop** context (`docker --context desktop-linux compose …`, port 5433). Never point tests at it.
- **Commits.** The founder asked for a commit and push this time. Don't commit again unless asked.

### Blocked actions: don't retry; ask the founder

- **Killing the founder's preview processes** (`shopify app dev`, `dev.server.ts`, `cloudflared`) was denied as destructive. The founder must restart the preview: Ctrl+C in their `preview.sh` terminal, then `bash ~/Documents/shopify/frontend/cod-trust-tracker/.shopify/preview.sh`. Until then the dev server runs a stale Prisma client, and pages that read tonight's new columns throw `PrismaClientValidationError`.
- **Downloading `cloudflared`** was denied for the agent. The founder installed it to `~/.local/bin/cloudflared` with `preview.sh`.
- **Editing `app/services/logistics/shipments.server.ts`** to add an instant khata hook (`syncShipmentKhata` in `applyShipmentEvent`) was blocked for a subagent. It is surfaced as a founder decision. Do not add it without an explicit yes.
- **Creating courier accounts or typing real API keys** is not allowed for the agent. The founder enters keys on the Courier accounts page.

### Browser state

- **Tabs.** The founder's Chrome is signed in to the Shopify admin and the Dev Dashboard. The Claude tab group had 2 tabs; call `tabs_context_mcp` for fresh IDs.
- **Preview address.** The preview tunnel hostname changes on every restart. Read it from `cloudflared`'s metrics endpoint (`curl http://127.0.0.1:<metrics-port>/quicktunnel`) or from the CLI output.
- **Embedded app.** The admin app URL is `https://admin.shopify.com/store/pakistan-store-operations-qa/apps/cod-trust-tracker/app/<path>`. The app runs in a cross-origin iframe, so `find` and `read_page` can't see inside it. Use screenshots, and keyboard input for native `<select>`s (click, type the option text, press Enter).
- **Protected customer data** (name, phone, address; reasons Customer service, Store management, App functionality) was enabled and saved for the dev app in the Dev Dashboard. Its status reads "Draft"; that is normal for dev stores. The real public lookup for order #1003 then worked end to end.
- **Order lookup** is turned on in Tracking brand. Get the current lookup slug from the dev DB table `TrackingBrand` rather than reading it off a screenshot.
- **Rider link.** A 24-hour rider link was created for the QA rider. It has expired, so create a new one from the rider page. Read tokens with `zoom`, and watch for `l`/`I` ambiguity.

### Browser test plan once the preview restarts

1. **COD fix.** On Orders, mark #1001/#1002 "Treat as COD". Create a fresh rider assignment, or new orders, because SELF-1..3 were created with COD 0 before the fix. Check that the label shows "COLLECT Rs X" and the rider page shows the amount. Mark Delivered, record a handover, and check the cash book entry "Rider cash handover".
2. **Loadsheet.** Close and dispatch LS-000001 (still open, with SELF-2 and SELF-3), then open its print view through the new `Link`.
3. **New pages.** Visit each and confirm it renders: `/app/setup-guide`, `/app/courier-analytics/sales`, `/app/courier-analytics/returns`, `/app/fulfilment`, `/app/tracking-sync`, `/app/orders/<id>/booking`, `/app/khata` (courier receivables), `/app/khata/audit`, `/app/khata/reminders`, `/app/expenses`, `/app/invoices`, `/app/reports/business`, `/app/courier-invoices/rates`, `/app/export-all`.
4. **Urdu.** Switch the language toggle to Urdu and check the right-to-left layout on Shipments, Khata and Orders, plus the public statement page at phone width.
5. **Expected fallback.** Camera scanning should fall back to the "Use a USB/Bluetooth scanner" text inside the admin.

## Suggested skills

- `superpowers:verification-before-completion`: before claiming anything works.
- `claude-in-chrome`, and `run` for launching or driving the app: for the browser pass above.
- `mattpocock-skills:diagnosing-bugs`: for any preview or Prisma failure after the restart.
- `mattpocock-skills:code-review`: review `feature/pakistan-courier-suite` against `docs/courier-suite-plan.md` before a pull request.
- `superpowers:dispatching-parallel-agents`: if fanning work out to Sonnet subagents again. Brief them as described above.
- `superpowers:finishing-a-development-branch`: when the founder wants pull requests (two repos, with the submodule pointer updated last).
