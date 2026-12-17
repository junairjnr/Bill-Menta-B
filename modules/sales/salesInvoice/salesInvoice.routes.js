import { cancellation } from "../../common/cancellation.js";
import { permit } from "../../../middlewares/access.js";
import express from "express";
import ctrl from "./salesInvoice.controller.js";
import protect from "../../../middlewares/authHandler.js";
import fyScope, { blockIfClosed } from "../../../middlewares/fyScope.js";
// import { roleGuard } from "../../middleware/roleGuard.js";

const router = express.Router();


router.use(protect);
router.post("/:id/cancellation", permit("sales.invoice", "view"), permit("sales.invoice", "delete"),
  fyScope, blockIfClosed, cancellation("sales", false));
router.post("/:id/decision", permit("sales.invoice", "view"), permit("sales.invoice", "approve"),
  fyScope, blockIfClosed, cancellation("sales", true));
router.use(permit("sales.invoice"));
router.use(fyScope);

router.get("/", ctrl.getAll);
router.get("/:id", ctrl.getOne);
router.post("/add", blockIfClosed, ctrl.create);

export default router;
