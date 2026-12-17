export const lineTax = (row) => ({
  taxableValue: Number(row.taxableValue ?? row.rate * row.qty),
  sgst: Number(row.sgst ?? 0),
  cgst: Number(row.cgst ?? 0),
  igst: Number(row.igst ?? 0),
});

export function recordedTax(invoice) {
  const component = (total, key) => Number(invoice[total] ??
    (invoice.items ?? []).reduce((sum, row) => sum + lineTax(row)[key], 0).toFixed(2));
  const totalSGST = component("totalSGST", "sgst");
  const totalCGST = component("totalCGST", "cgst");
  const totalIGST = component("totalIGST", "igst");
  const totalTax = Number(invoice.totalTax ?? (totalSGST + totalCGST + totalIGST).toFixed(2));
  return { totalSGST, totalCGST, totalIGST, totalTax };
}
