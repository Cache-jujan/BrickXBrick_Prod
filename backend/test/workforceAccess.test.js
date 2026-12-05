// W2: who may use /api/workforce. HR writes, the General Manager reads, nobody else gets in.
// The database is replaced by one that fails if it is used: every check here happens before any query.
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const express = require("express");

function stub(relative, exports) {
  const file = require.resolve(relative);
  require.cache[file] = { id: file, filename: file, loaded: true, exports };
}
const boom = async () => { throw Object.assign(new Error("db used"), { status: 500 }); };
stub("../src/lib/db", { query: boom, withTransaction: boom });
let me = { id: "u1", role: "HR & Payroll Officer" };
stub("../src/middleware/auth", { requireAuth: (req, _res, next) => { req.user = me; next(); } });
const router = require("../src/routes/workforce");

function listen() {
  const app = express();
  app.use(express.json());
  app.use("/api/workforce", router);
  app.use((err, _req, res, _next) => res.status(err.status || 500).json({ error: err.message }));
  return new Promise((r) => { const s = http.createServer(app).listen(0, () => r(s)); });
}
async function call(server, method, url, body) {
  const res = await fetch(`http://127.0.0.1:${server.address().port}${url}`, {
    method, headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined,
  });
  return res.status;
}
const ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const WRITES = [
  ["POST", "/api/workforce/workers"], ["POST", `/api/workforce/workers/${ID}/rehire`], ["POST", `/api/workforce/workers/${ID}/transfer`],
  ["POST", `/api/workforce/workers/${ID}/separate`], ["POST", `/api/workforce/workers/${ID}/rates`],
];

test("Site Manager, Purchaser, Project Manager and Administrator get 403 everywhere", async () => {
  const server = await listen();
  try {
    for (const role of ["Site Manager", "Purchaser", "Project Manager", "System Administrator"]) {
      me = { id: "u2", role };
      assert.equal(await call(server, "GET", "/api/workforce/workers"), 403, `${role} list`);
      assert.equal(await call(server, "GET", `/api/workforce/workers/${ID}`), 403, `${role} one`);
      assert.equal(await call(server, "GET", "/api/workforce/projects"), 403, `${role} project picker`);
      assert.equal(await call(server, "POST", "/api/workforce/workers/similar", { name: "Juan Cruz" }), 403, `${role} similar`);
      for (const [m, u] of WRITES) assert.equal(await call(server, m, u, {}), 403, `${role} ${u}`);
    }
  } finally { server.close(); }
});

test("the General Manager can read but every write is 403", async () => {
  const server = await listen();
  try {
    me = { id: "u3", role: "General Manager" };
    for (const [m, u] of WRITES) assert.equal(await call(server, m, u, {}), 403, u);
    // reading passes the gate: a bad id is a 400, not a 403
    assert.equal(await call(server, "GET", "/api/workforce/workers/not-an-id"), 400);
  } finally { server.close(); }
});

test("HR passes the gate on writes: bad input is a 400 before any database call", async () => {
  const server = await listen();
  try {
    me = { id: "u4", role: "HR & Payroll Officer" };
    assert.equal(await call(server, "POST", "/api/workforce/workers", {}), 400);
    assert.equal(await call(server, "POST", `/api/workforce/workers/${ID}/rates`, { amount: "650.123", effectiveDate: "2026-01-01", reason: "x" }), 400);
    assert.equal(await call(server, "POST", `/api/workforce/workers/${ID}/separate`, { lastDay: "2026-01-01", reason: "Fired" }), 400);
    assert.equal(await call(server, "POST", `/api/workforce/workers/${ID}/transfer`, { projectId: "nope", fromDate: "2026-01-01" }), 400);
  } finally { server.close(); }
});
