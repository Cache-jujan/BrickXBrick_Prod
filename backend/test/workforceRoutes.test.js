// W2: hire, rehire, transfer, separate, change rate: the real routes against the local database.
// Everything runs inside one transaction that is rolled back at the end, so nothing is left behind.
// Skipped without DATABASE_URL.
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
let db; let server; let me; let ids;

async function setup() {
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
  const router = require("../src/routes/workforce");
  const app = express();
  app.use(express.json());
  app.use("/api/workforce", router);
  app.use((err, _req, res, _next) => res.status(err.status || 500).json({ error: err.message, details: err.details }));
  server = await new Promise((r) => { const s = http.createServer(app).listen(0, () => r(s)); });

  const user = async (name, role) => (await db.query(
    "INSERT INTO users (name, fullname, email, supabaseUserId, role, status) VALUES ($1, $2, $3, gen_random_uuid(), $4, 'Active') RETURNING userId",
    [name, `${name} full`, `${name}.w2test@gmail.com`, role])).rows[0].userid;
  const hr = await user("hr.w2", "HR & Payroll Officer");
  const gm = await user("gm.w2", "General Manager");
  const sm1 = await user("sm1.w2", "Site Manager");
  const sm2 = await user("sm2.w2", "Site Manager");
  const project = async (name, sm, status = "Active") => (await db.query(
    `INSERT INTO projects (name, clientName, startDate, budget, status, projectManagerId, siteManagerId, createdBy)
     VALUES ($1, 'Client', '2026-01-01', 1000, $3, $4, $2, $4) RETURNING projectId`, [name, sm, status, gm])).rows[0].projectid;
  const pA = await project("Project A", sm1);
  const pB = await project("Project B", sm2);
  const pDone = await project("Project Done", sm2, "Completed");
  ids = { hr, gm, sm1, sm2, pA, pB, pDone };
  me = { id: hr, role: "HR & Payroll Officer", name: "HR" };
}

async function call(method, url, body) {
  const res = await fetch(`http://127.0.0.1:${server.address().port}/api/workforce${url}`, {
    method, headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}
const audits = async (workerId, action) => (await db.query(
  "SELECT * FROM audit_events WHERE entityId = $1 AND ($2::text IS NULL OR action = $2) ORDER BY occurredAt, eventId", [workerId, action || null])).rows;
const notifications = async (type) => (await db.query("SELECT recipientId, message FROM notifications WHERE type = $1", [type])).rows;

const HIRE = (over = {}) => ({
  fullName: "Worker A", nickname: "WA", payGroup: "site", position: "Carpenter", startDate: "2026-03-02", rate: "650",
  projectId: null, ...over,
});

run("setup", async () => { await setup(); });

run("hire: person, stint, rate and assignment in one go, an audit row each, and the rate is in centavos", async () => {
  const res = await call("POST", "/workers", HIRE({ projectId: ids.pA }));
  assert.equal(res.status, 201, JSON.stringify(res.body));
  assert.match(res.body.workerCode, /^W-\d{4,}$/);
  ids.w1 = res.body.workerId;
  const one = await call("GET", `/workers/${ids.w1}`);
  assert.equal(one.body.status, "active");
  assert.equal(one.body.stints[0].payGroup, "site");
  assert.equal(one.body.rates[0].dailyRateCentavos, 65000);
  assert.equal(one.body.rates[0].rate, "650.00");
  assert.equal(one.body.assignments[0].projectName, "Project A");
  assert.deepEqual((await audits(ids.w1)).map((a) => a.action).sort(), ["worker_assigned", "worker_hired", "worker_rate_set"]);
});

run("hire: the immersion pay group stores a weekly allowance; a closed project and a bad rate are refused", async () => {
  const imm = await call("POST", "/workers", HIRE({ fullName: "Student B", payGroup: "immersion", rate: "1500.50" }));
  assert.equal(imm.status, 201, JSON.stringify(imm.body));
  const one = await call("GET", `/workers/${imm.body.workerId}`);
  assert.equal(one.body.rates[0].rateKind, "weekly_allowance");
  assert.equal(one.body.rates[0].dailyRateCentavos, 150050);
  assert.equal((await call("POST", "/workers", HIRE({ projectId: ids.pDone }))).status, 409);
  assert.equal((await call("POST", "/workers", HIRE({ rate: "0" }))).status, 400);
  assert.equal((await call("POST", "/workers", HIRE({ payGroup: "casual" }))).status, 400);
});

run("hire: a second person with the same biometric code is refused and nothing is left half-saved", async () => {
  assert.equal((await call("POST", "/workers", HIRE({ fullName: "Bio One", biometricCode: "BIO-1" }))).status, 201);
  const before = (await db.query("SELECT COUNT(*)::int AS n FROM workers")).rows[0].n;
  const dup = await call("POST", "/workers", HIRE({ fullName: "Bio Two", biometricCode: "BIO-1" }));
  assert.equal(dup.status, 409, JSON.stringify(dup.body));
  assert.match(dup.body.error, /biometric/i);
  assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM workers")).rows[0].n, before);
});

run("similar: a close name is found; an unrelated one is not", async () => {
  const hit = await call("POST", "/workers/similar", { name: "Worker A" });
  assert.ok(hit.body.similar.some((s) => s.workerId === ids.w1));
  const long = (await call("POST", "/workers", HIRE({ fullName: "Juan Dela Cruz" }))).body.workerId;
  const typo = await call("POST", "/workers/similar", { name: "Juan Dela Kruz" });
  assert.ok(typo.body.similar.some((s) => s.workerId === long), "a typo still finds the person");
  const swapped = await call("POST", "/workers/similar", { name: "Juan Cruz" });
  assert.ok(swapped.body.similar.some((s) => s.workerId === long), "same first and last word finds the person");
  const none = await call("POST", "/workers/similar", { name: "Zzyzx Qwerty" });
  assert.equal(none.body.similar.length, 0);
  const viaQuery = await call("POST", "/workers/similar?name=Worker%20A");
  assert.equal(viaQuery.status, 200);
});

run("list: search by code, name and nickname; filters by status, pay group and project", async () => {
  const byName = await call("GET", "/workers?search=worker%20a");
  assert.ok(byName.body.workers.some((w) => w.workerId === ids.w1));
  const byNick = await call("GET", "/workers?search=WA");
  assert.ok(byNick.body.workers.some((w) => w.workerId === ids.w1));
  const byProject = await call("GET", `/workers?projectId=${ids.pA}`);
  assert.deepEqual(byProject.body.workers.map((w) => w.workerId), [ids.w1]);
  assert.equal((await call("GET", "/workers?payGroup=immersion")).body.workers.every((w) => w.payGroup === "immersion"), true);
  assert.equal((await call("GET", "/workers?status=nope")).status, 400);
  assert.equal((await call("GET", "/workers?search=%25")).body.workers.length, 0, "a % in the search is a letter, not a wildcard");
});

run("transfer: closes the old assignment the day before, opens the new one, tells both Site Managers", async () => {
  const res = await call("POST", `/workers/${ids.w1}/transfer`, { projectId: ids.pB, fromDate: "2026-03-16" });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const one = await call("GET", `/workers/${ids.w1}`);
  const [newer, older] = one.body.assignments;
  assert.deepEqual([newer.projectName, newer.fromDate, newer.toDate], ["Project B", "2026-03-16", null]);
  assert.deepEqual([older.projectName, older.fromDate, older.toDate], ["Project A", "2026-03-02", "2026-03-15"]);
  const n = await notifications("WorkerTransferred");
  assert.deepEqual(n.map((x) => x.recipientid).sort(), [ids.sm1, ids.sm2].sort());
  assert.ok((await audits(ids.w1, "worker_transferred")).length === 1);
});

run("transfer: refused on the day the current assignment started, to the same project, or to a closed project", async () => {
  assert.equal((await call("POST", `/workers/${ids.w1}/transfer`, { projectId: ids.pA, fromDate: "2026-03-16" })).status, 409);
  assert.equal((await call("POST", `/workers/${ids.w1}/transfer`, { projectId: ids.pB, fromDate: "2026-03-20" })).status, 409);
  assert.equal((await call("POST", `/workers/${ids.w1}/transfer`, { projectId: ids.pDone, fromDate: "2026-03-20" })).status, 409);
  const one = await call("GET", `/workers/${ids.w1}`);
  assert.equal(one.body.assignments.length, 2, "the refusals changed nothing");
});

run("rates: a new rate from a later day; the old one stays; one rate per day; reason required; first rate kind kept", async () => {
  const res = await call("POST", `/workers/${ids.w1}/rates`, { amount: "700.00", effectiveDate: "2026-04-01", reason: "Raise" });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  assert.equal(res.body.dailyRateCentavos, 70000);
  assert.equal(res.body.backdated, false);
  const one = await call("GET", `/workers/${ids.w1}`);
  assert.deepEqual(one.body.rates.map((r) => r.rate), ["700.00", "650.00"]);
  assert.equal((await call("POST", `/workers/${ids.w1}/rates`, { amount: "710", effectiveDate: "2026-04-01", reason: "Again" })).status, 409);
  assert.equal((await call("POST", `/workers/${ids.w1}/rates`, { amount: "710", effectiveDate: "2026-05-01" })).status, 400);
  const a = (await audits(ids.w1, "worker_rate_set")).find((x) => x.newvalue === "700");
  assert.deepEqual([a.field, a.oldvalue, a.newvalue, a.reason], ["rate", "650", "700", "Raise"]);
});

run("flat weekly pay: a third rate kind (a fixed amount a week) on hire, on a rate change and on rehire; bad kinds are refused", async () => {
  const hired = await call("POST", "/workers", HIRE({ fullName: "Worker Flat", rate: "1500", rateKind: "flat_weekly" }));
  assert.equal(hired.status, 201, JSON.stringify(hired.body));
  const one = await call("GET", `/workers/${hired.body.workerId}`);
  assert.equal(one.body.rates[0].rateKind, "flat_weekly");
  assert.equal(one.body.rates[0].dailyRateCentavos, 150000);
  // a rate change keeps the kind; it can also move a daily-rate person to flat weekly
  const same = await call("POST", `/workers/${hired.body.workerId}/rates`, { amount: "1600", effectiveDate: "2026-04-01", reason: "Raise" });
  assert.equal(same.body.rateKind, "flat_weekly");
  const daily = (await call("POST", "/workers", HIRE({ fullName: "Worker Daily Mover", rate: "650" }))).body.workerId;
  const moved = await call("POST", `/workers/${daily}/rates`, { amount: "3000", effectiveDate: "2026-06-01", reason: "Now flat pay", rateKind: "flat_weekly" });
  assert.equal(moved.status, 201, JSON.stringify(moved.body));
  assert.equal(moved.body.rateKind, "flat_weekly");
  assert.equal((await call("POST", `/workers/${daily}/rates`, { amount: "650", effectiveDate: "2026-07-01", reason: "Back", rateKind: "daily" })).body.rateKind, "daily");
  assert.equal((await call("POST", `/workers/${daily}/rates`, { amount: "650", effectiveDate: "2026-08-01", reason: "x", rateKind: "hourly" })).status, 400);
  // immersion is always a weekly allowance
  assert.equal((await call("POST", "/workers", HIRE({ fullName: "Student F", payGroup: "immersion", rate: "1500", rateKind: "flat_weekly" }))).status, 400);
  assert.equal((await call("POST", "/workers", HIRE({ fullName: "Worker Bad Kind", rateKind: "weekly_allowance" }))).status, 400);
  // the database allows exactly the three kinds
  await db.query("SAVEPOINT k");
  await assert.rejects(() => db.query("INSERT INTO worker_rates (workerId, rateKind, dailyRateCentavos, effectiveDate) VALUES ($1, 'hourly', 100, '2030-01-01')", [ids.w1]), /ratekind_check/);
  await db.query("ROLLBACK TO SAVEPOINT k");
  // rehire with a flat weekly amount
  const sep = await call("POST", `/workers/${hired.body.workerId}/separate`, { lastDay: "2026-05-01", reason: "Resigned" });
  assert.equal(sep.status, 200, JSON.stringify(sep.body));
  const back = await call("POST", `/workers/${hired.body.workerId}/rehire`, { payGroup: "site", startDate: "2026-06-01", rate: "1800", rateKind: "flat_weekly" });
  assert.equal(back.status, 201, JSON.stringify(back.body));
});

run("separate: closes the stint and assignment, marks the person separated, tells the Site Manager, leaves the crew", async () => {
  const bad = await call("POST", `/workers/${ids.w1}/separate`, { lastDay: "2026-02-01", reason: "Resigned" });
  assert.equal(bad.status, 409, "a last day before the start date");
  const res = await call("POST", `/workers/${ids.w1}/separate`, { lastDay: "2026-04-10", reason: "Resigned", note: "Moved to Manila" });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const one = await call("GET", `/workers/${ids.w1}`);
  assert.equal(one.body.status, "separated");
  assert.deepEqual([one.body.stints[0].endDate, one.body.stints[0].separationReason, one.body.stints[0].separationNote], ["2026-04-10", "Resigned", "Moved to Manila"]);
  assert.equal(one.body.assignments[0].toDate, "2026-04-10");
  const sep = await notifications("WorkerSeparated");
  assert.deepEqual(sep.map((x) => x.recipientid), [ids.sm2]);
  const { crewForProject } = require("../src/lib/workforce");
  assert.ok((await crewForProject(db, ids.pB, "2026-04-10")).some((m) => m.workerid === ids.w1), "still there on the last day");
  assert.ok(!(await crewForProject(db, ids.pB, "2026-04-11")).some((m) => m.workerid === ids.w1), "gone the next day");
  assert.equal((await call("POST", `/workers/${ids.w1}/separate`, { lastDay: "2026-04-12", reason: "Resigned" })).status, 409, "nothing left to end");
  assert.equal((await audits(ids.w1, "worker_separated")).length, 1);
});

run("rehire: refused while employed; after a separation it adds a second stint and keeps both", async () => {
  const w2 = (await call("POST", "/workers", HIRE({ fullName: "Still Here", startDate: "2026-01-05" }))).body.workerId;
  assert.equal((await call("POST", `/workers/${w2}/rehire`, { payGroup: "site", startDate: "2026-06-01", rate: "650" })).status, 409);
  assert.equal((await call("POST", `/workers/${ids.w1}/rehire`, { payGroup: "site", startDate: "2026-04-10", rate: "720" })).status, 409, "not after the last day");
  const res = await call("POST", `/workers/${ids.w1}/rehire`, { payGroup: "site", position: "Foreman", startDate: "2026-06-01", rate: "720", projectId: ids.pA });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  const one = await call("GET", `/workers/${ids.w1}`);
  assert.equal(one.body.status, "active");
  assert.equal(one.body.stints.length, 2);
  assert.deepEqual(one.body.stints.map((s) => s.startDate), ["2026-06-01", "2026-03-02"]);
  assert.equal(one.body.rates[0].rate, "720.00");
  assert.equal(one.body.assignments[0].projectName, "Project A");
  assert.equal((await call("POST", "/workers/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/rehire", { payGroup: "site", startDate: "2026-06-01", rate: "650" })).status, 404);
});

run("the General Manager reads the same data but cannot write", async () => {
  me = { id: ids.gm, role: "General Manager" };
  assert.equal((await call("GET", `/workers/${ids.w1}`)).status, 200);
  assert.equal((await call("POST", "/workers", HIRE())).status, 403);
  me = { id: ids.hr, role: "HR & Payroll Officer" };
});

run("teardown", async () => {
  server.close();
  await db.query("ROLLBACK");
  await db.end();
});
