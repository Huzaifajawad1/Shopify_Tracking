# Backup and restore runbook

Applies to the PostgreSQL database behind `frontend/cod-trust-tracker`. It holds the khata ledger, cash book, expenses and receipt attachments, purchasing and supplier payables, finance imports and settlement matches, courier accounts and shipments. The ledger and cash book are append-only, so a restore must bring back everything or nothing. Do not hand-repair rows.

Status: written 2 December 2026. The commands are standard PostgreSQL tools, but the restore drill below has not yet been run against a production database. Run it once before the first live pilot and record the date in `docs/project-memory.md`.

## What must be backed up

| Item | Where | Why |
| --- | --- | --- |
| PostgreSQL database | The production database `DATABASE_URL` points to | All merchant records. |
| `OPERATIONS_ENCRYPTION_KEY` | The production secrets file (`OPERATIONS_ENV_FILE`) | See the next section. |
| The rest of the secrets file | Same file | Shopify API credentials and other settings. |
| The release image tag or digest | Deployment notes | Restoring a dump needs a build whose migrations match it. |

## Encryption key custody

`OPERATIONS_ENCRYPTION_KEY` is a base64 32-byte key. The app uses it for two things:

1. It encrypts courier credentials with AES-GCM (`CourierAccount.tokenCiphertext` and similar columns).
2. It derives the HMAC key behind `protectedReference()`, which turns buyer and party phone numbers into lookup references (for example `LedgerParty.phoneRef`).

The key is not stored in the database. A database backup restored without the key still loads, but courier credentials cannot be decrypted (merchants must enter them again) and the phone references stop matching new lookups. Both cannot be recovered from the dump. So:

- Back up the key separately from the database dumps, in a different system and account: for example a password manager vault with two named holders, plus a sealed printed copy in a safe. A backup bucket that holds both the dump and the key defeats the purpose.
- Name two people who can retrieve it. Record who they are in the pilot notes, not in Git.
- Never rotate the key by simply replacing it. A rotation needs a re-encryption job that reads every ciphertext with the old key and writes it with the new one, which does not exist yet. Until it does, treat the key as permanent.
- Never put the key in Git, chat, tickets or logs.
- After any suspected exposure, stop the app, tell the founder, and re-enter courier credentials with fresh keys from each courier.

## Backup schedule

Use `pg_dump` in custom format, which is compressed and restores selectively.

```bash
# nightly at 02:00 Pakistan time, from a host that can reach the database
pg_dump --format=custom --no-owner --no-acl \
  --file="/backups/ops-$(date -u +%Y%m%dT%H%M%SZ).dump" "$DATABASE_URL"
```

- Frequency: nightly full dump. Add a dump before every deploy that runs `migrate deploy`.
- If the host provider offers point-in-time recovery (continuous WAL archiving), switch it on as well and keep the nightly dump. The dump is the portable copy.
- Retention: 14 daily dumps, 8 weekly dumps (Sunday) and 12 monthly dumps (first of the month). Delete older copies on a schedule rather than by hand.
- Encryption: encrypt each dump before it leaves the host, for example `age -r <public key> -o file.dump.age file.dump`, or the storage provider's server-side encryption with a key you hold. The dump holds financial records and hashed buyer references.
- Keep copies in two places: the database host and an off-site bucket in a different account. The off-site credentials need write-only access for the backup job.
- Monitor: the job must alert when a dump is missing or smaller than half of the previous one. A backup that silently stopped is the usual failure.
- Per-shop copy: the owner can also download a ZIP of their own records from Reports, Business reports, "Full data export" (route `/app/export-all`, owner only). It contains CSV files for the ledger, cash book, expenses, purchasing and finance imports with source ids, plus `manifest.json` with row counts and SHA-256 digests. This is a merchant-readable copy for the merchant's accountant. It is not a substitute for the database backup, because it leaves out courier credentials and receipt images (their ids and digests are listed).

## Restore drill

Run this quarterly and before the first pilot. Use a disposable database, never production.

1. Pick the latest dump. Decrypt it if needed.
2. Start a throwaway PostgreSQL 17 instance and create an empty database:
   ```bash
   docker run -d --rm --name restore-drill -e POSTGRES_PASSWORD=t -e POSTGRES_USER=t -e POSTGRES_DB=drill -p 127.0.0.1:5599:5432 postgres:17
   ```
3. Restore:
   ```bash
   pg_restore --no-owner --no-acl --exit-on-error --dbname "postgresql://t:t@127.0.0.1:5599/drill" ops-YYYYMMDDTHHMMSSZ.dump
   ```
4. Check the migration state matches the release image. With `DATABASE_URL` pointing at the drill database and the release's code checked out:
   ```bash
   npx prisma migrate status
   ```
   It must report the database schema is up to date. If the dump is older than the release, `npx prisma migrate deploy` brings it forward.
5. Start the app against the drill database with the real `OPERATIONS_ENCRYPTION_KEY` retrieved from custody (not copied from the production host), and a test Shopify app configuration. Open a store's courier page and confirm the saved courier account still shows as connected. A decryption error means the wrong key.
6. Run the verification queries below and compare them with the numbers taken from production at backup time.
7. Remove the container: `docker stop restore-drill`. Record the date, dump name, time taken and result.

## Verification after any restore

Run these per shop against the restored database, and compare with the same queries on the source taken at the same moment, or with the merchant's last exported `manifest.json`.

```sql
-- every table should match the source's row counts
SELECT 'LedgerEntry' AS t, count(*) FROM "LedgerEntry"
UNION ALL SELECT 'CashbookEntry', count(*) FROM "CashbookEntry"
UNION ALL SELECT 'Expense', count(*) FROM "Expense"
UNION ALL SELECT 'SupplierPayable', count(*) FROM "SupplierPayable"
UNION ALL SELECT 'SupplierPayment', count(*) FROM "SupplierPayment"
UNION ALL SELECT 'FinanceAllocation', count(*) FROM "FinanceAllocation";

-- cash position per shop and account, which must equal the Cash position report
SELECT shop, account,
  sum(CASE direction WHEN 'IN' THEN "amountMinor" ELSE -"amountMinor" END) AS balance_minor
FROM "CashbookEntry" GROUP BY shop, account ORDER BY shop, account;

-- supplier money owed per shop: billed minus paid, which must equal the Payables report
SELECT b.shop, b.billed - coalesce(p.paid, 0) AS owed_minor
FROM (SELECT shop, sum("amountMinor") AS billed FROM "SupplierPayable" GROUP BY shop) b
LEFT JOIN (SELECT shop, sum("amountMinor") AS paid FROM "SupplierPayment" GROUP BY shop) p USING (shop);

-- expenses and their cash book postings must agree (expect zero rows)
SELECT e.id FROM "Expense" e
LEFT JOIN "CashbookEntry" c ON c.shop = e.shop AND c."sourceType" = 'EXPENSE' AND c."sourceId" = e.id
WHERE c.id IS NULL;

-- every supplier payment must have exactly one cash OUT (expect zero rows)
SELECT p.id FROM "SupplierPayment" p
LEFT JOIN "CashbookEntry" c ON c.shop = p.shop AND c."sourceType" = 'SUPPLIER_PAYMENT' AND c."sourceId" = p.id
WHERE c.id IS NULL;

-- receipt images are intact: compare with SHA-256 in the export (expect zero rows)
SELECT id FROM "ExpenseAttachment" WHERE encode(sha256(data), 'hex') <> "sha256";
```

Then in the app: open Khata, Cash book, Business reports and Expenses for one shop and confirm the totals match the numbers above, and download one expense receipt.

A restore passes only when row counts match, the zero-row queries return nothing, the courier account decrypts and the report totals agree.

## Disaster order of work

1. Stop the web and worker services so nothing writes during the restore.
2. Restore the latest good dump into a new database. Do not restore over a damaged one.
3. Retrieve `OPERATIONS_ENCRYPTION_KEY` from custody and set it in the secrets file.
4. Run `npx prisma migrate deploy` with the release image.
5. Run the verification queries, then start the worker and web services.
6. Tell affected merchants what time the restore point was, because anything they entered after it is gone. The cash book and ledger do not allow a manual re-insert; ask them to re-enter entries from their own notes.
