// O1: office and OJT attendance. Pure parsing/pairing rules first, then the real routes on the local database inside one
// rolled-back transaction, using the anonymised sample CSV (test/fixtures/attendance-import-standard.csv).
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const express = require("express");
const { Client } = require("pg");
const oa = require("../src/lib/officeAttendance");

const SAMPLE = fs.readFileSync(path.join(__dirname, "fixtures", "attendance-import-standard.csv"), "utf8");
const SCHEDULE = { amIn: "08:00:00", amOut: "12:00:00", pmIn: "13:00:00", pmOut: "17:00:00", graceMinutes: 0 };
const P = (time, type = null) => ({ punchAt: `2026-12-01 ${time}`, punchType: type });

test("the sample file parses: 7 rows, no errors, blank types stay blank", () => {
  const { rows, errors } = oa.parseStandardCsv(SAMPLE);
  assert.equal(rows.length, 7);
  assert.deepEqual(errors, []);
  assert.equal(rows[5].punchType, null);
  assert.equal(rows[0].deviceId, "DELI-OFFICE-1");
});

test("the file is checked: headers, bad rows, quotes, size of the problem", () => {
  assert.throws(() => oa.parseStandardCsv("code,time\n1,2"), /Missing: employee_code, punch_datetime/);
  assert.throws(() => oa.parseStandardCsv("employee_code,punch_datetime,salary\n1,2026-12-01 08:00:00,5"), /Unknown column/);
  const { rows, errors } = oa.parseStandardCsv(
    'employee_code,employee_name,punch_datetime,punch_type\n1001,"Cruz, Juan",2026-12-01 08:00:00,in\n1002,X,2026-13-01 08:00:00,IN\n,X,2026-12-01 08:00:00,IN\n1004,X,2026-12-01 08:00:00,LUNCH\n'
  );
  assert.equal(rows.length, 1);
  assert.equal(rows[0].name, "Cruz, Juan");
  assert.equal(rows[0].punchType, "IN");
  assert.deepEqual(errors.map((e) => e.line), [3, 4, 5]);
});

test("a full day: 8 hours, not late; the late arrival at 08:14:55 is 14 minutes", () => {
  const a = oa.pairPunches([P("07:52:10", "IN"), P("12:01:44", "BREAK_OUT"), P("12:58:03", "BREAK_IN"), P("17:04:31", "OUT")], SCHEDULE);
  assert.equal(a.regularHours, 8);
  assert.equal(a.lateMinutes, 0);
  assert.equal(a.status, "Present");
  const b = oa.pairPunches([P("08:14:55", "IN"), P("17:00:12")], SCHEDULE);
  assert.deepEqual(b.punches.map((p) => p.punchType), ["IN", "OUT"], "the blank type is read as OUT");
  assert.equal(b.lateMinutes, 14);
  assert.equal(b.regularHours, 7.75);
  assert.deepEqual(b.flags, []);
});

test("blank types are inferred in order: IN, BREAK_OUT, BREAK_IN, OUT", () => {
  const r = oa.pairPunches([P("07:59:00"), P("12:00:00"), P("13:00:00"), P("17:00:00")], SCHEDULE);
  assert.deepEqual(r.punches.map((p) => p.punchType), ["IN", "BREAK_OUT", "BREAK_IN", "OUT"]);
  assert.equal(r.regularHours, 8);
});

test("late is measured against the grace minutes", () => {
  const grace = { ...SCHEDULE, graceMinutes: 5 };
  assert.equal(oa.pairPunches([P("08:04:59", "IN"), P("17:00:00", "OUT")], grace).lateMinutes, 0);
  assert.equal(oa.pairPunches([P("08:06:00", "IN"), P("17:00:00", "OUT")], grace).lateMinutes, 6);
  assert.equal(oa.pairPunches([P("07:55:00", "IN"), P("12:00:00", "BREAK_OUT"), P("13:20:00", "BREAK_IN"), P("17:00:00", "OUT")], grace).lateMinutes, 20, "a long lunch counts from 13:00");
});

test("flags: single punch, missing time-out, out of order; overtime only between OT punches", () => {
  const single = oa.pairPunches([P("08:00:02", "IN")], SCHEDULE);
  assert.deepEqual(single.flags, ["single_punch"]);
  assert.equal(single.status, "Incomplete");
  const missing = oa.pairPunches([P("08:00:00", "IN"), P("12:00:00", "BREAK_OUT"), P("13:00:00", "BREAK_IN")], SCHEDULE);
  assert.deepEqual(missing.flags, ["missing_out"]);
  assert.equal(missing.status, "Incomplete");
  const odd = oa.pairPunches([P("08:00:00", "OUT"), P("17:00:00", "IN")], SCHEDULE);
  assert.ok(odd.flags.includes("odd_order"));
  const ot = oa.pairPunches([P("08:00:00", "IN"), P("12:00:00", "BREAK_OUT"), P("13:00:00", "BREAK_IN"), P("17:00:00", "OUT"), P("17:30:00", "OT_IN"), P("19:00:00", "OT_OUT")], SCHEDULE);
  assert.equal(ot.otHours, 1.5);
  assert.equal(ot.regularHours, 8);
  assert.equal(ot.status, "Present");
  assert.equal(oa.pairPunches([P("08:00:00", "IN"), P("12:00:00", "BREAK_OUT"), P("13:00:00", "BREAK_IN"), P("19:00:00", "OUT")], SCHEDULE).otHours, 0, "time after closing is not overtime without OT punches");
});

// ---- the routes ----
const run = process.env.DATABASE_URL ? test : test.skip;
let db; let server; let me; let f;
function stub(relative, exports) {
  const file = require.resolve(relative);
  require.cache[file] = { id: file, filename: file, loaded: true, exports };
}
const as = (id, role) => { me = { id, role, name: role }; };
const HR = "HR & Payroll Officer"; const GM = "General Manager";
async function call(method, url, body) {
  const res = await fetch(`http://127.0.0.1:${server.address().port}/api/office-attendance${url}`, { method, headers: body ? { "Content-Type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}
async function upload(url, content, name = "punches.csv", type = "text/csv") {
  const form = new FormData();
  form.append("file", new Blob([content], { type }), name);
  const res = await fetch(`http://127.0.0.1:${server.address().port}/api/office-attendance${url}`, { method: "POST", body: form });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}
const dayOf = async (worker, day) => (await db.query("SELECT regularHours, lateMinutes, otHours, status, flags FROM office_days WHERE workerId = $1 AND workDate = $2", [worker, day])).rows[0];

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
  app.use("/api/office-attendance", require("../src/routes/officeAttendance"));
  app.use((err, _req, res, _next) => res.status(err.status || 500).json({ error: err.message, details: err.details }));
  server = await new Promise((r) => { const s = http.createServer(app).listen(0, () => r(s)); });
  const user = async (name, role) => (await db.query(
    "INSERT INTO users (name, fullname, email, supabaseUserId, role, status) VALUES ($1, $2, $3, gen_random_uuid(), $4, 'Active') RETURNING userId",
    [name, `${name} full`, `${name}.o1test@gmail.com`, role])).rows[0].userid;
  f = { hr: await user("hr.o1", HR), gm: await user("gm.o1", GM) };
  const person = async (name, code, group) => {
    const id = (await db.query("INSERT INTO workers (fullName, nickname, biometricCode, createdBy) VALUES ($1, 'N', $2, $3) RETURNING workerId", [name, code, f.hr])).rows[0].workerid;
    await db.query("INSERT INTO employment_stints (workerId, payGroup, startDate) VALUES ($1, $2, '2026-01-01')", [id, group]);
    return id;
  };
  await db.query("UPDATE workers SET biometricCode = NULL WHERE biometricCode IN ('1001', '1002', '1003')"); // rolled back with the test
  f.a = await person("O1 Employee A", "1001", "office");
  f.b = await person("O1 OJT B", "1002", "ojt");
  f.c = await person("O1 Employee C", "1003", "office");
  f.site = (await db.query("INSERT INTO workers (fullName, nickname, biometricCode, createdBy) VALUES ('O1 Site', 'N', '2001', $1) RETURNING workerId", [f.hr])).rows[0].workerid;
  await db.query("INSERT INTO employment_stints (workerId, payGroup, startDate) VALUES ($1, 'site', '2026-01-01')", [f.site]);
});

run("preview: the sample shows hours, late minutes and the single-punch flag, and saves nothing", async () => {
  as(f.hr, HR);
  const r = await upload("/preview", SAMPLE);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual({ ...r.body.summary }, { rows: 7, readable: 7, errors: 0, newPunches: 7, duplicates: 0, unknown: 0, flaggedDays: 1 });
  const byName = Object.fromEntries(r.body.days.map((d) => [d.fullName, d]));
  assert.equal(byName["O1 Employee A"].regularHours, 8);
  assert.equal(byName["O1 OJT B"].lateMinutes, 14);
  assert.deepEqual(byName["O1 Employee C"].flags, ["single_punch"]);
  assert.equal((await db.query("SELECT count(*)::int AS n FROM biometric_punches WHERE workerId = ANY($1)", [[f.a, f.b, f.c]])).rows[0].n, 0);
});

run("unknown codes, other pay groups and unreadable rows are reported", async () => {
  as(f.hr, HR);
  const csv = "employee_code,punch_datetime,punch_type\n9999,2026-12-01 08:00:00,IN\n2001,2026-12-01 08:00:00,IN\n1001,not a time,IN\n";
  const r = await upload("/preview", csv);
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.unknown.map((u) => `${u.code}:${u.reason}`), ["9999:unknown_code", "2001:not_office"]);
  assert.equal(r.body.errors.length, 1);
  assert.equal((await upload("/commit", csv)).status, 400, "a file with unreadable rows is not committed");
});

run("commit saves the punches and the days; uploading the same file again adds nothing", async () => {
  as(f.hr, HR);
  const first = await upload("/commit", SAMPLE);
  assert.equal(first.status, 201, JSON.stringify(first.body));
  assert.equal(first.body.saved, 7);
  assert.equal(first.body.flaggedDays, 1);
  const a = await dayOf(f.a, "2026-12-01");
  assert.deepEqual({ h: Number(a.regularhours), late: a.lateminutes, ot: Number(a.othours), status: a.status }, { h: 8, late: 0, ot: 0, status: "Present" });
  const b = await dayOf(f.b, "2026-12-01");
  assert.deepEqual({ h: Number(b.regularhours), late: b.lateminutes }, { h: 7.75, late: 14 });
  const c = await dayOf(f.c, "2026-12-01");
  assert.equal(c.status, "Incomplete");
  assert.equal(c.flags, "single_punch");
  const again = await upload("/commit", SAMPLE);
  assert.equal(again.body.saved, 0);
  assert.equal(again.body.duplicates, 7);
  assert.equal((await db.query("SELECT count(*)::int AS n FROM biometric_punches WHERE workerId = ANY($1)", [[f.a, f.b, f.c]])).rows[0].n, 7);
  assert.equal((await db.query("SELECT count(*)::int AS n FROM audit_events WHERE action = 'office_punches_imported'")).rows[0].n, 2);
});

run("HR fixes the missing time-out with a manual punch and the day is complete", async () => {
  as(f.hr, HR);
  assert.equal((await call("POST", "/manual", { workerId: f.c, punchAt: "2026-12-01 17:00:00", punchType: "OUT" })).status, 400, "a reason is required");
  const r = await call("POST", "/manual", { workerId: f.c, punchAt: "2026-12-01 17:00:00", punchType: "OUT", reason: "Forgot to punch out, confirmed with the supervisor" });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const c = await dayOf(f.c, "2026-12-01");
  assert.deepEqual({ h: Number(c.regularhours), late: c.lateminutes, status: c.status, flags: c.flags }, { h: 8, late: 0, status: "Present", flags: "" });
  assert.equal((await call("POST", "/manual", { workerId: f.c, punchAt: "2026-12-01 17:00:00", punchType: "OUT", reason: "again" })).status, 409);
  assert.equal((await call("POST", "/manual", { workerId: f.site, punchAt: "2026-12-01 08:00:00", punchType: "IN", reason: "x" })).status, 400, "site workers are not on the office payroll");
  const grid = await call("GET", "/grid?from=2026-12-01&to=2026-12-07");
  assert.equal(grid.status, 200);
  assert.ok(grid.body.workers.some((w) => w.workerId === f.c));
  assert.ok(!grid.body.workers.some((w) => w.workerId === f.site));
  assert.equal(grid.body.days.filter((d) => d.status === "Present").length, 3);
});

run("absent and leave marks need a reason and a day with no punches takes the mark", async () => {
  as(f.hr, HR);
  assert.equal((await call("POST", "/day-status", { workerId: f.a, workDate: "2026-12-02", status: "Absent" })).status, 400);
  assert.equal((await call("POST", "/day-status", { workerId: f.a, workDate: "2026-12-02", status: "Holiday", reason: "x" })).status, 400);
  assert.equal((await call("POST", "/day-status", { workerId: f.a, workDate: "2026-12-02", status: "Absent", reason: "No call" })).status, 201);
  assert.equal((await dayOf(f.a, "2026-12-02")).status, "Absent");
  assert.equal((await call("POST", "/day-status", { workerId: f.a, workDate: "2026-12-02", status: "Leave", reason: "Approved leave, form filed" })).status, 201);
  assert.equal((await dayOf(f.a, "2026-12-02")).status, "Leave", "the latest mark counts");
});

run("access: only HR changes anything; the General Manager reads; others are refused; the file is checked", async () => {
  as(f.gm, GM);
  assert.equal((await call("GET", "/grid?from=2026-12-01&to=2026-12-07")).status, 200);
  assert.equal((await upload("/preview", SAMPLE)).status, 403);
  assert.equal((await call("POST", "/manual", { workerId: f.a, punchAt: "2026-12-03 08:00:00", reason: "x" })).status, 403);
  as(f.hr, HR);
  assert.equal((await call("GET", "/grid?from=2026-12-01&to=2027-03-01")).status, 400, "at most 31 days");
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40)]);
  assert.equal((await upload("/preview", png, "punches.csv")).status, 400, "a picture renamed to .csv");
  assert.equal((await upload("/preview", SAMPLE, "punches.csv", "image/png")).status, 400);
  assert.equal((await upload("/preview", "", "empty.csv")).status, 400);
});

run("punches and marks are insert-only", async () => {
  await db.query("SAVEPOINT g");
  await assert.rejects(db.query("UPDATE biometric_punches SET punchType = 'OUT' WHERE workerId = $1", [f.a]), /insert-only/);
  await db.query("ROLLBACK TO SAVEPOINT g");
  await assert.rejects(db.query("DELETE FROM biometric_punches WHERE workerId = $1", [f.a]), /insert-only/);
  await db.query("ROLLBACK TO SAVEPOINT g");
  await assert.rejects(db.query("UPDATE office_day_marks SET status = 'Leave'"), /insert-only/);
  await db.query("ROLLBACK TO SAVEPOINT g");
  await assert.rejects(db.query("TRUNCATE biometric_punches"), /insert-only/);
  await db.query("ROLLBACK TO SAVEPOINT g");
});

run("teardown", async () => {
  await new Promise((r) => server.close(r));
  await db.query("ROLLBACK");
  await db.end();
});
