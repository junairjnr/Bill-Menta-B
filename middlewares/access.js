import ApiError from "../utils/ApiError.js";
import { canAction } from "../modules/settings/settings.service.js";

const methods = { GET: "view", HEAD: "view", POST: "add", PUT: "edit", PATCH: "edit", DELETE: "delete" };

export const permit = (resource, action) => (req, res, next) => {
  const key = typeof resource === "function" ? resource(req) : resource;
  const operation = action || methods[req.method];
  if (!key || !operation || !canAction(req.permissions, key, operation) ||
    (operation === "export" && !canAction(req.permissions, key, "view"))) {
    throw new ApiError(403, "You do not have permission for this action");
  }
  next();
};

const documentKeys = new Map(Object.entries({
  sales_invoice: "sales.invoice", purchase_invoice: "purchase.invoice",
  sales_return: "sales.return", purchase_return: "purchase.return",
  receipt: "receipt.voucher", payment: "payment.voucher", quotation: "sales.quotation",
  expense: "expense.voucher", journal: "accounting.manualJournal",
}));
export const previewAccess = permit(req => documentKeys.get(req.query.documentType), "add");

const exportKeys = new Map(Object.entries({
  customers: "master.customer", products: "master.product", warehouses: "master.warehouse",
  sales: "sales.invoice", quotations: "sales.quotation", purchase: "purchase.invoice",
  receipts: "receipt.voucher", payments: "payment.voucher", expenses: "expense.voucher",
  journals: "accounting.entries", "trial-balance": "accounting.trialBalance",
  "customer-balances": "accounting.customerBalance", "chart-of-accounts": "accounting.chartOfAccounts",
  "profit-loss": "accounting.profitLoss", "balance-sheet": "accounting.balanceSheet",
  "sales-report": "reports.sales", "purchase-report": "reports.purchase",
  "stock-report": "reports.stock", "ledger-report": "reports.stock", "shop-report": "reports.shop",
  "sales-history": "reports.salesHistory", "purchase-history": "reports.purchaseHistory",
  "sales-return-history": "reports.salesReturnHistory", "purchase-return-history": "reports.purchaseReturnHistory",
  "sales-return-report": "reports.salesReturnHistory", "purchase-return-report": "reports.purchaseReturnHistory",
  "expense-report": "reports.expense",
}));
export const exportAccess = permit(req => exportKeys.get(req.params.reportType), "export");
