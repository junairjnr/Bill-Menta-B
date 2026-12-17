import { permit } from "../../middlewares/access.js";
import express from "express";
import ctrl from "./financialYear.controller.js";
import protect from "../../middlewares/authHandler.js";
// import { roleGuard } from "../../middleware/roleGuard.js";

const router = express.Router();
router.use(protect);

router.get("/", ctrl.getAll); // all FYs
router.get("/active", ctrl.getActive);
router.get("/:id", permit("master.financialYear"), ctrl.getOne); // currently active FY
router.post(["/", "/add"], permit("master.financialYear"), ctrl.create); // create new FY
router.patch("/:id/switch", permit("master.financialYear"), ctrl.switchFY); // switch active
router.patch("/:id/close", permit("master.financialYear", "approve"), ctrl.closeFY); // lock FY
router.delete("/:id", permit("master.financialYear"), ctrl.deleteFY); // delete FY

export default router;
