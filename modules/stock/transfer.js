import mongoose from "mongoose";
import Stock from "./stock.model.js";
import Warehouse from "../warehouse/warehouse.model.js";
import Item from "../masters/item/item.model.js";
import { moveStock } from "./stock.services.js";
import { checkAmount, postDocument } from "../../utils/posting.js";
import ApiResponse from "../../utils/ApiResponse.js";
import ApiError from "../../utils/ApiError.js";

const id = { type: mongoose.Schema.Types.ObjectId, required: true };
const schema = new mongoose.Schema({
  companyId: id, branchId: id, financialYearId: id, createdBy: id,
  warehouseId: { ...id, ref: "Warehouse" }, destinationId: { ...id, ref: "Warehouse" },
  itemId: { ...id, ref: "Item" }, qty: Number, unitCost: Number,
  referenceNo: String, date: { type: Date, required: true },
  notes: { type: String, trim: true, required: true, maxlength: 500 },
}, { timestamps: true });
schema.index({ companyId: 1, branchId: 1, financialYearId: 1, date: -1 });
const Transfer = mongoose.model("StockTransfer", schema);

const scope = req => ({ companyId: req.companyId, branchId: req.branchId, financialYearId: req.fyId });

export async function listTransfers(req, res) {
  const rows = await Transfer.find(scope(req)).sort({ date: -1, _id: -1 }).limit(100)
    .populate("warehouseId destinationId itemId", "name code").select("-unitCost").lean();
  res.json(new ApiResponse(200, rows));
}

export async function createTransfer(req, res) {
  const transfer = await postDocument(req, async session => {
    const { warehouseId, destinationId, itemId, notes, date } = req.body;
    const qty = checkAmount(req.body.qty, "quantity", 3);
    if (!qty || ![warehouseId, destinationId, itemId].every(value => mongoose.isObjectIdOrHexString(value))) {
      throw new ApiError(400, "Select a product, both warehouses and a positive quantity");
    }
    const { companyId, branchId } = req;
    if (await Warehouse.countDocuments({ _id: { $in: [warehouseId, destinationId] },
      companyId, branchId, isActive: true }) !== 2) {
      throw new ApiError(400, "Choose two different active warehouses in this branch");
    }
    if (!await Item.exists({ companyId, _id: itemId, isActive: true })) throw new ApiError(404, "Product unavailable");
    const stock = await Stock.findOne({ ...scope(req), warehouseId, itemId });
    if (!stock || stock.qty < qty) throw new ApiError(400, "Insufficient stock in source warehouse");
    const referenceId = new mongoose.Types.ObjectId();
    const referenceNo = "TR-" + referenceId.toString().toUpperCase();
    const [doc] = await Transfer.create([{
      ...scope(req), _id: referenceId, referenceNo, warehouseId, destinationId, itemId,
      qty, notes, date, unitCost: stock.avgCost, createdBy: req.user.id,
    }], { session });
    const movement = { ...scope(req), itemId, qty, notes, referenceNo, referenceId,
      rate: stock.avgCost, referenceType: "StockTransfer" };
    await moveStock({ ...movement, movementType: "transfer_out", warehouseId, linkedWarehouseId: destinationId }, session);
    await moveStock({ ...movement, movementType: "transfer_in", warehouseId: destinationId, linkedWarehouseId: warehouseId }, session);
    return { _id: doc._id, referenceNo };
  });
  res.status(201).json(new ApiResponse(201, transfer, "Stock transferred"));
}
