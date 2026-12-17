import ApiError from "../../utils/ApiError.js";

const round = n => Number(n.toFixed(2));

// Use the original recorded components. Subtract prior cumulative proportions
// so the final returned unit absorbs the remaining paise.
export function returnAmounts(line, qty, previous) {
  const part = value => {
    const amount = Number(value ?? 0);
    const cumulative = units => round(amount * units / line.qty);
    return round(cumulative(previous + qty) - cumulative(previous));
  };
  const taxableValue = part(line.taxableValue);
  const cgst = part(line.cgst);
  const sgst = part(line.sgst);
  const igst = part(line.igst);
  return { taxableValue, cgst, sgst, igst, total: round(taxableValue + cgst + sgst + igst) };
}

export function returnTotals(items, invoice, returned) {
  const sum = field => round(items.reduce((s, i) => s + (i[field] || 0), 0));
  const totalIGST = sum("igst");
  const totalTax = round(sum("sgst") + sum("cgst") + totalIGST);
  const total = round(sum("taxableValue") + totalTax);
  const complete = invoice && invoice.items.every(row =>
    Math.abs(row.qty - (returned[String(row._id)] || 0)) < 0.0001);
  const cashDiscountAmt = invoice?.cashDiscountAmt || 0;
  if (cashDiscountAmt && !complete) {
    throw new ApiError(409, "Partial returns on cash-discounted invoices require an approved discount allocation");
  }
  const remaining = invoice && round(invoice.grandTotal - (invoice.returnedAmount || 0));
  const grandTotal = complete ? remaining : Math.round(total);
  const roundOff = round(grandTotal + cashDiscountAmt - total);
  if (grandTotal < 0 || (invoice && grandTotal > remaining)) {
    throw new ApiError(409, "Return exceeds the remaining invoice value");
  }
  return { totalIGST, totalTax, total, grandTotal, roundOff, cashDiscountAmt };
}
