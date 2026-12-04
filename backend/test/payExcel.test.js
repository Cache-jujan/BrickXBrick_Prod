// R5: the Excel export in the old PAYROLL - SITE NEW column order. Pure builder on the anonymized fixture. Run: npm test
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ExcelJS = require("exceljs");
const { computeSlip } = require("../src/lib/payCalc");
const payExcel = require("../src/lib/payExcel");
const fixture = require("./fixtures/payroll-site.json");

const pesos = (n) => Math.round(n * 100);

function runFromFixture(count = 12) {
  const slips = fixture.hourlyRows.slice(0, count).map((r, i) => {
    const projectId = i % 2 ? "site-b" : "site-a";
    const calc = computeSlip({
      days: [{ date: "2026-06-22", projectId, regularHours: r.totalHours, otHours: r.otHours, lateMinutes: r.lateMinutes, rateCentavos: pesos(r.dailyRate), rateKind: "daily" }],
      allowances: r.allowances ? [{ label: "Allowance", amountCentavos: pesos(r.allowances) }] : [],
      deductions: r.cashAdvanceDeduction ? [{ kind: "cash_advance", amountCentavos: pesos(r.cashAdvanceDeduction) }] : [],
    });
    return {
      payslipId: `s${i}`, worker: { code: `W-${i + 1}`, fullName: `Worker ${i + 1}`, position: r.position },
      grossCentavos: calc.grossCentavos, deductionsCentavos: calc.deductionsCentavos, netCentavos: calc.netRoundedCentavos,
      lines: calc.lines.map((l) => ({ ...l, qty: String(l.qty), dailyRateCentavos: pesos(r.dailyRate), projectName: i % 2 ? "Site B" : "Site A" })),
      sites: [i % 2 ? "Site B" : "Site A"],
    };
  });
  const flat = computeSlip({ days: [{ date: "2026-06-22", projectId: "site-a", rateCentavos: 150000, rateKind: "flat_weekly" }] });
  slips.push({ payslipId: "flat", worker: { code: "W-99", fullName: "Worker Flat", position: "Liaison" }, grossCentavos: flat.grossCentavos, deductionsCentavos: 0, netCentavos: flat.netRoundedCentavos,
    lines: flat.lines.map((l) => ({ ...l, qty: "1", projectName: "Site A" })), sites: ["Site A"] });
  return { run: { runId: "r", status: "Released", payGroup: "site", startDate: "2026-06-22", endDate: "2026-06-27", payday: "2026-06-27" }, slips };
}

// The header words from the client's file, in order.
const given = fs.readFileSync(path.join(__dirname, "../../inputs/payroll-site-headers.md"), "utf8")
  .split("\n").map((l) => /^(\d+)\.\s(.*)$/.exec(l)).filter(Boolean).map((m) => m[2].trim());

async function read(data) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(await payExcel.toBuffer(data));
  return wb.worksheets[0];
}

test("the header row (row 6) equals the client's list exactly, in order, then Excel net and Difference", async () => {
  assert.equal(given.length, 23);
  const ws = await read(runFromFixture());
  const row = ws.getRow(6);
  assert.deepEqual(given.map((_, i) => String(row.getCell(i + 1).value).trim()), given);
  assert.equal(row.getCell(24).value, "Excel net");
  assert.equal(row.getCell(25).value, "Difference");
  assert.equal(row.getCell(26).value, null);
});

test("rows 2-4 repeat Month, Period and Department like the sheet", async () => {
  const ws = await read(runFromFixture());
  assert.deepEqual([ws.getCell("A2").value, ws.getCell("B2").value], ["Month:", "JUNE"]);
  assert.deepEqual([ws.getCell("A3").value, ws.getCell("B3").value], ["Period:", "JUNE 22 - 27, 2026"]);
  assert.deepEqual([ws.getCell("A4").value, ws.getCell("B4").value], ["Department:", "Site A, Site B"]);
});

test("one row per worker, amounts are numbers, and the totals row equals the run's totals", async () => {
  const data = runFromFixture();
  const built = payExcel.buildWorkbook(data);
  const ws = built.workbook.worksheets[0];
  assert.equal(built.lastRow - built.firstRow + 1, data.slips.length);
  for (let r = built.firstRow; r <= built.lastRow; r += 1) {
    for (const col of [4, 7, 10, 17, 21, 22, 23]) assert.equal(typeof ws.getRow(r).getCell(col).value, "number", `row ${r} col ${col}`);
    assert.equal(typeof ws.getRow(r).getCell(1).value, "string");
  }
  const t = ws.getRow(built.totalsRow);
  const runGross = data.slips.reduce((s, x) => s + x.grossCentavos, 0);
  const runDeductions = data.slips.reduce((s, x) => s + x.deductionsCentavos, 0);
  const runNet = data.slips.reduce((s, x) => s + x.netCentavos, 0);
  assert.equal(Math.round(t.getCell(17).value * 100), runGross);
  assert.equal(Math.round(t.getCell(21).value * 100), runDeductions);
  assert.equal(Math.round(t.getCell(23).value * 100), runNet);
  assert.equal(t.getCell(1).value, "TOTAL");
  // And the totals are the sum of the rows above them.
  let sumNet = 0;
  for (let r = built.firstRow; r <= built.lastRow; r += 1) sumNet += Math.round(ws.getRow(r).getCell(23).value * 100);
  assert.equal(sumNet, runNet);
});

test("each row's columns follow the sheet: Gross = Total Pay + adjustment + allowances + OT; Net = Gross - Total Deductions", async () => {
  const data = runFromFixture();
  const ws = payExcel.buildWorkbook(data).workbook.worksheets[0];
  for (let i = 0; i < data.slips.length; i += 1) {
    const c = (col) => Math.round(ws.getRow(7 + i).getCell(col).value * 100);
    assert.equal(c(10) + c(11) + c(12) + c(13) + c(14) + c(15) + c(16), c(17), `gross of row ${i}`);
    assert.equal(c(17) - c(21), c(22), `net of row ${i}`);
    assert.ok(Math.abs(c(23) - c(22)) <= 50, "the round-off is under a peso");
    assert.equal(Math.abs(c(23)) % 100, 0, "paid in whole pesos");
  }
});

test("a flat weekly person: the weekly amount in Total Pay, Daily Rate 0, no hours", async () => {
  const data = runFromFixture();
  const ws = payExcel.buildWorkbook(data).workbook.worksheets[0];
  const row = ws.getRow(7 + data.slips.length - 1);
  assert.equal(row.getCell(1).value, "Worker Flat");
  assert.equal(row.getCell(4).value, 0);
  assert.equal(row.getCell(7).value, 0);
  assert.equal(row.getCell(10).value, 1500);
  assert.equal(row.getCell(23).value, 1500);
});

test("Excel net is blank and Difference is a formula: system net minus Excel net, empty until one is pasted", async () => {
  const built = payExcel.buildWorkbook(runFromFixture(3));
  const ws = built.workbook.worksheets[0];
  assert.equal(ws.getRow(7).getCell(24).value, null);
  assert.deepEqual(ws.getRow(7).getCell(25).value, { formula: 'IF(X7="","",W7-X7)' });
  assert.equal(ws.getRow(7).getCell(23).numFmt.includes("₱"), true, "peso format");
});
