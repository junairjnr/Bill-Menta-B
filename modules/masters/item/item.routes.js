import { permit } from "../../../middlewares/access.js";
import express from "express";
import protect from "../../../middlewares/authHandler.js";
import crudFactory from "../../../utils/crudFactory.js";
import itemModel from "./item.model.js";
import asyncHandler from "../../../utils/asyncHandler.js";
import ApiResponse from "../../../utils/ApiResponse.js";
import ApiError from "../../../utils/ApiError.js";
import { assertUniqueItemName, normalizeItemRates } from "./item.service.js";

const router = express.Router();

const ctrl = crudFactory(itemModel, {
  selectFields:
    "name code uomId categoryId hsnCode salesRate purchaseRate price taxPercent taxMasterId description isActive createdAt",
  hasTextIndex: true,
  populateOpts: [
    { path: "categoryId", select: "name" },
    { path: "uomId", select: "name shortCode" },
    { path: "taxMasterId", select: "name taxPercent" },
  ],
});

const checkReferences = async (req) => {
  for (const [field, model] of Object.entries({ categoryId: "ItemCategory", uomId: "Uom", taxMasterId: "TaxMaster" })) {
    if (req.body[field] && !await itemModel.db.model(model).exists({
      _id: req.body[field], companyId: req.companyId, isActive: true,
    })) throw new ApiError(400, "Invalid product reference " + field);
  }
};

const create = asyncHandler(async (req, res) => {
  delete req.body.companyId;
  await checkReferences(req);
  req.body.name = await assertUniqueItemName(req.companyId, req.body.name);

  try {
    const doc = await itemModel.create({
      ...normalizeItemRates(req.body),
      companyId: req.companyId,
    });
    res.status(201).json(new ApiResponse(201, doc, "Created successfully"));
  } catch (err) {
    if (err.code === 11000) {
      const field = err.keyPattern ? Object.keys(err.keyPattern).join(", ") : "field";
      throw new ApiError(
        409,
        `Duplicate product ${field}. A record with this value already exists.`
      );
    }
    throw err;
  }
});

const update = asyncHandler(async (req, res) => {
  delete req.body.companyId;
  await checkReferences(req);

  if (req.body.name !== undefined) {
    req.body.name = await assertUniqueItemName(
      req.companyId,
      req.body.name,
      req.params.id
    );
  }

  try {
    const doc = await itemModel
      .findOneAndUpdate(
        { _id: req.params.id, companyId: req.companyId },
        { $set: normalizeItemRates(req.body) },
        { new: true, runValidators: true }
      )
      .select("name code uomId categoryId hsnCode salesRate purchaseRate price taxPercent taxMasterId description isActive createdAt")
      .populate("categoryId", "name")
      .populate("uomId", "name shortCode")
      .populate("taxMasterId", "name taxPercent")
      .lean();

    if (!doc) throw new ApiError(404, "Record not found");
    res.json(new ApiResponse(200, doc, "Updated successfully"));
  } catch (err) {
    if (err.code === 11000) {
      const field = err.keyPattern ? Object.keys(err.keyPattern).join(", ") : "field";
      throw new ApiError(
        409,
        `Duplicate product ${field}. A record with this value already exists.`
      );
    }
    throw err;
  }
});



router.use(protect, permit("master.product"));
router.get("/scan", asyncHandler(async (req, res) => {
  const code = req.query.code;
  if (typeof code !== "string" || !code.trim() || code.length > 128) throw new ApiError(400, "Invalid barcode");
  const matches = await itemModel.find({ companyId: req.companyId, isActive: true, code: code.trim() })
    .select("name code hsnCode salesRate price taxPercent taxMasterId uomId")
    .populate("uomId", "name shortCode").populate("taxMasterId", "name taxPercent").limit(2).lean();
  if (!matches.length) throw new ApiError(404, "No active product matches this barcode");
  if (matches.length > 1) throw new ApiError(409, "Multiple products share this code. Select the product manually.");
  res.json(new ApiResponse(200, matches[0]));
}));
router.get(
  "/search",
  asyncHandler(async (req, res) => {
    const { q = "" } = req.query;

    const filter = { companyId: req.companyId, isActive: true };
    if (q) {
      filter.$or = [
        { name: { $regex: q, $options: "i" } },
        { code: { $regex: q, $options: "i" } },
      ];
    }

    const data = await itemModel.find(filter)
      .select("name code hsnCode salesRate purchaseRate price taxPercent taxMasterId uomId")
      .populate("uomId", "name shortCode")
      .populate("taxMasterId", "name taxPercent")
      .limit(10)
      .lean();

    res.json(new ApiResponse(200, data));
  })
);

router.get("/", ctrl.getAll);
router.get("/:id", ctrl.getOne);
router.post("/add", create);
router.put("/:id", update);
router.delete("/:id", ctrl.remove);

export default router;

// populateOpts: [
//   { path: "categoryId", select: "name" },
//   { path: "customerId", select: "name phone" },
//   { path: "createdBy",  select: "name email" },
// ]

//for multiple population, we can pass an array of options to the crudFactory.
// Each object in the array specifies the path to populate and the fields to select from the related document.
// This allows us to retrieve related data in a single query, improving efficiency and reducing the number of database calls.
