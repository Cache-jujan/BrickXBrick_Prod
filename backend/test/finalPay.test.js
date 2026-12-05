// CA3: opening balances, final pay and write-off. Real routes on the local database inside one rolled-back transaction.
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
// Settings are changed in this process, not in system_settings: two test files writing the same row at the same time deadlock.
const settingsLib = require("../src/lib/payrollSettings");
const realGetSettings = settingsLib.getPayrollSettings;
const settingOverride = {};
settingsLib.getPayrollSettings = async (client) => ({ ...(await realGetSettings(client)), ...settingOverride });
let db; let server; let me; let f;

async function call(method, url, body, base = "/api/cash-advances") {
  const res = await fetch(`http://127.0.0.1:${server.address().port}${base}${url}`, { method, headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}
const as = (id, role) => { me = { id, role, name: role }; };
const balance = async (w) => Number((await db.query("SELECT COALESCE(SUM(amountCentavos), 0) AS b FROM cash_advance_ledger WHERE workerId = $1", [w])).rows[0].b);
async function attend(project, date, workers, recorder) {
  const checkin = (await db.query(
    `INSERT INTO daily_progress_checkins (clientSubmissionId, projectId, submittedBy, checkinDate, slot, capturedAt, siteStatus, summary)
     VALUES (gen_random_uuid(), $1, $2, $3, 'EndOfDay', NOW(), 'On Track', 'ok') RETURNING checkinId`, [project, recorder, date])).rows[0].checkinid;
  const sheet = (await db.query(
    `INSERT INTO attendance_sheets (clientSubmissionId, projectId, recordedBy, workDate, visit, checkinId, capturedAt, submittedAt)
     VALUES (gen_random_uuid(), $1, $2, $3, 'EndOfDay', $4, NOW(), clock_timestamp() - interval '1 hour') RETURNING sheetId`, [project, recorder, date, checkin])).rows[0].sheetid;
  for (const w of workers) await db.query("INSERT INTO attendance_lines (sheetId, workerId, present, regularHours, lateMinutes) VALUES ($1, $2, TRUE, 8, 0)", [sheet, w]);
  await db.query("INSERT INTO attendance_reviews (sheetId, reviewedBy, decision) VALUES ($1, $2, 'Acknowledged')", [sheet, f.pm]);
}
async function advance(worker, centavos) {
  const caId = (await db.query(
    `INSERT INTO cash_advances (workerId, requestedBy, requestedCentavos, status, approvedBy, approvedAt, approvedCentavos, releasedBy, releasedAt)
     VALUES ($1, $2, $3, 'Released', $2, NOW(), $3, $2, NOW()) RETURNING caId`, [worker, f.hr, centavos])).rows[0].caid;
  await db.query("INSERT INTO cash_advance_ledger (workerId, caId, kind, amountCentavos, reason, createdBy) VALUES ($1, $2, 'advance', $3, 'Released', $4)", [worker, caId, centavos, f.hr]);
}
async function finishRun(runId) {
  as(f.hr, "HR & Payroll Officer");
  assert.equal((await call("POST", `/${runId}/submit`, null, "/api/pay-runs")).status, 200);
  as(f.gm, "General Manager");
  assert.equal((await call("POST", `/${runId}/approve`, null, "/api/pay-runs")).status, 200);
  as(f.hr, "HR & Payroll Officer");
  const rel = await call("POST", `/${runId}/release`, null, "/api/pay-runs");
  assert.equal(rel.status, 200, JSON.stringify(rel.body));
  return rel.body;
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
  app.use("/api/cash-advances", require("../src/routes/cashAdvances"));
  app.use("/api/pay-runs", require("../src/routes/payRuns"));
  app.use("/api/workforce", require("../src/routes/workforce"));
  app.use((err, _req, res, _next) => res.status(err.status || 500).json({ error: err.message, details: err.details }));
  server = await new Promise((r) => { const s = http.createServer(app).listen(0, () => r(s)); });

  const user = async (name, role) => (await db.query(
    "INSERT INTO users (name, fullname, email, supabaseUserId, role, status) VALUES ($1, $2, $3, gen_random_uuid(), $4, 'Active') RETURNING userId",
    [name, `${name} full`, `${name}.ca3test@gmail.com`, role])).rows[0].userid;
  const hr = await user("hr.ca3", "HR & Payroll Officer");
  const gm = await user("gm.ca3", "General Manager");
  const pm = await user("pm.ca3", "Project Manager");
  const sm = await user("sm.ca3", "Site Manager");
  const project = (await db.query(
    `INSERT INTO projects (name, clientName, startDate, budget, status, projectManagerId, siteManagerId, createdBy)
     VALUES ('CA3 Project', 'Client', '2026-01-01', 1000, 'Active', $1, $2, $1) RETURNING projectId`, [pm, sm])).rows[0].projectid;
  const worker = async (name, end = null) => {
    const id = (await db.query("INSERT INTO workers (fullName, nickname, createdBy) VALUES ($1, 'N', $2) RETURNING workerId", [name, hr])).rows[0].workerid;
    await db.query("INSERT INTO employment_stints (workerId, payGroup, startDate, endDate, separationReason) VALUES ($1, 'site', '2026-04-27', $2, $3)", [id, end, end ? "Resigned" : null]);
    await db.query("INSERT INTO worker_rates (workerId, rateKind, dailyRateCentavos, effectiveDate) VALUES ($1, 'daily', 50000, '2026-01-01')", [id]);
    await db.query("INSERT INTO worker_assignments (workerId, projectId, fromDate) VALUES ($1, $2, '2026-04-27')", [id, project]);
    return id;
  };
  f = { hr, gm, pm, sm, project, left: await worker("CA3 Leaver", "2026-05-05"), stay: await worker("CA3 Stayer"), employed: await worker("CA3 Employed") };
});

run("opening balances: HR types them once per person; a repeat refuses the whole list; only HR; amounts are checked", async () => {
  as(f.gm, "General Manager");
  assert.equal((await call("POST", "/opening-balances", { balances: [{ workerId: f.stay, amount: 500 }] })).status, 403);
  as(f.hr, "HR & Payroll Officer");
  assert.equal((await call("POST", "/opening-balances", { balances: [] })).status, 400);
  assert.equal((await call("POST", "/opening-balances", { balances: [{ workerId: f.stay, amount: 0 }] })).status, 400);
  assert.equal((await call("POST", "/opening-balances", { balances: [{ workerId: f.stay, amount: 1.234 }] })).status, 400);
  assert.equal((await call("POST", "/opening-balances", { balances: [{ workerId: f.stay, amount: 100 }, { workerId: f.stay, amount: 200 }] })).status, 400, "twice on one list");
  const ok = await call("POST", "/opening-balances", { balances: [{ workerId: f.stay, amount: "2500.50" }, { workerId: f.employed, amount: 300 }] });
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  assert.equal(await balance(f.stay), 250050);
  const again = await call("POST", "/opening-balances", { balances: [{ workerId: f.left, amount: 100 }, { workerId: f.stay, amount: 100 }] });
  assert.equal(again.status, 409);
  assert.match(again.body.error, /already has an opening balance/);
  assert.equal(await balance(f.left), 0, "nothing of the refused list was saved");
  const list = await call("GET", "/opening-balances");
  const row = list.body.workers.find((w) => w.workerId === f.stay);
  assert.deepEqual([row.opening, row.balance], ["2500.50", "2500.50"]);
  assert.equal((await db.query("SELECT 1 FROM audit_events WHERE entityId = $1 AND action = 'cash_advance_opening_balance'", [f.stay])).rowCount, 1);
  await db.query("SAVEPOINT x");
  await assert.rejects(db.query("INSERT INTO cash_advance_ledger (workerId, kind, amountCentavos, reason) VALUES ($1, 'correction', 5, 'Opening balance from Excel')", [f.stay]), /uq_cash_ledger_opening/);
  await db.query("ROLLBACK TO SAVEPOINT x");
});

run("write-off: the General Manager only, with a reason, never more than owed", async () => {
  as(f.hr, "HR & Payroll Officer");
  assert.equal((await call("POST", `/worker/${f.stay}/write-off`, { amount: 100, reason: "x" })).status, 403);
  as(f.pm, "Project Manager");
  assert.equal((await call("POST", `/worker/${f.stay}/write-off`, { amount: 100, reason: "x" })).status, 403);
  as(f.gm, "General Manager");
  assert.equal((await call("POST", `/worker/${f.stay}/write-off`, { amount: 100 })).status, 400, "a reason is required");
  assert.equal((await call("POST", `/worker/${f.stay}/write-off`, { amount: 9999, reason: "Left without notice" })).status, 400, "more than owed");
  const ok = await call("POST", `/worker/${f.stay}/write-off`, { amount: "500.50", reason: "Left without notice" });
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  assert.equal(ok.body.balance, "2000.00");
  assert.equal(await balance(f.stay), 200000);
  const ledger = (await call("GET", `/worker/${f.stay}/ledger`)).body.entries;
  assert.deepEqual(ledger.map((e) => [e.kind, e.amount, e.reason]), [["write_off", "-500.50", "Left without notice"], ["correction", "2500.50", "Opening balance from Excel"]]);
  assert.equal((await db.query("SELECT 1 FROM audit_events WHERE entityId = $1 AND action = 'cash_advance_written_off' AND reason = 'Left without notice'", [f.stay])).rowCount, 1);
});

run("final pay: only after separation; takes up to the net, ignoring installments, and keeps the rest on the balance", async () => {
  as(f.hr, "HR & Payroll Officer");
  assert.equal((await call("POST", "/final", { workerId: f.employed }, "/api/pay-runs")).status, 409, "still employed");
  // 1,500 owed; two days at 500 = 1,000 net.
  await advance(f.left, 150000);
  await attend(f.project, "2026-04-28", [f.left], f.sm);
  await attend(f.project, "2026-05-05", [f.left], f.sm);
  const built = await call("POST", "/final", { workerId: f.left }, "/api/pay-runs");
  assert.equal(built.status, 201, JSON.stringify(built.body));
  assert.equal(built.body.run.kind, "final");
  assert.equal(built.body.run.startDate, "2026-04-27", "from the start of the stint: nothing was paid before");
  assert.equal(built.body.run.endDate, "2026-05-05", "to the last working day");
  assert.equal(built.body.payslips.length, 1);
  const slip = built.body.payslips[0];
  assert.equal(slip.gross, "1000.00");
  assert.equal(slip.lines.find((l) => l.kind === "cash_advance").amount, "1000.00");
  assert.equal(slip.net, "0.00");
  assert.equal(slip.caBalanceAfter, "500.00");
  assert.ok(built.body.warnings.some((w) => w.code === "ca_carried_forward"));
  assert.ok(!built.body.warnings.some((w) => w.code === "long_final_period"), "9 days is not more than two weeks");
  // building it again while it is a Draft rebuilds the same run
  const again = await call("POST", "/final", { workerId: f.left }, "/api/pay-runs");
  assert.equal(again.body.run.runId, built.body.run.runId);
  await finishRun(built.body.run.runId);
  assert.equal(await balance(f.left), 50000, "500 is kept on the ledger");
  assert.equal((await call("POST", "/final", { workerId: f.left }, "/api/pay-runs")).status, 409, "already released");
  const profile = await call("GET", `/workers/${f.left}`, null, "/api/workforce");
  assert.equal(profile.body.caBalance, "500.00");
  assert.deepEqual([profile.body.finalPay.status, profile.body.finalPay.runId], ["Released", built.body.run.runId]);
});

run("the weekly run for those days does not pay the person a second time", async () => {
  as(f.hr, "HR & Payroll Officer");
  const week = await call("POST", "/build", { payGroup: "site", periodStart: "2026-05-04" }, "/api/pay-runs");
  assert.equal(week.status, 201, JSON.stringify(week.body));
  assert.ok(!week.body.payslips.some((p) => p.workerId === f.left), "the leaver is on the final run only");
  assert.equal(week.body.run.kind, "regular");
});

run("a final run that covers more than two weeks pays every unpaid day and warns HR", async () => {
  as(f.hr, "HR & Payroll Officer");
  const id = (await db.query("INSERT INTO workers (fullName, nickname, createdBy) VALUES ('CA3 Long', 'N', $1) RETURNING workerId", [f.hr])).rows[0].workerid;
  await db.query("INSERT INTO employment_stints (workerId, payGroup, startDate, endDate, separationReason) VALUES ($1, 'site', '2026-04-27', '2026-05-20', 'Resigned')", [id]);
  await db.query("INSERT INTO worker_rates (workerId, rateKind, dailyRateCentavos, effectiveDate) VALUES ($1, 'daily', 50000, '2026-01-01')", [id]);
  await db.query("INSERT INTO worker_assignments (workerId, projectId, fromDate) VALUES ($1, $2, '2026-04-27')", [id, f.project]);
  await attend(f.project, "2026-04-29", [id], f.sm);
  await attend(f.project, "2026-05-19", [id], f.sm);
  const built = await call("POST", "/final", { workerId: id }, "/api/pay-runs");
  assert.equal(built.status, 201, JSON.stringify(built.body));
  assert.equal(built.body.payslips[0].gross, "1000.00", "both days are paid, three weeks apart");
  const warn = built.body.warnings.find((w) => w.code === "long_final_period");
  assert.ok(warn, "warned");
  assert.equal(warn.items[0].days, 24);
});

run("the floor setting also applies to a final run", async () => {
  settingOverride.ca_net_floor_pesos = 100;
  const gone = (await db.query("INSERT INTO workers (fullName, nickname, createdBy) VALUES ('CA3 Floor', 'N', $1) RETURNING workerId", [f.hr])).rows[0].workerid;
  await db.query("INSERT INTO employment_stints (workerId, payGroup, startDate, endDate, separationReason) VALUES ($1, 'site', '2026-05-11', '2026-05-12', 'Resigned')", [gone]);
  await db.query("INSERT INTO worker_rates (workerId, rateKind, dailyRateCentavos, effectiveDate) VALUES ($1, 'daily', 50000, '2026-01-01')", [gone]);
  await advance(gone, 150000);
  await attend(f.project, "2026-05-11", [gone], f.sm);
  await attend(f.project, "2026-05-12", [gone], f.sm);
  as(f.hr, "HR & Payroll Officer");
  const built = await call("POST", "/final", { workerId: gone }, "/api/pay-runs");
  assert.equal(built.status, 201, JSON.stringify(built.body));
  assert.equal(built.body.payslips[0].lines.find((l) => l.kind === "cash_advance").amount, "900.00");
  assert.equal(built.body.payslips[0].net, "100.00");
  delete settingOverride.ca_net_floor_pesos;
});

run("final pay and opening balances are not for a Project Manager or a Site Manager", async () => {
  for (const [id, role] of [[f.pm, "Project Manager"], [f.sm, "Site Manager"]]) {
    as(id, role);
    assert.equal((await call("POST", "/final", { workerId: f.left }, "/api/pay-runs")).status, 403, role);
    assert.equal((await call("GET", "/opening-balances")).status, 403, role);
  }
});

run("teardown", async () => { server.close(); await db.query("ROLLBACK"); await db.end(); });
