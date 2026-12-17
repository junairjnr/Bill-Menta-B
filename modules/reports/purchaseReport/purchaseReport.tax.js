import { recordedTax } from "../recordedTax.js";

export const getPurchaseInvoiceTaxTotals = recordedTax;

export const withPurchaseInvoiceTaxTotals = (invoice) => {
  const tax = getPurchaseInvoiceTaxTotals(invoice);
  return { ...invoice, ...tax };
};
