// D3: the overdue clock on disputes. A fake clock (the `now` argument) moves time; everything runs in one rolled-back transaction.
const test = require("node:test");
const assert = require("node:assert/strict");
const { Client } = require("pg");

const run = process.env.DATABASE_URL ? test : test.skip;
let db; let f; let sweep;
const DAY = 86400000;
const T0 = new Date("2026-06-01T08:00:00Z");
const at = (days) => new Date(T0.getTime() + days * DAY);

async function user(name, role) {
  return (await db.query(
    "INSERT INTO users (name, fullname, email, supabaseUserId, role, status) VALUES ($1, $2, $3, gen_random_uuid(), $4, 'Active') RETURNING userId",
    [name, `${name} full`, `${name}.d3test@gmail.com`, role])).rows[0].userid;
}
async function dispute(state, ageDays = 0) {
  const id = (await db.query(
    `INSERT INTO disputes (workerId, type, filedBy, claim, state, stateChangedAt)
     VALUES ($1, 'Pay', $2, 'Short pay', $3, $4::timestamptz) RETURNING disputeId`, [f.worker, f.sm, state, at(-ageDays)])).rows[0].disputeid;
  return id;
}
const overdueEvents = async (id) => (await db.query("SELECT toState FROM dispute_events WHERE disputeId = $1 AND comment = 'overdue'", [id])).rows.map((r) => r.tostate);
const notified = async (userId, id) => (await db.query("SELECT type FROM notifications WHERE recipientId = $1 AND relatedEntityId = $2", [userId, id])).rows.map((r) => r.type);

run("setup", async () => {
  db = new Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  await db.query("BEGIN");
  sweep = require("../src/lib/disputeSweep");
  f = { hr: await user("hr.d3", "HR & Payroll Officer"), gm: await user("gm.d3", "General Manager"), pm: await user("pm.d3", "Project Manager"), sm: await user("sm.d3", "Site Manager") };
  f.worker = (await db.query("INSERT INTO workers (fullName, nickname, createdBy) VALUES ('D3 Worker', 'N', $1) RETURNING workerId", [f.hr])).rows[0].workerid;
  // dispute_age_days is left at its default (3 days).
});

run("a dispute older than the limit is alerted once; the next sweep stays quiet", async () => {
  const id = await dispute("WithHR", 4);
  const first = await sweep.sweepOverdueDisputes(db, { now: T0 });
  assert.ok(first.alerted.includes(id));
  assert.deepEqual(await overdueEvents(id), ["WithHR"]);
  assert.deepEqual(await notified(f.gm, id), ["DisputeOverdue"]);
  assert.deepEqual(await notified(f.hr, id), [], "HR is only told while the Project Manager holds it");
  const again = await sweep.sweepOverdueDisputes(db, { now: at(1) });
  assert.ok(!again.alerted.includes(id));
  assert.deepEqual(await overdueEvents(id), ["WithHR"]);
  assert.deepEqual(await notified(f.gm, id), ["DisputeOverdue"]);
});

run("a young dispute is left alone, and one still being checked by the PM also alerts HR", async () => {
  const young = await dispute("WithHR", 1);
  const waiting = await dispute("PMVerification", 5);
  const out = await sweep.sweepOverdueDisputes(db, { now: T0 });
  assert.ok(!out.alerted.includes(young));
  assert.ok(out.alerted.includes(waiting));
  assert.deepEqual(await notified(f.hr, waiting), ["DisputeOverdue"]);
  assert.deepEqual(await notified(f.gm, waiting), ["DisputeOverdue"]);
  assert.deepEqual(await overdueEvents(young), []);
});

run("a state change starts a new clock", async () => {
  const id = await dispute("PMVerification", 6);
  await sweep.sweepOverdueDisputes(db, { now: T0 });
  assert.deepEqual(await overdueEvents(id), ["PMVerification"]);
  // The PM answers: the dispute is now with HR, and the clock restarts at that moment.
  await db.query("UPDATE disputes SET state = 'WithHR', stateChangedAt = $2::timestamptz WHERE disputeId = $1", [id, T0]);
  await sweep.sweepOverdueDisputes(db, { now: at(2) });
  assert.deepEqual(await overdueEvents(id), ["PMVerification"], "two days in the new state: not overdue yet");
  await sweep.sweepOverdueDisputes(db, { now: at(4) });
  assert.deepEqual(await overdueEvents(id), ["PMVerification", "WithHR"]);
  await sweep.sweepOverdueDisputes(db, { now: at(9) });
  assert.deepEqual(await overdueEvents(id), ["PMVerification", "WithHR"], "still once per state");
});

run("states with no clock are never alerted", async () => {
  const ids = [await dispute("Filed", 20), await dispute("Upheld", 20), await dispute("Denied", 20), await dispute("Closed", 20)];
  const out = await sweep.sweepOverdueDisputes(db, { now: T0 });
  for (const id of ids) assert.ok(!out.alerted.includes(id));
});

run("a second server that cannot get the lock skips the round", async () => {
  // The test transaction (db) already holds the sweep lock from the passes above, as a running server would while it sweeps.
  const other = new Client({ connectionString: process.env.DATABASE_URL });
  await other.connect();
  try {
    await other.query("BEGIN");
    const out = await sweep.sweepOverdueDisputes(other, { now: T0 });
    assert.equal(out.skipped, true);
    assert.deepEqual(out.alerted, []);
  } finally {
    await other.query("ROLLBACK");
    await other.end();
  }
});

run("teardown", async () => {
  await db.query("ROLLBACK");
  await db.end();
});
