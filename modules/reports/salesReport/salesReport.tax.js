import { recordedTax } from "../recordedTax.js";

export const getSalesInvoiceTaxTotals = recordedTax;

export const withSalesInvoiceTaxTotals = (invoice) => {
  const tax = getSalesInvoiceTaxTotals(invoice);
  return { ...invoice, ...tax };
};
