// W1: workforce tables and rules. The overlap rules are enforced by the database itself, so most of
// these run against a local migrated database (DATABASE_URL) and are skipped without one.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { rateOn, stintOn, assignmentOn, crewForProject, day } = require("../src/lib/workforce");

const MIGRATION = path.join(__dirname, "../../infra/db/migrations/077_workforce.sql");

test("day() accepts YYYY-MM-DD and Dates, and refuses anything else", () => {
  assert.equal(day("2026-12-04"), "2026-12-04");
  assert.equal(day(new Date("2026-12-04T00:00:00Z")), "2026-12-04");
  for (const bad of ["12/04/2026", "2026-13-40", "", null, undefined]) assert.throws(() => day(bad), /YYYY-MM-DD/);
});

test("the lib functions pass the id and the day to the database and return null when nothing matches", async () => {
  const calls = [];
  const client = { query: async (sql, params) => { calls.push(params); return { rows: [] }; } };
  assert.equal(await rateOn(client, "w1", "2026-12-04"), null);
  assert.equal(await stintOn(client, "w1", "2026-12-04"), null);
  assert.equal(await assignmentOn(client, "w1", "2026-12-04"), null);
  assert.deepEqual(await crewForProject(client, "p1", "2026-12-04"), []);
  assert.deepEqual(calls, [["w1", "2026-12-04"], ["w1", "2026-12-04"], ["w1", "2026-12-04"], ["p1", "2026-12-04"]]);
});

test("migration 077 is written to be re-run and guards the history", () => {
  const sql = fs.readFileSync(MIGRATION, "utf8");
  assert.match(sql, /CREATE EXTENSION IF NOT EXISTS btree_gist/);
  assert.match(sql, /EXCLUDE USING gist \(workerId WITH =, daterange\(startDate, endDate, '\[\]'\) WITH &&\)/);
  assert.match(sql, /trg_worker_rates_guard/);
  assert.equal((sql.match(/CREATE TABLE IF NOT EXISTS/g) || []).length, 5);
  assert.doesNotMatch(sql, /CREATE TABLE (?!IF NOT EXISTS)/);
});

const dbTest = process.env.DATABASE_URL ? test : test.skip;

async function withDb(fn) {
  const { Client } = require("pg");
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    await client.query("BEGIN");
    await fn(client);
  } finally {
    await client.query("ROLLBACK");
    await client.end();
  }
}

// Every refusal is tried inside a savepoint so the transaction stays usable.
async function refused(client, sql, params, pattern) {
  await client.query("SAVEPOINT s");
  await assert.rejects(client.query(sql, params), pattern);
  await client.query("ROLLBACK TO SAVEPOINT s");
}

async function newWorker(client, name = "Worker A") {
  const r = await client.query("INSERT INTO workers (fullName) VALUES ($1) RETURNING workerId, workerCode", [name]);
  return r.rows[0];
}
async function newProject(client) {
  const u = await client.query(
    "INSERT INTO users (name, fullname, email, supabaseUserId, role, status) VALUES ('gm.w1', 'GM W1', 'gm.w1.test@gmail.com', gen_random_uuid(), 'General Manager', 'Active') RETURNING userId"
  );
  const p = await client.query(
    "INSERT INTO projects (name, clientName, startDate, budget, status, projectManagerId, createdBy) VALUES ('W1 test project', 'Client', '2026-01-01', 1000, 'Draft', $1, $1) RETURNING projectId",
    [u.rows[0].userid]
  );
  return p.rows[0].projectid;
}

dbTest("the four pay groups are seeded and worker codes count W-0001, W-0002...", async () => {
  await withDb(async (c) => {
    const groups = await c.query("SELECT code FROM pay_groups ORDER BY code");
    assert.deepEqual(groups.rows.map((r) => r.code), ["immersion", "office", "ojt", "site"]);
    const a = await newWorker(c, "Worker A");
    const b = await newWorker(c, "Worker B");
    assert.match(a.workercode, /^W-\d{4,}$/);
    // A sequence is shared by every connection: test files running at the same time can take numbers in between, so only the order is certain.
    assert.ok(Number(b.workercode.slice(2)) > Number(a.workercode.slice(2)), "codes only go up");
  });
});

dbTest("two stints of one person cannot overlap; a rehire after a gap is fine; an open stint blocks a new one", async () => {
  await withDb(async (c) => {
    const w = await newWorker(c);
    const ins = "INSERT INTO employment_stints (workerId, payGroup, startDate, endDate) VALUES ($1, 'site', $2, $3)";
    await c.query(ins, [w.workerid, "2026-01-01", "2026-03-31"]);
    await refused(c, ins, [w.workerid, "2026-03-31", "2026-06-30"], /employment_stints_no_overlap/); // shares the last day
    await c.query(ins, [w.workerid, "2026-05-01", null]); // rehire after a gap
    await refused(c, ins, [w.workerid, "2026-08-01", "2026-09-01"], /employment_stints_no_overlap/); // inside the open stint
    const other = await newWorker(c, "Worker B");
    await c.query(ins, [other.workerid, "2026-01-01", null]); // another person is not affected
    await refused(c, ins, [w.workerid, "2026-02-01", "2026-01-01"], /employment_stints_dates_check/);
    const { stintOn: s } = require("../src/lib/workforce");
    assert.equal(await s(c, w.workerid, "2026-04-15"), null); // in the gap
    assert.ok(await s(c, w.workerid, "2026-02-01"));
    assert.ok(await s(c, w.workerid, "2027-01-01")); // open stint
  });
});

dbTest("a separation reason must be one of the five", async () => {
  await withDb(async (c) => {
    const w = await newWorker(c);
    await c.query("INSERT INTO employment_stints (workerId, payGroup, startDate, endDate, separationReason) VALUES ($1,'site','2026-01-01','2026-02-01','AWOL')", [w.workerid]);
    await refused(c, "INSERT INTO employment_stints (workerId, payGroup, startDate, separationReason) VALUES ($1,'site','2026-03-01','Fired')", [w.workerid], /separationreason|check/i);
  });
});

dbTest("rateOn picks the latest effectiveDate on or before the day; before the first rate it is null", async () => {
  await withDb(async (c) => {
    const w = await newWorker(c);
    const ins = "INSERT INTO worker_rates (workerId, dailyRateCentavos, effectiveDate) VALUES ($1, $2, $3)";
    await c.query(ins, [w.workerid, 65000, "2026-01-01"]);
    await c.query(ins, [w.workerid, 70000, "2026-06-01"]);
    assert.equal(await rateOn(c, w.workerid, "2025-12-31"), null);
    assert.equal((await rateOn(c, w.workerid, "2026-01-01")).dailyratecentavos, 65000);
    assert.equal((await rateOn(c, w.workerid, "2026-05-31")).dailyratecentavos, 65000);
    assert.equal((await rateOn(c, w.workerid, "2026-06-01")).dailyratecentavos, 70000);
    assert.equal((await rateOn(c, w.workerid, "2030-01-01")).dailyratecentavos, 70000);
  });
});

dbTest("rates are insert-only: UPDATE, DELETE and a second rate on the same day are refused; amount must be positive", async () => {
  await withDb(async (c) => {
    const w = await newWorker(c);
    await c.query("INSERT INTO worker_rates (workerId, dailyRateCentavos, effectiveDate) VALUES ($1, 65000, '2026-01-01')", [w.workerid]);
    await refused(c, "UPDATE worker_rates SET dailyRateCentavos = 99900 WHERE workerId = $1", [w.workerid], /insert-only/);
    await refused(c, "DELETE FROM worker_rates WHERE workerId = $1", [w.workerid], /insert-only/);
    await refused(c, "INSERT INTO worker_rates (workerId, dailyRateCentavos, effectiveDate) VALUES ($1, 66000, '2026-01-01')", [w.workerid], /worker_rates_one_per_day/);
    await refused(c, "INSERT INTO worker_rates (workerId, dailyRateCentavos, effectiveDate) VALUES ($1, 0, '2026-02-01')", [w.workerid], /dailyratecentavos|check/i);
    await refused(c, "INSERT INTO worker_rates (workerId, rateKind, dailyRateCentavos, effectiveDate) VALUES ($1, 'hourly', 100, '2026-02-01')", [w.workerid], /ratekind|check/i);
  });
});

dbTest("assignments: no overlap per worker; closing and moving works; workers and stints cannot be deleted", async () => {
  await withDb(async (c) => {
    const project = await newProject(c);
    const w = await newWorker(c);
    await c.query("INSERT INTO employment_stints (workerId, payGroup, startDate) VALUES ($1, 'site', '2026-01-01')", [w.workerid]);
    const ins = "INSERT INTO worker_assignments (workerId, projectId, fromDate, toDate) VALUES ($1, $2, $3, $4)";
    await c.query(ins, [w.workerid, project, "2026-01-01", "2026-01-31"]);
    await refused(c, ins, [w.workerid, project, "2026-01-31", null], /worker_assignments_no_overlap/);
    await c.query(ins, [w.workerid, project, "2026-02-01", null]); // moved the next day
    assert.equal((await assignmentOn(c, w.workerid, "2026-01-15")).todate, "2026-01-31");
    assert.ok(await assignmentOn(c, w.workerid, "2026-03-01"));
    const crew = await crewForProject(c, project, "2026-03-01");
    assert.ok(crew.some((m) => m.workerid === w.workerid && m.paygroup === "site"));
    // after the stint ends the person is no longer in the crew
    await c.query("UPDATE employment_stints SET endDate = '2026-02-10' WHERE workerId = $1", [w.workerid]);
    assert.ok(!(await crewForProject(c, project, "2026-02-11")).some((m) => m.workerid === w.workerid));
    await refused(c, "DELETE FROM workers WHERE workerId = $1", [w.workerid], /never deleted/);
    await refused(c, "DELETE FROM employment_stints WHERE workerId = $1", [w.workerid], /never deleted/);
    await refused(c, "DELETE FROM worker_assignments WHERE workerId = $1", [w.workerid], /never deleted/);
  });
});

dbTest("the migration can run a second time without error", async () => {
  const { Client } = require("pg");
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  // Run in a throwaway schema: the migration's ALTER and CREATE TRIGGER statements take exclusive locks on their tables, and
  // on the real tables they deadlocked with the other test files that run at the same time on this database.
  try {
    await client.query("DROP SCHEMA IF EXISTS w1_rerun CASCADE; CREATE SCHEMA w1_rerun");
    await client.query("SET search_path = w1_rerun, public");
    await client.query(fs.readFileSync(MIGRATION, "utf8"));
    await client.query(fs.readFileSync(MIGRATION, "utf8"));
  } finally {
    await client.query("RESET search_path").catch(() => {});
    await client.query("DROP SCHEMA IF EXISTS w1_rerun CASCADE").catch(() => {});
    await client.end();
  }
});
