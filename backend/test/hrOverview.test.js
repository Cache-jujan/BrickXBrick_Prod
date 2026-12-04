// HR home overview: GET /api/hr/overview. Local database, one rolled-back transaction. The database may already hold rows,
// so every count is checked as the change from a first reading.
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const express = require("express");
const { Client } = require("pg");

const run = process.env.DATABASE_URL ? test : test.skip;
let db; let server; let me; let f; let before;
function stub(relative, exports) {
  const file = require.resolve(relative);
  require.cache[file] = { id: file, filename: file, loaded: true, exports };
}
const call = async () => {
  const res = await fetch(`http://127.0.0.1:${server.address().port}/api/hr/overview`);
  return { status: res.status, body: await res.json().catch(() => ({})) };
};

run("setup", async () => {
  db = new Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  await db.query("BEGIN");
  stub("../src/lib/db", { query: (t, p) => db.query(t, p), withTransaction: async (fn) => fn(db) });
  stub("../src/middleware/auth", { requireAuth: (req, _res, next) => { req.user = me; next(); } });
  const app = express();
  app.use("/api/hr", require("../src/routes/hrOverview"));
  app.use((err, _req, res, _next) => res.status(err.status || 500).json({ error: err.message }));
  server = await new Promise((r) => { const s = http.createServer(app).listen(0, () => r(s)); });
  const user = async (name, role) => (await db.query(
    "INSERT INTO users (name, fullname, email, supabaseUserId, role, status) VALUES ($1::text, $1::text, $2, gen_random_uuid(), $3, 'Active') RETURNING userId", [name, `${name}.hrhome@gmail.com`, role])).rows[0].userid;
  f = { hr: await user("hr.home", "HR & Payroll Officer"), gm: await user("gm.home", "General Manager"), pm: await user("pm.home", "Project Manager"), sm: await user("sm.home", "Site Manager"), purchaser: await user("pu.home", "Purchaser") };
  me = { id: f.hr, role: "HR & Payroll Officer", name: "HR" };
  before = (await call()).body;
});

run("counts change with the data: runs, visits, cash advances, disputes, office days, workforce", async () => {
  const q = (t, p) => db.query(t, p);
  const worker = async (name, group, rate) => {
    const id = (await q("INSERT INTO workers (fullName, nickname, createdBy) VALUES ($1, 'N', $2) RETURNING workerId", [name, f.hr])).rows[0].workerid;
    await q("INSERT INTO employment_stints (workerId, payGroup, startDate) VALUES ($1, $2, '2020-01-01')", [id, group]);
    if (rate) await q("INSERT INTO worker_rates (workerId, rateKind, dailyRateCentavos, effectiveDate) VALUES ($1, 'daily', 60000, '2020-01-01')", [id]);
    return id;
  };
  const w1 = await worker("Home Site One", "site", true);
  await worker("Home Site NoRate", "site", false);
  const w3 = await worker("Home Office One", "office", true);
  await worker("Home Ojt One", "ojt", true);
  const sep = await worker("Home Gone", "site", true);
  await q("UPDATE employment_stints SET endDate = '2020-02-01' WHERE workerId = $1", [sep]);
  const today = (await q("SELECT (NOW() AT TIME ZONE 'Asia/Manila')::date::text AS d")).rows[0].d;

  // a site week run in Draft, and an Approved office run
  const { periodFor } = require("../src/lib/payRuns");
  const sp = periodFor("site", today);
  const op = periodFor("office", today);
  const period = async (group, p) => (await q("INSERT INTO pay_periods (payGroup, startDate, endDate, payday) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING RETURNING periodId", [group, p.startDate, p.endDate, p.payday])).rows[0]?.periodid;
  const sitePeriod = await period("site", sp);
  const officePeriod = await period("office", op);
  if (sitePeriod) await q("INSERT INTO pay_runs (periodId, status, builtBy) VALUES ($1, 'Draft', $2)", [sitePeriod, f.hr]);
  if (officePeriod) await q("INSERT INTO pay_runs (periodId, status, builtBy) VALUES ($1, 'Submitted', $2)", [officePeriod, f.hr]);

  // visits this week: one with a clock warning, one late sync, one with a line for HR review
  const project = (await q(
    `INSERT INTO projects (name, clientName, startDate, budget, status, projectManagerId, siteManagerId, createdBy)
     VALUES ('Home Project', 'Client', '2020-01-01', 1000, 'Active', $1, $2, $1) RETURNING projectId`, [f.pm, f.sm])).rows[0].projectid;
  const sheet = async (flags, clock) => (await q(
    `INSERT INTO attendance_sheets (clientSubmissionId, projectId, recordedBy, workDate, visit, capturedAt, clockSuspect, flags)
     VALUES (gen_random_uuid(), $1, $2, $3::date, 'OT', NOW(), $4, $5::text[]) RETURNING sheetId`, [project, f.sm, today, clock, flags])).rows[0].sheetid;
  await sheet([], true);
  await sheet(["late_sync"], false);
  const reviewSheet = await sheet([], false);
  await q("INSERT INTO attendance_lines (sheetId, workerId, present, otHours, needsHrReview, reviewReason) VALUES ($1, $2, TRUE, 2, TRUE, 'over the limit')", [reviewSheet, w1]);
  await sheet([], false); // a clean one is not counted

  // cash advances: two waiting for approval, one for release
  const ca = (status) => q(
    "INSERT INTO cash_advances (workerId, requestedBy, requestedCentavos, status) VALUES ($1, $2, 100000, $3)", [w1, f.sm, status]);
  await ca("Requested"); await ca("Requested");
  await q(`INSERT INTO cash_advances (workerId, requestedBy, requestedCentavos, status, approvedBy, approvedAt, approvedCentavos) VALUES ($1, $2, 100000, 'Approved', $2, NOW(), 100000)`, [w1, f.hr]);

  // disputes: two with HR (one is 10 days old), one with the PM
  const dispute = (state, days) => q(
    "INSERT INTO disputes (workerId, type, filedBy, claim, state, stateChangedAt) VALUES ($1, 'Pay', $2, 'claim', $3, NOW() - make_interval(days => $4::int))", [w1, f.hr, state, days]);
  await dispute("WithHR", 0); await dispute("WithHR", 10); await dispute("PMVerification", 0);
  await dispute("Closed", 30); // finished disputes are never open or overdue

  // office days of this period: two incomplete
  const w4 = await worker("Home Office Two", "office", true);
  for (const [w, day, status] of [[w3, op.startDate, "Incomplete"], [w3, op.endDate, "Incomplete"], [w4, op.startDate, "Present"]]) {
    await q("INSERT INTO office_days (workerId, workDate, regularHours, lateMinutes, otHours, status) VALUES ($1, $2::date, 0, 0, 0, $3)", [w, day, status]);
  }

  const after = (await call()).body;
  const d = (a, b) => a - b;
  assert.equal(after.payRuns.site.status === "Draft" || before.payRuns.site.status === "Draft", true);
  assert.equal(after.payRuns.semiMonthly[0].group, "office");
  assert.equal(d(after.attendance.needsAttention, before.attendance.needsAttention), 3, "clock, late sync and HR review; the clean visit is not counted");
  assert.equal(d(after.attendance.clockSuspect, before.attendance.clockSuspect), 1);
  assert.equal(d(after.attendance.lateSync, before.attendance.lateSync), 1);
  assert.equal(d(after.attendance.hrReview, before.attendance.hrReview), 1);
  assert.equal(d(after.cashAdvances.waitingApproval, before.cashAdvances.waitingApproval), 2);
  assert.equal(d(after.cashAdvances.waitingRelease, before.cashAdvances.waitingRelease), 1);
  assert.equal(d(after.disputes.withHr, before.disputes.withHr), 2);
  assert.equal(d(after.disputes.overdue, before.disputes.overdue), 1, "10 days old with HR; the default limit is 3 days");
  assert.equal(d(after.officeAttendance.incompleteDays, before.officeAttendance.incompleteDays), 2);
  assert.equal(d(after.workforce.byGroup.site, before.workforce.byGroup.site), 2, "a separated worker is not active");
  assert.equal(d(after.workforce.byGroup.office, before.workforce.byGroup.office), 2);
  assert.equal(d(after.workforce.byGroup.ojt, before.workforce.byGroup.ojt), 1);
  assert.equal(d(after.workforce.withoutRate, before.workforce.withoutRate), 1);
  // counts only: no names and no money anywhere in the response
  const text = JSON.stringify(after);
  assert.ok(!/Home Site|Home Office|Home Ojt|centavo|amount|pesos?|net|gross/i.test(text), text);
  if (!sitePeriod) assert.ok(["Draft", "Submitted", "Approved", "Released", "Paid", "Returned"].includes(after.payRuns.site.status));
  else assert.equal(after.payRuns.site.status, "Draft");
  if (officePeriod) assert.equal(after.payRuns.semiMonthly[0].status, "Submitted");
});

run("a site week with no run reads NotBuilt", async () => {
  const { hrOverview } = require("../src/lib/hrOverview");
  const far = await hrOverview({ query: (t, p) => db.query(t, p) }, "2031-03-04");
  assert.equal(far.payRuns.site.status, "NotBuilt");
  assert.equal(far.payRuns.site.runId, null);
  assert.equal(far.payRuns.site.startDate, "2031-03-03");
  assert.deepEqual(far.payRuns.semiMonthly.map((x) => x.status), ["NotBuilt", "NotBuilt"]);
});

run("HR and the GM may read it; everyone else is refused", async () => {
  me = { ...me, id: f.gm, role: "General Manager" };
  assert.equal((await call()).status, 200);
  for (const [id, role] of [[f.pm, "Project Manager"], [f.sm, "Site Manager"], [f.purchaser, "Purchaser"], [f.gm, "System Administrator"]]) {
    me = { id, role, name: role };
    assert.equal((await call()).status, 403, role);
  }
});

run("teardown", async () => { server.close(); await db.query("ROLLBACK"); await db.end(); });
