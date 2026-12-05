// R4: the payslip papers. Pure builders on the anonymized fixture (no database), plus real PDFs rendered. Run: npm test
const test = require("node:test");
const assert = require("node:assert/strict");
const { computeSlip } = require("../src/lib/payCalc");
const pdf = require("../src/lib/payslipPdf");
const fixture = require("./fixtures/payroll-site.json");

const pesos = (n) => Math.round(n * 100);

// The first rows of the fixture as a released run with two sites, built through payCalc.
function runFromFixture(count = 9) {
  const rows = fixture.hourlyRows.slice(0, count);
  const sites = ["site-a", "site-b"];
  const slips = rows.map((r, i) => {
    const projectId = sites[i % 2];
    const calc = computeSlip({
      days: [{ date: "2026-01-05", projectId, regularHours: r.totalHours, otHours: r.otHours, lateMinutes: r.lateMinutes, rateCentavos: pesos(r.dailyRate), rateKind: "daily" }],
      allowances: r.allowances ? [{ label: "Allowance", amountCentavos: pesos(r.allowances) }] : [],
      deductions: r.cashAdvanceDeduction ? [{ kind: "cash_advance", amountCentavos: pesos(r.cashAdvanceDeduction) }] : [],
    });
    return {
      payslipId: `slip-${i}`, worker: { workerId: `w${i}`, code: `W-${String(i + 1).padStart(4, "0")}`, fullName: `Worker ${String(i + 1).padStart(2, "0")}`, position: r.position },
      grossCentavos: calc.grossCentavos, deductionsCentavos: calc.deductionsCentavos, netCentavos: calc.netRoundedCentavos,
      lines: calc.lines.map((l) => ({ ...l, qty: String(l.qty), dailyRateCentavos: pesos(r.dailyRate), projectName: l.projectId === "site-a" ? "Site A" : l.projectId === "site-b" ? "Site B" : null })),
      sites: [i % 2 === 0 ? "Site A" : "Site B"],
    };
  });
  return { run: { runId: "r1", status: "Released", payGroup: "site", startDate: "2026-01-05", endDate: "2026-01-10", payday: "2026-01-10" }, slips };
}
const textOf = (node) => JSON.stringify(node);

test("denominations: the split adds up to every envelope, biggest bill first", () => {
  for (const centavos of [0, 100, 2000, 48800, 123400, 256800, 416100, 99900, 100000, 1999, 7]) {
    const split = pdf.splitDenominations(centavos);
    assert.equal(pdf.denominationTotal(split), Math.floor(centavos / 100), String(centavos));
  }
  const s = pdf.splitDenominations(123400);
  assert.deepEqual([s.bill1000, s.bill200, s.bill20, s.coin10, s.coin1], [1, 1, 1, 1, 4]);
  assert.equal(s.coin20, 0, "the 20 bill comes before the 20 coin");
  assert.ok(Object.values(pdf.splitDenominations(5000000)).every((n) => Number.isInteger(n) && n >= 0));
});

test("an envelope of nothing or a negative net is empty", () => {
  assert.equal(pdf.denominationTotal(pdf.splitDenominations(-12700)), 0);
  assert.equal(pdf.denominationTotal(pdf.splitDenominations(0)), 0);
});

test("every envelope of a many-worker run adds up, and the per-site counts add up to the site total", () => {
  const data = runFromFixture(60);
  let amountsSeen = 0;
  for (const slip of data.slips) {
    const split = pdf.splitDenominations(slip.netCentavos);
    assert.equal(pdf.denominationTotal(split), Math.max(0, slip.netCentavos / 100), slip.worker.code);
    amountsSeen += 1;
  }
  assert.equal(amountsSeen, 60);
  const sites = pdf.cashSummary(data);
  assert.equal(sites.length, 2);
  for (const site of sites) {
    const counts = Object.fromEntries(pdf.DENOMINATIONS.map((d) => [`${d.kind}${d.value}`, site.counts[`${d.kind}${d.value}`]]));
    assert.equal(pdf.denominationTotal(counts) * 100, site.totalCentavos);
  }
  const expected = data.slips.filter((s) => s.netCentavos > 0).reduce((s, x) => s + x.netCentavos, 0);
  assert.equal(sites.reduce((s, x) => s + x.totalCentavos, 0), expected, "the sites add up to the cash for the whole run");
});

test("a payslip follows the sheet's field order and hides every zero line", () => {
  const data = runFromFixture(1);
  const slip = { ...data.slips[0], lines: data.slips[0].lines.filter((l) => l.kind !== "ot" && l.kind !== "late" && l.kind !== "cash_advance") };
  const doc = pdf.payslipsDoc({ ...data, run: { ...data.run, weekNumber: 5 }, slips: [slip] });
  const txt = textOf(doc);
  const order = ["PAYSLIP", "Employee:", "Position:", "Week#:", "Period:", "Earnings", "Regular pay", "Total", "Deductions", "Total Deductions", "NET PAY", "Prepared by", "Received by"];
  let at = -1;
  for (const label of order) { const i = txt.indexOf(label, at + 1); assert.ok(i > at, `${label} is in order`); at = i; }
  assert.ok(txt.includes("JJC-R Blueprints and Drafting Services"));
  assert.ok(!txt.includes('"CA"') && !txt.includes('"Late"') && !txt.includes('"OT"'), "zero lines are hidden");
  assert.ok(!/Holiday/i.test(txt));
  assert.ok(!txt.includes("CA balance"), "no CA balance line until CA1 provides one");
  assert.ok(txt.includes("5 of 2026"), "Week# is the stored count of released runs + 1, not the ISO week (which is 2)");
  assert.ok(txt.includes("January 5 - 10, 2026"));
});

test("a payslip with a cash advance, late time, overtime and a labelled adjustment shows each, and the CA balance when known", () => {
  const data = runFromFixture(1);
  const calc = computeSlip({
    days: [{ date: "2026-01-05", projectId: "site-a", regularHours: 40, otHours: 2, lateMinutes: 25, rateCentavos: 75000, rateKind: "daily" }],
    allowances: [{ label: "Allowance", amountCentavos: 20000 }],
    adjustments: [{ label: "Late arrival of attendance", amountCentavos: 5000 }],
    deductions: [{ kind: "cash_advance", amountCentavos: 50000 }, { kind: "other", label: "Uniform", amountCentavos: 3000 }],
  });
  const slip = { ...data.slips[0], grossCentavos: calc.grossCentavos, deductionsCentavos: calc.deductionsCentavos, netCentavos: calc.netRoundedCentavos, caBalanceAfterCentavos: 150000,
    lines: calc.lines.map((l) => ({ ...l, qty: String(l.qty), dailyRateCentavos: 75000, projectName: "Site A" })) };
  const txt = textOf(pdf.workerPayslipDoc({ ...data, slips: [slip] }, slip.payslipId));
  for (const label of ["Allowances", "OT", "Late arrival of attendance", "CA", "Late", "Uniform", "CA balance after this slip: PHP 1,500.00", "Total Deductions"]) assert.ok(txt.includes(label), label);
  assert.equal(pdf.workerPayslipDoc({ ...data, slips: [slip] }, "nope"), null);
});

test("a flat weekly payslip has one 'Weekly pay' line, with no hours or rate columns filled", () => {
  const data = runFromFixture(1);
  const flat = computeSlip({ days: [{ date: "2026-01-12", projectId: "site-a", rateCentavos: 150000, rateKind: "flat_weekly" }] });
  const slip = { ...data.slips[0], grossCentavos: flat.grossCentavos, deductionsCentavos: 0, netCentavos: flat.netRoundedCentavos, lines: flat.lines.map((l) => ({ ...l, qty: String(l.qty), projectName: "Site A" })) };
  const txt = textOf(pdf.workerPayslipDoc({ ...data, slips: [slip] }, slip.payslipId));
  assert.ok(txt.includes("Weekly pay") && txt.includes("1,500.00"));
  assert.ok(!txt.includes('"Regular pay"') && !txt.includes('"OT"'));
});

test("a raise in the middle of the week gives one Regular pay row per daily rate", () => {
  const data = runFromFixture(1);
  const calc = computeSlip({ days: [
    { date: "2026-01-05", projectId: "site-a", regularHours: 8, rateCentavos: 60000, rateKind: "daily" },
    { date: "2026-01-07", projectId: "site-a", regularHours: 16, rateCentavos: 70000, rateKind: "daily" },
  ] });
  const lines = calc.lines.map((l, i) => ({ ...l, qty: String(l.qty), dailyRateCentavos: i === 0 ? 60000 : 70000, projectName: "Site A" }));
  const slip = { ...data.slips[0], grossCentavos: calc.grossCentavos, deductionsCentavos: 0, netCentavos: calc.netRoundedCentavos, lines };
  const txt = textOf(pdf.workerPayslipDoc({ ...data, slips: [slip] }, slip.payslipId));
  assert.equal(txt.split('"Regular pay"').length - 1, 2);
  assert.ok(txt.includes("600.00") && txt.includes("700.00"));
});

test("the received sheet lists one site, names and nets with a signature column and the site total", () => {
  const data = runFromFixture(8);
  const doc = pdf.receivedSheetDoc(data, "site-a");
  const txt = textOf(doc);
  assert.ok(txt.includes("Pay received") && txt.includes("Signature") && txt.includes("Site A"));
  assert.ok(!txt.includes("Site B"));
  const total = data.slips.filter((_, i) => i % 2 === 0 && _.netCentavos > 0).reduce((s, x) => s + x.netCentavos, 0);
  assert.ok(txt.includes(pdf.amount(total)), "the site total is printed");
  assert.equal(pdf.receivedSheetDoc(data, "other-site"), null);
});

test("a split worker is on one received sheet and one cash summary row only, with the full net; the papers add up to the run", () => {
  const data = runFromFixture(8);
  // (a fixture row with a negative net has no envelope: it would be a difference, which is the point of the check)
  const negative = data.slips.filter((s) => s.netCentavos <= 0);
  assert.equal(pdf.receivedCheck({ ...data, slips: data.slips.map((s, i) => ({ ...s, site: { projectId: i % 2 ? "site-b" : "site-a", name: "x" } })) }).ok, negative.length === 0);
  data.slips = data.slips.filter((s) => s.netCentavos > 0);
  // worker 0 is on site A by assignment, but also has pay lines (and a slip total) from site B
  const split = data.slips[0];
  split.site = { projectId: "site-a", name: "Site A" };
  split.lines.push({ ...split.lines[0], projectId: "site-b", projectName: "Site B", amountCentavos: split.lines[0].amountCentavos });
  for (const s of data.slips.slice(1)) s.site = { projectId: s.sites[0] === "Site A" ? "site-a" : "site-b", name: s.sites[0] };
  const onSheets = ["site-a", "site-b"].filter((id) => pdf.receivedRows(data, id).some((x) => x.slip.worker.workerId === split.worker.workerId));
  assert.deepEqual(onSheets, ["site-a"]);
  assert.ok(pdf.receivedRows(data, "site-a").find((x) => x.slip.worker.workerId === split.worker.workerId).slip.netCentavos === split.netCentavos, "the full net");
  const check = pdf.receivedCheck(data);
  assert.equal(check.ok, true);
  const net = data.slips.reduce((s, x) => s + x.netCentavos, 0);
  assert.deepEqual([check.runNetCentavos, check.sheetsCentavos, check.cashCentavos], [net, net, net]);
  assert.equal(pdf.cashSummary(data).reduce((n, x) => n + x.workers, 0), data.slips.filter((s) => s.netCentavos > 0).length, "each person once");
  // a worker with no site is on no sheet: the check fails
  data.slips[1].site = { projectId: null, name: "No site" };
  const broken = pdf.receivedCheck(data);
  assert.equal(broken.ok, false);
  assert.equal(broken.runNetCentavos - broken.sheetsCentavos, data.slips[1].netCentavos);
});

test("real PDFs are produced for a fixture run: payslips (several pages), one payslip, received sheet, cash summary", async () => {
  const data = runFromFixture(9); // 9 payslips = 3 pages of four
  const files = [
    await pdf.renderPdf(pdf.payslipsDoc(data)),
    await pdf.renderPdf(pdf.workerPayslipDoc(data, "slip-3")),
    await pdf.renderPdf(pdf.receivedSheetDoc(data, "site-b")),
    await pdf.renderPdf(pdf.cashSummaryDoc(data)),
  ];
  for (const f of files) { assert.equal(f.subarray(0, 5).toString(), "%PDF-"); assert.ok(f.length > 1500); }
  const pages = (buf) => (buf.toString("latin1").match(/\/Type\s*\/Page[^s]/g) || []).length;
  assert.equal(pages(files[0]), 3);
  assert.equal(pages(files[1]), 1);
});
