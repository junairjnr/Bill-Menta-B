import { permit } from "../../middlewares/access.js";
import express from "express";
import ctrl from "./accounting.controller.js";
import protect from "../../middlewares/authHandler.js";
import fyScope, { blockIfClosed } from "../../middlewares/fyScope.js";

const router = express.Router();

router.use(protect);

router.get("/chart-of-accounts", permit("accounting.chartOfAccounts"), fyScope, ctrl.listAccounts);
router.post("/chart-of-accounts", permit("accounting.chartOfAccounts"), fyScope, ctrl.createAccount);
router.post("/chart-of-accounts/seed", permit("accounting.chartOfAccounts"), fyScope, ctrl.seedCOA);
router.put("/chart-of-accounts/:id", permit("accounting.chartOfAccounts"), fyScope, ctrl.updateAccount);

router.get("/journals", permit("accounting.entries"), fyScope, ctrl.listJournals);
router.post("/journals", permit("accounting.manualJournal"), fyScope, blockIfClosed, ctrl.createJournal);
router.get("/journals/:id", permit("accounting.entries"), fyScope, ctrl.getJournal);
router.post("/journals/:id/reverse", permit("accounting.manualJournal", "edit"), fyScope, blockIfClosed, ctrl.reverseJournal);

router.get("/reports/trial-balance", permit("accounting.trialBalance"), fyScope, ctrl.trialBalance);
router.get("/reports/profit-loss", permit("accounting.profitLoss"), fyScope, ctrl.profitAndLoss);
router.get("/reports/balance-sheet", permit("accounting.balanceSheet"), fyScope, ctrl.balanceSheet);
router.get("/reports/sub-ledger", permit("accounting.subLedgers"), fyScope, ctrl.subLedger);
router.get("/reports/customer-balances", permit("accounting.customerBalance"), fyScope, ctrl.customerBalances);
router.get("/reports/vendor-balances", permit("accounting.customerBalance"), fyScope, ctrl.vendorBalances);
router.get("/reports/general-ledger/:accountCode", permit("accounting.entries"), fyScope, ctrl.generalLedger);
router.get("/customers/:id/balance", permit("accounting.customerBalance"), fyScope, ctrl.customerBalance);
router.get("/vendors/:id/balance", permit("accounting.customerBalance"), fyScope, ctrl.vendorBalance);

export default router;
