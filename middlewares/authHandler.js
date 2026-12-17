import User from "../modules/user/user.model.js";
import { getEffectivePermissions } from "../modules/settings/settings.service.js";
import jwt from "jsonwebtoken";
import ApiError from "../utils/ApiError.js";
import asyncHandler from "../utils/asyncHandler.js";

const protect = asyncHandler(async (req, res, next) => {
  const token = req.headers.authorization?.split(" ")[1];
  if (!token) throw new ApiError(401, "Unauthorized - No token");

  const decoded = jwt.verify(token, process.env.JWT_SECRET, {
    algorithms: ["HS256"],
  });
  const current = await User.findOne({
    _id: decoded.id, companyId: decoded.companyId, branchId: decoded.branchId,
    role: decoded.role, isActive: true,
  }).select("_id").lean();
  if (!current) throw new ApiError(401, "Account or role changed. Sign in again.");
  req.user = decoded;
  req.permissions = await getEffectivePermissions(decoded.companyId, decoded.role);
  const canSeeCost = req.permissions["purchase.invoice.view"] || req.permissions["reports.stock.view"];
  if (!canSeeCost || !req.permissions["master.bank.view"]) {
    const send = res.json.bind(res);
    res.json = (payload) => send(JSON.parse(JSON.stringify(payload, (key, value) => {
      if (!canSeeCost && ["avgCost", "purchaseRate", "unitCost"].includes(key)) return undefined;
      if (!req.permissions["master.bank.view"] && ["accountNumber", "ifscCode", "upiId"].includes(key)) return undefined;
      return value;
    })));
  }
  req.companyId = decoded.companyId;
  req.branchId = decoded.branchId;
  next();
});

export default protect;
