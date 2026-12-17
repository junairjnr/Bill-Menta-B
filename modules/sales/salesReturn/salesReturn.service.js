import { postReturn } from "../../accounting/journal/posting.service.js";
import { returnAmounts, returnTotals } from "../../common/returnAmounts.js";
import Branch from "../../branch/branch.model.js";
import { calculateLineGst, stateCodeFromGstin } from "../../../utils/gstTax.js";
import mongoose from "mongoose";
import SalesReturn from "./salesReturn.model.js";
import SalesInvoice from "../salesInvoice/salesInvoice.model.js";
import Customer from "../../masters/customer/customer.model.js";
import Item from "../../masters/item/item.model.js";
import PriceLevel from "../../masters/priceLevel/priceLevel.model.js";
import Warehouse from "../../warehouse/warehouse.model.js";
import { moveStock } from "../../stock/stock.services.js";
import ApiError from "../../../utils/ApiError.js";
import { withTransaction, sessionOpts } from "../../../utils/withTransaction.js";
import { getNextSalesReturnNo } from "../../documentNumber/documentNumber.service.js";
import { regexContains } from "../../../utils/escapeRegex.js";
import { optionalSearchString } from "../../../utils/sanitizeInput.js";
import { resolveItemBaseRate } from "../../../utils/itemRates.js";

const recalcPaymentStatus = (invoice) => {
  const effectiveTotal = Math.max(
    0,
    Number(invoice.grandTotal || 0) - Number(invoice.returnedAmount || 0)
  );
  const paid = Number(invoice.paidAmount || 0);
  invoice.balanceAmount = Math.max(0, Number((effectiveTotal - paid).toFixed(2)));

  if (effectiveTotal <= 0) invoice.paymentStatus = "paid";
  else if (paid <= 0) invoice.paymentStatus = "pending";
  else if (paid >= effectiveTotal - 0.009) invoice.paymentStatus = "paid";
  else invoice.paymentStatus = "partial";
};

const getReturnedQtyByLine = async (salesInvoiceId) => {
  const returns = await SalesReturn.find({
    salesInvoiceId,
    isActive: true,
    status: "confirmed",
  }).select("items");

  const map = {};
  for (const ret of returns) {
    for (const row of ret.items) {
      const key = String(row.invoiceItemId);
      map[key] = (map[key] || 0) + row.qty;
    }
  }
  return map;
};

const findInvoiceLine = (invoice, { slNo, itemId, invoiceItemId }) => {
  if (invoiceItemId) {
    return invoice.items.id(invoiceItemId);
  }
  if (slNo != null) {
    return invoice.items.find((row) => row.slNo === Number(slNo));
  }
  const matches = invoice.items.filter((row) => String(row.itemId) === String(itemId));
  if (matches.length === 1) return matches[0];
  if (matches.length > 1) {
    throw new ApiError(
      400,
      `Item ${itemId} appears on multiple lines. Send slNo or invoiceItemId.`
    );
  }
  return null;
};

const buildSalesReturnLine = (invoiceLine, qty, previous) => {
  const discountAmt = Number(((invoiceLine.discountAmt || 0) * qty / invoiceLine.qty).toFixed(2));
  return {
    invoiceItemId: invoiceLine._id,
    itemId: invoiceLine.itemId,
    hsn: invoiceLine.hsn,
    uomId: invoiceLine.uomId,
    baseRate: invoiceLine.baseRate,
    priceLevelPct: invoiceLine.priceLevelPct,
    rate: invoiceLine.rate,
    qty,
    discount: invoiceLine.discount,
    discountAmt,
    avgCost: invoiceLine.avgCost,
    taxPercent: invoiceLine.taxPercent,
    ...returnAmounts(invoiceLine, qty, previous),
  };
};

export const getReturnableItems = async (companyId, salesInvoiceId, branchId, financialYearId) => {
  const invoice = await SalesInvoice.findOne({
    branchId, financialYearId,
    _id: salesInvoiceId,
    companyId,
    isActive: true,
    status: "confirmed",
  }).lean();

  if (!invoice) throw new ApiError(404, "Sales invoice not found");

  const returnedMap = await getReturnedQtyByLine(salesInvoiceId);

  const items = invoice.items.map((row) => {
    const returnedQty = returnedMap[String(row._id)] || 0;
    const returnableQty = Number((row.qty - returnedQty).toFixed(3));
    return {
      invoiceItemId: row._id,
      slNo: row.slNo,
      itemId: row.itemId,
      hsn: row.hsn,
      uomId: row.uomId,
      rate: row.rate,
      discount: row.discount,
      needsCost: row.avgCost == null,
      originalQty: row.qty,
      returnedQty,
      returnableQty: Math.max(0, returnableQty),
    };
  });

  return {
    salesInvoiceId: invoice._id,
    invoiceNo: invoice.invoiceNo,
    salesType: invoice.salesType,
    customerId: invoice.customerId,
    warehouseId: invoice.warehouseId,
    grandTotal: invoice.grandTotal,
    returnedAmount: invoice.returnedAmount || 0,
    items,
  };
};

const customerSnapshotFromCustomer = (customer) => ({
  name: customer.name,
  gstin: customer.gstin || "",
  place: customer.address?.place || "",
  state: customer.address?.state || "",
  stateCode: customer.address?.stateCode || "",
  address: [customer.address?.line1, customer.address?.place, customer.address?.city]
    .filter(Boolean)
    .join(", "),
});


const buildManualSalesReturnLine = (dbItem, priceLevel, row, slNo, supply) => {
  const priceLevelPct = priceLevel?.taxPercent ?? 0;
  const qty = Number(row.qty);
  const rate = Number(row.rate);
  const discount = Number(row.discount) || 0;
  const grossAmt = Number((rate * qty).toFixed(2));
  const discountAmt = Number((grossAmt * discount / 100).toFixed(2));
  const taxableValue = Number((grossAmt - discountAmt).toFixed(2));
  const taxPercent = Number(row.taxPercent ?? dbItem.taxPercent ?? 0);
  const { sgst, cgst, igst } = calculateLineGst({ taxableValue, taxPercent, ...supply });
  const total = Number((taxableValue + sgst + cgst + igst).toFixed(2));

  return {
    slNo,
    invoiceItemId: new mongoose.Types.ObjectId(),
    itemId: dbItem._id,
    hsn: row.hsn || dbItem.hsn || "",
    uomId: dbItem.uomId?._id ?? dbItem.uomId,
    baseRate: resolveItemBaseRate(dbItem, row, priceLevelPct),
    priceLevelPct,
    rate,
    qty,
    discount,
    discountAmt,
    taxableValue,
    taxPercent, avgCost: row.avgCost,
    sgst, igst,
    cgst,
    total,
  };
};

const createManualSalesReturn = async ({
  userId,
  companyId,
  branchId,
  financialYearId,
  returnDate,
  customerId,
  warehouseId,
  salesType,
  priceLevelId,
  referenceInvoiceNo,
  items,
  notes,
}) => {
  if (!customerId) throw new ApiError(400, "Customer is required for manual return");
  if (!warehouseId) throw new ApiError(400, "Warehouse is required for manual return");
  if (!salesType) throw new ApiError(400, "Sales type is required for manual return");
  if (!items?.length) throw new ApiError(400, "At least one return item is required");

  const customer = await Customer.findOne({ _id: customerId, companyId, type: "sales", isActive: true });
  const warehouse = await Warehouse.findOne({ _id: warehouseId, companyId, isActive: true });

  if (!customer) throw new ApiError(404, "Customer not found");
  if (!warehouse) throw new ApiError(404, "Warehouse not found");

  let priceLevel = null;
  if (priceLevelId) {
    priceLevel = await PriceLevel.findOne({ _id: priceLevelId, companyId, isActive: true });
    if (!priceLevel) throw new ApiError(404, "Price level not found");
  }

  const branch = await Branch.findOne({ _id: branchId, companyId }).select("address gstin");
  const supply = {
    supplierStateCode: branch?.address?.stateCode || stateCodeFromGstin(branch?.gstin),
    placeOfSupplyStateCode: customer.address?.stateCode || stateCodeFromGstin(customer.gstin),
  };
  const itemIds = [...new Set(items.map((row) => String(row.itemId)).filter(Boolean))];
  const dbItems = await Item.find({ _id: { $in: itemIds }, companyId, isActive: true }).populate(
    "uomId",
    "name shortCode"
  );
  const itemMap = Object.fromEntries(dbItems.map((item) => [String(item._id), item]));

  const processedItems = [];
  let netAmount = 0;
  let totalSGST = 0;
  let totalCGST = 0;

  for (const row of items) {
    const qty = Number(row.qty);
    const rate = Number(row.rate);
    if (!row.itemId || !qty || qty <= 0) continue;
    if (!rate || rate <= 0) {
      throw new ApiError(400, "Rate is required for each manual return line");
    }

    const dbItem = itemMap[String(row.itemId)];
    if (!dbItem) throw new ApiError(404, `Item not found: ${row.itemId}`);

    const built = buildManualSalesReturnLine(
      dbItem,
      priceLevel,
      row,
      processedItems.length + 1, supply
    );
    if (built.avgCost == null || !Number.isFinite(Number(built.avgCost)) || Number(built.avgCost) < 0) {
      throw new ApiError(409, "Enter the original unit cost for a return without a recorded cost");
    }
    processedItems.push(built);
    netAmount += built.taxableValue;
    totalSGST += built.sgst;
    totalCGST += built.cgst;
  }

  if (!processedItems.length) {
    throw new ApiError(400, "No valid return quantities provided");
  }

  const { totalIGST, totalTax, total, grandTotal, roundOff, cashDiscountAmt } = returnTotals(processedItems);
  const returnNo = await getNextSalesReturnNo(companyId, financialYearId, salesType);
  const originalInvoiceNo = referenceInvoiceNo?.trim() || "MANUAL";

  return withTransaction(async (session) => {
    const [salesReturn] = await SalesReturn.create(
      [
        {
          companyId,
          branchId,
          financialYearId,
          warehouseId,
          returnNo,
          returnDate: new Date(returnDate),
          returnMode: "manual",
          referenceInvoiceNo: referenceInvoiceNo?.trim() || "",
          originalInvoiceNo,
          salesType,
          ...(priceLevel
            ? {
                priceLevelId,
                priceLevelSnapshot: {
                  name: priceLevel.name,
                  taxPercent: priceLevel.taxPercent,
                },
              }
            : {}),
          customerId,
          customerSnapshot: customerSnapshotFromCustomer(customer),
          items: processedItems,
          netAmount: Number(netAmount.toFixed(2)),
          totalSGST: Number(totalSGST.toFixed(2)),
          totalCGST: Number(totalCGST.toFixed(2)),
          totalIGST, cashDiscountAmt, createdBy: userId,
          totalTax,
          total,
          roundOff,
          grandTotal,
          status: "confirmed",
          notes,
        },
      ],
      sessionOpts(session)
    );

    for (const row of processedItems) {
      await moveStock(
        {
          companyId,
          branchId,
          financialYearId,
          warehouseId,
          itemId: row.itemId,
          uomId: row.uomId,
          movementType: "sales_return",
          qty: row.qty,
          rate: row.avgCost,
          referenceType: "SalesReturn",
          referenceId: salesReturn._id,
          referenceNo: returnNo,
        },
        session
      );
    }

    await postReturn(salesReturn, true, userId, session);
    return salesReturn;
  });
};

export const createSalesReturn = async (payload) => {
  const {
    companyId,
    branchId,
    financialYearId, userId,
    salesInvoiceId,
    returnDate,
    items,
    notes,
    returnMode,
    customerId,
    warehouseId,
    salesType,
    priceLevelId,
    referenceInvoiceNo,
  } = payload;

  const isManual = returnMode === "manual" || !salesInvoiceId;

  if (isManual) {
    return createManualSalesReturn({
      userId,
      companyId,
      branchId,
      financialYearId,
      returnDate,
      customerId,
      warehouseId,
      salesType,
      priceLevelId,
      referenceInvoiceNo,
      items,
      notes,
    });
  }

  const invoice = await SalesInvoice.findOne({
    _id: salesInvoiceId,
    companyId,
    branchId,
    financialYearId,
    isActive: true,
    status: "confirmed",
  });

  if (!invoice) throw new ApiError(404, "Sales invoice not found");

  if (!items?.length) throw new ApiError(400, "At least one return item is required");

  const returnedMap = await getReturnedQtyByLine(salesInvoiceId);
  const processedItems = [];
  let netAmount = 0;
  let totalSGST = 0;
  let totalCGST = 0;

  for (const row of items) {
    const qty = Number(row.qty);
    if (!qty || qty <= 0) continue;

    const invoiceLine = findInvoiceLine(invoice, row);
    if (!invoiceLine) {
      throw new ApiError(404, `Invoice line not found for item ${row.itemId ?? row.invoiceItemId}`);
    }

    const alreadyReturned = returnedMap[String(invoiceLine._id)] || 0;
    const returnableQty = invoiceLine.qty - alreadyReturned;

    if (qty > returnableQty + 0.0001) {
      throw new ApiError(
        400,
        `Return qty ${qty} exceeds returnable qty ${Math.max(0, returnableQty)} for line ${invoiceLine.slNo}`
      );
    }

    returnedMap[String(invoiceLine._id)] = alreadyReturned + qty;
    const built = buildSalesReturnLine(invoiceLine, qty, alreadyReturned);
    built.avgCost ??= row.avgCost;
    if (built.avgCost == null || !Number.isFinite(Number(built.avgCost)) || Number(built.avgCost) < 0) {
      throw new ApiError(409, "Enter the original unit cost for a return without a recorded cost");
    }
    processedItems.push(built);
    netAmount += built.taxableValue;
    totalSGST += built.sgst;
    totalCGST += built.cgst;
  }

  if (!processedItems.length) {
    throw new ApiError(400, "No valid return quantities provided");
  }

  const { totalIGST, totalTax, total, grandTotal, roundOff, cashDiscountAmt } = returnTotals(processedItems, invoice, returnedMap);
  const returnNo = await getNextSalesReturnNo(companyId, financialYearId, invoice.salesType);

  return withTransaction(async (session) => {
    const [salesReturn] = await SalesReturn.create(
      [{
        companyId,
        branchId,
        financialYearId,
        warehouseId: invoice.warehouseId,
        returnNo,
        returnDate: new Date(returnDate),
        returnMode: "invoice",
        salesInvoiceId: invoice._id,
        originalInvoiceNo: invoice.invoiceNo,
        salesType: invoice.salesType,
        priceLevelId: invoice.priceLevelId,
        priceLevelSnapshot: invoice.priceLevelSnapshot,
        customerId: invoice.customerId,
        customerSnapshot: invoice.customerSnapshot,
        items: processedItems.map((row, index) => ({ ...row, slNo: index + 1 })),
        netAmount: Number(netAmount.toFixed(2)),
        totalSGST: Number(totalSGST.toFixed(2)),
        totalCGST: Number(totalCGST.toFixed(2)),
        totalIGST, cashDiscountAmt, createdBy: userId,
        totalTax,
        total,
        roundOff,
        grandTotal,
        status: "confirmed",
        notes,
      }],
      sessionOpts(session)
    );

    invoice.returnedAmount = Number(((invoice.returnedAmount || 0) + grandTotal).toFixed(2));
    recalcPaymentStatus(invoice);
    await invoice.save(sessionOpts(session));

    for (const row of processedItems) {
      await moveStock(
        {
          companyId,
          branchId,
          financialYearId,
          warehouseId: invoice.warehouseId,
          itemId: row.itemId,
          uomId: row.uomId,
          movementType: "sales_return",
          qty: row.qty,
          rate: row.avgCost,
          referenceType: "SalesReturn",
          referenceId: salesReturn._id,
          referenceNo: returnNo,
        },
        session
      );
    }

    await postReturn(salesReturn, true, userId, session);
    return salesReturn;
  });
};

export const getAllSalesReturns = async ({
  companyId,
  branchId,
  financialYearId,
  page = 1,
  limit = 20,
  search = "",
  salesType,
  salesInvoiceId,
}) => {
  const filter = { companyId, branchId, financialYearId, isActive: true };
  const safeSearch = optionalSearchString(search);
  if (safeSearch) filter.returnNo = regexContains(safeSearch);
  if (salesType) filter.salesType = salesType;
  if (salesInvoiceId) filter.salesInvoiceId = salesInvoiceId;

  const skip = (Number(page) - 1) * Number(limit);
  const [data, total] = await Promise.all([
    SalesReturn.find(filter)
      .populate("customerId", "name phone")
      .populate("warehouseId", "name code")
      .populate("salesInvoiceId", "invoiceNo invoiceDate")
      .select(
        "returnNo returnDate returnMode salesInvoiceId originalInvoiceNo referenceInvoiceNo salesType customerId customerSnapshot warehouseId grandTotal status createdAt"
      )
      .sort({ returnDate: -1 })
      .skip(skip)
      .limit(Number(limit))
      .lean(),
    SalesReturn.countDocuments(filter),
  ]);

  return {
    data,
    total,
    page: Number(page),
    totalPages: Math.ceil(total / Number(limit)),
    hasNext: Number(page) < Math.ceil(total / Number(limit)),
  };
};

export const getOneSalesReturn = async (companyId, returnId, branchId, financialYearId) => {
  const salesReturn = await SalesReturn.findOne({ _id: returnId, companyId, branchId, financialYearId, isActive: true })
    .populate("customerId", "name phone gstin address")
    .populate("warehouseId", "name code")
    .populate("salesInvoiceId", "invoiceNo invoiceDate grandTotal returnedAmount")
    .populate("items.itemId", "name code hsn")
    .populate("items.uomId", "name shortCode")
    .lean();

  if (!salesReturn) throw new ApiError(404, "Sales return not found");
  return salesReturn;
};
