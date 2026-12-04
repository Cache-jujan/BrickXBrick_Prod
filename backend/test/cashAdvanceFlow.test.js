// CA2: request, approve, release. Real routes on the local database inside one rolled-back transaction.
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const express = require("express");
const { Client } = require("pg");
const { JPEG } = require("./helpers/realFiles");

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
const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

async function call(method, url, body) {
  const res = await fetch(`http://127.0.0.1:${server.address().port}/api/cash-advances${url}`, { method, headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}
const as = (id, role) => { me = { id, role, name: role }; };
async function todayName() {
  const r = await db.query("SELECT TRIM(TO_CHAR(NOW() AT TIME ZONE 'Asia/Manila', 'Day')) AS d");
  return r.rows[0].d;
}
async function setCaDay(day) {
  settingOverride.ca_day = day;
}
const balance = async (w) => Number((await db.query("SELECT COALESCE(SUM(amountCentavos), 0) AS b FROM cash_advance_ledger WHERE workerId = $1", [w])).rows[0].b);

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
  stub("../src/lib/r2", { ...realR2, uploadBuffer: async (_b, o) => `https://pub.example.com/${o.keyPrefix}/abc.jpg`, keyFromPublicUrl: (u) => u.replace("https://pub.example.com/", "") });
  const app = express();
  app.use(express.json());
  app.use("/api/cash-advances", require("../src/routes/cashAdvances"));
  app.use((err, _req, res, _next) => res.status(err.status || 500).json({ error: err.message, details: err.details }));
  server = await new Promise((r) => { const s = http.createServer(app).listen(0, () => r(s)); });

  const user = async (name, role) => (await db.query(
    "INSERT INTO users (name, fullname, email, supabaseUserId, role, status) VALUES ($1, $2, $3, gen_random_uuid(), $4, 'Active') RETURNING userId",
    [name, `${name} full`, `${name}.ca2test@gmail.com`, role])).rows[0].userid;
  const hr = await user("hr.ca2", "HR & Payroll Officer");
  const gm = await user("gm.ca2", "General Manager");
  const pm = await user("pm.ca2", "Project Manager");
  const pm2 = await user("pm2.ca2", "Project Manager");
  const sm = await user("sm.ca2", "Site Manager");
  const sm2 = await user("sm2.ca2", "Site Manager");
  const project = async (name, pmId, smId) => (await db.query(
    `INSERT INTO projects (name, clientName, startDate, budget, status, projectManagerId, siteManagerId, createdBy)
     VALUES ($1, 'Client', '2026-01-01', 1000, 'Active', $2, $3, $2) RETURNING projectId`, [name, pmId, smId])).rows[0].projectid;
  const pA = await project("CA2 A", pm, sm);
  const pB = await project("CA2 B", pm2, sm2);
  const worker = async (name, group, projectId) => {
    const id = (await db.query("INSERT INTO workers (fullName, nickname, createdBy) VALUES ($1, 'N', $2) RETURNING workerId", [name, hr])).rows[0].workerid;
    await db.query("INSERT INTO employment_stints (workerId, payGroup, startDate) VALUES ($1, $2, '2026-01-01')", [id, group]);
    if (projectId) await db.query("INSERT INTO worker_assignments (workerId, projectId, fromDate) VALUES ($1, $2, '2026-01-01')", [id, projectId]);
    return id;
  };
  f = { hr, gm, pm, pm2, sm, sm2, pA, pB, a: await worker("CA2 Worker A", "site", pA), b: await worker("CA2 Worker B", "site", pB), office: await worker("CA2 Office", "office", null) };
  f.gone = await worker("CA2 Gone", "site", pA);
  await db.query("UPDATE employment_stints SET endDate = '2026-02-01' WHERE workerId = $1", [f.gone]);
});

run("a Site Manager requests for their own project's worker; the PM of that project is told; a day other than the CA day needs a note", async () => {
  const today = await todayName();
  await setCaDay(WEEKDAYS.find((d) => d !== today));
  as(f.sm, "Site Manager");
  const noNote = await call("POST", "/", { workerId: f.a, projectId: f.pA, amount: 1000 });
  assert.equal(noNote.status, 400, "off the CA day a note is required");
  const ok = await call("POST", "/", { workerId: f.a, projectId: f.pA, amount: "1000", note: "Medicine for the family" });
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  assert.equal(ok.body.status, "Requested");
  assert.equal(ok.body.requested, "1000.00");
  assert.ok(!("approved" in ok.body) && !("balance" in ok.body), "a Site Manager's view has no approved amount or balance");
  f.req1 = ok.body.caId;
  const told = (await db.query("SELECT recipientId FROM notifications WHERE type = 'CashAdvanceRequested' AND relatedEntityId = $1", [f.req1])).rows;
  assert.deepEqual(told.map((n) => n.recipientid), [f.pm]);
  // on the CA day no note is needed
  if (WEEKDAYS.includes(today)) {
    await setCaDay(today);
    assert.equal((await call("POST", "/", { workerId: f.a, projectId: f.pA, amount: 500 })).status, 201);
  }
  assert.equal((await call("POST", "/", { workerId: f.a, projectId: f.pA, amount: 0, note: "x" })).status, 400);
  assert.equal((await call("POST", "/", { workerId: f.a, projectId: f.pA, amount: 1.234, note: "x" })).status, 400);
});

run("scoping: another Site Manager, HR for site workers, an unemployed worker, and a worker of another project are refused", async () => {
  as(f.sm2, "Site Manager");
  assert.equal((await call("POST", "/", { workerId: f.a, projectId: f.pA, amount: 100, note: "x" })).status, 403, "not your project");
  assert.equal((await call("POST", "/", { workerId: f.a, projectId: f.pB, amount: 100, note: "x" })).status, 403, "the worker is not on your project");
  as(f.hr, "HR & Payroll Officer");
  assert.equal((await call("POST", "/", { workerId: f.a, projectId: f.pA, amount: 100, note: "x" })).status, 403, "HR files for office staff only");
  as(f.sm, "Site Manager");
  assert.equal((await call("POST", "/", { workerId: f.gone, projectId: f.pA, amount: 100, note: "x" })).status, 409, "not employed now");
  as(f.gm, "General Manager");
  assert.equal((await call("POST", "/", { workerId: f.a, projectId: f.pA, amount: 100, note: "x" })).status, 403, "the GM does not file");
});

run("approving: only the PM of the project or the GM; the amount can be lowered, not raised; an installment is kept", async () => {
  as(f.pm2, "Project Manager");
  assert.equal((await call("POST", `/${f.req1}/approve`)).status, 403, "another project's PM");
  assert.equal((await call("POST", `/${f.req1}/reject`, { reason: "no" })).status, 403);
  as(f.sm, "Site Manager");
  assert.equal((await call("POST", `/${f.req1}/approve`)).status, 403, "a Site Manager cannot approve");
  as(f.pm, "Project Manager");
  assert.equal((await call("POST", `/${f.req1}/approve`, { amount: 1500 })).status, 400, "not more than requested");
  assert.equal((await call("POST", `/${f.req1}/approve`, { amount: 800, installment: 900 })).status, 400, "installment over the amount");
  const pending = await call("GET", "/pending");
  assert.deepEqual(pending.body.requests.map((r) => r.caId).includes(f.req1), true);
  const ok = await call("POST", `/${f.req1}/approve`, { amount: 800, installment: 400 });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.deepEqual([ok.body.status, ok.body.approved, ok.body.installment], ["Approved", "800.00", "400.00"]);
  assert.equal((await call("POST", `/${f.req1}/approve`)).status, 409, "already decided");
  const told = (await db.query("SELECT recipientId FROM notifications WHERE type = 'CashAdvanceApproved' AND relatedEntityId = $1", [f.req1])).rows.map((n) => n.recipientid);
  assert.ok(told.includes(f.sm) && told.includes(f.hr));
  assert.ok((await db.query("SELECT 1 FROM audit_events WHERE entityId = $1 AND action = 'cash_advance_approved' AND reason IS NULL", [f.req1])).rowCount === 1);
});

run("a request a PM files is approved as it is sent and goes straight to HR", async () => {
  as(f.pm, "Project Manager");
  const res = await call("POST", "/", { workerId: f.a, projectId: f.pA, amount: 300, note: "Fare" });
  assert.equal(res.status, 201);
  assert.equal(res.body.status, "Approved");
  assert.equal(res.body.approved, "300.00");
  f.pmFiled = res.body.caId;
  assert.equal((await db.query("SELECT approvedBy FROM cash_advances WHERE caId = $1", [f.pmFiled])).rows[0].approvedby, f.pm);
  assert.equal((await call("POST", "/", { workerId: f.b, projectId: f.pB, amount: 300, note: "x" })).status, 403, "only for their own project");
  assert.equal((await db.query("SELECT 1 FROM notifications WHERE type = 'CashAdvanceApproved' AND relatedEntityId = $1 AND recipientId = $2", [f.pmFiled, f.hr])).rowCount, 1);
});

run("office and OJT staff: HR files, the General Manager approves, and a PM cannot", async () => {
  as(f.hr, "HR & Payroll Officer");
  const res = await call("POST", "/", { workerId: f.office, amount: 2000, note: "Rent" });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  assert.equal(res.body.status, "Requested");
  assert.equal(res.body.projectId, null);
  const told = (await db.query("SELECT recipientId FROM notifications WHERE type = 'CashAdvanceRequested' AND relatedEntityId = $1", [res.body.caId])).rows.map((n) => n.recipientid);
  assert.ok(told.includes(f.gm));
  as(f.pm, "Project Manager");
  assert.equal((await call("POST", `/${res.body.caId}/approve`)).status, 403);
  assert.equal((await call("GET", "/pending")).body.requests.some((r) => r.caId === res.body.caId), false);
  as(f.gm, "General Manager");
  assert.equal((await call("GET", "/pending")).body.requests.some((r) => r.caId === res.body.caId), true);
  assert.equal((await call("POST", `/${res.body.caId}/reject`, {})).status, 400, "a reason is required");
  const rej = await call("POST", `/${res.body.caId}/reject`, { reason: "Too much this month" });
  assert.equal(rej.body.status, "Rejected");
  assert.equal(rej.body.rejectReason, "Too much this month");
  f.officeReq = res.body.caId;
  // a rejected request can be asked for again
  as(f.hr, "HR & Payroll Officer");
  assert.equal((await call("POST", "/", { workerId: f.office, amount: 1000, note: "Rent, smaller" })).status, 201);
});

run("the requester can withdraw a waiting request, nobody else", async () => {
  as(f.sm, "Site Manager");
  const r = await call("POST", "/", { workerId: f.a, projectId: f.pA, amount: 200, note: "x" });
  as(f.sm2, "Site Manager");
  assert.equal((await call("POST", `/${r.body.caId}/cancel`)).status, 403);
  as(f.sm, "Site Manager");
  assert.equal((await call("POST", `/${r.body.caId}/cancel`)).body.status, "Cancelled");
  assert.equal((await call("POST", `/${r.body.caId}/cancel`)).status, 409);
});

run("release (HR): one 'advance' ledger row for the approved amount, once; the Site Manager is told; a slip photo is checked", async () => {
  as(f.pm, "Project Manager");
  assert.equal((await call("POST", `/${f.req1}/release`)).status, 403, "only HR releases");
  as(f.hr, "HR & Payroll Officer");
  assert.equal((await call("POST", `/${f.req1}/release`, { slipPhotoKey: "cash-advance-slip/other/x.jpg" })).status, 400);
  const before = await balance(f.a);
  const rel = await call("POST", `/${f.req1}/release`, { slipPhotoKey: `cash-advance-slip/${f.req1}/abc.jpg` });
  assert.equal(rel.status, 200, JSON.stringify(rel.body));
  assert.equal(rel.body.status, "Released");
  assert.equal(await balance(f.a), before + 80000, "the approved 800, not the requested 1,000");
  const rows = (await db.query("SELECT kind, amountCentavos FROM cash_advance_ledger WHERE caId = $1", [f.req1])).rows;
  assert.deepEqual(rows.map((r) => [r.kind, Number(r.amountcentavos)]), [["advance", 80000]]);
  assert.equal((await call("POST", `/${f.req1}/release`)).status, 409, "a second release adds nothing");
  assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM cash_advance_ledger WHERE caId = $1", [f.req1])).rows[0].n, 1);
  assert.equal((await db.query("SELECT 1 FROM notifications WHERE type = 'CashAdvanceReleased' AND relatedEntityId = $1 AND recipientId = $2", [f.req1, f.sm])).rowCount, 1);
  assert.equal((await call("POST", `/${f.officeReq}/release`)).status, 409, "a rejected request cannot be released");
  // upload goes through the file checks
  const up = await fetch(`http://127.0.0.1:${server.address().port}/api/cash-advances/${f.pmFiled}/slip-photo`, { method: "POST", body: (() => { const fd = new FormData(); fd.append("photo", new Blob([JPEG], { type: "image/jpeg" }), "slip.jpg"); return fd; })() });
  assert.equal(up.status, 201);
  assert.match((await up.json()).slipPhotoKey, new RegExp(`^cash-advance-slip/${f.pmFiled}/`));
  const bad = await fetch(`http://127.0.0.1:${server.address().port}/api/cash-advances/${f.pmFiled}/slip-photo`, { method: "POST", body: (() => { const fd = new FormData(); fd.append("photo", new Blob(["not an image"], { type: "image/jpeg" }), "slip.jpg"); return fd; })() });
  assert.equal(bad.status, 400);
});

run("the Site Manager's own list shows status and the amount typed, never balances; others cannot read it", async () => {
  as(f.sm, "Site Manager");
  const mine = await call("GET", "/mine");
  assert.equal(mine.status, 200);
  assert.ok(mine.body.requests.length >= 2);
  assert.ok(!/balance|approved|installment/i.test(JSON.stringify(mine.body.requests)), JSON.stringify(mine.body));
  assert.equal(typeof mine.body.isCaDay, "boolean");
  assert.ok(WEEKDAYS.includes(mine.body.caDay));
  assert.equal((await call("GET", "/balances")).status, 403);
  assert.equal((await call("GET", `/worker/${f.a}/ledger`)).status, 403);
  assert.equal((await call("GET", "/pending")).status, 403);
  assert.equal((await call("GET", "/to-release")).status, 403);
  as(f.sm2, "Site Manager");
  assert.equal((await call("GET", "/mine")).body.requests.length, 0, "only their own");
});

run("balances and ledgers: HR and GM see everyone; a PM only the people on their projects", async () => {
  as(f.hr, "HR & Payroll Officer");
  const all = await call("GET", "/balances");
  assert.equal(all.status, 200);
  assert.ok(all.body.balances.some((b) => b.workerId === f.a && b.balance === "800.00"));
  as(f.pm, "Project Manager");
  const mine = await call("GET", "/balances");
  assert.ok(mine.body.balances.every((b) => b.workerId === f.a || b.workerId === f.gone));
  const plain = (await call("GET", `/worker/${f.a}/ledger`)).body;
  assert.equal(plain.balance, "800.00");
  assert.equal(plain.entries[0].balanceAfter, undefined, "a running balance over some entries would be wrong, so a PM gets none");
  // The same person also has an advance filed under the other project and an opening-balance entry: not for this PM to see.
  await db.query("SAVEPOINT others");
  const otherCa = (await db.query(
    `INSERT INTO cash_advances (workerId, projectId, requestedBy, requestedCentavos, status, approvedBy, approvedAt, approvedCentavos, releasedBy, releasedAt)
     VALUES ($1, $2, $3, 30000, 'Released', $3, NOW(), 30000, $3, NOW()) RETURNING caId`, [f.a, f.pB, f.hr])).rows[0].caid;
  await db.query("INSERT INTO cash_advance_ledger (workerId, caId, kind, amountCentavos, reason, createdBy) VALUES ($1, $2, 'advance', 30000, 'Released', $3)", [f.a, otherCa, f.hr]);
  await db.query("INSERT INTO cash_advance_ledger (workerId, kind, amountCentavos, reason, createdBy) VALUES ($1, 'correction', 5000, 'Opening balance from Excel', $2)", [f.a, f.hr]);
  const seen = (await call("GET", `/worker/${f.a}/ledger`)).body;
  assert.deepEqual(seen.entries.map((e) => [e.kind, e.amount]), [["advance", "800.00"]], "only entries of advances under this PM's projects");
  assert.equal(seen.balance, "1150.00", "but the worker's current balance is the whole balance");
  assert.equal(JSON.stringify(seen).includes(otherCa), false);
  as(f.pm2, "Project Manager");
  assert.equal((await call("GET", `/worker/${f.a}/ledger`)).status, 403, "not assigned to pm2's project today");
  as(f.pm, "Project Manager");
  await db.query("ROLLBACK TO SAVEPOINT others");
  // a person who used to be on the PM's project but moved on is no longer theirs to look at
  await db.query("SAVEPOINT moved");
  await db.query("UPDATE worker_assignments SET toDate = '2026-01-31' WHERE workerId = $1", [f.a]);
  assert.equal((await call("GET", `/worker/${f.a}/ledger`)).status, 403);
  assert.equal((await call("GET", "/balances")).body.balances.some((b) => b.workerId === f.a), false);
  await db.query("ROLLBACK TO SAVEPOINT moved");
  as(f.pm2, "Project Manager");
  assert.equal((await call("GET", `/worker/${f.a}/ledger`)).status, 403);
  assert.equal((await call("GET", "/balances")).body.balances.some((b) => b.workerId === f.a), false);
  as(f.gm, "General Manager");
  const ledger = await call("GET", `/worker/${f.a}/ledger`);
  assert.deepEqual(ledger.body.entries.map((e) => [e.kind, e.amount]), [["advance", "800.00"]]);
  assert.equal((await call("GET", "/to-release")).body.requests.some((r) => r.caId === f.pmFiled), true);
});

run("teardown", async () => { server.close(); await db.query("ROLLBACK"); await db.end(); });
