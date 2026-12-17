import mongoose from "mongoose";

const id = { type: mongoose.Schema.Types.ObjectId, required: true, immutable: true };
const schema = new mongoose.Schema({
  companyId: id, branchId: id, financialYearId: id, actorId: id,
  documentId: { type: mongoose.Schema.Types.ObjectId, immutable: true },
  operation: { type: String, required: true, immutable: true },
  key: { type: String, immutable: true },
  digest: { type: String, required: true, immutable: true },
  recordedAt: { type: Date, default: Date.now, immutable: true },
  result: { type: mongoose.Schema.Types.Mixed, immutable: true, select: false },
}, { versionKey: false });
schema.index({ companyId: 1, branchId: 1, financialYearId: 1, recordedAt: -1 });
schema.index({ companyId: 1, branchId: 1, financialYearId: 1, key: 1 },
  { unique: true, partialFilterExpression: { key: { $type: "string" } } });
export default mongoose.model("AuditEvent", schema);
