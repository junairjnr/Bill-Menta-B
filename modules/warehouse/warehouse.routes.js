import { permit } from "../../middlewares/access.js";
import express from "express";
import ctrl, { checkBranch } from "./warehouse.controller.js";
import  protect  from "../../middlewares/authHandler.js";
import { listTransfers, createTransfer } from "../stock/transfer.js";
import fyScope, { blockIfClosed } from "../../middlewares/fyScope.js";

const router = express.Router();


// Warehouse CRUD
router.use(protect);
const billing = (req, res, next) => {
  if (["sales.invoice", "sales.return", "purchase.invoice", "purchase.return", "sales.quotation"]
    .some(key => req.permissions[key + ".add"])) return next();
  return permit("master.warehouse")(req, res, next);
};
router.get("/transfers", permit("stock.transfer"), fyScope, listTransfers);
router.post("/transfers", permit("stock.transfer"), fyScope, blockIfClosed, createTransfer);
router.use("/:id", (req, res, next) => req.params.id === "add" ? next() : checkBranch(req, res, next));
router.get("/", billing, checkBranch, ctrl.getAll);
router.get("/:id", permit("master.warehouse"), ctrl.getOne);
router.post("/add", permit("master.warehouse"), checkBranch, ctrl.create);
router.put("/:id", permit("master.warehouse"), ctrl.update);
// router.delete("/:id", permit("master.warehouse"), ctrl.deactivate);
router.delete("/:id", permit("master.warehouse"), ctrl.deactivate);

// Stock routes — need FY scope
router.get("/:id/stock", fyScope, billing, ctrl.getStock);
router.get("/:id/ledger", fyScope, permit("reports.stock"), ctrl.getLedger);

export default router;
