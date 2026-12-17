import ApiError from "../../utils/ApiError.js";
import ApiResponse from "../../utils/ApiResponse.js";
import { postDocument } from "../../utils/posting.js";
import { reverseDocumentJournal } from "../accounting/journal/posting.service.js";
import SalesInvoice from "../sales/salesInvoice/salesInvoice.model.js";
import PurchaseInvoice from "../purchase/purchaseInvoice/purchaseInvoice.model.js";
import SalesReturn from "../sales/salesReturn/salesReturn.model.js";
import PurchaseReturn from "../purchase/purchaseReturn/purchaseReturn.model.js";
import Quotation from "../sales/quotation/quotation.model.js";
import Stock from "../stock/stock.model.js";
import StockLedger from "../stock/stockLedger.model.js";
import { moveStock } from "../stock/stock.services.js";

async function eligible(doc, scope, sales) {
  const Return = sales ? SalesReturn : PurchaseReturn;
  if (doc.paidAmount || doc.balanceAmount !== doc.grandTotal ||
      await Return.exists({ ...scope, [sales ? "salesInvoiceId" : "purchaseInvoiceId"]: doc._id })) {
    throw new ApiError(409, "Resolve payments and returns before cancelling this invoice");
  }
  if (!doc.createdBy || (sales && await Quotation.exists({ ...scope, convertedToInvoiceId: doc._id }))) {
    throw new ApiError(409, "Legacy or converted invoices require separate review");
  }
}

async function reverse(doc, scope, sales, userId, session) {
  const referenceType = sales ? "SalesInvoice" : "PurchaseInvoice";
  const reference = { ...scope, referenceType, referenceId: doc._id };
  const movements = await StockLedger.find({ ...reference, warehouseId: doc.warehouseId,
    movementType: sales ? "sales_out" : "purchase_in" }).lean();
  const remaining = [...doc.items];
  for (const row of movements) {
    const index = remaining.findIndex(item => item.itemId.equals(row.itemId) && item.qty === row.qty &&
      (sales ? item.avgCost : item.taxableValue / item.qty) === row.rate);
    if (index < 0) throw new ApiError(409, "Original stock movement does not match the invoice");
    remaining.splice(index, 1);
    if (!sales) {
      const stock = await Stock.findOne({ ...scope, warehouseId: doc.warehouseId, itemId: row.itemId });
      if (!stock || Math.abs(stock.avgCost - row.rate) > 1e-8) {
        throw new ApiError(409, "Mixed purchase costs require a valuation review");
      }
    }
    await moveStock({ ...reference, warehouseId: doc.warehouseId, referenceNo: doc.invoiceNo,
      movementType: sales ? "sales_cancel" : "purchase_cancel", itemId: row.itemId,
      qty: row.qty, rate: row.rate, notes: doc.cancellation.reason }, session);
  }
  if (remaining.length) throw new ApiError(409, "Original stock movement missing");
  const reversal = await reverseDocumentJournal({ ...reference, userId,
    entryDate: sales ? doc.invoiceDate : doc.purchaseDate }, session);
  if (!reversal) throw new ApiError(409, "Original journal missing");
  doc.status = "cancelled";
  doc.isActive = false;
  doc.balanceAmount = 0;
}

export const cancellation = (kind, review) => async (req, res) => {
  const sales = kind === "sales";
  const Invoice = sales ? SalesInvoice : PurchaseInvoice;
  const userId = req.user.id;
  const scope = { companyId: req.companyId, branchId: req.branchId, financialYearId: req.fyId };
  const reason = typeof req.body?.reason === "string" ? req.body.reason.trim() : "";
  if (!reason || reason.length > 500) throw new ApiError(400, "Provide a reason of up to 500 characters");
  const data = await postDocument(req, async session => {
    const doc = await Invoice.findOne({ ...scope, _id: req.params.id });
    if (!doc) throw new ApiError(404, "Invoice not found");
    if (!doc.isActive || doc.status !== "confirmed") throw new ApiError(409, "Invoice is no longer active");
    const request = doc.cancellation;
    if (!review) {
      if (request?.status === "pending") throw new ApiError(409, "Cancellation is already pending");
      await eligible(doc, scope, sales);
      doc.cancellation = { reason, requestedBy: userId };
    } else {
      const { decision, requestId } = req.body;
      if (request?.status !== "pending" || request.id !== requestId) throw new ApiError(409, "Request has changed");
      if (request.requestedBy.equals(userId) || doc.createdBy.equals(userId)) {
        throw new ApiError(403, "Another authorized reviewer must decide this request");
      }
      if (!["approved", "rejected"].includes(decision)) throw new ApiError(400, "Invalid decision");
      if (decision === "approved") {
        await eligible(doc, scope, sales);
        await reverse(doc, scope, sales, userId, session);
      }
      Object.assign(request, { status: decision, reviewedBy: userId, reviewedAt: new Date(), comment: reason });
    }
    await doc.save({ session });
    return { _id: doc._id, status: doc.status, cancellation: doc.cancellation.toObject() };
  });
  res.json(new ApiResponse(200, data));
};
