// D1: disputes, their state machine, corrections and the pay run that pays them. Real routes on the local database,
// inside one rolled-back transaction.
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const express = require("express");
const { Client } = require("pg");

function stub(relative, exports) {
  const file = require.resolve(relative);
  require.cache[file] = { id: file, filename: file, loaded: true, exports };
}
const run = process.env.DATABASE_URL ? test : test.skip;
let db; let server; let me; let f;

async function call(method, url, body, base = "/api/disputes") {
  const res = await fetch(`http://127.0.0.1:${server.address().port}${base}${url}`, { method, headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}
const as = (id, role) => { me = { id, role, name: role }; };
const HR = "HR & Payroll Officer"; const GM = "General Manager"; const PM = "Project Manager"; const SM = "Site Manager";
const states = async (id) => (await db.query("SELECT fromState, toState FROM dispute_events WHERE disputeId = $1 ORDER BY createdAt, eventId", [id])).rows.map((e) => `${e.fromstate || ""}>${e.tostate}`);
const notices = async (user, id) => (await db.query("SELECT type FROM notifications WHERE recipientId = $1 AND relatedEntityId = $2 ORDER BY createdAt", [user, id])).rows.map((r) => r.type);

async function attend(project, date, workers, recorder, hours = 8) {
  const checkin = (await db.query(
    `INSERT INTO daily_progress_checkins (clientSubmissionId, projectId, submittedBy, checkinDate, slot, capturedAt, siteStatus, summary)
     VALUES (gen_random_uuid(), $1, $2, $3, 'EndOfDay', NOW(), 'On Track', 'ok') RETURNING checkinId`, [project, recorder, date])).rows[0].checkinid;
  const sheet = (await db.query(
    `INSERT INTO attendance_sheets (clientSubmissionId, projectId, recordedBy, workDate, visit, checkinId, capturedAt, submittedAt)
     VALUES (gen_random_uuid(), $1, $2, $3, 'EndOfDay', $4, NOW(), clock_timestamp() - interval '1 hour') RETURNING sheetId`, [project, recorder, date, checkin])).rows[0].sheetid;
  for (const w of workers) await db.query("INSERT INTO attendance_lines (sheetId, workerId, present, regularHours, lateMinutes) VALUES ($1, $2, TRUE, $3, 0)", [sheet, w, hours]);
  await db.query("INSERT INTO attendance_reviews (sheetId, reviewedBy, decision) VALUES ($1, $2, 'Acknowledged')", [sheet, f.pm]);
  return sheet;
}
async function finishRun(runId) {
  as(f.hr, HR);
  assert.equal((await call("POST", `/${runId}/submit`, null, "/api/pay-runs")).status, 200);
  as(f.gm, GM);
  assert.equal((await call("POST", `/${runId}/approve`, null, "/api/pay-runs")).status, 200);
  as(f.hr, HR);
  const rel = await call("POST", `/${runId}/release`, null, "/api/pay-runs");
  assert.equal(rel.status, 200, JSON.stringify(rel.body));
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
  const app = express();
  app.use(express.json());
  app.use("/api/disputes", require("../src/routes/disputes"));
  app.use("/api/pay-runs", require("../src/routes/payRuns"));
  app.use("/api/sync", require("../src/routes/sync"));
  app.use((err, _req, res, _next) => res.status(err.status || 500).json({ error: err.message, details: err.details }));
  server = await new Promise((r) => { const s = http.createServer(app).listen(0, () => r(s)); });

  const user = async (name, role) => (await db.query(
    "INSERT INTO users (name, fullname, email, supabaseUserId, role, status) VALUES ($1, $2, $3, gen_random_uuid(), $4, 'Active') RETURNING userId",
    [name, `${name} full`, `${name}.d1test@gmail.com`, role])).rows[0].userid;
  const hr = await user("hr.d1", HR); const gm = await user("gm.d1", GM);
  const pm = await user("pm.d1", PM); const pm2 = await user("pm2.d1", PM);
  const sm = await user("sm.d1", SM); const sm2 = await user("sm2.d1", SM);
  const project = (await db.query(
    `INSERT INTO projects (name, clientName, startDate, budget, status, projectManagerId, siteManagerId, createdBy)
     VALUES ('D1 Lumbang', 'Client', '2026-01-01', 1000, 'Active', $1, $2, $1) RETURNING projectId`, [pm, sm])).rows[0].projectid;
  const other = (await db.query(
    `INSERT INTO projects (name, clientName, startDate, budget, status, projectManagerId, siteManagerId, createdBy)
     VALUES ('D1 Other', 'Client', '2026-01-01', 1000, 'Active', $1, $2, $1) RETURNING projectId`, [pm2, sm2])).rows[0].projectid;
  const worker = async (name, group, rate, kind = "daily") => {
    const id = (await db.query("INSERT INTO workers (fullName, nickname, createdBy) VALUES ($1, 'N', $2) RETURNING workerId", [name, hr])).rows[0].workerid;
    await db.query("INSERT INTO employment_stints (workerId, payGroup, startDate) VALUES ($1, $2, '2026-01-01')", [id, group]);
    await db.query("INSERT INTO worker_rates (workerId, rateKind, dailyRateCentavos, effectiveDate) VALUES ($1, $2, $3, '2026-01-01')", [id, kind, rate]);
    if (group === "site") await db.query("INSERT INTO worker_assignments (workerId, projectId, fromDate) VALUES ($1, $2, '2026-01-01')", [id, project]);
    return id;
  };
  f = {
    hr, gm, pm, pm2, sm, sm2, project, other,
    w: await worker("D1 Worker", "site", 65000), w2: await worker("D1 Worker Two", "site", 65000), w3: await worker("D1 Worker Three", "site", 65000), w4: await worker("D1 Worker Four", "site", 65000),
    flat: await worker("D1 Flat", "site", 150000, "flat_weekly"), office: await worker("D1 Office", "office", 40000),
    outsider: (await db.query("INSERT INTO workers (fullName, nickname, createdBy) VALUES ('D1 Outsider', 'N', $1) RETURNING workerId", [hr])).rows[0].workerid,
  };
  await db.query("INSERT INTO employment_stints (workerId, payGroup, startDate) VALUES ($1, 'site', '2026-01-01')", [f.outsider]);
  await db.query("INSERT INTO worker_assignments (workerId, projectId, fromDate) VALUES ($1, $2, '2026-01-01')", [f.outsider, other]);
  f.sheet1 = await attend(project, "2026-03-02", [f.w, f.w2, f.w3, f.w4], sm);
  await attend(project, "2026-03-03", [f.w, f.w2, f.w3, f.w4], sm);
});

run("filing: a Site Manager files for their crew; the General Manager and the wrong site are refused; HR files office staff", async () => {
  const body = { workerId: f.w, type: "Attendance", workDate: "2026-03-02", claimedHours: 12, claim: "He stayed to finish the slab" };
  as(f.gm, GM);
  assert.equal((await call("POST", "/", body)).status, 403, "the General Manager does not file");
  as(f.sm2, SM);
  assert.equal((await call("POST", "/", body)).status, 403, "another site's Site Manager");
  as(f.sm, SM);
  assert.equal((await call("POST", "/", { ...body, type: "Nope" })).status, 400);
  assert.equal((await call("POST", "/", { ...body, claimedHours: undefined })).status, 400, "hours are needed");
  assert.equal((await call("POST", "/", { ...body, workDate: "2999-01-01" })).status, 400, "not in the future");
  assert.equal((await call("POST", "/", { ...body, workerId: f.office })).status, 403, "office staff are filed by HR");
  assert.equal((await call("POST", "/", { ...body, workerId: f.outsider })).status, 403, "not on this Site Manager's project");
  const sub = "11111111-1111-4111-8111-111111111111";
  const ok = await call("POST", "/", { ...body, clientSubmissionId: sub });
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  assert.equal(ok.body.state, "PMVerification", "site hours go to the Project Manager first");
  assert.equal(ok.body.claimedHours, "12");
  assert.equal(ok.body.claimedAmount, undefined, "the Site Manager never gets an amount");
  assert.deepEqual(await states(ok.body.disputeId), [">Filed", "Filed>PMVerification"]);
  assert.deepEqual(await notices(f.pm, ok.body.disputeId), ["DisputeFiled"]);
  const line = (await db.query("SELECT attendanceLineId FROM disputes WHERE disputeId = $1", [ok.body.disputeId])).rows[0].attendancelineid;
  assert.ok(line, "pointing at the original line");
  const again = await call("POST", "/", { ...body, clientSubmissionId: sub });
  assert.equal(again.status, 200, "the same submission id gives the same dispute");
  assert.equal(again.body.disputeId, ok.body.disputeId);
  assert.equal((await call("POST", "/", body)).status, 409, "one open dispute per person, day and type");
  f.d1 = ok.body.disputeId;

  as(f.hr, HR);
  const off = await call("POST", "/", { workerId: f.office, type: "Pay", claim: "Short by two days", claimedAmount: "800.00" });
  assert.equal(off.status, 201, JSON.stringify(off.body));
  assert.equal(off.body.state, "WithHR", "pay and office disputes skip the Project Manager");
  assert.equal(off.body.claimedAmount, "800.00");
  f.dOffice = off.body.disputeId;

  as(f.pm, PM);
  const own = await call("POST", "/", { workerId: f.w2, type: "Late", workDate: "2026-03-02", claimedLateMinutes: 0, claim: "He was on time" });
  assert.equal(own.status, 201, JSON.stringify(own.body));
  assert.equal(own.body.state, "WithHR", "a Project Manager who files has already verified it");
});

run("the Project Manager answers; nobody else may; every refused change leaves the state alone", async () => {
  as(f.sm, SM);
  assert.equal((await call("POST", `/${f.d1}/transition`, { toState: "WithHR", comment: "ok", confirms: true })).status, 403, "the Site Manager cannot verify");
  as(f.pm2, PM);
  assert.equal((await call("POST", `/${f.d1}/transition`, { toState: "WithHR", comment: "ok", confirms: true })).status, 403, "another Project Manager cannot even see it");
  as(f.hr, HR);
  assert.equal((await call("POST", `/${f.d1}/transition`, { toState: "Upheld", comment: "x", correction: { deltaRegularHours: 4 } })).status, 409, "HR cannot skip the verification");
  as(f.pm, PM);
  assert.equal((await call("POST", `/${f.d1}/transition`, { toState: "WithHR", confirms: true })).status, 400, "a comment is needed");
  assert.equal((await call("POST", `/${f.d1}/transition`, { toState: "WithHR", comment: "ok" })).status, 400, "confirm or disagree");
  assert.equal((await call("POST", `/${f.d1}/transition`, { toState: "Denied", comment: "no", confirms: false })).status, 409, "only to HR");
  const ok = await call("POST", `/${f.d1}/transition`, { toState: "WithHR", comment: "Saw him at 6 pm", confirms: true });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.state, "WithHR");
  assert.equal(ok.body.pmConfirmed, true);
  assert.ok((await notices(f.hr, f.d1)).includes("DisputeFiled"), "HR is told");
  assert.ok((await notices(f.sm, f.d1)).includes("DisputeUpdated"), "the filer is told");
});

run("deny, escalate once, and the General Manager's decision is final", async () => {
  as(f.hr, HR);
  assert.equal((await call("POST", `/${f.d1}/transition`, { toState: "Denied" })).status, 400, "a denial needs a reason");
  const denied = await call("POST", `/${f.d1}/transition`, { toState: "Denied", comment: "Sheet says 8 hours and the photo agrees" });
  assert.equal(denied.status, 200);
  assert.equal(denied.body.decisionReason, "Sheet says 8 hours and the photo agrees");
  as(f.pm, PM);
  assert.equal((await call("POST", `/${f.d1}/transition`, { toState: "Escalated" })).status, 403, "the Project Manager cannot escalate");
  as(f.sm2, SM);
  assert.equal((await call("POST", `/${f.d1}/transition`, { toState: "Escalated" })).status, 403, "nor a stranger");
  as(f.sm, SM);
  const esc = await call("POST", `/${f.d1}/transition`, { toState: "Escalated", comment: "Please check the photos again" });
  assert.equal(esc.status, 200, JSON.stringify(esc.body));
  assert.equal(esc.body.escalatedOnce, true);
  assert.ok((await notices(f.gm, f.d1)).includes("DisputeEscalated"), "the GM is told");
  as(f.hr, HR);
  assert.equal((await call("POST", `/${f.d1}/transition`, { toState: "Denied", comment: "x" })).status, 403, "only the General Manager decides now");
  as(f.gm, GM);
  const final = await call("POST", `/${f.d1}/transition`, { toState: "Denied", comment: "Decision stands" });
  assert.equal(final.status, 200);
  assert.equal(final.body.state, "Denied");
  as(f.sm, SM);
  assert.equal((await call("POST", `/${f.d1}/transition`, { toState: "Escalated" })).status, 409, "escalation is once");
  as(f.hr, HR);
  assert.equal((await call("POST", `/${f.d1}/transition`, { toState: "Escalated" })).status, 409, "also not by HR");
  assert.deepEqual(await states(f.d1), [">Filed", "Filed>PMVerification", "PMVerification>WithHR", "WithHR>Denied", "Denied>Escalated", "Escalated>Denied"]);
});

run("upheld: +4 hours makes exactly one pending adjustment, the original line is untouched, the next payslip pays it and the release closes the dispute", async () => {
  // week 1 is paid first
  as(f.hr, HR);
  const week1 = await call("POST", "/build", { payGroup: "site", periodStart: "2026-03-02" }, "/api/pay-runs");
  assert.equal(week1.status, 201, JSON.stringify(week1.body));
  await finishRun(week1.body.run.runId);

  as(f.sm, SM);
  const filed = await call("POST", "/", { workerId: f.w3, type: "Attendance", workDate: "2026-03-03", claimedHours: 12, claim: "+4 hours, Lumbang" });
  const id = filed.body.disputeId;
  as(f.pm, PM);
  await call("POST", `/${id}/transition`, { toState: "WithHR", comment: "Confirmed", confirms: true });
  as(f.hr, HR);
  const est = await call("POST", `/${id}/estimate`, { deltaRegularHours: 4 });
  assert.equal(est.body.amount, "325.00", "4 hours at 650 a day");
  assert.equal((await call("POST", `/${id}/estimate`, { deltaRegularHours: 0 })).status, 400, "no hours");
  assert.equal((await call("POST", `/${id}/transition`, { toState: "Upheld", comment: "Foreman confirmed" })).status, 400, "an upheld hours dispute needs its correction");
  as(f.sm, SM);
  assert.equal((await call("POST", `/${id}/estimate`, { deltaRegularHours: 4 })).status, 403, "the Site Manager cannot price a correction");
  as(f.hr, HR);
  const before = (await db.query("SELECT regularHours FROM attendance_lines WHERE lineId = (SELECT attendanceLineId FROM disputes WHERE disputeId = $1)", [id])).rows[0].regularhours;
  const up = await call("POST", `/${id}/transition`, { toState: "Upheld", comment: "Foreman confirmed", correction: { deltaRegularHours: 4 } });
  assert.equal(up.status, 200, JSON.stringify(up.body));
  assert.equal(up.body.state, "Upheld");
  const adj = (await db.query("SELECT amountCentavos, sourceType, workDate::text AS d, projectId FROM pay_adjustments_pending WHERE workerId = $1", [f.w3])).rows;
  assert.equal(adj.length, 1, "exactly one pending adjustment");
  assert.deepEqual([Number(adj[0].amountcentavos), adj[0].sourcetype, adj[0].d, adj[0].projectid], [32500, "correction", "2026-03-03", f.project]);
  assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM attendance_corrections WHERE disputeId = $1", [id])).rows[0].n, 1);
  const after = (await db.query("SELECT regularHours FROM attendance_lines WHERE lineId = (SELECT attendanceLineId FROM disputes WHERE disputeId = $1)", [id])).rows[0].regularhours;
  assert.equal(after, before, "the original line is unchanged");
  assert.equal((await call("POST", `/${id}/transition`, { toState: "Upheld", comment: "again", correction: { deltaRegularHours: 4 } })).status, 409, "decided once");
  assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM pay_adjustments_pending WHERE workerId = $1", [f.w3])).rows[0].n, 1);

  // the Site Manager's history says 'corrected' with the reason
  const siteVisit = require("../src/lib/siteVisit");
  const mine = await siteVisit.loadMine({ id: f.sm, role: SM }, { from: "2026-03-02", to: "2026-03-08" }, { now: new Date("2026-03-09T00:00:00Z"), client: db });
  const line = mine.sheets.flatMap((s) => s.lines).find((l) => l.workerId === f.w3 && l.status === "corrected");
  assert.ok(line, "a corrected line");
  assert.equal(line.reviewReason, "Foreman confirmed");
  assert.equal(line.regularHours, 8, "the hours as recorded");
  assert.ok(!/\bPHP\b|peso|₱|rate/i.test(JSON.stringify(mine)), "no money in the Site Manager's history");

  // the next run pays it
  const week2 = await call("POST", "/build", { payGroup: "site", periodStart: "2026-03-09" }, "/api/pay-runs");
  assert.equal(week2.status, 201, JSON.stringify(week2.body));
  const slip = week2.body.payslips.find((p) => p.workerId === f.w3);
  const line2 = slip.lines.find((l) => l.sourceType === "correction");
  assert.ok(line2, "an adjustment line from the dispute");
  assert.equal(line2.amount, "325.00");
  assert.equal(line2.workDate, "2026-03-03");
  assert.equal((await db.query("SELECT state FROM disputes WHERE disputeId = $1", [id])).rows[0].state, "Upheld", "still open until the run is released");
  await finishRun(week2.body.run.runId);
  const closed = (await db.query("SELECT state, closedByRunId FROM disputes WHERE disputeId = $1", [id])).rows[0];
  assert.deepEqual([closed.state, closed.closedbyrunid], ["Closed", week2.body.run.runId]);
  assert.deepEqual((await states(id)).slice(-2), ["WithHR>Upheld", "Upheld>Closed"]);
  assert.ok((await notices(f.sm, id)).filter((t) => t === "DisputeUpdated").length >= 2, "the filer hears about the decision and the payment");
  f.paid = id;
});

run("late minutes and overtime are priced with the day's rate; a flat weekly person cannot have an hours correction", async () => {
  as(f.sm, SM);
  const late = await call("POST", "/", { workerId: f.w4, type: "Late", workDate: "2026-03-03", claimedLateMinutes: 0, claim: "Not late" });
  as(f.pm, PM);
  await call("POST", `/${late.body.disputeId}/transition`, { toState: "WithHR", comment: "ok", confirms: true });
  as(f.hr, HR);
  // 30 minutes less late than recorded = 30 x 650 / 480 = 40.63 added to pay
  const est = await call("POST", `/${late.body.disputeId}/estimate`, { deltaLateMinutes: -30 });
  assert.equal(est.body.amount, "40.63");
  assert.equal((await call("POST", `/${late.body.disputeId}/estimate`, { deltaOtHours: 2 })).body.amount, "162.50");
  const flat = await call("POST", "/", { workerId: f.flat, type: "Attendance", workDate: "2026-03-03", claimedHours: 8, claim: "Worked" });
  assert.equal(flat.status, 201, JSON.stringify(flat.body));
  assert.equal((await call("POST", `/${flat.body.disputeId}/estimate`, { deltaRegularHours: 8 })).status, 400, "paid as a whole week");
});

run("pay disputes add an adjustment; cash advance disputes change the ledger and close at once; a refund waits for a run", async () => {
  as(f.hr, HR);
  const up = await call("POST", `/${f.dOffice}/transition`, { toState: "Upheld", comment: "Two days were missing", correction: { amount: "800.00" } });
  assert.equal(up.status, 200, JSON.stringify(up.body));
  assert.deepEqual((await db.query("SELECT amountCentavos, sourceType, sourceId FROM pay_adjustments_pending WHERE workerId = $1", [f.office])).rows.map((r) => [Number(r.amountcentavos), r.sourcetype, r.sourceid]), [[80000, "correction", f.dOffice]]);

  await db.query("INSERT INTO cash_advance_ledger (workerId, kind, amountCentavos, reason, createdBy) VALUES ($1, 'correction', 100000, 'Opening balance from Excel', $2)", [f.w, f.hr]);
  const ca = await call("POST", "/", { workerId: f.w, type: "CashAdvance", claim: "I repaid 300 in cash", claimedAmount: "300" });
  assert.equal(ca.status, 201, JSON.stringify(ca.body));
  assert.equal((await call("POST", `/${ca.body.disputeId}/transition`, { toState: "Upheld", comment: "Receipt seen", correction: { amount: "-1500" } })).status, 400, "below zero");
  const fixed = await call("POST", `/${ca.body.disputeId}/transition`, { toState: "Upheld", comment: "Receipt seen", correction: { amount: "-300" } });
  assert.equal(fixed.status, 200, JSON.stringify(fixed.body));
  assert.equal(fixed.body.state, "Closed", "nothing for a pay run to pay");
  const bal = (await db.query("SELECT COALESCE(SUM(amountCentavos), 0)::bigint AS b FROM cash_advance_ledger WHERE workerId = $1", [f.w])).rows[0].b;
  assert.equal(Number(bal), 70000);
  assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM pay_adjustments_pending WHERE workerId = $1 AND sourceId = $2", [f.w, ca.body.disputeId])).rows[0].n, 0);

  const ca2 = await call("POST", "/", { workerId: f.w2, type: "CashAdvance", claim: "Deducted twice", claimedAmount: "200" });
  await db.query("INSERT INTO cash_advance_ledger (workerId, kind, amountCentavos, reason, createdBy) VALUES ($1, 'correction', 50000, 'Opening balance from Excel', $2)", [f.w2, f.hr]);
  const refund = await call("POST", `/${ca2.body.disputeId}/transition`, { toState: "Upheld", comment: "Twice", correction: { amount: "-200", refund: "200" } });
  assert.equal(refund.body.state, "Upheld", "the refund is paid by the next run");
  assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM pay_adjustments_pending WHERE workerId = $1 AND sourceId = $2 AND amountCentavos = 20000", [f.w2, ca2.body.disputeId])).rows[0].n, 1);
});

run("who sees what: the queue by role, no money for the Site Manager, detail of someone else's dispute is refused", async () => {
  as(f.sm, SM);
  const mine = await call("GET", "/");
  assert.equal(mine.status, 200);
  assert.ok(mine.body.disputes.length >= 3 && mine.body.disputes.every((d) => d.filedBy === f.sm));
  assert.ok(!/claimedAmount/.test(JSON.stringify(mine.body)), "no amount in a Site Manager's list");
  const detail = await call("GET", `/${f.paid}`);
  assert.equal(detail.status, 200);
  assert.ok(detail.body.original.line, "the original hours");
  assert.equal(detail.body.original.caBalance, undefined);
  assert.equal(detail.body.original.payslipLines, undefined);
  assert.ok(!/claimedAmount|caBalance/.test(JSON.stringify(detail.body)));
  as(f.sm2, SM);
  assert.equal((await call("GET", `/${f.paid}`)).status, 403);
  as(f.pm, PM);
  const pmList = await call("GET", "/");
  assert.ok(pmList.body.disputes.length > 0 && pmList.body.disputes.every((d) => d.projectId === f.project), "own projects only");
  assert.equal((await call("GET", `/${f.dOffice}`)).status, 403, "an office dispute has no project");
  as(f.pm2, PM);
  assert.equal((await call("GET", "/")).body.disputes.length, 0);
  assert.equal((await call("GET", `/${f.paid}`)).status, 403);
  as(f.hr, HR);
  const all = await call("GET", "/?state=Closed");
  assert.ok(all.body.disputes.some((d) => d.disputeId === f.paid));
  assert.equal((await call("GET", "/?state=Nope")).status, 400);
  const full = await call("GET", `/${f.dOffice}`);
  assert.equal(full.body.claimedAmount, "800.00");
  assert.equal(full.body.original.caBalance, "0.00");
  as(f.gm, GM);
  assert.equal((await call("GET", "/")).status, 200);
  assert.equal((await call("GET", `/worker/${f.w}`)).status, 200);
  as(f.pm, PM);
  assert.equal((await call("GET", `/worker/${f.w}`)).status, 403);
});

run("a dispute filed offline arrives through /api/sync once, and a wrong-crew one is rejected for good", async () => {
  as(f.sm, SM);
  const id = "22222222-2222-4222-8222-222222222222";
  const item = { uuid: id, type: "dispute", data: { workerId: f.w4, type: "Overtime", workDate: "2026-03-02", claimedOtHours: 2, claim: "Stayed late" } };
  const first = await call("POST", "/", { items: [item] }, "/api/sync");
  assert.deepEqual(first.body.syncedIds, [id], JSON.stringify(first.body));
  const again = await call("POST", "/", { items: [item] }, "/api/sync");
  assert.deepEqual(again.body.syncedIds, [id], "a replay reports synced");
  assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM disputes WHERE clientSubmissionId = $1", [id])).rows[0].n, 1, "filed once");
  const bad = await call("POST", "/", { items: [{ uuid: "33333333-3333-4333-8333-333333333333", type: "dispute", data: { ...item.data, workerId: f.outsider } }] }, "/api/sync");
  assert.equal(bad.body.rejected[0].code, "NOT_YOUR_CREW");
  as(f.hr, HR);
  assert.equal((await call("POST", "/", { items: [item] }, "/api/sync")).body.rejected[0].code, "WRONG_ROLE");
});

run("the history cannot be rewritten: events, corrections and claims are insert-only in the database", async () => {
  const refused = async (sql, params, re) => {
    await db.query("SAVEPOINT x");
    await assert.rejects(db.query(sql, params), re);
    await db.query("ROLLBACK TO SAVEPOINT x");
  };
  await refused("UPDATE dispute_events SET comment = 'x' WHERE disputeId = $1", [f.paid], /insert-only/);
  await refused("DELETE FROM dispute_events WHERE disputeId = $1", [f.paid], /insert-only/);
  await refused("UPDATE attendance_corrections SET reason = 'x' WHERE disputeId = $1", [f.paid], /insert-only/);
  await refused("DELETE FROM attendance_corrections WHERE disputeId = $1", [f.paid], /insert-only/);
  await refused("UPDATE disputes SET claim = 'something else' WHERE disputeId = $1", [f.paid], /claim of a dispute cannot be changed/);
  await refused("DELETE FROM disputes WHERE disputeId = $1", [f.paid], /cannot be deleted/);
  await refused("TRUNCATE dispute_events", [], /insert-only/);
  await refused("UPDATE attendance_lines SET regularHours = 1 WHERE sheetId = $1", [f.sheet1], /insert-only/);
});

run("teardown", async () => { server.close(); await db.query("ROLLBACK"); await db.end(); });
