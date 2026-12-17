import { permit } from "../../../middlewares/access.js";
import express from "express";
import crudFactory from "../../../utils/crudFactory.js";
import protect from "../../../middlewares/authHandler.js";
import bankAccount from "./bank.model.js";

const router = express.Router();

const ctrl = crudFactory(bankAccount, {
  selectFields:
    "accountName bankName accountNumber ifscCode branch accountType upiId isDefault isActive createdAt",
  hasTextIndex: false,
});


router.use(protect);
router.get("/", async (req, res, next) => {
  if (req.permissions["master.bank.view"]) return ctrl.getAll(req, res, next);
  if (!["sales.invoice", "purchase.invoice", "receipt.voucher", "payment.voucher", "expense.voucher"]
    .some(key => req.permissions[key + ".add"])) return permit("master.bank")(req, res, next);
  const data = await bankAccount.find({ companyId: req.companyId, isActive: true,
    branchId: { $in: [req.branchId, null] } }).select("accountName bankName isDefault").lean();
  res.json({ success: true, statusCode: 200, data: { data, total: data.length, totalPages: 1, page: 1 } });
});
router.use(permit("master.bank"));
router.get("/:id", ctrl.getOne);
router.post("/", ctrl.create);
router.put("/:id", ctrl.update);
router.delete("/:id", ctrl.remove);
router.patch("/:id/restore", ctrl.restore);

export default router;
