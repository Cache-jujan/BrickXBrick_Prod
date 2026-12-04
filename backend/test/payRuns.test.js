// R2: pay runs against the local database, inside one rolled-back transaction. Skipped without DATABASE_URL.
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const crypto = require("node:crypto");
const express = require("express");
const { Client } = require("pg");
const { computeSlip } = require("../src/lib/payCalc");
const { JPEG } = require("./helpers/realFiles");

function stub(relative, exports) {
  const file = require.resolve(relative);
  require.cache[file] = { id: file, filename: file, loaded: true, exports };
}
const run = process.env.DATABASE_URL ? test : test.skip;
let db; let server; let me; let f; let runId;

async function refused(sql, params, pattern) {
  await db.query("SAVEPOINT r");
  await assert.rejects(db.query(sql, params), pattern);
  await db.query("ROLLBACK TO SAVEPOINT r");
}
async function call(method, url, body, base = "/api/pay-runs") {
  const res = await fetch(`http://127.0.0.1:${server.address().port}${base}${url}`, {
    method, headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}
const as = (user, role) => { me = { id: user, role, name: role }; };

async function sheet(project, date, visit, recorder, lines, { submittedAt = false } = {}) {
  let checkinId = null;
  if (visit !== "OT") {
    checkinId = (await db.query(
      `INSERT INTO daily_progress_checkins (clientSubmissionId, projectId, submittedBy, checkinDate, slot, capturedAt, siteStatus, summary)
       VALUES (gen_random_uuid(), $1, $2, $3, $4, NOW(), 'On Track', 'ok') RETURNING checkinId`, [project, recorder, date, visit])).rows[0].checkinid;
  }
  const sheetId = (await db.query(
    `INSERT INTO attendance_sheets (clientSubmissionId, projectId, recordedBy, workDate, visit, checkinId, capturedAt, submittedAt)
     VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, NOW(), CASE WHEN $6::boolean THEN clock_timestamp() ELSE NOW() END) RETURNING sheetId`,
    [project, recorder, date, visit, checkinId, submittedAt])).rows[0].sheetid;
  const out = [];
  for (const l of lines) {
    out.push((await db.query(
      `INSERT INTO attendance_lines (sheetId, workerId, present, regularHours, otHours, lateMinutes, needsHrReview, reviewReason)
       VALUES ($1, $2, TRUE, $3, $4, $5, $6, $7) RETURNING lineId`,
      [sheetId, l.worker, l.reg ?? null, l.ot ?? null, l.late ?? null, Boolean(l.review), l.review || null])).rows[0].lineid);
  }
  return { sheetId, lineIds: out };
}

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
  const realR2 = require("../src/lib/r2");
  stub("../src/lib/r2", {
    ...realR2,
    uploadBuffer: async (_buf, opts) => `https://pub.example.com/${opts.keyPrefix}/abc.jpg`,
    keyFromPublicUrl: (u) => u.replace("https://pub.example.com/", ""),
    getSignedReadUrl: async (k) => `https://signed.example.com/${k}`,
  });
  const app = express();
  app.use(express.json());
  app.use("/api/pay-runs", require("../src/routes/payRuns"));
  app.use("/api/workforce", require("../src/routes/workforce"));
  app.use((err, _req, res, _next) => res.status(err.status || 500).json({ error: err.message, details: err.details }));
  server = await new Promise((r) => { const s = http.createServer(app).listen(0, () => r(s)); });

  const user = async (name, role) => (await db.query(
    "INSERT INTO users (name, fullname, email, supabaseUserId, role, status) VALUES ($1, $2, $3, gen_random_uuid(), $4, 'Active') RETURNING userId",
    [name, `${name} full`, `${name}.r2test@gmail.com`, role])).rows[0].userid;
  const hr = await user("hr.r2", "HR & Payroll Officer");
  const gm = await user("gm.r2", "General Manager");
  const pm = await user("pm.r2", "Project Manager");
  const pm2 = await user("pm2.r2", "Project Manager");
  const sm = await user("sm.r2", "Site Manager");
  const project = async (name, pmId) => (await db.query(
    `INSERT INTO projects (name, clientName, startDate, budget, status, projectManagerId, siteManagerId, createdBy)
     VALUES ($1, 'Client', '2026-01-01', 1000, 'Active', $2, $3, $2) RETURNING projectId`, [name, pmId, sm])).rows[0].projectid;
  const pA = await project("R2 Project A", pm);
  const pB = await project("R2 Project B", pm2);
  const worker = async (name, rates, group = "site") => {
    const id = (await db.query("INSERT INTO workers (fullName, nickname, createdBy) VALUES ($1, 'N', $2) RETURNING workerId", [name, hr])).rows[0].workerid;
    await db.query("INSERT INTO employment_stints (workerId, payGroup, startDate) VALUES ($1, $2, '2026-01-01')", [id, group]);
    for (const [kind, centavos, from] of rates) await db.query("INSERT INTO worker_rates (workerId, rateKind, dailyRateCentavos, effectiveDate) VALUES ($1, $2, $3, $4)", [id, kind, centavos, from]);
    await db.query("INSERT INTO worker_assignments (workerId, projectId, fromDate) VALUES ($1, $2, '2026-01-01')", [id, pA]);
    return id;
  };
  f = {
    hr, gm, pm, pm2, sm, pA, pB,
    w1: await worker("R2 Worker One", [["daily", 65000, "2026-01-01"]]),
    w2: await worker("R2 Worker Flat", [["flat_weekly", 150000, "2026-01-01"]]),
    w3: await worker("R2 Worker Raise", [["daily", 60000, "2026-01-01"], ["daily", 70000, "2026-03-04"]]),
    w4: await worker("R2 Worker NoRate", []),
    w5: await worker("R2 Worker Split", [["daily", 65000, "2026-01-01"]]),
    w6: await worker("R2 Worker Late", [["daily", 65000, "2026-01-01"]]),
    w7: await worker("R2 Worker Office", [["daily", 65000, "2026-01-01"]], "office"),
  };
  // The week of Monday 2 March 2026: Mon 02 .. Sat 07.
  f.s1 = await sheet(f.pA, "2026-03-02", "EndOfDay", f.sm, [{ worker: f.w1, reg: 8, late: 0 }, { worker: f.w2, reg: 8, late: 0 }, { worker: f.w4, reg: 8, late: 0 }, { worker: f.w5, reg: 5, late: 0 }, { worker: f.w7, reg: 8, late: 0 }]);
  f.s1b = await sheet(f.pB, "2026-03-02", "EndOfDay", f.sm, [{ worker: f.w5, reg: 3, late: 0 }]);
  f.s2 = await sheet(f.pA, "2026-03-03", "EndOfDay", f.sm, [{ worker: f.w1, reg: 8, late: 0 }, { worker: f.w2, reg: 8, late: 0 }, { worker: f.w3, reg: 8, late: 0, review: "Over the limit" }]);
  f.s2ot = await sheet(f.pA, "2026-03-03", "OT", f.sm, [{ worker: f.w1, ot: 2 }]);
  f.s3 = await sheet(f.pA, "2026-03-04", "EndOfDay", f.sm, [{ worker: f.w1, reg: 7, late: 30 }]);
  f.s4 = await sheet(f.pA, "2026-03-05", "EndOfDay", f.sm, [{ worker: f.w3, reg: 8, late: 0 }]);
  await db.query("INSERT INTO attendance_reviews (sheetId, reviewedBy, decision) VALUES ($1, $2, 'Acknowledged')", [f.s1.sheetId, f.pm]);
});

run("the week and pay groups: Monday to Saturday, a Sunday goes to the next period, office is not built yet", async () => {
  const { periodFor } = require("../src/lib/payRuns");
  assert.deepEqual(periodFor("site", "2026-03-04"), { startDate: "2026-03-02", endDate: "2026-03-07", payday: "2026-03-07" });
  assert.equal(periodFor("site", "2026-03-08").startDate, "2026-03-09");
  as(f.hr, "HR & Payroll Officer");
  assert.equal((await call("POST", "/build", { payGroup: "nonsense", periodStart: "2026-03-02" })).status, 400);
  assert.equal((await call("POST", "/build", { payGroup: "site", periodStart: "nope" })).status, 400);
});

run("build: each payslip equals payCalc on the attendance, with source ids, at each day's rate", async () => {
  as(f.hr, "HR & Payroll Officer");
  const res = await call("POST", "/build", { payGroup: "site", periodStart: "2026-03-04" });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  runId = res.body.run.runId;
  assert.equal(res.body.run.status, "Draft");
  assert.equal(res.body.run.startDate, "2026-03-02");
  const slip = (id) => res.body.payslips.find((p) => p.workerId === id);

  const expected1 = computeSlip({ days: [
    { date: "2026-03-02", projectId: f.pA, regularHours: 8, lateMinutes: 0, rateCentavos: 65000, rateKind: "daily" },
    { date: "2026-03-03", projectId: f.pA, regularHours: 8, lateMinutes: 0, rateCentavos: 65000, rateKind: "daily" },
    { date: "2026-03-03", projectId: f.pA, otHours: 2, rateCentavos: 65000, rateKind: "daily" },
    { date: "2026-03-04", projectId: f.pA, regularHours: 7, lateMinutes: 30, rateCentavos: 65000, rateKind: "daily" },
  ] });
  assert.equal(slip(f.w1).net, (expected1.netRoundedCentavos / 100).toFixed(2));
  assert.equal(slip(f.w1).gross, (expected1.grossCentavos / 100).toFixed(2));
  const regular = slip(f.w1).lines.filter((l) => l.kind === "regular");
  assert.equal(regular.length, 3);
  assert.ok(regular.every((l) => l.sourceType === "attendance_line" && l.sourceIds.length === 1));
  const eodLine = (await db.query("SELECT lineId FROM attendance_lines WHERE sheetId = $1 AND workerId = $2", [f.s1.sheetId, f.w1])).rows[0].lineid;
  assert.deepEqual(regular.find((l) => l.workDate === "2026-03-02").sourceIds, [eodLine]);

  // A rate change in the middle of the week: Tuesday at 600, Thursday at 700.
  assert.deepEqual(slip(f.w3).lines.filter((l) => l.kind === "regular").map((l) => l.amountCentavos), [60000, 70000]);
  // Flat weekly: one weekly line whatever the attendance, source = the rate.
  assert.deepEqual(slip(f.w2).lines.map((l) => [l.kind, l.sourceType, l.amountCentavos]), [["weekly", "weekly_rate", 150000]]);
  // A split day across two projects: two lines.
  assert.deepEqual(slip(f.w5).lines.filter((l) => l.kind === "regular").map((l) => [l.projectId, l.amountCentavos]).sort(), [[f.pA, 40625], [f.pB, 24375]].sort());
  // No rate, another pay group: no slip.
  assert.equal(slip(f.w4), undefined);
  assert.equal(slip(f.w7), undefined);
  // Every line (but the rounding) says where it came from.
  for (const p of res.body.payslips) for (const l of p.lines.filter((x) => x.kind !== "rounding")) assert.ok(l.sourceIds.length > 0 || l.sourceType === "manual", `${p.fullName} ${l.kind}`);
});

run("Week# = released site runs this year + 1, stored on the period; HR can change it in a Draft only", async () => {
  as(f.hr, "HR & Payroll Officer");
  const released = (await db.query(
    `SELECT COUNT(*)::int AS n FROM pay_runs r JOIN pay_periods p USING (periodId)
      WHERE p.payGroup = 'site' AND p.finalWorkerId IS NULL AND r.status IN ('Released', 'Paid') AND EXTRACT(YEAR FROM p.startDate) = 2026`
  )).rows[0].n;
  const first = await call("GET", `/${runId}`);
  assert.equal(first.body.run.weekNumber, released + 1);
  assert.equal((await db.query("SELECT weekNumber FROM pay_periods p JOIN pay_runs r USING (periodId) WHERE r.runId = $1", [runId])).rows[0].weeknumber, released + 1, "stored when built");
  assert.equal((await call("PATCH", `/${runId}/week-number`, { weekNumber: 0 })).status, 400);
  assert.equal((await call("PATCH", `/${runId}/week-number`, { weekNumber: "x" })).status, 400);
  const changed = await call("PATCH", `/${runId}/week-number`, { weekNumber: 12 });
  assert.equal(changed.status, 200, JSON.stringify(changed.body));
  assert.equal(changed.body.run.weekNumber, 12);
  const again = await call("POST", "/build", { payGroup: "site", periodStart: "2026-03-04" });
  assert.equal(again.body.run.weekNumber, 12, "a rebuild keeps what HR typed");
  const data = await require("../src/lib/payslipPdf").loadRunData(db, runId);
  assert.equal(data.run.weekNumber, 12);
  as(f.gm, "General Manager");
  assert.equal((await call("PATCH", `/${runId}/week-number`, { weekNumber: 3 })).status, 403);
  as(f.pm, "Project Manager");
  assert.equal((await call("PATCH", `/${runId}/week-number`, { weekNumber: 3 })).status, 403);
  const audited = await db.query("SELECT oldValue, newValue FROM audit_events WHERE action = 'pay_run_week_number_changed' AND entityId = $1", [runId]);
  assert.equal(audited.rowCount, 1);
  assert.equal(audited.rows[0].newvalue, "12");
});

run("warnings: no rate, needs HR review, sheets not acknowledged", async () => {
  as(f.hr, "HR & Payroll Officer");
  const r = await call("GET", `/${runId}`);
  const codes = r.body.warnings.map((w) => w.code);
  assert.ok(codes.includes("missing_rate") && codes.includes("needs_hr_review") && codes.includes("unacknowledged_sheets"), codes.join());
  assert.equal(r.body.warnings.find((w) => w.code === "missing_rate").items[0].fullName, "R2 Worker NoRate");
  assert.ok(!codes.includes("stale_attendance"));
});

run("building again gives the same slips; a manual line is kept and counted; removing it undoes it", async () => {
  as(f.hr, "HR & Payroll Officer");
  const before = (await call("GET", `/${runId}`)).body;
  const again = await call("POST", "/build", { payGroup: "site", periodStart: "2026-03-02" });
  assert.deepEqual(again.body.payslips.map((p) => [p.workerId, p.net]), before.payslips.map((p) => [p.workerId, p.net]));

  const p1 = again.body.payslips.find((p) => p.workerId === f.w1);
  assert.equal((await call("POST", `/${runId}/lines`, { payslipId: p1.payslipId, kind: "allowance", label: "Allowance", amount: "200", reason: "" })).status, 400, "a reason is required");
  const add = await call("POST", `/${runId}/lines`, { payslipId: p1.payslipId, kind: "allowance", label: "Allowance", amount: "200", reason: "Weekly allowance" });
  assert.equal(add.status, 201, JSON.stringify(add.body));
  const slip = add.body.payslips.find((p) => p.workerId === f.w1);
  assert.equal(Number(slip.gross), Number(p1.gross) + 200);
  let p1Id = slip.payslipId;
  const manual = slip.lines.find((l) => l.kind === "allowance");
  assert.equal(manual.sourceType, "manual");
  assert.equal(manual.reason, "Weekly allowance");
  // a rebuild keeps it (same line id)
  const rebuilt = await call("POST", "/build", { payGroup: "site", periodStart: "2026-03-02" });
  assert.equal(rebuilt.body.payslips.find((p) => p.workerId === f.w1).lines.find((l) => l.kind === "allowance").lineId, manual.lineId);
  p1Id = rebuilt.body.payslips.find((p) => p.workerId === f.w1).payslipId; // slips get new ids on every build
  assert.equal((await call("POST", `/${runId}/lines`, { payslipId: p1Id, kind: "allowance", label: "x", amount: "-5", reason: "r" })).status, 400, "only an adjustment can be negative");
  const neg = await call("POST", `/${runId}/lines`, { payslipId: p1Id, kind: "adjustment", label: "Correction", amount: "-50.50", reason: "Overpaid last week" });
  assert.equal(neg.status, 201);
  assert.equal(Number(neg.body.payslips.find((p) => p.workerId === f.w1).gross), Number(p1.gross) + 200 - 50.5);
  for (const l of [manual.lineId, neg.body.lineId]) assert.equal((await call("DELETE", `/${runId}/lines/${l}`)).status, 200);
  assert.equal((await call("GET", `/${runId}`)).body.payslips.find((p) => p.workerId === f.w1).net, p1.net);
  assert.ok((await db.query("SELECT 1 FROM audit_events WHERE entityId = $1 AND action = 'pay_run_line_added'", [runId])).rowCount >= 2);
});

run("attendance saved after the build makes the run stale: it cannot be submitted until it is built again", async () => {
  as(f.hr, "HR & Payroll Officer");
  const late = await sheet(f.pA, "2026-03-06", "EndOfDay", f.sm, [{ worker: f.w3, reg: 8, late: 0 }], { submittedAt: true });
  assert.ok((await call("GET", `/${runId}`)).body.warnings.some((w) => w.code === "stale_attendance"));
  const sub = await call("POST", `/${runId}/submit`);
  assert.equal(sub.status, 409);
  assert.match(sub.body.error, /built/);
  const rebuilt = await call("POST", "/build", { payGroup: "site", periodStart: "2026-03-02" });
  assert.ok(!rebuilt.body.warnings.some((w) => w.code === "stale_attendance"));
  assert.equal(rebuilt.body.payslips.find((p) => p.workerId === f.w3).lines.filter((l) => l.kind === "regular").length, 3);
  void late;
});

run("steps in the wrong order or by the wrong role are refused", async () => {
  as(f.hr, "HR & Payroll Officer");
  assert.equal((await call("POST", `/${runId}/approve`)).status, 403, "HR cannot approve");
  as(f.gm, "General Manager");
  assert.equal((await call("POST", `/${runId}/approve`)).status, 409, "a draft cannot be approved");
  assert.equal((await call("POST", `/${runId}/submit`)).status, 403, "the GM does not submit");
  assert.equal((await call("POST", "/build", { payGroup: "site", periodStart: "2026-03-02" })).status, 403);
  as(f.hr, "HR & Payroll Officer");
  assert.equal((await call("POST", `/${runId}/release`)).status, 409, "a draft cannot be released");
  assert.equal((await call("POST", `/${runId}/paid`)).status, 409);
  as(f.sm, "Site Manager");
  assert.equal((await call("GET", `/${runId}`)).status, 403, "no money for the Site Manager");
  assert.equal((await call("GET", "/")).status, 403);
});

run("submit, return with a comment, build again, submit, approve: each step is audited and notified", async () => {
  as(f.hr, "HR & Payroll Officer");
  assert.equal((await call("POST", `/${runId}/submit`)).body.run.status, "Submitted");
  assert.equal((await call("POST", `/${runId}/lines`, { payslipId: crypto.randomUUID(), kind: "allowance", label: "a", amount: "1", reason: "r" })).status, 409, "lines only in a Draft");
  as(f.gm, "General Manager");
  assert.equal((await call("POST", `/${runId}/return`, {})).status, 400, "a comment is required");
  const ret = await call("POST", `/${runId}/return`, { comment: "Check Worker One" });
  assert.equal(ret.body.run.status, "Returned");
  assert.equal(ret.body.run.returnComment, "Check Worker One");
  as(f.hr, "HR & Payroll Officer");
  assert.equal((await call("POST", `/${runId}/submit`)).status, 409, "a returned run is built again first");
  assert.equal((await call("POST", "/build", { payGroup: "site", periodStart: "2026-03-02" })).body.run.status, "Draft");
  await call("POST", `/${runId}/submit`);
  as(f.gm, "General Manager");
  const waiting = (await call("GET", "/")).body.runs.find((x) => x.runId === runId);
  assert.equal(waiting.status, "Submitted");
  assert.ok(waiting.warningCount >= 1, "the phone shows how many warnings a waiting run has");
  assert.deepEqual(Object.keys(waiting).filter((k) => /worker.*name|payslips|lines/i.test(k)), [], "no per-worker figures in the list");
  const ok = await call("POST", `/${runId}/approve`);
  assert.equal(ok.body.run.status, "Approved");
  as(f.hr, "HR & Payroll Officer");
  assert.equal((await call("POST", "/build", { payGroup: "site", periodStart: "2026-03-02" })).status, 409, "an approved run is not rebuilt");
  const listed = (await call("GET", "/")).body.runs.find((x) => x.runId === runId);
  assert.equal(listed.status, "Approved");
  assert.equal(listed.warningCount, undefined, "only runs waiting for approval carry a warning count");

  const who = async (type) => (await db.query("SELECT recipientId, message FROM notifications WHERE type = $1 AND relatedEntityId = $2", [type, runId])).rows;
  assert.ok((await who("PayRunSubmitted")).some((n) => n.recipientid === f.gm));
  assert.ok((await who("PayRunReturned")).some((n) => n.recipientid === f.hr));
  assert.ok((await who("PayRunApproved")).some((n) => n.recipientid === f.hr));
  const audited = (await db.query("SELECT action, oldValue, newValue FROM audit_events WHERE entityId = $1 AND field = 'status' ORDER BY occurredAt, eventId", [runId])).rows.map((r) => `${r.action}:${r.oldvalue}>${r.newvalue}`);
  assert.ok(audited.includes("pay_run_returned:Submitted>Returned") && audited.includes("pay_run_approved:Submitted>Approved"));
});

run("late attendance after approval waits as an adjustment and is paid on the next run, once", async () => {
  const { queueLateAttendance } = require("../src/lib/payAdjustments");
  const late = await sheet(f.pA, "2026-03-05", "EndOfDay", f.hr, [{ worker: f.w6, reg: 8, late: 0 }]);
  const lines = [{ lineId: late.lineIds[0], workerId: f.w6, present: true, regularHours: 8, otHours: null, lateMinutes: 0 }];
  const sheetInfo = { sheetId: late.sheetId, projectId: f.pA, workDate: "2026-03-05", visit: "EndOfDay" };
  assert.equal(await queueLateAttendance(db, sheetInfo, lines), 1);
  assert.equal(await queueLateAttendance(db, sheetInfo, lines), 0, "queued once");
  const pend = (await db.query("SELECT amountCentavos, sourceType, sourceId, consumedByPayslipId FROM pay_adjustments_pending WHERE workerId = $1", [f.w6])).rows;
  assert.equal(pend.length, 1);
  assert.equal(Number(pend[0].amountcentavos), 65000);
  assert.equal(pend[0].sourcetype, "late_arrival");
  // A sheet for a day whose run is not approved yet queues nothing.
  const open = await sheet(f.pA, "2026-03-12", "EndOfDay", f.hr, [{ worker: f.w6, reg: 8, late: 0 }]);
  assert.equal(await queueLateAttendance(db, { sheetId: open.sheetId, projectId: f.pA, workDate: "2026-03-12", visit: "EndOfDay" }, [{ lineId: open.lineIds[0], workerId: f.w6, present: true, regularHours: 8, otHours: null, lateMinutes: 0 }]), 0);

  as(f.hr, "HR & Payroll Officer");
  const next = await call("POST", "/build", { payGroup: "site", periodStart: "2026-03-09" });
  assert.equal(next.status, 201, JSON.stringify(next.body));
  const slip = next.body.payslips.find((p) => p.workerId === f.w6);
  const adj = slip.lines.find((l) => l.sourceType === "late_arrival");
  assert.equal(adj.amountCentavos, 65000);
  assert.ok(adj.sourceIds.includes(late.lineIds[0]), "traces back to the attendance line");
  // building it again does not pay it twice
  const again = await call("POST", "/build", { payGroup: "site", periodStart: "2026-03-09" });
  assert.equal(again.body.payslips.find((p) => p.workerId === f.w6).lines.filter((l) => l.sourceType === "late_arrival").length, 1);
  f.nextRun = next.body.run.runId;
});

run("a project manager sees their own lines and subtotal; net, deductions and other projects' lines only for people assigned to their project today", async () => {
  as(f.pm, "Project Manager");
  const r = await call("GET", `/${runId}`);
  assert.equal(r.status, 200);
  assert.ok(r.body.payslips.length > 0);
  for (const p of r.body.payslips) {
    // every worker of this fixture is assigned to project A today, so project A's manager sees the whole payslip
    assert.equal(p.fullView, true);
    assert.ok(p.net !== undefined && p.deductions !== undefined && p.gross !== undefined);
    assert.ok(p.lines.some((l) => l.projectId === f.pA));
  }
  const splitFull = r.body.payslips.find((p) => p.workerId === f.w5);
  assert.ok(splitFull.lines.some((l) => l.projectId === f.pB), "the other project's lines show for someone assigned here today");
  assert.equal(r.body.warnings.length, 0);
  assert.deepEqual(Object.keys(r.body.totals).sort(), ["deductions", "gross", "net", "share", "workers"]);
  const sumNet = r.body.payslips.reduce((t, p) => t + Math.round(Number(p.net) * 100), 0);
  assert.equal(Math.round(Number(r.body.totals.net) * 100), sumNet, "the totals add up the rows");
  const split = r.body.payslips.find((p) => p.workerId === f.w5);
  assert.equal(split.share, "406.25", "Worker Split's 5 hours at project A only");
  assert.ok(!r.body.payslips.some((p) => p.workerId === f.w6), "someone with lines only on the next run is not here");

  as(f.pm2, "Project Manager");
  const b = await call("GET", `/${runId}`);
  assert.deepEqual(b.body.payslips.map((p) => p.workerId), [f.w5]);
  const limited = b.body.payslips[0];
  assert.equal(limited.share, "243.75", "the subtotal of the lines on project B");
  // Worker Split is assigned to project A today, so project B's manager gets only B's lines and the subtotal.
  assert.equal(limited.fullView, false);
  for (const key of ["gross", "deductions", "net", "caBalanceAfter"]) assert.equal(limited[key], undefined, `${key} is not sent`);
  assert.ok(limited.lines.length > 0 && limited.lines.every((l) => l.projectId === f.pB));
  assert.equal(b.body.totals.net, "0.00");
  assert.equal(b.body.totals.share, "243.75");
  assert.ok(!JSON.stringify(b.body).includes(f.pA), "nothing from project A leaves in the response");
  const list = await call("GET", "/");
  assert.ok(list.body.runs.every((x) => x.share !== undefined && x.gross !== undefined && x.net !== undefined));
  assert.equal(list.body.runs.find((x) => x.runId === runId).net, "0.00");
  // Once Worker Split is assigned to project B today as well, project B's manager sees the whole payslip.
  await db.query("SAVEPOINT moved");
  await db.query("UPDATE worker_assignments SET toDate = '2026-01-02' WHERE workerId = $1 AND projectId = $2", [f.w5, f.pA]);
  await db.query("INSERT INTO worker_assignments (workerId, projectId, fromDate) VALUES ($1, $2, '2026-01-03')", [f.w5, f.pB]);
  const full = (await call("GET", `/${runId}`)).body.payslips[0];
  assert.equal(full.fullView, true);
  assert.ok(full.net !== undefined && full.deductions !== undefined);
  assert.ok(full.lines.some((l) => l.projectId === f.pA), "and the other project's lines");
  assert.notEqual((await call("GET", "/")).body.runs.find((x) => x.runId === runId).net, "0.00");
  await db.query("ROLLBACK TO SAVEPOINT moved");
  as(f.sm, "Site Manager");
  assert.equal((await call("GET", `/${runId}`)).status, 403);
  // A project manager with no work in the run
  const stranger = (await db.query("INSERT INTO users (name, fullname, email, supabaseUserId, role, status) VALUES ('pm3', 'pm3', 'pm3.r2test@gmail.com', gen_random_uuid(), 'Project Manager', 'Active') RETURNING userId")).rows[0].userid;
  as(stranger, "Project Manager");
  assert.equal((await call("GET", `/${runId}`)).status, 403);
});

run("release locks the payslips: the database refuses any change, and every step is audited", async () => {
  as(f.hr, "HR & Payroll Officer");
  const rel = await call("POST", `/${runId}/release`);
  assert.equal(rel.status, 200, JSON.stringify(rel.body));
  assert.equal(rel.body.run.status, "Released");
  assert.ok(rel.body.payslips.every((p) => p.locked));
  const notes = (await db.query("SELECT recipientId, message FROM notifications WHERE type = 'PayRunReleased' AND relatedEntityId = $1", [runId])).rows;
  assert.ok(notes.some((n) => n.recipientid === f.sm) && notes.some((n) => n.recipientid === f.pm), "site managers and project managers are told");
  assert.ok(notes.every((n) => !/\d+\.\d\d|₱|PHP/.test(n.message)), "no amounts in the message");

  const slip = rel.body.payslips[0];
  await refused("UPDATE payslips SET netCentavos = 1 WHERE payslipId = $1", [slip.payslipId], /released payslip cannot be changed/);
  await refused("UPDATE payslips SET locked = FALSE WHERE payslipId = $1", [slip.payslipId], /released payslip cannot be changed/);
  await refused("DELETE FROM payslips WHERE payslipId = $1", [slip.payslipId], /cannot be deleted/);
  await refused("UPDATE payslip_lines SET amountCentavos = 1 WHERE payslipId = $1", [slip.payslipId], /released payslip cannot be added, changed or deleted/);
  await refused("DELETE FROM payslip_lines WHERE payslipId = $1", [slip.payslipId], /released payslip/);
  await refused("INSERT INTO payslip_lines (payslipId, kind, label, amountCentavos, sourceType, reason) VALUES ($1, 'allowance', 'x', 100, 'manual', 'r')", [slip.payslipId], /released payslip/);
  await refused("TRUNCATE payslip_lines", [], /cannot be truncated|cannot truncate a table referenced/);
  await refused("UPDATE pay_runs SET status = 'Draft' WHERE runId = $1", [runId], /released pay run cannot be changed/);
  await refused("DELETE FROM pay_runs WHERE runId = $1", [runId], /cannot be deleted/);
  assert.equal((await call("POST", `/${runId}/release`)).status, 409, "released once");
});

run("a back-dated rate becomes adjustments for the next run, only the part not already queued", async () => {
  as(f.hr, "HR & Payroll Officer");
  const r1 = await call("POST", `/workers/${f.w1}/rates`, { amount: "700", effectiveDate: "2026-03-03", reason: "Raise approved" }, "/api/workforce");
  assert.equal(r1.status, 201, JSON.stringify(r1.body));
  assert.equal(r1.body.backdated, true);
  assert.equal(r1.body.queuedAdjustments, 4);
  const pend = async () => (await db.query("SELECT amountCentavos, workDate::text AS d FROM pay_adjustments_pending WHERE workerId = $1 AND sourceType = 'rate_backdate' ORDER BY createdAt, amountCentavos", [f.w1])).rows.map((x) => Number(x.amountcentavos));
  assert.equal((await pend()).reduce((a, b) => a + b, 0), 5000 + 1250 + 4375 - 312);

  const r2 = await call("POST", `/workers/${f.w1}/rates`, { amount: "750", effectiveDate: "2026-03-04", reason: "Second raise" }, "/api/workforce");
  assert.equal(r2.body.queuedAdjustments, 2, "only Wednesday changed again");
  assert.equal((await pend()).reduce((a, b) => a + b, 0), 5000 + 1250 + 4375 - 312 + 4375 - 313);

  // Not backdated: a rate from a later week queues nothing.
  const r3 = await call("POST", `/workers/${f.w1}/rates`, { amount: "800", effectiveDate: "2026-04-06", reason: "Later" }, "/api/workforce");
  assert.equal(r3.body.backdated, false);
  assert.equal(r3.body.queuedAdjustments, 0);

  const next = await call("POST", "/build", { payGroup: "site", periodStart: "2026-03-09" });
  const slip = next.body.payslips.find((p) => p.workerId === f.w1);
  const back = slip.lines.filter((l) => l.sourceType === "rate_backdate");
  assert.equal(back.length, 6);
  assert.ok(back.every((l) => l.sourceIds.length === 2 && l.reason.startsWith("Rate changed from")));
});

run("paying: one payslip at a time, a photo key is checked, the run is Paid when the last is", async () => {
  as(f.hr, "HR & Payroll Officer");
  const detail = (await call("GET", `/${runId}`)).body;
  const [first, ...rest] = detail.payslips;
  assert.equal((await call("POST", `/payslips/${first.payslipId}/paid`, { receivedPhotoKey: "../../etc/passwd" })).status, 400);
  assert.equal((await call("POST", `/payslips/${first.payslipId}/paid`, { receivedPhotoKey: "payslip-received/another-run/sheet.jpg" })).status, 400, "a photo of another run");
  // The received sheet photo goes through the upload checks: a real picture is kept, other bytes are refused.
  const up = async (bytes, type = "image/jpeg") => {
    const form = new FormData();
    form.append("photo", new Blob([bytes], { type }), "sheet.jpg");
    const r = await fetch(`http://127.0.0.1:${server.address().port}/api/pay-runs/payslips/${first.payslipId}/received-photo`, { method: "POST", body: form });
    return { status: r.status, body: await r.json() };
  };
  assert.equal((await up(Buffer.from("just text"))).status, 400);
  const good = await up(JPEG);
  assert.equal(good.status, 201, JSON.stringify(good.body));
  assert.ok(good.body.receivedPhotoKey.startsWith(`payslip-received/${runId}/`));
  as(f.pm, "Project Manager");
  assert.equal((await up(JPEG)).status, 403);
  as(f.hr, "HR & Payroll Officer");
  const one = await call("POST", `/payslips/${first.payslipId}/paid`, { receivedPhotoKey: good.body.receivedPhotoKey });
  assert.equal(one.status, 200, JSON.stringify(one.body));
  assert.equal(one.body.run.status, "Released");
  assert.ok(one.body.payslips.find((p) => p.payslipId === first.payslipId).paidAt);
  assert.match(one.body.payslips.find((p) => p.payslipId === first.payslipId).receivedPhotoUrl, /^https:\/\/signed\.example\.com\/payslip-received\//);
  assert.equal((await call("POST", `/payslips/${first.payslipId}/paid`)).status, 409, "already paid");
  // the database lets paidAt be set once and nothing else
  await refused("UPDATE payslips SET paidAt = NOW() + interval '1 day' WHERE payslipId = $1", [first.payslipId], /released payslip cannot be changed/);
  await refused("UPDATE payslips SET receivedPhotoKey = 'x' WHERE payslipId = $1", [first.payslipId], /released payslip cannot be changed/);
  const all = await call("POST", `/${runId}/paid`);
  assert.equal(all.body.run.status, "Paid");
  assert.equal(all.body.payslips.length, rest.length + 1);
  assert.ok(all.body.payslips.every((p) => p.paidAt));
  assert.equal((await call("POST", `/${runId}/paid`)).status, 409);
});

run("the printed papers: only for a released run, HR and GM (a PM only for their own site's received sheet)", async () => {
  const raw = async (url) => {
    const r = await fetch(`http://127.0.0.1:${server.address().port}/api/pay-runs${url}`);
    return { status: r.status, type: r.headers.get("content-type"), body: Buffer.from(await r.arrayBuffer()) };
  };
  const slipId = (await db.query("SELECT payslipId FROM payslips WHERE runId = $1 LIMIT 1", [runId])).rows[0].payslipid;
  as(f.hr, "HR & Payroll Officer");
  assert.equal((await raw(`/${f.nextRun}/payslips.pdf`)).status, 409, "a draft run cannot be printed");
  for (const url of [`/${runId}/payslips.pdf`, `/payslips/${slipId}.pdf`, `/${runId}/received/${f.pA}.pdf`, `/${runId}/cash-summary.pdf`]) {
    const r = await raw(url);
    assert.equal(r.status, 200, url);
    assert.equal(r.type, "application/pdf");
    assert.equal(r.body.subarray(0, 5).toString(), "%PDF-");
  }
  assert.equal((await raw(`/${runId}/received/${f.pB}.pdf`)).status, 404, "no one is paid on that site");
  // Worker Split has pay at both sites but is assigned to project A: A's sheet only, with the full net; the papers add up to the run.
  const detail = (await call("GET", `/${runId}`)).body;
  assert.deepEqual(detail.receivedSites.map((s) => s.projectId), [f.pA]);
  assert.equal(detail.receivedCheck.ok, true);
  assert.equal(detail.receivedCheck.runNet, detail.totals.net);
  assert.equal(detail.receivedCheck.sheets, detail.totals.net);
  assert.equal(detail.receivedCheck.cash, detail.totals.net);
  const data = await require("../src/lib/payslipPdf").loadRunData(db, runId);
  const split = data.slips.find((s) => s.worker.workerId === f.w5);
  assert.equal(split.site.projectId, f.pA);
  assert.ok(split.lines.some((l) => l.projectId === f.pB), "it does have pay lines on project B");
  assert.equal(require("../src/lib/payslipPdf").receivedRows(data, f.pB).length, 0, "and is not on project B's sheet");
  assert.ok((await db.query("SELECT 1 FROM audit_events WHERE entityId = $1 AND action = 'pay_run_pdf_printed'", [runId])).rowCount >= 4);
  as(f.gm, "General Manager");
  assert.equal((await raw(`/${runId}/cash-summary.pdf`)).status, 200);
  as(f.pm, "Project Manager");
  assert.equal((await raw(`/${runId}/received/${f.pA}.pdf`)).status, 200, "the PM of the site");
  assert.equal((await raw(`/${runId}/payslips.pdf`)).status, 403);
  assert.equal((await raw(`/${runId}/cash-summary.pdf`)).status, 403);
  assert.equal((await raw(`/payslips/${slipId}.pdf`)).status, 403);
  as(f.pm2, "Project Manager");
  assert.equal((await raw(`/${runId}/received/${f.pA}.pdf`)).status, 403, "another project's PM");
  as(f.sm, "Site Manager");
  assert.equal((await raw(`/${runId}/received/${f.pA}.pdf`)).status, 403);
});

run("the Excel export: HR and GM, any status; the totals row equals the run's totals", async () => {
  const ExcelJS = require("exceljs");
  const get = async (url) => {
    const r = await fetch(`http://127.0.0.1:${server.address().port}/api/pay-runs${url}`);
    return { status: r.status, type: r.headers.get("content-type"), body: Buffer.from(await r.arrayBuffer()) };
  };
  as(f.hr, "HR & Payroll Officer");
  const detail = (await call("GET", `/${runId}`)).body;
  const res = await get(`/${runId}/export.xlsx`);
  assert.equal(res.status, 200);
  assert.match(res.type, /spreadsheetml\.sheet/);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(res.body);
  const ws = wb.worksheets[0];
  assert.equal(ws.getRow(6).getCell(1).value, "Names");
  assert.equal(ws.getRow(6).getCell(23).value, "Pay (Round Off)");
  const totals = ws.getRow(7 + detail.payslips.length + 1);
  assert.equal(totals.getCell(1).value, "TOTAL");
  assert.equal(totals.getCell(17).value.toFixed(2), detail.totals.gross);
  assert.equal(totals.getCell(21).value.toFixed(2), detail.totals.deductions);
  assert.equal(totals.getCell(23).value.toFixed(2), detail.totals.net);
  assert.equal((await get(`/${f.nextRun}/export.xlsx`)).status, 200, "a draft can be compared too");
  as(f.gm, "General Manager");
  assert.equal((await get(`/${runId}/export.xlsx`)).status, 200);
  for (const [id, role] of [[f.pm, "Project Manager"], [f.sm, "Site Manager"]]) { as(id, role); assert.equal((await get(`/${runId}/export.xlsx`)).status, 403, role); }
});

run("teardown", async () => {
  await new Promise((r) => server.close(r));
  await db.query("ROLLBACK");
  await db.end();
});
