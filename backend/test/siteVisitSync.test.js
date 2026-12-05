// A3: a site visit through POST /api/sync (type "site_visit"), and the crew list the phone caches.
// Real routes against the local database inside one rolled-back transaction; skipped without DATABASE_URL.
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
let db; let server; let me; let f; let photoExists = true;
const ago = (m) => new Date(Date.now() - m * 60000).toISOString();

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
  stub("../src/lib/r2", {
    uploadBuffer: async () => "x", keyFromPublicUrl: (u) => u, objectExists: async () => photoExists,
    getSignedReadUrl: async (k) => k, getSignedReadUrlFromPublicUrl: async () => null,
  });
  const app = express();
  app.use(express.json());
  app.use("/api/sync", require("../src/routes/sync"));
  app.use("/api/workforce", require("../src/routes/workforce"));
  app.use((err, _req, res, _next) => res.status(err.status || 500).json({ error: err.message, details: err.details }));
  server = await new Promise((r) => { const s = http.createServer(app).listen(0, () => r(s)); });

  const user = async (name, role) => (await db.query(
    "INSERT INTO users (name, fullname, email, supabaseUserId, role, status) VALUES ($1, $2, $3, gen_random_uuid(), $4, 'Active') RETURNING userId",
    [name, `${name} full`, `${name}.a3test@gmail.com`, role])).rows[0].userid;
  const hr = await user("hr.a3", "HR & Payroll Officer");
  const sm = await user("sm.a3", "Site Manager");
  const sm2 = await user("sm2.a3", "Site Manager");
  const pm = await user("pm.a3", "Project Manager");
  const project = (await db.query(
    `INSERT INTO projects (name, clientName, startDate, budget, status, projectManagerId, siteManagerId, createdBy)
     VALUES ('A3 project', 'Client', '2026-01-01', 1000, 'Active', $1, $2, $1) RETURNING projectId`, [pm, sm])).rows[0].projectid;
  const worker = async (name, { assign = true, end = null } = {}) => {
    const id = (await db.query("INSERT INTO workers (fullName, nickname, createdBy) VALUES ($1, 'Nick', $2) RETURNING workerId", [name, hr])).rows[0].workerid;
    await db.query("INSERT INTO employment_stints (workerId, payGroup, startDate, endDate, separationReason) VALUES ($1, 'site', '2026-01-01', $2, $3)", [id, end, end ? "Resigned" : null]);
    await db.query("INSERT INTO worker_rates (workerId, rateKind, dailyRateCentavos, effectiveDate) VALUES ($1, 'daily', 65000, '2026-01-01')", [id]);
    if (assign) await db.query("INSERT INTO worker_assignments (workerId, projectId, fromDate) VALUES ($1, $2, '2026-01-01')", [id, project]);
    return id;
  };
  f = { hr, sm, sm2, pm, project, a: await worker("Worker A"), gone: await worker("Worker Gone", { end: "2026-02-01" }), loose: await worker("Worker Loose", { assign: false }) };
});

const key = (i = 1) => `attendance/${f.project}/2026-12-01/00000000-0000-4000-8000-00000000000${i}.jpg`;
async function sync(items, as) {
  me = as || { id: f.sm, role: "Site Manager" };
  const res = await fetch(`http://127.0.0.1:${server.address().port}/api/sync`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ items }) });
  return { status: res.status, body: await res.json() };
}
const item = (uuid, over = {}) => ({
  uuid, type: "site_visit", capturedAt: ago(30), lastServerSeenAt: ago(31),
  data: {
    projectId: f.project, visit: "EndOfDay", capturedAt: ago(30), checkin: { siteStatus: "On Track", summary: "Done" },
    photos: [{ photoKey: key(1), capturedAt: ago(30) }], lines: [{ workerId: f.a, present: true, regularHours: 8, photoKeys: [key(1)] }],
  }, ...over,
});
const count = async (t) => (await db.query(`SELECT COUNT(*)::int AS n FROM ${t}`)).rows[0].n;

run("a queued visit syncs once with its phone time; a second sync of the same item adds nothing", async () => {
  const id = "cccccccc-cccc-4ccc-8ccc-cccccccccc01";
  const first = await sync([item(id)]);
  assert.deepEqual(first.body, { syncedIds: [id], rejected: [] });
  const sheet = (await db.query("SELECT capturedAt, flags, syncDelayMinutes, clockSuspect FROM attendance_sheets WHERE clientSubmissionId = $1", [id])).rows[0];
  assert.ok(sheet.syncdelayminutes >= 29 && sheet.syncdelayminutes <= 32);
  assert.ok(sheet.flags.includes("late_sync"));
  assert.equal(sheet.clocksuspect, false);
  const before = { s: await count("attendance_sheets"), c: await count("daily_progress_checkins"), l: await count("attendance_lines") };
  const again = await sync([item(id)]);
  assert.deepEqual(again.body.syncedIds, [id]);
  assert.deepEqual({ s: await count("attendance_sheets"), c: await count("daily_progress_checkins"), l: await count("attendance_lines") }, before);
});

run("a turned-back phone clock is flagged but synced; a missing photo or an unemployed worker is rejected with a code", async () => {
  const clock = "cccccccc-cccc-4ccc-8ccc-cccccccccc02";
  const sus = await sync([item(clock, { data: { ...item(clock).data, visit: "Midday", lines: [{ workerId: f.a, present: true, photoKeys: [key(1)] }], capturedAt: ago(60) }, capturedAt: ago(60), lastServerSeenAt: ago(5) })]);
  assert.deepEqual(sus.body.syncedIds, [clock]);
  assert.equal((await db.query("SELECT clockSuspect FROM attendance_sheets WHERE clientSubmissionId = $1", [clock])).rows[0].clocksuspect, true);

  const gone = "cccccccc-cccc-4ccc-8ccc-cccccccccc03";
  const r1 = await sync([item(gone, { data: { ...item(gone).data, visit: "OT", checkin: undefined, lines: [{ workerId: f.gone, present: true, otHours: 2, photoKeys: [key(1)] }] } })]);
  assert.equal(r1.body.rejected[0].code, "WORKER_NOT_EMPLOYED");
  assert.match(r1.body.rejected[0].message, /Worker Gone/);

  photoExists = false;
  const miss = "cccccccc-cccc-4ccc-8ccc-cccccccccc04";
  const r2 = await sync([item(miss, { data: { ...item(miss).data, visit: "Morning", lines: [{ workerId: f.a, present: true, photoKeys: [key(1)] }] } })]);
  photoExists = true;
  assert.equal(r2.body.rejected[0].code, "MISSING_PHOTO");
  assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM attendance_sheets WHERE clientSubmissionId = $1", [miss])).rows[0].n, 0);
});

run("only a Site Manager syncs a visit, and only for their own project", async () => {
  const id = "cccccccc-cccc-4ccc-8ccc-cccccccccc05";
  assert.equal((await sync([item(id)], { id: f.hr, role: "HR & Payroll Officer" })).body.rejected[0].code, "WRONG_ROLE");
  assert.equal((await sync([item(id)], { id: f.sm2, role: "Site Manager" })).body.rejected[0].code, "NOT_YOUR_PROJECT");
});

run("crew list: assigned people plus recently recorded ones, names only, no rates; separated people are left out", async () => {
  await sync([item("cccccccc-cccc-4ccc-8ccc-cccccccccc06", { data: { ...item("x").data, visit: "OT", checkin: undefined, lines: [{ workerId: f.loose, present: true, otHours: 1, photoKeys: [key(1)] }] } })]);
  me = { id: f.sm, role: "Site Manager" };
  const res = await fetch(`http://127.0.0.1:${server.address().port}/api/workforce/crew?projectId=${f.project}`);
  const body = await res.json();
  assert.equal(res.status, 200, JSON.stringify(body));
  const bySource = Object.fromEntries(body.crew.map((c) => [c.fullName, c.source]));
  assert.equal(bySource["Worker A"], "assigned");
  assert.equal(bySource["Worker Loose"], "recent");
  assert.ok(!("Worker Gone" in bySource));
  assert.ok(!/rate|centavo|peso/i.test(JSON.stringify(body)));
  assert.deepEqual(Object.keys(body.crew[0]).sort(), ["fullName", "nickname", "source", "workerCode", "workerId"]);
  me = { id: f.sm2, role: "Site Manager" };
  assert.equal((await fetch(`http://127.0.0.1:${server.address().port}/api/workforce/crew?projectId=${f.project}`)).status, 403);
  me = { id: f.hr, role: "HR & Payroll Officer" };
  assert.equal((await fetch(`http://127.0.0.1:${server.address().port}/api/workforce/crew?projectId=${f.project}`)).status, 403);
});

run("crew search: a Site Manager of the project finds anyone employed by name, nickname or code; names only; 2 characters; wildcards are literal", async () => {
  const url = (q, project = f.project) => `http://127.0.0.1:${server.address().port}/api/workforce/crew/search?projectId=${project}&q=${encodeURIComponent(q)}`;
  me = { id: f.sm, role: "Site Manager" };
  const res = await fetch(url("worker lo"));
  const body = await res.json();
  assert.equal(res.status, 200, JSON.stringify(body));
  assert.deepEqual(body.results.map((r) => r.fullName), ["Worker Loose"]);
  assert.deepEqual(Object.keys(body.results[0]).sort(), ["fullName", "nickname", "source", "workerCode", "workerId"]);
  assert.ok(!/rate|centavo|peso/i.test(JSON.stringify(body)));
  assert.equal((await (await fetch(url("worker gone"))).json()).results.length, 0, "a separated person is not found");
  assert.equal((await (await fetch(url("w"))).json()).results.length, 0, "one character is too short");
  assert.equal((await (await fetch(url("%%"))).json()).results.length, 0, "% is not a wildcard");
  me = { id: f.sm2, role: "Site Manager" };
  assert.equal((await fetch(url("worker"))).status, 403);
  me = { id: f.hr, role: "HR & Payroll Officer" };
  assert.equal((await fetch(url("worker"))).status, 403);
});

run("teardown", async () => { server.close(); await db.query("ROLLBACK"); await db.end(); });
