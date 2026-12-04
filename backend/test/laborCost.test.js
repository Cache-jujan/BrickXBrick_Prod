// X1: labor cost per project from released payroll. Local database, one rolled-back transaction.
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const express = require("express");
const { Client } = require("pg");
const { weekStart } = require("../src/lib/laborCost");

test("weekStart is the Monday of the week", () => {
  assert.equal(weekStart("2026-03-04"), "2026-03-02");
  assert.equal(weekStart("2026-03-08"), "2026-03-02");
  assert.equal(weekStart("2026-03-09"), "2026-03-09");
});

const run = process.env.DATABASE_URL ? test : test.skip;
let db; let server; let me; let f;
function stub(relative, exports) {
  const file = require.resolve(relative);
  require.cache[file] = { id: file, filename: file, loaded: true, exports };
}
const call = async (method, url, body) => {
  const res = await fetch(`http://127.0.0.1:${server.address().port}/api/labor-cost${url}`, { method, headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const type = res.headers.get("content-type") || "";
  return { status: res.status, type, body: type.includes("json") ? await res.json() : null };
};

run("setup", async () => {
  db = new Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  await db.query("BEGIN");
  stub("../src/lib/db", { query: (t, p) => db.query(t, p), withTransaction: async (fn) => fn(db) });
  stub("../src/middleware/auth", { requireAuth: (req, _res, next) => { req.user = me; next(); } });
  const app = express();
  app.use(express.json());
  app.use("/api/labor-cost", require("../src/routes/laborCost"));
  app.use((err, _req, res, _next) => res.status(err.status || 500).json({ error: err.message }));
  server = await new Promise((r) => { const s = http.createServer(app).listen(0, () => r(s)); });
  const user = async (name, role) => (await db.query(
    "INSERT INTO users (name, fullname, email, supabaseUserId, role, status) VALUES ($1::text, $1::text, $2, gen_random_uuid(), $3, 'Active') RETURNING userId", [name, `${name}.x1test@gmail.com`, role])).rows[0].userid;
  const gm = await user("gm.x1", "General Manager");
  const pm = await user("pm.x1", "Project Manager");
  const pm2 = await user("pm2.x1", "Project Manager");
  const sm = await user("sm.x1", "Site Manager");
  const project = async (name, pmId) => (await db.query(
    `INSERT INTO projects (name, clientName, startDate, budget, status, projectManagerId, siteManagerId, createdBy)
     VALUES ($1, 'Client', '2026-01-01', 1000, 'Active', $2, $3, $2) RETURNING projectId`, [name, pmId, sm])).rows[0].projectid;
  const pA = await project("X1 Project A", pm);
  const pB = await project("X1 Project B", pm2);
  const worker = async (name) => (await db.query("INSERT INTO workers (fullName, nickname, createdBy) VALUES ($1, 'N', $2) RETURNING workerId", [name, gm])).rows[0].workerid;
  const w1 = await worker("X1 Split Worker");
  const w2 = await worker("X1 Office Worker");
  const period = async (group, start, end) => (await db.query(
    "INSERT INTO pay_periods (payGroup, startDate, endDate, payday) VALUES ($1, $2, $3, $3) RETURNING periodId", [group, start, end])).rows[0].periodid;
  const runOf = async (periodId, status) => (await db.query(
    "INSERT INTO pay_runs (periodId, status, builtBy) VALUES ($1, $2, $3) RETURNING runId", [periodId, status, gm])).rows[0].runid;
  const slip = async (runId, worker) => (await db.query(
    "INSERT INTO payslips (runId, workerId, grossCentavos, deductionsCentavos, netCentavos) VALUES ($1, $2, 0, 0, 0) RETURNING payslipId", [runId, worker])).rows[0].payslipid;
  const line = (payslipId, kind, centavos, projectId, day) => db.query(
    "INSERT INTO payslip_lines (payslipId, kind, label, amountCentavos, projectId, workDate, sourceType, reason) VALUES ($1, $2::text, $2::text, $3, $4, $5, 'manual', 'test')",
    [payslipId, kind, centavos, projectId, day]);
  // Released week of 2 March: one worker split over two projects on the same day (5 h at A = 40000, 3 h at B = 24000), plus a 10000 allowance without a project.
  const released = await runOf(await period("site", "2026-03-02", "2026-03-07"), "Released");
  const s1 = await slip(released, w1);
  await line(s1, "regular", 40000, pA, "2026-03-02");
  await line(s1, "regular", 24000, pB, "2026-03-02");
  await line(s1, "allowance", 10000, null, null);
  await line(s1, "cash_advance", -5000, null, null); // a deduction is not labor
  // An office run (no project): all unallocated.
  const office = await runOf(await period("office", "2026-03-01", "2026-03-15"), "Paid");
  await line(await slip(office, w2), "regular", 300000, null, "2026-03-05");
  // A Draft and a Submitted week: must not count.
  const draft = await runOf(await period("site", "2026-03-09", "2026-03-14"), "Draft");
  await line(await slip(draft, w1), "regular", 99999900, pA, "2026-03-09");
  f = { gm, pm, pm2, sm, pA, pB };
  me = { id: gm, role: "General Manager", name: "GM" };
});

run("labor cost equals the released lines; the split day is divided; drafts and deductions do not count; unallocated is separate", async () => {
  const r = await call("GET", "?from=2026-03-01&to=2026-03-31");
  assert.equal(r.status, 200);
  const a = r.body.projects.find((p) => p.projectId === f.pA);
  const b = r.body.projects.find((p) => p.projectId === f.pB);
  assert.equal(a.actual, "400.00");
  assert.equal(b.actual, "240.00");
  assert.deepEqual(a.weeks, [{ weekStart: "2026-03-02", amount: "400.00" }]);
  assert.equal(r.body.unallocated, "3100.00", "allowance 100 + office 3000");
  assert.equal(r.body.total, "3740.00");
  const none = await call("GET", "?from=2026-04-01&to=2026-04-30");
  assert.equal(none.body.projects.length, 0);
});

run("a Project Manager sees only own projects, never unallocated pay", async () => {
  me = { id: f.pm, role: "Project Manager", name: "PM" };
  const r = await call("GET", "?from=2026-03-01&to=2026-03-31");
  assert.deepEqual(r.body.projects.map((p) => p.projectId), [f.pA]);
  assert.equal(r.body.unallocated, null);
  assert.equal(r.body.total, "400.00");
  me = { id: f.pm2, role: "Project Manager", name: "PM2" };
  assert.deepEqual((await call("GET", "?from=2026-03-01&to=2026-03-31")).body.projects.map((p) => p.projectId), [f.pB]);
});

run("Site Manager and others are refused; bad dates are a 400; the PDF downloads", async () => {
  me = { id: f.sm, role: "Site Manager", name: "SM" };
  assert.equal((await call("GET", "?from=2026-03-01&to=2026-03-31")).status, 403);
  assert.equal((await call("POST", "/pdf", { from: "2026-03-01", to: "2026-03-31" })).status, 403);
  me = { id: f.gm, role: "General Manager", name: "GM" };
  assert.equal((await call("GET", "?from=2026-03-31&to=2026-03-01")).status, 400);
  assert.equal((await call("GET", "")).status, 400);
  const pdf = await call("POST", "/pdf", { from: "2026-03-01", to: "2026-03-31" });
  assert.equal(pdf.status, 200);
  assert.match(pdf.type, /application\/pdf/);
});

run("contract margin uses payroll labor once a project has a released run, else the plan", async () => {
  const { getReportSummary } = require("../src/lib/reportSummary");
  for (const [p, amount] of [[f.pA, 100000], [f.pB, 50000]]) {
    await db.query(
      "INSERT INTO projectContracts (projectID, contractDate, ownerName, contractorName, contractAmount, createdBy) VALUES ($1, '2026-01-01', 'Owner', 'JJC-R', $2, $3)", [p, amount, f.gm]);
  }
  const q = (t, p) => db.query(t, p);
  const s = await getReportSummary(q, { projectIds: [f.pA], from: "2026-03-01", to: "2026-03-31" });
  const c = s.projects[0].contract;
  assert.equal(c.laborSource, "payroll");
  assert.equal(c.budgetedLabor, 400, "the project's labor cost equals its released payslip lines");
  // Before the run's period there is nothing released yet: back to the plan (no approved BOM here, so unknown).
  const early = await getReportSummary(q, { projectIds: [f.pA], from: "2026-01-01", to: "2026-02-01" });
  assert.equal(early.projects[0].contract.laborSource, "plan");
});

run("teardown", async () => { server.close(); await db.query("ROLLBACK"); await db.end(); });
