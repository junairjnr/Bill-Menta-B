import { permit } from "../../middlewares/access.js";
import express from "express";
import { taxRegister, ageing, books, activity } from "./registers.js";
import ctrl from "./report.controller.js";
import protect from "../../middlewares/authHandler.js";
import fyScope from "../../middlewares/fyScope.js";

const router = express.Router();

router.use(protect);
router.use(fyScope);

const sides = new Set(["sales", "purchase"]);
router.get("/gst/:side", permit(req => sides.has(req.params.side) && "reports." + req.params.side),
  permit(req => "reports." + req.params.side + "ReturnHistory"), taxRegister);
router.get("/ageing/:side", permit(req => sides.has(req.params.side) && "accounting.customerBalance"), ageing);
router.get("/books/:book", permit(req => ["cash", "bank", "day", "flow"].includes(req.params.book) && "accounting.entries"), books);
router.get("/activity", permit("settings.users"), activity);
router.get("/dashboard", permit("dashboard"), ctrl.dashboardReport);
router.get("/stock", permit("reports.stock"), ctrl.stockReport);
router.get("/purchase", permit("reports.purchase"), ctrl.purchaseReport);
router.get("/sales", permit("reports.sales"), ctrl.salesReport);
router.get("/ledger", permit("reports.stock"), ctrl.ledgerReport);
router.get("/shop", permit("reports.shop"),             ctrl.shopReport);         // ← replaces /ledger
router.get("/purchase-history", permit("reports.purchaseHistory"), ctrl.purchaseHistory);
router.get("/sales-history", permit("reports.salesHistory"),    ctrl.salesHistory);
router.get("/sales-return-history", permit("reports.salesReturnHistory"), ctrl.salesReturnHistory);
router.get("/purchase-return-history", permit("reports.purchaseReturnHistory"), ctrl.purchaseReturnHistory);
router.get("/sales-return", permit("reports.salesReturnHistory"), ctrl.salesReturnReport);
router.get("/purchase-return", permit("reports.purchaseReturnHistory"), ctrl.purchaseReturnReport);
router.get("/expense", permit("reports.expense"), ctrl.expenseReport);

export default router;
