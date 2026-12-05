// W5: the masterfile import. The parser is tested with a small workbook built here (Worker A, Worker B, ...);
// no real names or pay. The route tests run against the local database inside one rolled-back transaction
// and are skipped without DATABASE_URL.
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const express = require("express");
const ExcelJS = require("exceljs");
const { Client } = require("pg");
const { parseMasterfileRows, parseMasterfileWorkbook, payGroupForSheet, pesosFromCell } = require("../src/lib/masterfileImport");

const cell = (v) => ({ v, f: null });
const sheetRows = (matrix) => { const rows = []; matrix.forEach((r, i) => { const c = []; r.forEach((v, j) => { if (v !== null && v !== undefined) c[j + 1] = cell(v); }); rows[i + 1] = c; }); return rows; };

async function workbookBuffer(sheets) {
  const wb = new ExcelJS.Workbook();
  for (const [name, matrix, state] of sheets) {
    const ws = wb.addWorksheet(name);
    if (state) ws.state = state;
    matrix.forEach((r) => ws.addRow(r));
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}

// Layouts as in inputs/masterfile-headers.md, filled with made-up people (Worker A...) and round amounts.
const SITE_HEADER = ["Names", "Position", "Location", "Daily Rate", "Hourly Rate", "Rate per Minute", "Total No. of HRS", "OT Hours", "Holiday OT ", "Total Pay "];
const pad = (n) => Array.from({ length: n }, () => ["JJC PAYROLL - title row"]);
const SITE = [
  ...pad(5),
  SITE_HEADER, // row 6
  ["Worker A", "Carpenter", "Project A", 650, 81.25],
  ["Worker B", "Mason", "project a ", "₱1,250.50"], // typed text amount
  ["Worker C", null, "Nowhere Site", null],
  ["Worker F", "Liaison", "X", 0], // flat weekly pay
  ["Worker D", "Helper", null, "abc"], // not an amount
  [null, null, null, null], // the first empty Names cell ends the sheet
  ["Worker Z", "Ignored", "Project A", 999],
  ["TOTAL"],
];
const OFFICE_BLOCK = ["Name", "Position", "Daily Rate", "Hourly Rate", "Total No. of HRS", "OT Hours", "Total Pay", "OT Pay", "Holiday OT", "Reimbursements", "Gross Pay", "Total Deductions", "Net Pay", "Pay (Round Off)"];
// two periods side by side: the right block is the latest
const OFFICE = [
  ...pad(8),
  [...OFFICE_BLOCK, ...OFFICE_BLOCK], // row 9
  ["Worker E", "Clerk", 500, null, null, null, null, null, null, null, null, null, null, null, "Worker E", "Clerk", 800],
  [" ", "blank name is skipped", 1],
  ["Total", null, 5],
  ["Worker G", "Clerk", 400, null, null, null, null, null, null, null, null, null, null, null, "Worker G", "Clerk", 450],
];
const OJT = [...pad(8), ["Name", "Position", "Daily Rate", "Hourly Rate"], ["Worker H", "Trainee", 300]];
const IMMERSION = [
  ["Week#1"],
  ["Name", "Weekly Allowance", "Rate per Day", "Rate per HR", "Days Rendered", "PAY", "OT Pay", "Balance 11/22", "Total Pay", "Remarks"],
  ["Student OLD", 1000],
  [null],
  ["Week#2"],
  ["Name", "Weekly Allowance", "Rate per Day", "Rate per HR", "Days Rendered", "PAY", "OT Pay", "Balance 11/29"],
  ["Student A", 1500],
  ["Student B", "₱1,200"],
];

test("pesosFromCell: numbers and typed pesos become text with at most 2 decimals; junk is null", () => {
  assert.equal(pesosFromCell(cell(650)), "650");
  assert.equal(pesosFromCell(cell(650.5)), "650.50");
  assert.equal(pesosFromCell(cell("₱1,250.50")), "1250.50");
  assert.equal(pesosFromCell(cell("PHP 700")), "700");
  for (const bad of [null, "", "abc", 0, -5, "12.345", NaN]) assert.equal(pesosFromCell(cell(bad)), null, String(bad));
});

test("pay group comes from the real sheet name; any other sheet is not imported", () => {
  assert.equal(payGroupForSheet("PAYROLL - SITE NEW"), "site");
  assert.equal(payGroupForSheet("Payroll-Office"), "office");
  assert.equal(payGroupForSheet("Payroll-OJT"), "ojt");
  assert.equal(payGroupForSheet("Immersion Allowance"), "immersion");
  for (const other of ["Payroll-Site", "Attendance -Site", "Sheet1", "OTHERS"]) assert.equal(payGroupForSheet(other), null, other);
});

test("site sheet: header on row 6, stops at the first empty Names cell, keeps source rows, flags flat weekly pay", () => {
  const r = parseMasterfileRows("PAYROLL - SITE NEW", sheetRows(SITE));
  assert.equal(r.skipped, false);
  assert.deepEqual(r.workers.map((w) => [w.name, w.sourceRow, w.dailyRate ?? null, w.site, w.flatWeekly ?? false]), [
    ["Worker A", 7, "650", "Project A", false],
    ["Worker B", 8, "1250.50", "project a", false],
    ["Worker C", 9, null, "Nowhere Site", false],
    ["Worker F", 10, null, null, true],
    ["Worker D", 11, null, null, false],
  ]);
  assert.equal(r.workers[0].position, "Carpenter");
  assert.equal(r.workers[0].payGroup, "site");
});

test("office sheet: the rightmost 14-column block (the latest period) is read; blank and total rows are skipped", () => {
  const r = parseMasterfileRows("Payroll-Office", sheetRows(OFFICE));
  assert.deepEqual(r.workers.map((w) => [w.name, w.dailyRate, w.payGroup, w.site]), [["Worker E", "800", "office", null], ["Worker G", "450", "office", null]]);
});

test("OJT sheet: one period, header on row 9", () => {
  const r = parseMasterfileRows("Payroll-OJT", sheetRows(OJT));
  assert.deepEqual(r.workers.map((w) => [w.name, w.dailyRate, w.payGroup]), [["Worker H", "300", "ojt"]]);
});

test("immersion sheet: only the last Week# block is read, and the allowance is the weekly allowance", () => {
  const r = parseMasterfileRows("Immersion Allowance", sheetRows(IMMERSION));
  assert.deepEqual(r.workers.map((w) => [w.name, w.weeklyAllowance, w.payGroup, w.dailyRate]), [["Student A", "1500", "immersion", undefined], ["Student B", "1200", "immersion", undefined]]);
});

test("a known sheet without its header row, or an unknown sheet, is skipped and not guessed", () => {
  const wrong = parseMasterfileRows("PAYROLL - SITE NEW", sheetRows([["Names", "Position", "Location", "Daily Rate"], ["Worker A", "x", "y", 1]])); // header on row 1, not 6
  assert.equal(wrong.skipped, true);
  assert.match(wrong.reason, /Row 6/);
  assert.equal(parseMasterfileRows("Sheet1", sheetRows(SITE)).skipped, true);
  assert.equal(parseMasterfileRows("Immersion Allowance", sheetRows([["Name"], ["x"]])).skipped, true);
});

test("parseMasterfileWorkbook: reads a real .xlsx, ignores hidden and other sheets, refuses a non-zip and a workbook with no known sheet", async () => {
  const buf = await workbookBuffer([
    ["PAYROLL - SITE NEW", SITE], ["Payroll-Office", OFFICE], ["Payroll-Site", [["Names", "Daily Rate"], ["Worker Old", 1]]],
    ["Payroll-OJT", OJT, "hidden"], ["Immersion Allowance", IMMERSION],
  ]);
  const r = await parseMasterfileWorkbook(buf);
  assert.deepEqual(r.sheets.map((s) => s.name), ["PAYROLL - SITE NEW", "Payroll-Office", "Immersion Allowance"]);
  assert.equal(r.workers.length, 5 + 2 + 2);
  assert.ok(!r.workers.some((w) => ["Worker Old", "Worker H", "Worker Z"].includes(w.name)));
  assert.equal(r.workers.find((w) => w.name === "Worker E").payGroup, "office");
  await assert.rejects(parseMasterfileWorkbook(Buffer.from("not a zip file at all")), (e) => e.status === 400);
  await assert.rejects(parseMasterfileWorkbook(await workbookBuffer([["Notes", [["x"]]]])), (e) => e.status === 400 && /No workers/.test(e.message));
});

// ---------- routes ----------

function stub(relative, exports) {
  const file = require.resolve(relative);
  require.cache[file] = { id: file, filename: file, loaded: true, exports };
}
const run = process.env.DATABASE_URL ? test : test.skip;
let db; let server; let me; let ids;

async function listen(router) {
  const app = express();
  app.use(express.json());
  app.use("/api/workforce/import", router);
  app.use((err, _req, res, _next) => res.status(err.status || 500).json({ error: err.message, details: err.details }));
  return new Promise((r) => { const s = http.createServer(app).listen(0, () => r(s)); });
}
const base = () => `http://127.0.0.1:${server.address().port}/api/workforce/import`;
async function preview(buffer, name = "masterfile.xlsx") {
  const form = new FormData();
  form.append("file", new Blob([buffer], { type: "application/octet-stream" }), name);
  const res = await fetch(`${base()}/preview`, { method: "POST", body: form });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}
async function commit(rows) {
  const res = await fetch(`${base()}/commit`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ rows }) });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

test("access: only HR may preview or commit (everyone else 403)", async () => {
  stub("../src/lib/db", { query: async () => ({ rows: [] }), withTransaction: async (fn) => fn({ query: async () => ({ rows: [] }) }) });
  stub("../src/middleware/auth", { requireAuth: (req, _res, next) => { req.user = me; next(); } });
  delete require.cache[require.resolve("../src/routes/workforce")];
  delete require.cache[require.resolve("../src/routes/workforceImport")];
  const s = await listen(require("../src/routes/workforceImport"));
  server = s;
  try {
    for (const role of ["General Manager", "Project Manager", "Site Manager", "Purchaser", "System Administrator"]) {
      me = { id: "u", role };
      assert.equal((await preview(Buffer.from("x"))).status, 403, `${role} preview`);
      assert.equal((await commit([])).status, 403, `${role} commit`);
    }
    me = { id: "u", role: "HR & Payroll Officer" };
    assert.equal((await commit([])).status, 400, "HR passes the gate; an empty list is a 400");
    const notXlsx = await preview(Buffer.from("x"), "list.csv");
    assert.equal(notXlsx.status, 400);
  } finally { s.close(); }
});

run("db setup", async () => {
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
  delete require.cache[require.resolve("../src/routes/workforce")];
  delete require.cache[require.resolve("../src/routes/workforceImport")];
  server = await listen(require("../src/routes/workforceImport"));
  const user = async (name, role) => (await db.query(
    "INSERT INTO users (name, fullname, email, supabaseUserId, role, status) VALUES ($1, $2, $3, gen_random_uuid(), $4, 'Active') RETURNING userId",
    [name, `${name} full`, `${name}.w5test@gmail.com`, role])).rows[0].userid;
  const hr = await user("hr.w5", "HR & Payroll Officer");
  const gm = await user("gm.w5", "General Manager");
  const pA = (await db.query(
    `INSERT INTO projects (name, clientName, startDate, budget, status, projectManagerId, siteManagerId, createdBy)
     VALUES ('Project A', 'Client', '2026-01-01', 1000, 'Active', $1, NULL, $1) RETURNING projectId`, [gm])).rows[0].projectid;
  ids = { hr, gm, pA };
  me = { id: hr, role: "HR & Payroll Officer", name: "HR" };
});

run("preview: proposed rows with flags (same first name, similar to an existing worker, missing rate, unknown site); nothing is written", async () => {
  await db.query("INSERT INTO workers (fullName, createdBy) VALUES ('Worker Alpha Existing', $1)", [ids.hr]);
  const before = (await db.query("SELECT COUNT(*)::int AS n FROM workers")).rows[0].n;
  const buf = await workbookBuffer([["PAYROLL - SITE NEW", [
    ...pad(5), ["Names", "Position", "Location", "Daily Rate"],
    ["Worker Alpha Existing", "Carpenter", "Project A", 650],
    ["Juan", "Mason", "Project A", 700],
    ["Juan Reyes", "Helper", "Nowhere", null],
    ["Worker Flat", "Liaison", "X", 0],
  ]]]);
  const res = await preview(buf);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const [a, b, c] = res.body.rows;
  assert.ok(a.flags.includes("similar_existing"));
  assert.equal(a.projectId, ids.pA);
  assert.ok(b.flags.includes("first_name_only") && b.flags.includes("same_first_name"));
  assert.ok(c.flags.includes("same_first_name") && c.flags.includes("missing_rate") && c.flags.includes("unknown_site"));
  assert.equal(c.projectId, null);
  const flat = res.body.rows[3];
  assert.ok(flat.flags.includes("flat_weekly") && !flat.flags.includes("missing_rate") && !flat.flags.includes("unknown_site"));
  assert.equal(flat.rateKind, "flat_weekly");
  assert.ok(res.body.projects.some((p) => p.projectId === ids.pA));
  assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM workers")).rows[0].n, before);
});

run("commit: every row is hired through the same function, with audit reason 'masterfile import'", async () => {
  const res = await commit([
    { name: "Worker B1", nickname: "B", position: "Mason", payGroup: "site", projectId: ids.pA, rate: "700.50", startDate: "2026-03-02" },
    { name: "Student B2", payGroup: "immersion", rate: "1500" },
  ]);
  assert.equal(res.status, 201, JSON.stringify(res.body));
  assert.equal(res.body.imported, 2);
  const id = res.body.workers[0].workerId;
  const rate = (await db.query("SELECT dailyRateCentavos, rateKind FROM worker_rates WHERE workerId = $1", [id])).rows[0];
  assert.equal(rate.dailyratecentavos, 70050);
  const reasons = (await db.query("SELECT action, reason FROM audit_events WHERE entityId = $1 ORDER BY action", [id])).rows;
  assert.deepEqual(reasons.map((r) => r.action), ["worker_assigned", "worker_hired", "worker_rate_set"]);
  assert.ok(reasons.every((r) => r.reason === "masterfile import"));
  const imm = (await db.query("SELECT rateKind FROM worker_rates WHERE workerId = $1", [res.body.workers[1].workerId])).rows[0];
  assert.equal(imm.ratekind, "weekly_allowance");
  const flat = await commit([{ name: "Worker Flat C", payGroup: "site", rate: "1500", rateKind: "flat_weekly" }]);
  assert.equal(flat.status, 201, JSON.stringify(flat.body));
  assert.equal((await db.query("SELECT rateKind, dailyRateCentavos FROM worker_rates WHERE workerId = $1", [flat.body.workers[0].workerId])).rows[0].ratekind, "flat_weekly");
  assert.equal((await commit([{ name: "Worker Bad Kind", payGroup: "site", rate: "1", rateKind: "hourly" }])).status, 422);
});

run("commit: one bad row refuses the whole file and names the row; nothing is hired", async () => {
  const before = (await db.query("SELECT COUNT(*)::int AS n FROM workers")).rows[0].n;
  const res = await commit([
    { name: "Worker C1", payGroup: "site", rate: "650" },
    { name: "Worker C2", payGroup: "site", rate: "" },
    { name: "Worker C3", payGroup: "casual", rate: "650" },
  ]);
  assert.equal(res.status, 422, JSON.stringify(res.body));
  assert.deepEqual(res.body.rowErrors.map((e) => e.row).sort(), [1, 2]);
  assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM workers")).rows[0].n, before);
});

run("commit: a closed project fails the whole file (rolled back); a name already on the list needs allowDuplicate", async () => {
  const closed = (await db.query(
    `INSERT INTO projects (name, clientName, startDate, budget, status, projectManagerId, createdBy)
     VALUES ('Closed P', 'Client', '2026-01-01', 1000, 'Completed', $1, $1) RETURNING projectId`, [ids.gm])).rows[0].projectid;
  const before = (await db.query("SELECT COUNT(*)::int AS n FROM workers")).rows[0].n;
  const bad = await commit([{ name: "Worker D1", payGroup: "site", rate: "650" }, { name: "Worker D2", payGroup: "site", rate: "650", projectId: closed }]);
  assert.equal(bad.status, 409, JSON.stringify(bad.body));
  assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM workers")).rows[0].n, before);

  const dup = await commit([{ name: "worker b1", payGroup: "site", rate: "650" }]);
  assert.equal(dup.status, 422);
  assert.match(dup.body.rowErrors[0].message, /already on the list/);
  const ok = await commit([{ name: "worker b1", payGroup: "site", rate: "650", allowDuplicate: true }]);
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
});

run("db teardown", async () => { server.close(); await db.query("ROLLBACK"); await db.end(); });
