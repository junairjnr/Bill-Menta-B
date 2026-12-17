import { permit } from "../../middlewares/access.js";
import express from "express";
import ctrl from "./branch.controller.js";
import  protect  from "../../middlewares/authHandler.js";
// import { roleGuard } from "../../middlewares/roleGuard.js";

const router = express.Router();



router.use(protect);
router.get("/current", (req, res, next) => {
  req.params.id = req.branchId;
  return ctrl.getOne(req, res, next);
});
router.use(permit("master.branch"));
router.get("/", ctrl.getAll);
router.get("/:id", ctrl.getOne);
router.post(["/", "/add"], ctrl.create);
router.put("/:id", ctrl.update);
// router.delete("/:id",                ctrl.deactivate);
router.delete("/:id", ctrl.deactivate);

export default router;
