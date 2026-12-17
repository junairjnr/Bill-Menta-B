import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import mongoose from "mongoose";
import app from "../app.js";
import { getCurrentFYStartYear } from "../modules/financialYear/financialYear.services.js";
import { checkDate, checkAmount } from "../utils/posting.js";
import { calculateLineGst } from "../utils/gstTax.js";

test("date bounds and precision", () => {
  const fy = { startDate: new Date("2026-04-01"), endDate: new Date("2027-03-31") };
  checkDate("2027-03-31", fy);
  for (const invalid of ["2026-03-31", "2027-04-01", "2027-02-30"]) assert.throws(() => checkDate(invalid, fy));
  for (const invalid of [NaN, Infinity, -1, 0.001, "x", true]) assert.throws(() => checkAmount(invalid, "amount"));
  assert.equal(checkAmount("0.01", "amount"), 0.01);
});
test("configured local, interstate and zero-rate tax", () => {
  const line = { taxableValue: 100, taxPercent: 5, supplierStateCode: "32", placeOfSupplyStateCode: "32" };
  assert.deepEqual(calculateLineGst(line), { sgst: 2.5, cgst: 2.5, igst: 0, supplyType: "intra" });
  assert.equal(calculateLineGst({ ...line, placeOfSupplyStateCode: "29" }).igst, 5);
  assert.equal(calculateLineGst({ ...line, taxPercent: 0 }).sgst, 0);
});

test("API posting on a local replica set", { skip: !process.env.BM_INTEGRATION }, async t => {
  process.env.JWT_SECRET = randomUUID();
  await mongoose.connect("mongodb://127.0.0.1:27842/bm_test_" + randomUUID().replaceAll("-", "") +
    "?replicaSet=bmtest&serverSelectionTimeoutMS=3000");
  t.after(() => mongoose.disconnect());
  await Promise.all(Object.values(mongoose.models).map(Model => Model.init()));
  const server = app.listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  t.after(() => server.close());
  let token;
  async function api(method, path, body, expected = method === "POST" ? 201 : 200, key, auth = token) {
    const res = await fetch("http://127.0.0.1:" + server.address().port + "/api/" + path, {
      method, headers: { "Content-Type": "application/json", Authorization: "Bearer " + auth,
        ...(key ? { "Idempotency-Key": key } : {}) }, body: JSON.stringify(body),
    });
    const result = await res.json();
    assert.equal(res.status, expected, path + " " + result.message);
    return result.data;
  }
  const post = (path, body, key) => api("POST", path, body, 201, key);
  const account = await post("auth/register", { companyName: "Test", companyCode: "TT",
    email: "owner@example.test", companyEmail: "test@example.test", name: "Owner", password: randomUUID() });
  token = account.token;
  const { companyId, branchId } = account.user;
  const { Stock, JournalEntry, SalesInvoice, Allocation, User, AuditEvent, ChartOfAccount } = mongoose.models;
  const date = getCurrentFYStartYear() + "-05-01";
  const password = randomUUID();
  const viewer = await User.create({ companyId, branchId, email: "viewer@example.test", password, name: "Reader", role: "viewer" });
  const login = await api("POST", "auth/login", { email: viewer.email, password }, 200);
  await api("POST", "sales/add", {}, 403, null, login.token);
  await api("GET", "companies/" + new mongoose.Types.ObjectId(), undefined, 403);
  await User.updateOne({ _id: viewer.id }, { isActive: false });
  await api("GET", "settings/my-permissions", undefined, 401, null, login.token);
  await api("PUT", "branches/" + branchId, { address: { stateCode: "32" } });
  const warehouseId = (await post("warehouses/add", { name: "Stock", code: "ST" }))._id;
  const categoryId = (await post("masters/item-categories/add", { name: "Test" }))._id;
  const uomId = (await post("masters/uom/add", { name: "Piece", shortCode: "pc" }))._id;
  const taxMasterId = (await post("masters/tax-master/add", { name: "Test rate", taxPercent: 5 }))._id;
  const itemId = (await post("masters/items/add", { name: "Item", categoryId, uomId, salesRate: 100,
    purchaseRate: 50, taxMasterId, taxPercent: 5, code: "SKU123" }))._id;
  const party = type => post("masters/customers/add", { name: type, type, address: { stateCode: "29" } });
  const customerId = (await party("sales"))._id;
  const vendorId = (await party("purchase"))._id;
  const purchase = { vendorInvoiceNo: "B01", warehouseId, vendorId, purchaseDate: date, items: [{ itemId, qty: 10, rate: 50 }] };
  const bill = await post("purchase/add", purchase);
  const sale = { customerId, warehouseId, invoiceDate: date, salesType: "retail", saleMode: "credit",
    items: [{ itemId, qty: 2, rate: 100 }] };
  await api("POST", "sales/add", { ...sale, invoiceDate: "2001-01-01" }, 400);
  await api("POST", "sales/add", { ...sale, warehouseId: new mongoose.Types.ObjectId() }, 404);
  const [invoice, replay] = await Promise.all([post("sales/add", sale, "issue"), post("sales/add", sale, "issue")]);
  assert.equal(invoice._id, replay._id);
  await api("POST", "sales/add", { ...sale, notes: "changed" }, 409, "issue");
  assert.equal(invoice.totalIGST, 10);
  assert.equal(invoice.grandTotal, 210);
  assert.equal(await SalesInvoice.countDocuments(), 1);
  assert.equal((await Stock.findOne()).qty, 8);
  assert.equal(await JournalEntry.countDocuments({ referenceId: invoice._id }), 1);
  const receipt = { date, customerId, totalAmount: 209.99, paymentMode: "cash",
    allocations: [{ invoiceId: invoice._id, amountAdjusted: 209.99 }] };
  const voucher = await post("receipts", receipt, "receipt");
  assert.equal((await post("receipts", receipt, "receipt"))._id, voucher._id);
  assert.equal((await SalesInvoice.findById(invoice._id)).balanceAmount, 0.01);
  assert.equal((await SalesInvoice.findById(invoice._id)).paymentStatus, "partial");
  await api("DELETE", "vendor-payments/" + voucher._id, undefined, 404);
  await api("DELETE", "receipts/" + voucher._id);
  assert.equal(await Allocation.countDocuments(), 1);
  assert.equal((await SalesInvoice.findById(invoice._id)).balanceAmount, 210);
  const expense = await post("expenses", { date, category: "Rent", title: "Premises", amount: 35.4 });
  const expenseNet = async () => {
    const { rows } = await api("GET", "accounting/reports/trial-balance");
    return rows.find(row => row.accountCode === "5200").debitBalance;
  };
  await api("PUT", "expenses/" + expense._id, { amount: 14.05 });
  assert.equal(await expenseNet(), 14.05);
  await api("DELETE", "expenses/" + expense._id);
  assert.equal(await expenseNet(), 0);
  // Force an error after invoice and inventory writes.
  await ChartOfAccount.updateOne({ code: "4100" }, { isActive: false });
  await api("POST", "sales/add", sale, 500, "rollback");
  assert.equal(await SalesInvoice.countDocuments(), 1);
  assert.equal((await Stock.findOne()).qty, 8);
  assert.equal(await AuditEvent.countDocuments({ key: "rollback" }), 0);
  await ChartOfAccount.updateOne({ code: "4100" }, { isActive: true });
  assert.equal(bill.totalIGST, 25);
  const returned = { salesInvoiceId: invoice._id, returnDate: date, notes: "Wrong size",
    items: [{ invoiceItemId: invoice.items[0]._id, qty: 1 }] };
  await api("POST", "sales/returns/add", { ...returned, items: [...returned.items, ...returned.items, ...returned.items] }, 400);
  const credit = await post("sales/returns/add", returned, "credit");
  assert.equal(credit.totalIGST, 5);
  assert.equal(credit.grandTotal, 105);
  assert.equal((await Stock.findOne()).qty, 9);
  assert.equal((await Stock.findOne()).avgCost, 50);
  assert.equal((await SalesInvoice.findById(invoice._id)).balanceAmount, 105);
  assert.equal((await JournalEntry.findOne({ referenceId: credit._id })).totalDebit, 155);
  const debit = await post("purchase/returns/add", { purchaseInvoiceId: bill._id, returnDate: date,
    items: [{ invoiceItemId: bill.items[0]._id, qty: 2 }] });
  assert.equal(debit.totalIGST, 5);
  assert.equal((await Stock.findOne()).qty, 7);
  assert.equal((await JournalEntry.findOne({ referenceId: debit._id })).totalCredit, 105);
  const report = await api("GET", "reports/sales");
  assert.equal(report.summary.totalIGST, 10);
  assert.equal(report.summary.totalSGST, 0);
  assert.equal(report.summary.totalTax, 10);
  const scan = await api("GET", "masters/items/scan?code=SKU123");
  assert.equal(scan._id, itemId);
  await api("GET", "masters/items/scan?code=SKU", undefined, 404);
  const destinationId = (await post("warehouses/add", { name: "Counter", code: "CT" }))._id;
  const transfer = { warehouseId, destinationId, itemId, qty: 2.5, notes: "Restock counter", date };
  await post("warehouses/transfers", transfer, "move");
  await post("warehouses/transfers", transfer, "move");
  assert.equal((await Stock.findOne({ warehouseId })).qty, 4.5);
  assert.equal((await Stock.findOne({ warehouseId: destinationId })).avgCost, 50);
  assert.equal((await api("GET", "warehouses/transfers")).length, 1);
  await api("POST", "warehouses/transfers", { ...transfer, qty: 5 }, 400);
  const register = await api("GET", "reports/gst/sales");
  assert.equal(register.reduce((sum, row) => sum + row.IGST, 0), 5);
  assert.equal((await api("GET", "reports/ageing/purchase"))[0].balance, 420);
  assert.equal((await api("GET", "reports/ageing/sales"))[0].balance, 105);
  assert.equal((await api("GET", "reports/books/cash")).reduce((sum, row) => sum + Math.round(row.net * 100), 0), 0);
  assert.ok((await api("GET", "reports/activity")).some(row => row.employee === "Owner"));
  const reviewer = await User.create({ companyId, branchId, email: "reviewer@example.test", password, name: "Reviewer", role: "admin" });
  const reviewerLogin = await api("POST", "auth/login", { email: reviewer.email, password }, 200);
  const review = (path, body, status = 200, key) => api("POST", path, body, status, key, reviewerLogin.token);
  const reason = { reason: "Incorrect order" };
  await api("POST", "sales/" + invoice._id + "/cancellation", reason, 409);
  const [first, second] = await Promise.all([post("sales/add", sale), post("sales/add", sale)]);
  assert.notEqual(first.invoiceNo, second.invoiceNo);
  const cancelBill = await post("purchase/add", { ...purchase, vendorInvoiceNo: "B02" });
  for (const [kind, doc] of [["sales", first], ["sales", second], ["purchase", cancelBill]]) {
    const path = kind + "/" + doc._id;
    const request = () => api("POST", path + "/cancellation", reason, 200);
    const old = await request();
    const decision = { ...reason, requestId: old.cancellation._id, decision: "approved" };
    await api("POST", path + "/decision", decision, 403);
    await review(path + "/decision", { ...decision, decision: "rejected" });
    const pending = await request();
    await review(path + "/decision", decision, 409);
    decision.requestId = pending.cancellation._id;
    const key = randomUUID();
    for (let i = 0; i < 2; i++) {
      assert.equal((await review(path + "/decision", decision, 200, key)).status, "cancelled");
    }
    await review(path + "/decision", decision, 409);
    assert.equal((await api("GET", path)).status, "cancelled");
    assert.equal((await JournalEntry.findOne({ referenceId: doc._id })).status, "reversed");
  }
  assert.equal((await Stock.findOne({ warehouseId })).qty, 4.5);
  assert.equal((await api("GET", "reports/ageing/sales")).length, 1);
  const current = await api("GET", "financial-years/active");
  const next = await post("financial-years/add", { startYear: getCurrentFYStartYear() + 1 });
  await api("PATCH", "financial-years/" + next._id + "/switch", {});
  await api("GET", "sales/" + invoice._id, undefined, 404);
  await api("PATCH", "financial-years/" + current._id + "/close", {});
  await api("POST", "sales/add?fyId=" + current._id, sale, 403);
  for (const entry of await JournalEntry.find()) assert.equal(entry.totalDebit, entry.totalCredit);
});
