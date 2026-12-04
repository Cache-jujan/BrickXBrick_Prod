// R1: the pay calculation, against the client's masterfile (anonymized fixture) and extra rules. Run: npm test
const test = require("node:test");
const assert = require("node:assert/strict");
const { computeSlip, roundDiv, hundredths, weekKey } = require("../src/lib/payCalc");
const fixture = require("./fixtures/payroll-site.json");

const pesos = (n) => Math.round(n * 100);
const sum = (lines, kinds) => lines.filter((l) => kinds.includes(l.kind)).reduce((s, l) => s + l.amountCentavos, 0);

function hourlySlip(r) {
  const adjustments = [];
  if (r.reimbursement) adjustments.push({ label: "Reimbursement", amountCentavos: pesos(r.reimbursement) });
  if (r.payrollAdjustment) adjustments.push({ label: "Payroll adjustment", amountCentavos: pesos(r.payrollAdjustment) });
  if (r.addtlPay) adjustments.push({ label: "Additional pay", amountCentavos: pesos(r.addtlPay) });
  return computeSlip({
    payGroup: "site",
    days: [{ date: "2026-01-05", projectId: "p1", regularHours: r.totalHours, otHours: (r.otHours || 0) + (r.holidayOtHours || 0), lateMinutes: r.lateMinutes, rateCentavos: pesos(r.dailyRate), rateKind: "daily" }],
    allowances: r.allowances ? [{ label: "Allowance", amountCentavos: pesos(r.allowances) }] : [],
    adjustments,
    deductions: r.cashAdvanceDeduction ? [{ kind: "cash_advance", amountCentavos: pesos(r.cashAdvanceDeduction) }] : [],
    settings: { otMultiplier: "1.00" },
  });
}

test("fixture: every hourly row equals the Excel net, whole peso", () => {
  assert.ok(fixture.hourlyRows.length >= 100);
  const off = [];
  for (const r of fixture.hourlyRows) {
    const slip = hourlySlip(r);
    if (slip.netRoundedCentavos !== r.expectedNet * 100) off.push(`${r.worker} ${r.period}: ${slip.netRoundedCentavos / 100} vs ${r.expectedNet}`);
  }
  assert.deepEqual(off, []);
});

test("fixture: the gross and the unrounded net are within a centavo per line of the sheet", () => {
  for (const r of fixture.hourlyRows) {
    const slip = hourlySlip(r);
    assert.ok(Math.abs(slip.grossCentavos - pesos(r.grossPay)) <= 2, `${r.worker} ${r.period} gross`);
    assert.ok(Math.abs(slip.netCentavos - r.expectedNetExact * 100) <= 3, `${r.worker} ${r.period} net`);
  }
});

test("fixture: flat weekly rows are paid the weekly amount, with no hours, OT or late", () => {
  assert.ok(fixture.flatWeeklyRows.length > 0);
  for (const r of fixture.flatWeeklyRows) {
    const slip = computeSlip({
      payGroup: "site",
      // Hours and late on the day are ignored for a flat weekly person.
      days: [
        { date: "2026-01-12", projectId: "p1", regularHours: 8, otHours: 2, lateMinutes: 30, rateCentavos: pesos(r.weeklyFlatPay), rateKind: "flat_weekly" },
        { date: "2026-01-13", projectId: "p1", regularHours: 8, otHours: 0, lateMinutes: 0, rateCentavos: pesos(r.weeklyFlatPay), rateKind: "flat_weekly" },
      ],
      allowances: r.allowances ? [{ label: "Allowance", amountCentavos: pesos(r.allowances) }] : [],
      deductions: r.cashAdvanceDeduction ? [{ kind: "cash_advance", amountCentavos: pesos(r.cashAdvanceDeduction) }] : [],
    });
    assert.equal(slip.netRoundedCentavos, r.expectedNet * 100, `${r.worker} ${r.period}`);
    assert.deepEqual(slip.lines.map((l) => l.kind), ["weekly"]);
    assert.equal(slip.lines[0].label, "Weekly pay");
  }
});

test("a flat weekly person is paid once per Monday-Sunday week, so two weeks pay twice", () => {
  const day = (date) => ({ date, projectId: "p1", rateCentavos: 150000, rateKind: "flat_weekly" });
  const slip = computeSlip({ days: [day("2026-01-12"), day("2026-01-17"), day("2026-01-19")] });
  assert.equal(slip.grossCentavos, 300000);
  assert.equal(weekKey("2026-01-18"), "2026-01-12"); // a Sunday belongs to the week before
});

test("a rate change in mid-week: each day uses its own rate", () => {
  const slip = computeSlip({
    days: [
      { date: "2026-03-02", projectId: "p1", regularHours: 8, rateCentavos: 60000, rateKind: "daily" },
      { date: "2026-03-03", projectId: "p1", regularHours: 8, rateCentavos: 60000, rateKind: "daily" },
      { date: "2026-03-04", projectId: "p1", regularHours: 8, rateCentavos: 70000, rateKind: "daily" },
    ],
  });
  assert.deepEqual(slip.lines.map((l) => l.amountCentavos), [60000, 60000, 70000]);
  assert.equal(slip.netCentavos, 190000);
});

test("a day split across two projects gives two lines that add up", () => {
  const slip = computeSlip({
    days: [
      { date: "2026-03-02", projectId: "pA", regularHours: 5, rateCentavos: 65000, rateKind: "daily" },
      { date: "2026-03-02", projectId: "pB", regularHours: 3, rateCentavos: 65000, rateKind: "daily" },
    ],
  });
  assert.equal(slip.lines.length, 2);
  assert.deepEqual(slip.lines.map((l) => l.projectId), ["pA", "pB"]);
  assert.equal(slip.grossCentavos, 40625 + 24375);
});

test("zero hours, zero OT and zero late give no line; a zero allowance gives none", () => {
  const slip = computeSlip({
    days: [{ date: "2026-03-02", projectId: "p1", regularHours: 0, otHours: 0, lateMinutes: 0, rateCentavos: 65000, rateKind: "daily" }],
    allowances: [{ label: "x", amountCentavos: 0 }],
  });
  assert.deepEqual(slip.lines, []);
  assert.equal(slip.netRoundedCentavos, 0);
});

test("a negative net is allowed (the cash advance floor is applied by the caller)", () => {
  const slip = computeSlip({
    days: [{ date: "2026-03-02", projectId: "p1", regularHours: 8, rateCentavos: 65000, rateKind: "daily" }],
    deductions: [{ kind: "cash_advance", amountCentavos: 150000 }],
  });
  assert.equal(slip.netCentavos, -85000);
  assert.equal(slip.netRoundedCentavos, -85000);
});

test("rounding: the net is rounded to the peso half up and the difference is its own line", () => {
  const slip = computeSlip({ days: [{ date: "2026-03-02", projectId: "p1", regularHours: 1, otHours: 1, rateCentavos: 50100, rateKind: "daily" }] });
  // regular 62.625 -> 62.63, OT 62.625 -> 62.63; net 125.26 -> 125.00
  assert.equal(slip.netCentavos, 12526);
  assert.equal(slip.netRoundedCentavos, 12500);
  assert.equal(slip.roundingCentavos, -26);
  assert.equal(slip.lines.at(-1).kind, "rounding");
  assert.equal(slip.lines.reduce((s, l) => s + (["regular", "ot", "weekly", "allowance", "adjustment", "rounding"].includes(l.kind) ? l.amountCentavos : -l.amountCentavos), 0), slip.netRoundedCentavos);
  assert.equal(roundDiv(5, 2), 3);
  assert.equal(roundDiv(-5, 2), -3);
  assert.equal(roundDiv(4, 2), 2);
});

test("OT multiplier applies to overtime only; default is 1.00", () => {
  const base = { days: [{ date: "2026-03-02", projectId: "p1", regularHours: 8, otHours: 2, rateCentavos: 80000, rateKind: "daily" }] };
  assert.equal(sum(computeSlip(base).lines, ["ot"]), 20000);
  assert.equal(sum(computeSlip({ ...base, settings: { otMultiplier: "1.25" } }).lines, ["ot"]), 25000);
  assert.equal(sum(computeSlip({ ...base, settings: { otMultiplier: "1.25" } }).lines, ["regular"]), 80000);
  assert.throws(() => computeSlip({ ...base, settings: { otMultiplier: "0.50" } }), /1.00 or more/);
});

test("immersion: allowance / 6 per day rendered, OT at allowance / 48 an hour, no late", () => {
  const slip = computeSlip({
    payGroup: "immersion",
    days: [
      { date: "2026-03-02", regularHours: 8, rateCentavos: 120000, rateKind: "weekly_allowance" },
      { date: "2026-03-03", regularHours: 8, otHours: 2, lateMinutes: 60, rateCentavos: 120000, rateKind: "weekly_allowance" },
      { date: "2026-03-04", regularHours: 0, rateCentavos: 120000, rateKind: "weekly_allowance" },
    ],
  });
  assert.equal(sum(slip.lines, ["regular"]), 40000);
  assert.equal(sum(slip.lines, ["ot"]), 5000);
  assert.equal(slip.deductionsCentavos, 0);
});

test("allowances, adjustments (also negative) and other deductions go to the right totals, each with its source", () => {
  const slip = computeSlip({
    days: [{ date: "2026-03-02", projectId: "p1", regularHours: 8, rateCentavos: 65000, rateKind: "daily" }],
    allowances: [{ label: "Allowance", amountCentavos: 20000 }],
    adjustments: [{ label: "Late arrival", amountCentavos: 5000, sourceId: "s1" }, { label: "Correction", amountCentavos: -1000, sourceId: "s2" }],
    deductions: [{ kind: "other", label: "Uniform", amountCentavos: 3000, sourceId: "d1" }],
  });
  assert.equal(slip.grossCentavos, 65000 + 20000 + 5000 - 1000);
  assert.equal(slip.deductionsCentavos, 3000);
  assert.deepEqual(slip.lines.find((l) => l.label === "Uniform").sourceIds, ["d1"]);
  assert.equal(slip.lines.find((l) => l.label === "Uniform").kind, "deduction");
});

test("bad input is refused, never guessed", () => {
  const day = { date: "2026-03-02", rateCentavos: 65000, rateKind: "daily" };
  assert.throws(() => computeSlip({ days: [{ ...day, rateCentavos: 650.5 }] }), /whole number of centavos/);
  assert.throws(() => computeSlip({ days: [{ ...day, regularHours: -1 }] }), /regularHours/);
  assert.throws(() => computeSlip({ days: [{ ...day, regularHours: "abc" }] }), /regularHours/);
  assert.throws(() => computeSlip({ days: [{ ...day, rateKind: "monthly" }] }), /unknown rateKind/);
  assert.equal(hundredths("7.5", "h"), 750);
  assert.equal(hundredths(8, "h"), 800);
});
