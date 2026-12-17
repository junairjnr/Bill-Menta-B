import { permit } from "../../middlewares/access.js";
import { Router } from "express";
import protect from "../../middlewares/authHandler.js";
import { uploadPurchaseDocument } from "./upload.middleware.js";
import { uploadPurchaseFile, downloadPurchaseFile, deletePurchaseFile } from "./upload.controller.js";

const router = Router();

router.post(
  "/purchase",
  protect,
  permit("purchase.invoice"),
  (req, res, next) => {
    uploadPurchaseDocument(req, res, (err) => {
      if (err) return next(err);
      next();
    });
  },
  uploadPurchaseFile
);

router.get("/purchase/:fileName", protect, permit("purchase.invoice"), downloadPurchaseFile);

router.delete("/purchase/:fileName", protect, permit("purchase.invoice"), deletePurchaseFile);

export default router;
