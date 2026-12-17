import ApiResponse from "../../../utils/ApiResponse.js";
import asyncHandler from "../../../utils/asyncHandler.js";
import PurchaseReturn from "../../purchase/purchaseReturn/purchaseReturn.model.js";

import { lineTax } from "../recordedTax.js";

export const purchaseReturnHistory = asyncHandler(async (req, res) => {
  const { itemId, vendorId, dateFrom, dateTo, page = 1, limit = 20 } = req.query;

  const filter = {
    companyId: req.companyId,
    branchId: req.branchId,
    financialYearId: req.fyId,
    isActive: { $ne: false },
    status: "confirmed",
  };

  if (itemId) filter["items.itemId"] = itemId;
  if (vendorId) filter.vendorId = vendorId;
  if (dateFrom || dateTo) {
    filter.returnDate = {};
    if (dateFrom) filter.returnDate.$gte = new Date(dateFrom);
    if (dateTo) {
      const end = new Date(dateTo);
      end.setHours(23, 59, 59, 999);
      filter.returnDate.$lte = end;
    }
  }

  const skip = (Number(page) - 1) * Number(limit);

  const returns = await PurchaseReturn.find(filter)
    .populate("vendorId", "name phone")
    .populate("warehouseId", "name code")
    .populate("items.itemId", "name code")
    .select(
      "returnNo returnDate vendorId vendorSnapshot warehouseId originalInvoiceNo vendorInvoiceNo items grandTotal status"
    )
    .sort({ returnDate: -1 })
    .lean();

  const mapRow = (doc, itemRow) => {
    const { taxableValue, sgst, cgst, igst } = lineTax(itemRow);
    const total =
      itemRow?.total > 0 ? itemRow.total : Number((taxableValue + sgst + cgst + igst).toFixed(2));

    return {
      _id: doc._id,
      returnNo: doc.returnNo,
      returnId: doc._id,
      returnDate: doc.returnDate,
      originalInvoiceNo: doc.originalInvoiceNo,
      vendorInvoiceNo: doc.vendorInvoiceNo,
      vendor: typeof doc.vendorId === "object" ? doc.vendorId : doc.vendorSnapshot,
      warehouse: doc.warehouseId,
      itemId: itemRow?.itemId?._id ?? itemRow?.itemId,
      itemName: typeof itemRow?.itemId === "object" ? itemRow.itemId.name : "",
      hsn: itemRow?.hsn || "",
      qty: itemRow?.qty || 0,
      rate: itemRow?.rate || 0,
      taxableValue,
      sgst,
      cgst, igst,
      total,
    };
  };

  const allRows = returns.flatMap((doc) => {
    const itemRows = itemId
      ? doc.items.filter(
          (row) =>
            row.itemId?._id?.toString() === itemId || row.itemId?.toString() === itemId
        )
      : doc.items;
    return itemRows.map((itemRow) => mapRow(doc, itemRow));
  });

  const total = allRows.length;
  const rows = allRows.slice(skip, skip + Number(limit));

  const summary = {
    totalReturns: new Set(allRows.map((row) => String(row.returnId))).size,
    totalQty: Number(allRows.reduce((sum, row) => sum + row.qty, 0).toFixed(2)),
    totalValue: Number(allRows.reduce((sum, row) => sum + row.total, 0).toFixed(2)),
    totalTaxable: Number(allRows.reduce((sum, row) => sum + row.taxableValue, 0).toFixed(2)),
    totalSGST: Number(allRows.reduce((sum, row) => sum + row.sgst, 0).toFixed(2)),
    totalCGST: Number(allRows.reduce((sum, row) => sum + row.cgst, 0).toFixed(2)),
    totalIGST: Number(allRows.reduce((sum, row) => sum + row.igst, 0).toFixed(2)),
    avgRate: allRows.length
      ? Number((allRows.reduce((sum, row) => sum + row.rate, 0) / allRows.length).toFixed(2))
      : 0,
  };

  res.json(
    new ApiResponse(200, {
      rows,
      total,
      page: Number(page),
      totalPages: Math.ceil(total / Number(limit)) || 1,
      hasNext: Number(page) < Math.ceil(total / Number(limit)),
      summary,
    })
  );
});
