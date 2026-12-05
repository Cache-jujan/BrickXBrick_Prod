// W4: payroll settings. Rules (no database), then the routes against the local database (rolled back).
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const express = require("express");
const { Client } = require("pg");
const lib = require("../src/lib/payrollSettings");

test("every key has the default and range the plan names", () => {
  const d = Object.fromEntries(lib.DEFINITIONS.map((x) => [x.key, x]));
  assert.deepEqual(Object.keys(d).sort(), [
    "attendance_clock_gap_minutes", "attendance_photo_limit", "ca_day", "ca_deduct_immersion", "ca_deduct_ojt", "ca_net_floor_pesos", "dispute_age_days",
    "office_leave_paid", "office_paydays", "pay_run_requires_pm_ack", "payroll_ot_cap_hours", "payroll_ot_multiplier", "payroll_regular_hours",
  ]);
  assert.deepEqual([d.payroll_regular_hours.default, d.payroll_regular_hours.min, d.payroll_regular_hours.max], [8, 1, 12]);
  assert.deepEqual([d.payroll_ot_cap_hours.default, d.payroll_ot_cap_hours.min, d.payroll_ot_cap_hours.max], [4, 0, 8]);
  assert.deepEqual([d.payroll_ot_multiplier.default, d.payroll_ot_multiplier.min, d.payroll_ot_multiplier.max], ["1.00", "1.00", "3.00"]);
  assert.deepEqual([d.attendance_photo_limit.default, d.attendance_photo_limit.min, d.attendance_photo_limit.max], [10, 1, 30]);
  assert.equal(d.attendance_clock_gap_minutes.default, 15);
  assert.equal(d.ca_day.default, "Wednesday");
  assert.equal(d.ca_net_floor_pesos.default, 0);
  assert.equal(d.office_paydays.default, "15,last");
  assert.equal(d.dispute_age_days.default, 3);
  assert.equal(d.pay_run_requires_pm_ack.default, "warn");
  // O2: cash advances are taken from OJT and immersion pay only when switched on; paid leave is off.
  assert.deepEqual([d.ca_deduct_ojt.default, d.ca_deduct_immersion.default, d.office_leave_paid.default], ["off", "off", "off"]);
});

test("out-of-range and malformed values are refused, every problem listed", () => {
  const bad = [
    { payroll_regular_hours: 0 }, { payroll_regular_hours: 13 }, { payroll_regular_hours: "8.5" }, { payroll_regular_hours: "abc" },
    { payroll_ot_cap_hours: -1 }, { payroll_ot_cap_hours: 9 },
    { payroll_ot_multiplier: "0.99" }, { payroll_ot_multiplier: "3.01" }, { payroll_ot_multiplier: "1.255" },
    { attendance_photo_limit: 31 }, { attendance_photo_limit: 0 },
    { ca_day: "Sunday" }, { pay_run_requires_pm_ack: "maybe" },
    { office_paydays: "15,31" }, { office_paydays: "foo" }, { office_paydays: "" },
    { nope: 1 }, { payroll_ot_cap_hours: null },
  ];
  for (const b of bad) assert.throws(() => lib.validatePayrollChanges(b), (e) => e.status === 400, JSON.stringify(b));
  assert.throws(() => lib.validatePayrollChanges({}), (e) => e.status === 400);
  assert.throws(() => lib.validatePayrollChanges([1]), (e) => e.status === 400);
  try { lib.validatePayrollChanges({ payroll_regular_hours: 99, attendance_photo_limit: 99 }); assert.fail(); }
  catch (e) { assert.equal(e.fieldErrors.length, 2); }
});

test("good values are kept as normalised text", () => {
  assert.deepEqual(lib.validatePayrollChanges({ payroll_ot_cap_hours: 6, payroll_ot_multiplier: 1.25, office_paydays: "last, 15", ca_day: "Friday" }), {
    payroll_ot_cap_hours: "6", payroll_ot_multiplier: "1.25", office_paydays: "15,last", ca_day: "Friday",
  });
  assert.equal(lib.validatePayrollChanges({ payroll_ot_multiplier: "2" }).payroll_ot_multiplier, "2.00");
  assert.equal(lib.validatePayrollChanges({ payroll_ot_cap_hours: 0 }).payroll_ot_cap_hours, "0");
});

test("defaults come back when a key is missing or its stored value is junk", async () => {
  const client = { query: async () => ({ rows: [{ settingkey: "payroll_ot_cap_hours", settingvalue: "junk" }, { settingkey: "ca_day", settingvalue: "Friday" }] }) };
  const s = await lib.getPayrollSettings(client);
  assert.equal(s.payroll_ot_cap_hours, 4);
  assert.equal(s.ca_day, "Friday");
  assert.equal(s.payroll_regular_hours, 8);
  assert.equal(s.payroll_ot_multiplier, "1.00");
  assert.equal(s.office_paydays, "15,last");
});

const run = process.env.DATABASE_URL ? test : test.skip;
let db; let server; let me;

function stub(relative, exports) {
  const file = require.resolve(relative);
  require.cache[file] = { id: file, filename: file, loaded: true, exports };
}
async function call(method, body) {
  const res = await fetch(`http://127.0.0.1:${server.address().port}/api/payroll-settings`, {
    method, headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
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
  const router = require("../src/routes/payrollSettings");
  const app = express();
  app.use(express.json());
  app.use("/api/payroll-settings", router);
  app.use((err, _req, res, _next) => res.status(err.status || 500).json({ error: err.message }));
  server = await new Promise((r) => { const s = http.createServer(app).listen(0, () => r(s)); });
  const id = (await db.query(
    "INSERT INTO users (name, fullname, email, supabaseUserId, role, status) VALUES ('hr.w4', 'hr w4', 'hr.w4test@gmail.com', gen_random_uuid(), 'HR & Payroll Officer', 'Active') RETURNING userId")).rows[0].userid;
  me = { id, role: "HR & Payroll Officer", name: "HR" };
});

run("read: defaults when nothing is stored; the page gets definitions with units and ranges", async () => {
  const r = await call("GET");
  assert.equal(r.status, 200);
  const cap = r.body.settings.find((s) => s.key === "payroll_ot_cap_hours");
  assert.deepEqual([cap.value, cap.default, cap.min, cap.max, cap.unit, cap.group], [4, 4, 0, 8, "hours", "overtime"]);
  assert.equal(r.body.settings.length, 13);
});

run("changing the OT cap changes getPayrollSettings() and writes one audit row with before and after", async () => {
  const r = await call("PATCH", { payroll_ot_cap_hours: 6 });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.settings.find((s) => s.key === "payroll_ot_cap_hours").value, 6);
  assert.equal((await lib.getPayrollSettings(db)).payroll_ot_cap_hours, 6);
  const a = (await db.query("SELECT * FROM audit_events WHERE action = 'setting_changed' AND field = 'payroll_ot_cap_hours'")).rows;
  assert.equal(a.length, 1);
  assert.deepEqual([a[0].oldvalue, a[0].newvalue, a[0].entitytype, a[0].actorid], [null, "6", "Setting", me.id]);
  // saving the same value again is not a change
  await call("PATCH", { payroll_ot_cap_hours: 6 });
  assert.equal((await db.query("SELECT 1 FROM audit_events WHERE action = 'setting_changed' AND field = 'payroll_ot_cap_hours'")).rowCount, 1);
  // and a second change records the first as the old value
  await call("PATCH", { payroll_ot_cap_hours: 2 });
  const last = (await db.query("SELECT oldvalue, newvalue FROM audit_events WHERE field = 'payroll_ot_cap_hours' AND newvalue = '2'")).rows[0];
  assert.deepEqual([last.oldvalue, last.newvalue], ["6", "2"]);
});

run("a bad value is a 400 and nothing in the batch is saved", async () => {
  const r = await call("PATCH", { payroll_regular_hours: 10, payroll_ot_cap_hours: 20 });
  assert.equal(r.status, 400);
  assert.equal(r.body.fieldErrors[0].field, "payroll_ot_cap_hours");
  assert.equal((await lib.getPayrollSettings(db)).payroll_regular_hours, 8);
});

run("PM can read but not change; Site Manager and Purchaser can do neither; GM can change", async () => {
  me = { ...me, role: "Project Manager" };
  assert.equal((await call("GET")).status, 200);
  assert.equal((await call("PATCH", { ca_day: "Friday" })).status, 403);
  for (const role of ["Site Manager", "Purchaser", "System Administrator"]) {
    me = { ...me, role };
    assert.equal((await call("GET")).status, 403, role);
    assert.equal((await call("PATCH", { ca_day: "Friday" })).status, 403, role);
  }
  me = { ...me, role: "General Manager" };
  assert.equal((await call("PATCH", { ca_day: "Friday" })).status, 200);
  assert.equal((await lib.getPayrollSettings(db)).ca_day, "Friday");
});

run("teardown", async () => { server.close(); await db.query("ROLLBACK"); await db.end(); });
