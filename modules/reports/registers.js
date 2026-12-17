import mongoose from "mongoose";
import Sales from "../sales/salesInvoice/salesInvoice.model.js";
import Purchases from "../purchase/purchaseInvoice/purchaseInvoice.model.js";
import SalesReturns from "../sales/salesReturn/salesReturn.model.js";
import PurchaseReturns from "../purchase/purchaseReturn/purchaseReturn.model.js";
import Journal from "../accounting/journal/journalEntry.model.js";
import { COA } from "../accounting/chartOfAccount/defaultAccounts.js";
import AuditEvent from "../audit/auditEvent.model.js";
import ApiResponse from "../../utils/ApiResponse.js";
import ApiError from "../../utils/ApiError.js";
import { recordedTax } from "./recordedTax.js";

const amount = n => Math.round(Number(n || 0) * 100) / 100;
const day = date => date?.toISOString().slice(0, 10);
const indiaToday = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
const scope = req => ({
  companyId: new mongoose.Types.ObjectId(req.companyId),
  branchId: new mongoose.Types.ObjectId(req.branchId),
  financialYearId: req.fyId,
});
const period = req => {
  const { from, to } = req.query;
  const filter = {};
  for (const value of [from, to]) {
    if (!value) continue;
    if (typeof value !== "string" || !/^\d{4}-\d\d-\d\d$/.test(value) ||
        !Number.isFinite(Date.parse(value)) || day(new Date(value)) !== value) throw new ApiError(400, "Invalid date");
  }
  if (from && to && from > to) throw new ApiError(400, "Invalid date range");
  if (from) filter.$gte = new Date(from);
  if (to) filter.$lt = new Date(Date.parse(to) + 86400000);
  return Object.keys(filter).length ? filter : { $exists: true };
};

const sides = {
  sales: [Sales, SalesReturns, "invoiceDate", "customerSnapshot", "/sales/salesInvoice/", "/sales/salesReturn/"],
  purchase: [Purchases, PurchaseReturns, "purchaseDate", "vendorSnapshot", "/purchase/purchaseInvoice/", "/purchase/purchaseReturn/"],
};

export async function taxRegister(req, res) {
  const [invoice, returns, dateKey, party, path, returnPath] = sides[req.params.side];
  const range = period(req);
  const rows = [];
  for (const [model, field, sign, url] of [[invoice, dateKey, 1, path], [returns, "returnDate", -1, returnPath]]) {
    const docs = model.find({ ...scope(req), isActive: true, status: "confirmed", [field]: range })
      .select([field, party, "invoiceNo", "returnNo", "netAmount", "totalSGST", "totalCGST", "totalIGST", "totalTax", "grandTotal"].join(" "))
      .lean().cursor();
    for await (const doc of docs) {
      const tax = recordedTax(doc);
      const mismatch = amount(tax.totalSGST + tax.totalCGST + tax.totalIGST) !== amount(tax.totalTax) ||
        (tax.totalIGST > 0 && tax.totalSGST + tax.totalCGST > 0);
      rows.push({ url: url + doc._id, date: day(doc[field]), document: doc.invoiceNo || doc.returnNo,
        party: doc[party]?.name, GSTIN: doc[party]?.gstin, taxable: sign * doc.netAmount,
        CGST: sign * tax.totalCGST, SGST: sign * tax.totalSGST, IGST: sign * tax.totalIGST,
        tax: sign * tax.totalTax, total: sign * doc.grandTotal, review: mismatch ? "Check split" : "" });
    }
  }
  rows.sort((a, b) => b.date.localeCompare(a.date));
  res.json(new ApiResponse(200, rows));
}

export async function ageing(req, res) {
  const [invoice, , dateKey, party, path] = sides[req.params.side];
  const today = Date.parse(indiaToday());
  const docs = invoice.find({ ...scope(req), isActive: true, status: "confirmed" })
    .select([dateKey, party, "invoiceNo", "dueDate", "grandTotal", "paidAmount", "returnedAmount"].join(" "))
    .sort({ dueDate: 1, _id: 1 }).lean().cursor();
  const rows = [];
  for await (const doc of docs) {
    const balance = amount(doc.grandTotal - (doc.paidAmount || 0) - (doc.returnedAmount || 0));
    if (!balance) continue;
    const days = doc.dueDate ? Math.floor((today - doc.dueDate.getTime()) / 86400000) : null;
    const bucket = balance < 0 ? "Credit" : days === null ? "No due date" : days <= 0 ? "Current" :
      days <= 30 ? "1–30" : days <= 60 ? "31–60" : days <= 90 ? "61–90" : "Over 90";
    rows.push({ url: path + doc._id, date: day(doc[dateKey]), document: doc.invoiceNo, party: doc[party]?.name,
      due: day(doc.dueDate), bucket, balance });
  }
  res.json(new ApiResponse(200, rows));
}

export async function books(req, res) {
  const codes = { cash: [COA.CASH], bank: [COA.BANK], flow: [COA.CASH, COA.BANK], day: [] }[req.params.book];
  const rows = [];
  const query = { ...scope(req), status: { $in: ["posted", "reversed"] }, entryDate: period(req) };
  if (codes.length) query["lines.accountCode"] = { $in: codes };
  for await (const doc of Journal.find(query).sort({ entryDate: 1, _id: 1 }).lean().cursor()) {
    for (const line of doc.lines) {
      if (codes.length && !codes.includes(line.accountCode)) continue;
      if (!line.debit && !line.credit) continue;
      rows.push({ date: day(doc.entryDate), document: doc.journalNo, source: doc.referenceNo,
        account: line.accountName, details: line.narration || doc.narration,
        debit: line.debit, credit: line.credit, net: amount(line.debit - line.credit) });
    }
  }
  res.json(new ApiResponse(200, rows));
}

export async function activity(req, res) {
  const events = await AuditEvent.find({ ...scope(req), recordedAt: period(req) })
    .select("actorId operation documentId recordedAt").sort({ recordedAt: -1 }).limit(500)
    .populate({ path: "actorId", model: "User", match: { companyId: req.companyId }, select: "name" }).lean();
  res.json(new ApiResponse(200, events.map(e => ({
    date: e.recordedAt.toISOString(), employee: e.actorId?.name, operation: e.operation, document: e.documentId,
  }))));
}
