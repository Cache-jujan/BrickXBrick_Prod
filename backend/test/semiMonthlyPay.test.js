// O2: semi-monthly pay (office and OJT) and immersion allowance pay. The rules run against the anonymised sheet fixtures
// (test/fixtures/payroll-office.json and payroll-immersion.json): office net = the sheet's net (whole peso, half up, the
// fixture's expectedNet); immersion only the rows that follow allowance / 6 per day (followsAllowanceOver6).
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const express = require("express");
const { Client } = require("pg");
const { computeSlip } = require("../src/lib/payCalc");
const { semiMonthlyPeriod, periodFor } = require("../src/lib/payRuns");
const OFFICE = require("./fixtures/payroll-office.json");
const IMMERSION = require("./fixtures/payroll-immersion.json");

const halfUp = (pesos) => Math.floor(pesos + 0.5);
const pesos = (centavos) => Number(centavos) / 100;

test("semi-monthly periods: 1-15 and 16-last; payday from the setting; a Sunday payday moves to the Saturday before", () => {
  assert.deepEqual(semiMonthlyPeriod("2026-06-10"), { startDate: "2026-06-01", endDate: "2026-06-15", payday: "2026-06-15" }); // a Monday
  assert.deepEqual(semiMonthlyPeriod("2026-06-16"), { startDate: "2026-06-16", endDate: "2026-06-30", payday: "2026-06-30" });
  assert.deepEqual(semiMonthlyPeriod("2026-02-20"), { startDate: "2026-02-16", endDate: "2026-02-28", payday: "2026-02-28" }, "28 Feb 2026 is a Saturday");
  assert.equal(semiMonthlyPeriod("2026-11-03").payday, "2026-11-14", "15 Nov 2026 is a Sunday: paid on Saturday the 14th");
  assert.equal(semiMonthlyPeriod("2026-05-20").payday, "2026-05-30", "31 May 2026 is a Sunday: paid on Saturday the 30th");
  assert.equal(semiMonthlyPeriod("2026-06-03", "10,25").payday, "2026-06-10");
  assert.equal(semiMonthlyPeriod("2026-06-20", "10,25").payday, "2026-06-25");
  assert.equal(periodFor("office", "2026-06-10", { office_paydays: "15,last" }).startDate, "2026-06-01");
  assert.equal(periodFor("ojt", "2026-06-20").endDate, "2026-06-30");
  assert.equal(periodFor("site", "2026-03-04").startDate, "2026-03-02", "weekly groups are unchanged");
  assert.throws(() => periodFor("nonsense", "2026-06-10"), /not available/);
});

// ---- immersion: the sheet's rows that follow allowance / 6 per day (and / 48 per hour) ----
function immersionSlip(row) {
  // Hours rendered (or days x 8), spread over days of 8 hours; overtime hours from the sheet's overtime pay (allowance / 48 an hour).
  const hours = row.hoursRendered !== null ? row.hoursRendered : row.daysRendered * 8;
  const days = [];
  for (let left = hours, i = 0; left > 0; left -= 8, i += 1) days.push({ date: `2026-03-0${2 + i}`, regularHours: Math.min(8, left), rateCentavos: row.weeklyAllowance * 100, rateKind: "weekly_allowance" });
  const otHours = (row.otPay * 48) / row.weeklyAllowance;
  if (otHours > 0) days[0].otHours = otHours;
  return computeSlip({ payGroup: "immersion", days, deductions: row.deduction < 0 ? [{ label: "Deduction", amountCentavos: -row.deduction * 100 }] : [] });
}
// The sheet's own total is not always pay + overtime + deduction. Those rows cannot be tested and are a client question.
const consistent = (r) => halfUp(r.pay + r.otPay + r.deduction) === halfUp(r.totalPay);

test("immersion: every sheet row that follows allowance / 6 matches the net (whole peso, half up)", () => {
  const rows = IMMERSION.rows.filter((r) => r.followsAllowanceOver6);
  const inconsistent = rows.filter((r) => !consistent(r)).map((r) => `${r.week} ${r.student}`);
  assert.deepEqual(inconsistent, ["Week#1 Student 03", "Week#1 Student 04"], "known sheet errors: totalPay 400 while pay is 1200 plus 200 overtime");
  const tested = rows.filter(consistent);
  assert.equal(tested.length, 26, "28 rows follow allowance / 6, 2 of them are inconsistent in the sheet");
  for (const r of tested) {
    const slip = immersionSlip(r);
    assert.equal(pesos(slip.netRoundedCentavos), halfUp(r.totalPay), `${r.week} ${r.student}`);
  }
});

test("immersion: a part day counts in proportion to 8 hours, a full day is allowance / 6, overtime is allowance / 48 an hour", () => {
  const slip = computeSlip({ payGroup: "immersion", days: [
    { date: "2026-03-02", regularHours: 8, rateCentavos: 120000, rateKind: "weekly_allowance" },
    { date: "2026-03-03", regularHours: 4, otHours: 2, rateCentavos: 120000, rateKind: "weekly_allowance" },
    { date: "2026-03-04", regularHours: 12, rateCentavos: 120000, rateKind: "weekly_allowance" },
  ] });
  const sum = (kind) => slip.lines.filter((l) => l.kind === kind).reduce((n, l) => n + l.amountCentavos, 0);
  assert.equal(sum("regular"), 20000 + 10000 + 20000, "8h = one day, 4h = half a day, 12h = capped at one day");
  assert.equal(sum("ot"), 5000);
});

// ---- the office and OJT pay runs, from office_days, on the local database ----
const run = process.env.DATABASE_URL ? test : test.skip;
let db; let server; let me; let f;
function stub(relative, exports) {
  const file = require.resolve(relative);
  require.cache[file] = { id: file, filename: file, loaded: true, exports };
}
async function call(method, url, body) {
  const res = await fetch(`http://127.0.0.1:${server.address().port}/api/pay-runs${url}`, { method, headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}
const HR = "HR & Payroll Officer";
const DAYS = Array.from({ length: 15 }, (_, i) => `2026-06-${String(i + 1).padStart(2, "0")}`);
const netOf = async (worker, runId) => Number((await db.query("SELECT netCentavos FROM payslips WHERE workerId = $1 AND runId = $2", [worker, runId])).rows[0]?.netcentavos ?? NaN);
const slipLines = async (worker, runId) => (await db.query(
  "SELECT pl.kind, pl.amountCentavos, pl.sourceType FROM payslip_lines pl JOIN payslips ps USING (payslipId) WHERE ps.workerId = $1 AND ps.runId = $2 ORDER BY pl.kind", [worker, runId])).rows;

async function person(name, group, dailyRateCentavos, kind = "daily") {
  const id = (await db.query("INSERT INTO workers (fullName, nickname, createdBy) VALUES ($1, 'N', $2) RETURNING workerId", [name, f.hr])).rows[0].workerid;
  await db.query("INSERT INTO employment_stints (workerId, payGroup, startDate) VALUES ($1, $2, '2026-01-01')", [id, group]);
  await db.query("INSERT INTO worker_rates (workerId, rateKind, dailyRateCentavos, effectiveDate) VALUES ($1, $2, $3, '2026-01-01')", [id, kind, dailyRateCentavos]);
  return id;
}
async function officeDay(worker, date, { reg = 8, ot = 0, late = 0, status = "Present" } = {}) {
  await db.query(
    "INSERT INTO office_days (workerId, workDate, regularHours, lateMinutes, otHours, status) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (workerId, workDate) DO UPDATE SET regularHours = $3, lateMinutes = $4, otHours = $5, status = $6",
    [worker, date, reg, late, ot, status]);
}
async function advance(worker, centavos) {
  const caId = (await db.query(
    `INSERT INTO cash_advances (workerId, requestedBy, requestedCentavos, status, approvedBy, approvedAt, approvedCentavos, releasedBy, releasedAt)
     VALUES ($1, $2, $3, 'Released', $2, NOW(), $3, $2, NOW()) RETURNING caId`, [worker, f.hr, centavos])).rows[0].caid;
  await db.query("INSERT INTO cash_advance_ledger (workerId, caId, kind, amountCentavos, reason, createdBy) VALUES ($1, $2, 'advance', $3, 'Released', $4)", [worker, caId, centavos, f.hr]);
}
const setSetting = (key, value) => db.query(
  "INSERT INTO system_settings (settingKey, settingValue, updatedAt) VALUES ($1, $2, NOW()) ON CONFLICT (settingKey) DO UPDATE SET settingValue = EXCLUDED.settingValue", [key, value]);

run("setup", async () => {
  db = new Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  await db.query("BEGIN");
  stub("../src/lib/db", {
    query: (t, p) => db.query(t, p),
    withTransaction: async (fn) => {
      await db.query("SAVEPOINT tx");
      try { const r = await fn(db); await db.query("RELEASE SAVEPOINT tx"); return r; }
      catch (e) { await db.query("ROLLBACK TO SAVEPOINT tx"); throw e; }
    },
  });
  stub("../src/middleware/auth", { requireAuth: (req, _res, next) => { req.user = me; next(); } });
  const app = express();
  app.use(express.json());
  app.use("/api/pay-runs", require("../src/routes/payRuns"));
  app.use((err, _req, res, _next) => res.status(err.status || 500).json({ error: err.message, details: err.details }));
  server = await new Promise((r) => { const s = http.createServer(app).listen(0, () => r(s)); });
  const hr = (await db.query(
    "INSERT INTO users (name, fullname, email, supabaseUserId, role, status) VALUES ('hr.o2', 'hr o2', 'hr.o2test@gmail.com', gen_random_uuid(), $1, 'Active') RETURNING userId", [HR])).rows[0].userid;
  f = { hr };
  me = { id: hr, role: HR, name: "HR" };
});

run("the office and OJT fixture rows: the payslip net equals the sheet's net", async () => {
  // One sheet row is itself inconsistent (gross 4800, no deduction written, net 4300): it is not tested and is a client question.
  const odd = OFFICE.rows.filter((r) => r.grossPay - r.totalDeductions !== r.expectedNetExact).map((r) => `${r.person} ${r.period}`);
  assert.deepEqual(odd, ["Office Person 05 JUNE 1 - 15 , 2026"]);
  const rows = OFFICE.rows.filter((r) => r.grossPay - r.totalDeductions === r.expectedNetExact);
  const made = [];
  for (const [i, r] of rows.entries()) {
    const id = await person(`O2 ${r.person} ${r.period} ${i}`, r.payGroup, r.dailyRate * 100);
    let left = r.totalHours;
    for (const [d, date] of DAYS.entries()) {
      if (left <= 0) break;
      const reg = Math.min(8, left); left -= reg;
      await officeDay(id, date, { reg, ot: d === 0 ? r.otHours : 0 });
    }
    assert.ok(left <= 0, "the hours fit in the 15 days");
    if (r.totalDeductions > 0) await advance(id, r.totalDeductions * 100);
    made.push({ id, r });
  }
  const runs = {};
  for (const group of ["office", "ojt"]) {
    const built = await call("POST", "/build", { payGroup: group, periodStart: "2026-06-01" });
    assert.equal(built.status, 201, JSON.stringify(built.body));
    assert.equal(built.body.run.startDate, "2026-06-01");
    assert.equal(built.body.run.endDate, "2026-06-15");
    assert.equal(built.body.run.payday, "2026-06-15");
    runs[group] = built.body.run.runId;
  }
  // The typed allowance (a manual line) is part of the sheet's gross.
  for (const { id, r } of made.filter((m) => m.r.allowance > 0)) {
    const payslipId = (await db.query("SELECT payslipId FROM payslips WHERE workerId = $1 AND runId = $2", [id, runs[r.payGroup]])).rows[0].payslipid;
    const added = await call("POST", `/${runs[r.payGroup]}/lines`, { payslipId, kind: "allowance", label: "Allowance", amount: String(r.allowance), reason: "Typed in the sheet" });
    assert.equal(added.status, 201, JSON.stringify(added.body));
  }
  let checked = 0;
  for (const { id, r } of made) {
    const net = await netOf(id, runs[r.payGroup]);
    // The OJT group takes no cash advance by default: its fixture rows have none.
    assert.equal(net / 100, r.expectedNet, `${r.person} ${r.period} (${r.payGroup})`);
    checked += 1;
  }
  assert.equal(checked, 35);
  const lines = await slipLines(made[0].id, runs.office);
  assert.ok(lines.every((l) => l.sourcetype === "attendance_line" || l.sourcetype === "rounding"));
});

run("leave is unpaid unless the setting says paid; absent earns nothing; late minutes are deducted from the daily rate", async () => {
  const w = await person("O2 Leave Person", "office", 40000);
  await officeDay(w, "2026-06-02", { reg: 8 });
  await officeDay(w, "2026-06-03", { reg: 0, status: "Leave" });
  await officeDay(w, "2026-06-04", { reg: 0, status: "Absent" });
  await officeDay(w, "2026-06-05", { reg: 8, late: 60 });
  const first = await call("POST", "/build", { payGroup: "office", periodStart: "2026-06-01" });
  assert.equal(first.status, 201, JSON.stringify(first.body));
  const runId = first.body.run.runId;
  // Two days of 400 = 800, minus 60 minutes late at 400 / 480 = 50.
  assert.equal(await netOf(w, runId), 75000);
  await setSetting("office_leave_paid", "on");
  assert.equal((await call("POST", "/build", { payGroup: "office", periodStart: "2026-06-01" })).status, 201);
  assert.equal(await netOf(w, runId), 115000, "a paid leave day is one regular day");
  await setSetting("office_leave_paid", "off");
});

run("an incomplete office day warns; a person with no office days gets no payslip", async () => {
  const w = await person("O2 Incomplete Person", "office", 40000);
  await officeDay(w, "2026-06-08", { reg: 0, status: "Incomplete" });
  const idle = await person("O2 Idle Person", "office", 40000);
  const built = await call("POST", "/build", { payGroup: "office", periodStart: "2026-06-01" });
  assert.equal(built.status, 201, JSON.stringify(built.body));
  const codes = (built.body.warnings || []).map((x) => x.code);
  assert.ok(codes.includes("office_incomplete"), JSON.stringify(codes));
  assert.equal((await db.query("SELECT 1 FROM payslips WHERE workerId = $1 AND runId = $2", [idle, built.body.run.runId])).rowCount, 0);
});

run("cash advances: taken from office pay, skipped for OJT and immersion unless the setting is on", async () => {
  const office = await person("O2 CA Office", "office", 40000);
  const ojt = await person("O2 CA Ojt", "ojt", 40000);
  for (const w of [office, ojt]) { await officeDay(w, "2026-06-09", { reg: 8 }); await advance(w, 10000); }
  const o = await call("POST", "/build", { payGroup: "office", periodStart: "2026-06-01" });
  const j = await call("POST", "/build", { payGroup: "ojt", periodStart: "2026-06-01" });
  assert.equal(await netOf(office, o.body.run.runId), 30000, "400 minus the 100 balance");
  assert.equal(await netOf(ojt, j.body.run.runId), 40000, "OJT keeps the whole day");
  await setSetting("ca_deduct_ojt", "on");
  await call("POST", "/build", { payGroup: "ojt", periodStart: "2026-06-01" });
  assert.equal(await netOf(ojt, j.body.run.runId), 30000);
});

run("immersion: weekly allowance pay from site visits, a part day in proportion", async () => {
  const student = await person("O2 Student", "immersion", 120000, "weekly_allowance");
  const pm = (await db.query("INSERT INTO users (name, fullname, email, supabaseUserId, role, status) VALUES ('pm.o2', 'pm o2', 'pm.o2test@gmail.com', gen_random_uuid(), 'Project Manager', 'Active') RETURNING userId")).rows[0].userid;
  const project = (await db.query(
    `INSERT INTO projects (name, clientName, startDate, budget, status, projectManagerId, siteManagerId, createdBy)
     VALUES ('O2 Immersion Site', 'Client', '2026-01-01', 1000, 'Active', $1, $1, $1) RETURNING projectId`, [pm])).rows[0].projectid;
  await db.query("INSERT INTO worker_assignments (workerId, projectId, fromDate) VALUES ($1, $2, '2026-01-01')", [student, project]);
  const hoursByDay = [["2026-06-01", 8], ["2026-06-02", 8], ["2026-06-03", 8], ["2026-06-04", 8], ["2026-06-05", 8], ["2026-06-06", 4]];
  for (const [date, h] of hoursByDay) {
    const checkin = (await db.query(
      `INSERT INTO daily_progress_checkins (clientSubmissionId, projectId, submittedBy, checkinDate, slot, capturedAt, siteStatus, summary)
       VALUES (gen_random_uuid(), $1, $2, $3, 'EndOfDay', NOW(), 'On Track', 'ok') RETURNING checkinId`, [project, pm, date])).rows[0].checkinid;
    const sheet = (await db.query(
      `INSERT INTO attendance_sheets (clientSubmissionId, projectId, recordedBy, workDate, visit, checkinId, capturedAt, submittedAt)
       VALUES (gen_random_uuid(), $1, $2, $3, 'EndOfDay', $4, NOW(), clock_timestamp() - interval '1 hour') RETURNING sheetId`, [project, pm, date, checkin])).rows[0].sheetid;
    await db.query("INSERT INTO attendance_lines (sheetId, workerId, present, regularHours, lateMinutes) VALUES ($1, $2, TRUE, $3, 0)", [sheet, student, h]);
  }
  const built = await call("POST", "/build", { payGroup: "immersion", periodStart: "2026-06-01" });
  assert.equal(built.status, 201, JSON.stringify(built.body));
  // Five whole days at 1200 / 6 = 200, and a half day = 100: 1100. No cash advance (setting off by default).
  assert.equal(await netOf(student, built.body.run.runId), 110000);
});

run("teardown", async () => {
  await new Promise((r) => server.close(r));
  await db.query("ROLLBACK");
  await db.end();
});
