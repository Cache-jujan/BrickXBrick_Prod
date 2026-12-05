// B5: who may read the full audit log (GET /api/audit). HR reads, nobody writes through it.
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const express = require("express");

function stub(relative, exports) {
  const file = require.resolve(relative);
  require.cache[file] = { id: file, filename: file, loaded: true, exports };
}

let me = { id: "u1", role: "General Manager" };
const sqls = [];
async function fakeQuery(sql) {
  sqls.push(String(sql));
  if (/COUNT\(\*\)/.test(sql)) return { rows: [{ n: 1 }] };
  return {
    rows: [{
      eventid: "e1", occurredat: new Date("2026-12-01T00:00:00Z"), actorid: "u1", actorname: "GM", actorrole: "General Manager",
      action: "setting_changed", entitytype: "Setting", entityid: null, projectid: null, projectname: null,
      field: "payroll_ot_cap_hours", oldvalue: "4", newvalue: "3", reason: null, details: null,
    }],
  };
}
stub("../src/lib/db", { query: fakeQuery });
stub("../src/middleware/auth", { requireAuth: (req, _res, next) => { req.user = me; next(); } });
const { allRouter, projectRouter } = require("../src/routes/audit");

function listen() {
  const app = express();
  app.use("/api/audit", allRouter);
  app.use("/api/projects/:projectId/audit", projectRouter);
  return new Promise((resolve) => { const s = http.createServer(app).listen(0, () => resolve(s)); });
}
async function req(server, method, url) {
  const res = await fetch(`http://127.0.0.1:${server.address().port}${url}`, { method });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

test("the full log: GM and HR read it; Site Manager, Purchaser, PM and Administrator cannot", async () => {
  const server = await listen();
  try {
    for (const role of ["General Manager", "HR & Payroll Officer"]) {
      me = { id: "u1", role };
      const res = await req(server, "GET", "/api/audit");
      assert.equal(res.status, 200, role);
      assert.equal(res.body.events[0].entityType, "Setting");
    }
    for (const role of ["Site Manager", "Purchaser", "Project Manager", "System Administrator"]) {
      me = { id: "u2", role };
      assert.equal((await req(server, "GET", "/api/audit")).status, 403, role);
    }
  } finally { server.close(); }
});

test("HR can filter by Setting, and the log is read-only (no write routes)", async () => {
  const server = await listen();
  try {
    me = { id: "u3", role: "HR & Payroll Officer" };
    assert.equal((await req(server, "GET", "/api/audit?entityType=Setting")).status, 200);
    assert.equal((await req(server, "GET", "/api/audit?entityType=Nope")).status, 400);
    for (const method of ["POST", "PATCH", "PUT", "DELETE"]) {
      assert.equal((await req(server, method, "/api/audit")).status, 404, method);
    }
  } finally { server.close(); }
});

test("HR does not get the per-project history (it is for the GM and the project's PM)", async () => {
  const server = await listen();
  try {
    me = { id: "u3", role: "HR & Payroll Officer" };
    assert.equal((await req(server, "GET", "/api/projects/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/audit")).status, 403);
  } finally { server.close(); }
});

test("the project filter list: GM and HR read names only (no money); others get 403", async () => {
  const server = await listen();
  try {
    for (const role of ["General Manager", "HR & Payroll Officer"]) {
      me = { id: "u1", role };
      const res = await req(server, "GET", "/api/audit/projects");
      assert.equal(res.status, 200, role);
    }
    assert.ok(!sqls.some((q) => /budget/i.test(q) && /FROM projects/.test(q)));
    for (const role of ["Project Manager", "Site Manager", "Purchaser", "System Administrator"]) {
      me = { id: "u2", role };
      assert.equal((await req(server, "GET", "/api/audit/projects")).status, 403, role);
    }
  } finally { server.close(); }
});

test("the trigger that blocks edits is still in the migration (UPDATE, DELETE and TRUNCATE are refused)", () => {
  const sql = require("node:fs").readFileSync(require("node:path").join(__dirname, "../../infra/db/migrations/071_audit_events.sql"), "utf8");
  assert.match(sql, /BEFORE UPDATE OR DELETE ON audit_events/);
  assert.match(sql, /BEFORE TRUNCATE ON audit_events/);
});

const dbTest = process.env.DATABASE_URL ? test : test.skip;
dbTest("database: UPDATE on audit_events is refused", async () => {
  const { Client } = require("pg");
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    await client.query("BEGIN");
    await client.query("INSERT INTO audit_events (action, entityType) VALUES ('test', 'Setting')");
    await assert.rejects(client.query("UPDATE audit_events SET reason = 'x' WHERE action = 'test'"), /append-only/);
  } finally {
    await client.query("ROLLBACK");
    await client.end();
  }
});
