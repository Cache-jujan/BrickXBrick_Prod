// payExcel.js: a pay run as the client's "PAYROLL - SITE NEW" sheet (R5), so HR can set it next to the old workbook.
//
// Rows 2-4 are Month, Period and Department; row 6 is the header, columns A-W in the sheet's own order and words
// (inputs/payroll-site-headers.md); one row per worker; a totals row. Two columns are added on the far right:
// "Excel net" (HR pastes the old workbook's figure) and "Difference" (a formula: the system's rounded net minus the Excel net).
// Amounts are numbers (pesos with a peso number format), never text. They come from the run's whole centavos; no formula
// recomputes them, so the totals row equals the run's totals exactly.
const ExcelJS = require("exceljs");
const { siteOf, periodText } = require("./payslipPdf");

// The sheet's header row, trailing spaces trimmed (the words and the order are the sheet's).
const HEADERS = [
  "Names", "Position", "Location", "Daily Rate", "Hourly Rate", "Rate per Minute", "Total No. of HRS", "OT Hours", "Holiday OT",
  "Total Pay", "Holiday Premium2", "Payroll Adjustment", "Addtl Pay", "Reimbursement", "Allowances", "OT", "Gross Pay",
  "CA -Deduction", "Hrs/Minutes Deduction", "Deduction (Tardiness & Undertime & Absent)", "Total Deductions", "Net Pay", "Pay (Round Off)",
];
const EXTRA_HEADERS = ["Excel net", "Difference"];
const PESO = '"₱"#,##0.00;[Red]-"₱"#,##0.00';
const RATE = '"₱"#,##0.0000';
const HOURS = "0.00";
const MONTHS = ["JANUARY", "FEBRUARY", "MARCH", "APRIL", "MAY", "JUNE", "JULY", "AUGUST", "SEPTEMBER", "OCTOBER", "NOVEMBER", "DECEMBER"];

const peso = (centavos) => Number(centavos) / 100; // a cell value; exact for every amount below 2^53 centavos
const hours = (hundredths) => hundredths / 100;
const sum = (lines, kinds, field = "amountCentavos") => lines.filter((l) => kinds.includes(l.kind)).reduce((s, l) => s + l[field], 0);
const hundredthsOf = (lines, kinds, unit) => lines.filter((l) => kinds.includes(l.kind) && l.unit === unit).reduce((s, l) => s + Math.round(Number(l.qty) * 100), 0);

/** The figures of one payslip, in the order of HEADERS (as whole centavos / hundredths). Pure. */
function rowFigures(slip) {
  const regularLines = slip.lines.filter((l) => l.kind === "regular" && l.dailyRateCentavos);
  const daily = regularLines.length ? regularLines[regularLines.length - 1].dailyRateCentavos : 0; // the rate of the last day worked
  const lateMinutes = hundredthsOf(slip.lines, ["late"], "minute");
  const regular = sum(slip.lines, ["regular", "weekly"]); // a flat weekly amount sits in Total Pay, with Daily Rate 0
  const adjustment = sum(slip.lines, ["adjustment"]);
  const allowance = sum(slip.lines, ["allowance"]);
  const ot = sum(slip.lines, ["ot"]);
  const rounding = sum(slip.lines, ["rounding"]);
  return {
    daily, lateMinutes,
    regularHours: hundredthsOf(slip.lines, ["regular"], "hour"), otHours: hundredthsOf(slip.lines, ["ot"], "hour"),
    regular, adjustment, allowance, ot, gross: slip.grossCentavos,
    ca: sum(slip.lines, ["cash_advance"]), lateAmount: sum(slip.lines, ["late"]), deductions: slip.deductionsCentavos,
    net: slip.netCentavos - rounding, rounded: slip.netCentavos,
  };
}

function buildWorkbook(data) {
  const wb = new ExcelJS.Workbook();
  wb.creator = "JJC-R HR & Payroll";
  const ws = wb.addWorksheet("PAYROLL - SITE NEW");
  const [, endMonth] = data.run.endDate.split("-").map(Number);
  const sites = [...new Set(data.slips.map((s) => siteOf(s).name))].sort();
  ws.getCell("A2").value = "Month:"; ws.getCell("B2").value = MONTHS[endMonth - 1];
  ws.getCell("A3").value = "Period:"; ws.getCell("B3").value = periodText(data.run.startDate, data.run.endDate).toUpperCase();
  ws.getCell("A4").value = "Department:"; ws.getCell("B4").value = sites.join(", ");
  for (const a of ["A2", "A3", "A4"]) ws.getCell(a).font = { bold: true };

  const headerRow = ws.getRow(6);
  [...HEADERS, ...EXTRA_HEADERS].forEach((h, i) => { headerRow.getCell(i + 1).value = h; });
  headerRow.font = { bold: true };
  headerRow.alignment = { wrapText: true, vertical: "middle" };
  headerRow.eachCell((c) => { c.border = { bottom: { style: "thin" } }; });
  ws.views = [{ state: "frozen", xSplit: 1, ySplit: 6 }];

  const first = 7;
  const totals = { regularHours: 0, otHours: 0, regular: 0, adjustment: 0, allowance: 0, ot: 0, gross: 0, ca: 0, lateMinutes: 0, lateAmount: 0, deductions: 0, net: 0, rounded: 0 };
  data.slips.forEach((slip, i) => {
    const f = rowFigures(slip);
    const r = ws.getRow(first + i);
    const values = [
      slip.worker.fullName, slip.worker.position || "", siteOf(slip).name, peso(f.daily), f.daily ? Number(f.daily) / 800 : 0, f.daily ? Number(f.daily) / 48000 : 0,
      hours(f.regularHours), hours(f.otHours), 0, peso(f.regular), 0, peso(f.adjustment), 0, 0, peso(f.allowance), peso(f.ot), peso(f.gross),
      peso(f.ca), hours(f.lateMinutes), peso(f.lateAmount), peso(f.deductions), peso(f.net), peso(f.rounded),
    ];
    values.forEach((v, k) => { r.getCell(k + 1).value = v; });
    r.getCell(24).value = null; // Excel net: HR pastes the old figure
    r.getCell(25).value = { formula: `IF(X${first + i}="","",W${first + i}-X${first + i})` };
    for (const k of Object.keys(totals)) totals[k] += f[k];
  });

  const last = first + data.slips.length - 1;
  const t = ws.getRow(last + 2);
  t.getCell(1).value = "TOTAL";
  const put = (col, v) => { t.getCell(col).value = v; };
  put(7, hours(totals.regularHours)); put(8, hours(totals.otHours)); put(10, peso(totals.regular)); put(12, peso(totals.adjustment)); put(15, peso(totals.allowance));
  put(16, peso(totals.ot)); put(17, peso(totals.gross)); put(18, peso(totals.ca)); put(19, hours(totals.lateMinutes)); put(20, peso(totals.lateAmount));
  put(21, peso(totals.deductions)); put(22, peso(totals.net)); put(23, peso(totals.rounded));
  t.getCell(25).value = { formula: `SUM(Y${first}:Y${Math.max(last, first)})` };
  t.font = { bold: true };
  t.eachCell((c) => { c.border = { top: { style: "thin" } }; });

  // Number formats and widths.
  const money = [4, 10, 11, 12, 13, 14, 15, 16, 17, 18, 20, 21, 22, 23, 24, 25];
  for (let rowNo = first; rowNo <= last + 2; rowNo += 1) {
    const row = ws.getRow(rowNo);
    for (const c of money) row.getCell(c).numFmt = PESO;
    row.getCell(5).numFmt = RATE; row.getCell(6).numFmt = RATE;
    for (const c of [7, 8, 9, 19]) row.getCell(c).numFmt = HOURS;
  }
  const widths = [26, 16, 18, 12, 11, 11, 11, 9, 9, 13, 11, 13, 10, 13, 12, 12, 13, 13, 13, 17, 13, 13, 13, 13, 13];
  widths.forEach((w, i) => { ws.getColumn(i + 1).width = w; });
  return { workbook: wb, firstRow: first, lastRow: last, totalsRow: last + 2, totals };
}

async function toBuffer(data) {
  return Buffer.from(await buildWorkbook(data).workbook.xlsx.writeBuffer());
}

module.exports = { HEADERS, EXTRA_HEADERS, buildWorkbook, toBuffer, rowFigures };
