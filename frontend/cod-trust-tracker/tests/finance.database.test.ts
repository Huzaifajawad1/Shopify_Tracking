import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { env } from "node:process";
import { test } from "node:test";
import { BANK_HEADERS, REMITTANCE_HEADERS } from "../app/services/finance";
import { parseCsv } from "../app/services/csv";

const enabled = env.RUN_FINANCE_DB_TEST === "1";
const remitHeader = REMITTANCE_HEADERS.join(",");
const bankHeader = BANK_HEADERS.join(",");

function remittance(batch: string, code: string, amount: number) {
  return `${batch},2026-11-20,transfer-${batch},${code},row-${batch},${batch === "one" ? "CN-001" : `CN-${batch}`},${amount + 50},50,0,0,0,0,0,${amount}`;
}

test("Postgres keeps finance evidence, retries and allocations consistent across merchant tenants", { skip: !enabled }, async () => {
  assert.ok(env.DATABASE_URL, "Point DATABASE_URL at a migrated synthetic test database.");
  const { default: db } = await import("../app/db.server");
  const {
    createFinanceClose,
    exportFinanceLedger,
    getFinanceCloseExport,
    importBankCredits,
    importRemittances,
    listFinanceCloses,
    loadFinanceWorkspace,
    openFinanceDispute,
    resolveFinanceDispute,
    reverseAllocation,
    reviewAllocation,
  } = await import("../app/services/finance.server");
  const suffix = randomUUID();
  const shop = `finance-${suffix}.myshopify.com`;
  const other = `finance-other-${suffix}.myshopify.com`;
  const actor = { shop, actorId: "staff-1" };
  const otherActor = { shop: other, actorId: "staff-2" };

  try {
    const account = await db.courierAccount.create({ data: { shop, provider: "POSTEX", label: "Test account" } });
    const otherAccount = await db.courierAccount.create({ data: { shop: other, provider: "POSTEX", label: "Other test account" } });
    const order = await db.merchantOrder.create({ data: {
      shop, externalId: "synthetic-order-1", name: "#TEST-1", source: "SHOPIFY", currency: "PKR", totalMinor: 200n,
      paymentMethod: "COD", paymentStatus: "PENDING", orderDate: new Date("2026-11-20"), sourceUpdatedAt: new Date("2026-11-20"),
    } });
    await db.shipment.create({ data: {
      shop, orderId: order.id, provider: account.provider, accountId: account.id, trackingNumber: "CN-001",
      status: "DELIVERED", statusAt: new Date("2026-11-20"), codMinor: 200n, currency: "PKR",
    } });
    assert.equal((await loadFinanceWorkspace(shop, null, null)).outstanding[0]?.trackingNumber, "CN-001");
    assert.equal((await loadFinanceWorkspace(other, null, null)).outstanding.length, 0);
    const statements = [remitHeader, remittance("one", "PKR", 150), remittance("two", "PKR", 60)].join("\n");
    const imports = await Promise.all([importRemittances(actor, account.id, statements), importRemittances(actor, account.id, statements)]);
    assert.deepEqual(imports.sort((left, right) => right.batchCount - left.batchCount), [
      { batchCount: 2, rowCount: 2, repeatedRows: 0 }, { batchCount: 0, rowCount: 0, repeatedRows: 2 },
    ]);
    assert.deepEqual(await importRemittances(actor, account.id, `${statements}\n`), { batchCount: 0, rowCount: 0, repeatedRows: 2 });
    await assert.rejects(importRemittances(otherActor, account.id, statements), /account in this store/);
    await assert.rejects(importRemittances(actor, account.id, `${remitHeader}\n${remittance("one", "PKR", 151)}`), /different details/);
    assert.deepEqual(await importRemittances(otherActor, otherAccount.id, statements), { batchCount: 2, rowCount: 2, repeatedRows: 0 });

    const credits = [bankHeader, "credit-partial,2026-11-22,transfer-one,PKR,110", "credit-merged,2026-11-22,,PKR,100", "credit-usd,2026-11-22,transfer-one,USD,150"].join("\n");
    assert.deepEqual(await importBankCredits(actor, "Bank #A", credits), { creditCount: 3, repeatedRows: 0 });
    assert.deepEqual(await importBankCredits(actor, "Bank #A", credits), { creditCount: 0, repeatedRows: 3 });
    await assert.rejects(importBankCredits(actor, "Other label", credits), /another bank account label/);
    assert.deepEqual(await importBankCredits(otherActor, "Bank #A", credits), { creditCount: 3, repeatedRows: 0 });

    const reference = await db.financeRemittance.findMany({ where: { shop } });
    const one = reference.find((item) => item.batchReference === "one")!;
    const two = reference.find((item) => item.batchReference === "two")!;
    const bankCredits = await db.financeBankCredit.findMany({ where: { shop } });
    const partial = bankCredits.find((item) => item.creditReference === "credit-partial")!;
    const merged = bankCredits.find((item) => item.creditReference === "credit-merged")!;
    const usd = bankCredits.find((item) => item.creditReference === "credit-usd")!;
    assert.ok(one && two && partial && merged && usd);

    const detail = await loadFinanceWorkspace(shop, one.id, null);
    assert.equal(detail.outstanding.length, 0);
    assert.equal(detail.detail?.exactCredit, null);
    assert.equal(detail.detail?.rows[0].order, "#TEST-1");
    assert.equal(detail.detail?.rows[0].expectedMinor, "200");
    assert.equal((await loadFinanceWorkspace(other, one.id, null)).detail, null);
    await assert.rejects(reviewAllocation(otherActor, {
      method: "REVIEWED", requestKey: randomUUID(), remittanceId: one.id, bankCreditId: partial.id, amountMinor: 55n, note: "Wrong store",
    }), /in this store/);
    await assert.rejects(reviewAllocation(actor, {
      method: "REVIEWED", requestKey: randomUUID(), remittanceId: one.id, bankCreditId: usd.id, amountMinor: 55n, note: "Currency differs",
    }), /currencies must match/);
    await assert.rejects(db.financeAllocation.create({ data: {
      ...otherActor, method: "REVIEWED", requestKey: randomUUID(), remittanceId: one.id, bankCreditId: partial.id, amountMinor: 55n, note: "Test DB tenant constraint",
    } }), { code: "P2003" });

    const split = { method: "REVIEWED" as const, requestKey: randomUUID(), remittanceId: one.id, bankCreditId: partial.id, amountMinor: 55n, note: "Split bank credit" };
    await Promise.all([reviewAllocation(actor, split), reviewAllocation(actor, split)]);
    assert.equal(await db.financeAllocation.count({ where: { shop } }), 1);
    const concurrent = await Promise.allSettled([
      reviewAllocation(actor, { ...split, requestKey: randomUUID() }),
      reviewAllocation(actor, { ...split, requestKey: randomUUID() }),
    ]);
    assert.equal(concurrent.filter((result) => result.status === "fulfilled").length, 1);
    await reviewAllocation(actor, { ...split, requestKey: randomUUID(), bankCreditId: merged.id, amountMinor: 40n, note: "Remaining amount from combined transfer" });
    await reviewAllocation(actor, { ...split, requestKey: randomUUID(), remittanceId: two.id, bankCreditId: merged.id, amountMinor: 60n, note: "Other batch from combined transfer" });
    assert.equal((await loadFinanceWorkspace(shop, one.id, null)).detail?.remainingMinor, "0");
    assert.equal((await loadFinanceWorkspace(shop, two.id, null)).detail?.remainingMinor, "0");

    await importRemittances(actor, account.id, `${remitHeader}\n${remittance("exact", "PKR", 300)}`);
    await importBankCredits(actor, "Bank #A", `${bankHeader}\ncredit-exact,2026-11-22,transfer-exact,PKR,300`);
    const exactBatch = await db.financeRemittance.findFirstOrThrow({ where: { shop, batchReference: "exact" } });
    const exactCredit = (await loadFinanceWorkspace(shop, exactBatch.id, null)).detail?.exactCredit;
    assert.equal(exactCredit?.creditReference, "credit-exact");
    assert.ok(exactCredit);
    await reviewAllocation(actor, { method: "EXACT", requestKey: randomUUID(), remittanceId: exactBatch.id, bankCreditId: exactCredit.id });
    assert.equal((await loadFinanceWorkspace(shop, exactBatch.id, null)).detail?.remainingMinor, "0");

    await openFinanceDispute(actor, two.id, "case-1", "Bank credit requires documentation");
    const dispute = await db.financeDispute.findFirstOrThrow({ where: { shop, remittanceId: two.id } });
    const closeInput = { requestKey: randomUUID(), from: "2026-11-01", to: "2026-11-30", currency: "PKR", note: "Reviewed statement evidence" };
    const [closeId, retryId] = await Promise.all([createFinanceClose(actor, closeInput), createFinanceClose(actor, closeInput)]);
    assert.equal(closeId, retryId);
    assert.deepEqual((await listFinanceCloses(shop))[0]?.totals, {
      collectedMinor: "660", deductionsMinor: "150", adjustmentMinor: "0", declaredNetMinor: "510", bankVerifiedMinor: "510",
      openToVerifyMinor: "0", bankCreditsMinor: "510", unallocatedCreditsMinor: "0", openDisputes: 1,
    });
    const savedReport = await getFinanceCloseExport(shop, closeId);
    assert.ok(savedReport);
    assert.equal(savedReport.digest, createHash("sha256").update(savedReport.csv).digest("hex"));
    assert.doesNotMatch(savedReport.csv, /CN-001|case-1|staff-1|Bank #A/);
    assert.equal(await getFinanceCloseExport(other, closeId), null);
    await assert.rejects(createFinanceClose(actor, { ...closeInput, note: "Changed request" }), /already submitted/);
    await assert.rejects(createFinanceClose(actor, { ...closeInput, requestKey: randomUUID(), currency: "EUR" }), /with imported finance records/);

    const last = await db.financeAllocation.findFirstOrThrow({ where: { shop, remittanceId: two.id } });
    await reverseAllocation(actor, last.id, "Recheck credit evidence");
    assert.equal((await loadFinanceWorkspace(shop, two.id, null)).detail?.remainingMinor, "60");
    await resolveFinanceDispute(actor, dispute.id, "Documented and sent to the accountant");
    const correction = await createFinanceClose(actor, { ...closeInput, requestKey: randomUUID(), note: "Follow-up review" });
    const snapshots = await listFinanceCloses(shop);
    assert.equal(snapshots.length, 2);
    assert.equal(snapshots.find((close) => close.id === correction)?.totals.openToVerifyMinor, "60");
    assert.equal(snapshots.find((close) => close.id === correction)?.totals.unallocatedCreditsMinor, "60");
    assert.equal(snapshots.find((close) => close.id === correction)?.totals.openDisputes, 0);
    assert.deepEqual(await getFinanceCloseExport(shop, closeId), savedReport);
    const output = await exportFinanceLedger(shop, "2026-11-01", "2026-11-30");
    assert.match(output, /allocation_reversal/);
    assert.match(output, /dispute_resolution/);
    assert.match(output, /Bank #A/);
    assert.doesNotMatch(output, /staff-2/);
    const headerFields = output.split("\r\n")[0].split(",").map((column) => column.slice(1, -1));
    assert.ok(parseCsv(output, headerFields).length > 10);
    assert.equal(await db.financeAudit.count({ where: { shop, action: "ALLOCATION_RECORDED" } }), 5);
  } finally {
    const where = { shop: { in: [shop, other] } };
    await db.$transaction([
      db.financeAudit.deleteMany({ where }),
      db.financeClose.deleteMany({ where }),
      db.financeRemittanceImport.deleteMany({ where }),
      db.financeBankImport.deleteMany({ where }),
      db.merchantOrder.deleteMany({ where }),
      db.courierAccount.deleteMany({ where }),
    ]);
    await db.$disconnect();
  }
});
