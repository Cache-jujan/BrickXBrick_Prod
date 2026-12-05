// CA1: the cash advance ledger and what a pay run deducts. Pure rules, then the real run flow in one rolled-back
// transaction on the local database (skipped without DATABASE_URL).
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const express = require("express");
const { Client } = require("pg");
const ca = require("../src/lib/cashAdvances");
const { computeSlip } = require("../src/lib/payCalc");
const fixture = require("./fixtures/payroll-site.json");

const pesos = (n) => Math.round(n * 100);

test("planned deduction: the installment of each open advance, the whole remainder without one, never more than the balance", () => {
  assert.equal(ca.plannedDeduction(undefined), 0);
  assert.equal(ca.plannedDeduction({ balanceCentavos: 0, advances: [] }), 0);
  assert.equal(ca.plannedDeduction({ balanceCentavos: 100000, advances: [{ caId: "a", remainingCentavos: 100000, installmentCentavos: 50000 }] }), 50000);
  assert.equal(ca.plannedDeduction({ balanceCentavos: 30000, advances: [{ caId: "a", remainingCentavos: 30000, installmentCentavos: 50000 }] }), 30000);
  assert.equal(ca.plannedDeduction({ balanceCentavos: 100000, advances: [{ caId: "a", remainingCentavos: 100000, installmentCentavos: null }] }), 100000);
  // two advances: 500 + 300, and an opening balance of 200 that belongs to no advance is taken whole
  assert.equal(ca.plannedDeduction({ balanceCentavos: 220000, advances: [
    { caId: "a", remainingCentavos: 100000, installmentCentavos: 50000 }, { caId: "b", remainingCentavos: 100000, installmentCentavos: 30000 }] }), 100000);
  assert.equal(ca.plannedDeduction({ balanceCentavos: 20000, advances: [] }), 20000);
});

test("the floor: the net never goes under it; below it already means nothing is taken", () => {
  assert.equal(ca.applyFloor(100000, 50000, 0), 50000);
  assert.equal(ca.applyFloor(30000, 50000, 0), 30000);
  assert.equal(ca.applyFloor(30000, 50000, 10000), 20000);
  assert.equal(ca.applyFloor(5000, 50000, 10000), 0);
  assert.equal(ca.applyFloor(-12700, 150000, 0), 0);
});

test("allocation: oldest advance first, then what no advance covers", () => {
  const adv = [{ caId: "a", remainingCentavos: 30000 }, { caId: "b", remainingCentavos: 100000 }];
  assert.deepEqual(ca.allocate(20000, adv), [{ caId: "a", amountCentavos: 20000 }]);
  assert.deepEqual(ca.allocate(80000, adv), [{ caId: "a", amountCentavos: 30000 }, { caId: "b", amountCentavos: 50000 }]);
  assert.deepEqual(ca.allocate(150000, adv), [{ caId: "a", amountCentavos: 30000 }, { caId: "b", amountCentavos: 100000 }, { caId: null, amountCentavos: 20000 }]);
});

test("fixture: where the Excel net is not negative the whole advance is deducted; the 4 negative rows are capped, the rest carried forward", () => {
  let matched = 0;
  let same = 0;
  const capped = [];
  for (const r of fixture.hourlyRows) {
    const before = computeSlip({
      days: [{ date: "2026-01-05", projectId: "p", regularHours: r.totalHours, otHours: r.otHours, lateMinutes: r.lateMinutes, rateCentavos: pesos(r.dailyRate), rateKind: "daily" }],
      allowances: r.allowances ? [{ label: "Allowance", amountCentavos: pesos(r.allowances) }] : [],
    });
    const planned = pesos(r.cashAdvanceDeduction);
    const take = ca.applyFloor(before.grossCentavos - before.deductionsCentavos, planned, 0);
    if (r.expectedNetExact >= 0) {
      assert.equal(take, planned, `${r.worker} ${r.period}`);
      const after = computeSlip({
        days: [{ date: "2026-01-05", projectId: "p", regularHours: r.totalHours, otHours: r.otHours, lateMinutes: r.lateMinutes, rateCentavos: pesos(r.dailyRate), rateKind: "daily" }],
        allowances: r.allowances ? [{ label: "Allowance", amountCentavos: pesos(r.allowances) }] : [],
        deductions: planned ? [{ kind: "cash_advance", amountCentavos: planned }] : [],
      });
      const plain = !r.holidayOtHours && !r.reimbursement && !r.payrollAdjustment && !r.addtlPay && !r.holidayPremium;
      if (plain) { assert.equal(after.netRoundedCentavos, pesos(r.expectedNet), `${r.worker}: the same net as the Excel`); same += 1; }
      matched += 1;
    } else {
      assert.ok(take < planned, "capped");
      assert.ok(before.grossCentavos - before.deductionsCentavos - take >= 0, "the net does not go negative");
      capped.push({ worker: r.worker, carried: planned - take });
    }
  }
  assert.equal(capped.length, 4);
  assert.equal(matched, fixture.hourlyRows.length - 4);
  assert.ok(same > 100, `${same} rows compared with the Excel net`);
  assert.ok(capped.every((c) => c.carried > 0));
  // The two rows with no hours at all: nothing can be taken, the whole 1,500 and 1,000 roll forward.
  assert.deepEqual(capped.filter((c) => c.carried === 150000 || c.carried === 100000).length, 2);
});

// ---------- the real flow ----------

const run = process.env.DATABASE_URL ? test : test.skip;
// Settings are changed in this process, not in system_settings: two test files writing the same row at the same time deadlock.
const settingsLib = require("../src/lib/payrollSettings");
const realGetSettings = settingsLib.getPayrollSettings;
const settingOverride = {};
settingsLib.getPayrollSettings = async (client) => ({ ...(await realGetSettings(client)), ...settingOverride });
function stub(relative, exports) {
  const file = require.resolve(relative);
  require.cache[file] = { id: file, filename: file, loaded: true, exports };
}
let db; let server; let me; let f;
async function call(method, url, body) {
  const res = await fetch(`http://127.0.0.1:${server.address().port}/api/pay-runs${url}`, { method, headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}
const as = (id, role) => { me = { id, role, name: role }; };
async function refused(sql, params, pattern) {
  await db.query("SAVEPOINT r");
  await assert.rejects(db.query(sql, params), pattern);
  await db.query("ROLLBACK TO SAVEPOINT r");
}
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
async function advance(worker, centavos, installment) {
  const caId = (await db.query(
    `INSERT INTO cash_advances (workerId, requestedBy, requestedCentavos, status, approvedBy, approvedAt, approvedCentavos, releasedBy, releasedAt, installmentCentavos)
     VALUES ($1, $2, $3, 'Released', $2, NOW(), $3, $2, NOW(), $4) RETURNING caId`, [worker, f.hr, centavos, installment])).rows[0].caid;
  await db.query("INSERT INTO cash_advance_ledger (workerId, caId, kind, amountCentavos, reason, createdBy) VALUES ($1, $2, 'advance', $3, 'Released', $4)", [worker, caId, centavos, f.hr]);
  return caId;
}
const balanceOf = async (w) => Number((await db.query("SELECT COALESCE(SUM(amountCentavos), 0) AS b FROM cash_advance_ledger WHERE workerId = $1", [w])).rows[0].b);
async function release(periodStart) {
  as(f.hr, "HR & Payroll Officer");
  const built = await call("POST", "/build", { payGroup: "site", periodStart });
  assert.equal(built.status, 201, JSON.stringify(built.body));
  const id = built.body.run.runId;
  const sub = await call("POST", `/${id}/submit`);
  assert.equal(sub.status, 200, JSON.stringify(sub.body));
  as(f.gm, "General Manager");
  const app = await call("POST", `/${id}/approve`);
  assert.equal(app.status, 200, JSON.stringify(app.body));
  as(f.hr, "HR & Payroll Officer");
  const rel = await call("POST", `/${id}/release`);
  assert.equal(rel.status, 200, JSON.stringify(rel.body));
  return { id, body: rel.body };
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
  app.use("/api/pay-runs", require("../src/routes/payRuns"));
  app.use((err, _req, res, _next) => res.status(err.status || 500).json({ error: err.message, details: err.details }));
  server = await new Promise((r) => { const s = http.createServer(app).listen(0, () => r(s)); });
  const user = async (name, role) => (await db.query(
    "INSERT INTO users (name, fullname, email, supabaseUserId, role, status) VALUES ($1, $2, $3, gen_random_uuid(), $4, 'Active') RETURNING userId",
    [name, `${name} full`, `${name}.ca1test@gmail.com`, role])).rows[0].userid;
  const hr = await user("hr.ca1", "HR & Payroll Officer");
  const gm = await user("gm.ca1", "General Manager");
  const pm = await user("pm.ca1", "Project Manager");
  const sm = await user("sm.ca1", "Site Manager");
  const project = (await db.query(
    `INSERT INTO projects (name, clientName, startDate, budget, status, projectManagerId, siteManagerId, createdBy)
     VALUES ('CA1 Project', 'Client', '2026-01-01', 1000, 'Active', $1, $2, $1) RETURNING projectId`, [pm, sm])).rows[0].projectid;
  const worker = async (name, daily) => {
    const id = (await db.query("INSERT INTO workers (fullName, nickname, createdBy) VALUES ($1, 'N', $2) RETURNING workerId", [name, hr])).rows[0].workerid;
    await db.query("INSERT INTO employment_stints (workerId, payGroup, startDate) VALUES ($1, 'site', '2026-01-01')", [id]);
    await db.query("INSERT INTO worker_rates (workerId, rateKind, dailyRateCentavos, effectiveDate) VALUES ($1, 'daily', $2, '2026-01-01')", [id, daily]);
    await db.query("INSERT INTO worker_assignments (workerId, projectId, fromDate) VALUES ($1, $2, '2026-01-01')", [id, project]);
    return id;
  };
  f = { hr, gm, pm, sm, project, inst: await worker("CA1 Installment", 65000), cap: await worker("CA1 Capped", 40000) };
  // Two weeks (Mon 6 Apr and Mon 13 Apr 2026): one 8-hour day each for both people.
  for (const date of ["2026-04-06", "2026-04-13"]) await attend(f.project, date, [f.inst, f.cap], f.sm);
  f.advInst = await advance(f.inst, 100000, 50000); // 1,000 with a 500 installment
  f.advCap = await advance(f.cap, 100000, null); // 1,000, all at once
});

run("a 1,000 advance with a 500 installment is deducted 500 on two runs and the balance reaches 0", async () => {
  as(f.hr, "HR & Payroll Officer");
  const first = await release("2026-04-06");
  const slip1 = first.body.payslips.find((p) => p.workerId === f.inst);
  const line1 = slip1.lines.find((l) => l.kind === "cash_advance");
  assert.equal(line1.amount, "500.00");
  assert.equal(slip1.net, "150.00");
  assert.equal(slip1.caBalanceAfter, "500.00", "the slip shows the balance after the line");
  assert.equal(await balanceOf(f.inst), 50000);
  const second = await release("2026-04-13");
  const slip2 = second.body.payslips.find((p) => p.workerId === f.inst);
  assert.equal(slip2.lines.find((l) => l.kind === "cash_advance").amount, "500.00");
  assert.equal(await balanceOf(f.inst), 0);
  assert.equal(slip2.caBalanceAfter, "0.00");
  // the advance is paid off and a third run would take nothing
  const rows = (await db.query("SELECT kind, amountCentavos FROM cash_advance_ledger WHERE workerId = $1 ORDER BY createdAt, entryId", [f.inst])).rows;
  assert.deepEqual(rows.map((r) => [r.kind, Number(r.amountcentavos)]), [["advance", 100000], ["deduction", -50000], ["deduction", -50000]]);
});

run("the floor: a worker who cannot pay it all has the rest carried forward, and a warning says so", async () => {
  // Worker 'cap' earns 400 a week with a 1,000 advance and no installment: each week takes all 400, the net is 0, the rest rolls on.
  const rows = (await db.query("SELECT kind, amountCentavos FROM cash_advance_ledger WHERE workerId = $1 ORDER BY createdAt, entryId", [f.cap])).rows;
  assert.deepEqual(rows.map((r) => [r.kind, Number(r.amountcentavos)]), [["advance", 100000], ["deduction", -40000], ["deduction", -40000]]);
  assert.equal(await balanceOf(f.cap), 20000, "1,000 - 400 - 400 carried forward");
});

run("the floor setting is respected: a floor of 250 pesos keeps 250 of the week's pay and 50 is carried forward", async () => {
  settingOverride.ca_net_floor_pesos = 250;
  await attend(f.project, "2026-04-20", [f.cap], f.sm);
  as(f.hr, "HR & Payroll Officer");
  const built = await call("POST", "/build", { payGroup: "site", periodStart: "2026-04-20" });
  assert.equal(built.status, 201, JSON.stringify(built.body));
  const slip = built.body.payslips.find((p) => p.workerId === f.cap);
  assert.equal(slip.lines.find((l) => l.kind === "cash_advance").amount, "150.00");
  assert.equal(slip.net, "250.00");
  assert.equal(slip.caBalanceAfter, "50.00", "the 200 owed minus the 150 taken");
  assert.ok(built.body.warnings.some((w) => w.code === "ca_carried_forward"));
  delete settingOverride.ca_net_floor_pesos;
});

run("a typed cash advance line is refused now; the ledger decides", async () => {
  as(f.hr, "HR & Payroll Officer");
  const built = await call("POST", "/build", { payGroup: "site", periodStart: "2026-04-27" });
  assert.equal(built.status, 201);
  const slipId = built.body.payslips[0]?.payslipId || "00000000-0000-4000-8000-000000000000";
  const res = await call("POST", `/${built.body.run.runId}/lines`, { payslipId: slipId, kind: "cash_advance", label: "CA", amount: 500, reason: "typed" });
  assert.equal(res.status, 400);
});

run("the ledger is insert-only, a correction or write-off needs a reason, and the balance equals the sum", async () => {
  await refused("UPDATE cash_advance_ledger SET amountCentavos = -1 WHERE workerId = $1", [f.inst], /insert-only/);
  await refused("DELETE FROM cash_advance_ledger WHERE workerId = $1", [f.inst], /insert-only/);
  await refused("TRUNCATE cash_advance_ledger", [], /cannot be truncated|truncate/);
  await refused("INSERT INTO cash_advance_ledger (workerId, kind, amountCentavos) VALUES ($1, 'correction', 100)", [f.inst], /cash_advance_ledger_reason/);
  await refused("INSERT INTO cash_advance_ledger (workerId, kind, amountCentavos, reason) VALUES ($1, 'write_off', 100, 'x')", [f.inst], /cash_advance_ledger_sign/);
  await refused("INSERT INTO cash_advance_ledger (workerId, kind, amountCentavos, reason) VALUES ($1, 'advance', -100, 'x')", [f.inst], /cash_advance_ledger_sign/);
  await db.query("INSERT INTO cash_advance_ledger (workerId, kind, amountCentavos, reason, createdBy) VALUES ($1, 'correction', 2500, 'Counted wrong', $2)", [f.inst, f.hr]);
  const view = await db.query("SELECT balanceCentavos FROM cash_advance_balances WHERE workerId = $1", [f.inst]);
  assert.equal(Number(view.rows[0].balancecentavos), await balanceOf(f.inst));
  assert.equal(await balanceOf(f.inst), 2500);
});

run("release writes the ledger once: the deduction of a released line cannot be written a second time", async () => {
  const line = (await db.query(
    `SELECT pl.lineId, pl.amountCentavos, ps.workerId FROM payslip_lines pl JOIN payslips ps USING (payslipId)
      WHERE pl.kind = 'cash_advance' AND ps.workerId = $1 AND ps.locked LIMIT 1`, [f.cap])).rows[0];
  await db.query("SAVEPOINT once");
  const added = await ca.writeDeductions(db, { workerId: f.cap, payslipLineId: line.lineid, amountCentavos: Number(line.amountcentavos), actorId: f.hr });
  await db.query("ROLLBACK TO SAVEPOINT once");
  assert.equal(added, 0, "the existing deduction is not repeated");
  const n = (await db.query("SELECT COUNT(*)::int AS n FROM cash_advance_ledger WHERE payslipLineId = $1", [line.lineid])).rows[0].n;
  assert.equal(n, 1);
});

run("release is refused when the balance no longer covers the line (another run took it first)", async () => {
  const w = f.cap;
  const bal = await balanceOf(w);
  await db.query("SAVEPOINT low");
  await assert.rejects(ca.writeDeductions(db, { workerId: w, payslipLineId: null, amountCentavos: bal + 100, actorId: f.hr }), /Build the pay run again/);
  await db.query("ROLLBACK TO SAVEPOINT low");
});

run("teardown", async () => { server.close(); await db.query("ROLLBACK"); await db.end(); });
