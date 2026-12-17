import { cancellation } from "../../common/cancellation.js";
import { permit } from "../../../middlewares/access.js";
import express from "express";
import ctrl from "./purchaseInvoice.controller.js";
import protect from "../../../middlewares/authHandler.js";
import fyScope, { blockIfClosed } from "../../../middlewares/fyScope.js";
// import { roleGuard }     from "../../middleware/roleGuard.js";

const router = express.Router();


router.use(protect);
router.post("/:id/cancellation", permit("purchase.invoice", "view"), permit("purchase.invoice", "delete"),
  fyScope, blockIfClosed, cancellation("purchase", false));
router.post("/:id/decision", permit("purchase.invoice", "view"), permit("purchase.invoice", "approve"),
  fyScope, blockIfClosed, cancellation("purchase", true));
router.use(permit("purchase.invoice"));
router.use(fyScope);

router.get("/", ctrl.getAll);
router.get("/:id", ctrl.getOne);
router.post(
  "/add",
  blockIfClosed,
  //   roleGuard("admin", "manager"),
  ctrl.create
);

export default router;
