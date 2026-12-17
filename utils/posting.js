import { createHash } from "node:crypto";
import mongoose from "mongoose";
import ApiError from "./ApiError.js";
import { withTransaction } from "./withTransaction.js";
import FinancialYear from "../modules/financialYear/financialYear.model.js";
import Warehouse from "../modules/warehouse/warehouse.model.js";
import BankAccount from "../modules/masters/bank/bank.model.js";
import AuditEvent from "../modules/audit/auditEvent.model.js";

export function checkAmount(value, label, places = 2, max = Number.MAX_SAFE_INTEGER) {
  const n = Number(value);
  if (!["number", "string"].includes(typeof value) || String(value).trim() === "" ||
      !Number.isFinite(n) || n < 0 || n > max || n !== Number(n.toFixed(places)) ||
      !Number.isSafeInteger(Math.round(n * 10 ** places))) {
    throw new ApiError(400, "Invalid " + label);
  }
  return n;
}

export function checkDate(value, fy) {
  const date = new Date(value);
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\d(?:T|$)/.test(value) ||
      !Number.isFinite(+date) || date.toISOString().slice(0, 10) !== value.slice(0, 10) ||
      date < fy.startDate || +date >= +fy.endDate + 86400000) {
    throw new ApiError(400, "Choose a valid transaction date inside the selected financial year");
  }
}

async function validate(req, fy) {
  const body = req.body ?? {};
  const { companyId, branchId } = req;
  for (const field of ["date", "invoiceDate", "purchaseDate", "returnDate", "quotationDate", "entryDate"]) {
    if (body[field] !== undefined) checkDate(body[field], fy);
  }
  if (body.dueDate) {
    const d = new Date(body.dueDate);
    if (!Number.isFinite(+d) || d.toISOString().slice(0, 10) !== body.dueDate ||
        d < new Date(body.invoiceDate || body.purchaseDate)) throw new ApiError(400, "Invalid due date");
  }
  if (body.warehouseId && !await Warehouse.exists({ _id: body.warehouseId, companyId, branchId, isActive: true })) {
    throw new ApiError(404, "Warehouse not found in this branch");
  }
  if (body.quotationId && !req.permissions["sales.quotation.edit"]) {
    throw new ApiError(403, "Quotation conversion is restricted");
  }
  if (body.cashDiscountPercent != null) checkAmount(body.cashDiscountPercent, "discount", 2, 100);
  for (const name of ["totalAmount", "paidAmount", "cashDiscountAmt", "amount"]) {
    if (body[name] != null) checkAmount(body[name], name);
  }
  if (body.items != null || (req.path === "/add" && req.method === "POST")) {
    if (!Array.isArray(body.items) || !body.items.length) throw new ApiError(400, "Add at least one item");
    for (const row of body.items) {
      if (!checkAmount(row?.qty, "quantity", 3)) throw new ApiError(400, "Quantity must be positive");
      if (row.rate != null) checkAmount(row.rate, "rate", 4);
      for (const name of ["discount", "taxPercent"]) {
        if (row[name] != null) checkAmount(row[name], name, 3, 100);
      }
    }
  }
  const banks = new Set();
  if (body.bankAccountId) banks.add(body.bankAccountId);
  if (body.payments != null) {
    if (!Array.isArray(body.payments)) throw new ApiError(400, "Invalid payments");
    let sum = 0;
    for (const split of body.payments) {
      sum += Math.round(100 * checkAmount(split?.amount, "split amount"));
      if (split.bankAccountId) banks.add(split.bankAccountId);
    }
    if (sum && body.paidAmount != null && sum !== Math.round(100 * body.paidAmount)) {
      throw new ApiError(400, "Payment splits must equal amount paid");
    }
  }
  for (const bankId of banks) {
    if (!mongoose.isObjectIdOrHexString(bankId) || !await BankAccount.exists({
      _id: bankId, companyId, isActive: true, branchId: { $in: [branchId, null] },
    })) throw new ApiError(404, "Bank account unavailable");
  }
}

// The first write serializes numbering, stock, returns and closure for one
// company/FY. A write conflict retries the entire service with a fresh snapshot.
export function postDocument(req, work) {
  const { companyId, branchId, fyId: financialYearId } = req;
  const scope = { companyId, branchId, financialYearId };
  const operation = req.method + " " + req.baseUrl + req.path;
  const key = req.get("Idempotency-Key");
  if (key !== undefined && !/^[\w.:-]{1,128}$/.test(key)) throw new ApiError(400, "Invalid idempotency key");
  const digest = createHash("sha256").update(JSON.stringify([req.user.id, operation, req.body])).digest("hex");
  return withTransaction(async session => {
    const fy = await FinancialYear.findOneAndUpdate(
      { _id: financialYearId, companyId, isClosed: false },
      { $inc: { postingRevision: 1 } }, { session, returnDocument: "after" }
    );
    if (!fy) throw new ApiError(403, "Financial year unavailable or closed");
    if (key) {
      const prior = await AuditEvent.findOne({ ...scope, key }).select("+result").lean();
      if (prior) {
        if (prior.digest !== digest) throw new ApiError(409, "Key already used for a different request");
        return prior.result;
      }
    }
    await validate(req, fy);
    const result = await work(session);
    await AuditEvent.create([{
      ...scope, actorId: req.user.id, operation, key, digest,
      documentId: result?._id ?? req.params.id,
      result: result?.toObject ? result.toObject() : result,
    }], { session });
    return result;
  });
}
