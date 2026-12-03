// An approved expense can't be edited through resubmit, and resubmit never
// writes over a row that is no longer Rejected.
// The routes run for real. Only the database, auth and side services are replaced.

const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const express = require("express");

// Replace a module with a fake BEFORE the route file loads it.
function stub(relative, exports) {
  const file = require.resolve(relative);
  require.cache[file] = { id: file, filename: file, loaded: true, exports };
}

const db = { calls: [], row: null, updateExpensesRowCount: 1, notifyFails: false };
let inTransaction = false;
let currentUser = { id: "gm-1", role: "General Manager", name: "gm.general-manager" };

function norm(sql) {
  return String(sql).replace(/\s+/g, " ").trim().toLowerCase();
}

async function fakeQuery(sql, params = []) {
  db.calls.push({ sql, params, inTransaction });
  const text = norm(sql);
  if (text.startsWith("select * from expenses where expenseid")) {
    // Approve reads by id only. Resubmit also filters by the owner (second parameter).
    const row = db.row;
    if (!row) return { rowCount: 0, rows: [] };
    if (params.length > 1 && row.submittedby !== params[1]) return { rowCount: 0, rows: [] };
    return { rowCount: 1, rows: [row] };
  }
  if (text.startsWith("update expenses set status = 'approved'")) return { rowCount: 1, rows: [] };
  if (text.startsWith("update expenses")) {
    return { rowCount: db.updateExpensesRowCount, rows: db.updateExpensesRowCount ? [{ expenseID: params[params.length - 1] }] : [] };
  }
  if (text.startsWith("select name, projectmanagerid from projects")) return { rowCount: 1, rows: [{ name: "Tower A", projectmanagerid: "pm-1" }] };
  if (text.startsWith("savepoint") || text.startsWith("release savepoint") || text.startsWith("rollback to savepoint")) return { rowCount: 0, rows: [] };
  if (text.startsWith("insert into notifications")) {
    if (db.notifyFails) throw new Error("violates check constraint notifications_type_check");
    return { rowCount: 1, rows: [] };
  }
  if (text.startsWith("select 1 from tickets")) return { rowCount: 1, rows: [] };
  if (text.startsWith("select t.approvedbudget")) return { rowCount: 1, rows: [{ remaining: "100000.00" }] };
  return { rowCount: 0, rows: [] };
}

stub("../src/lib/db", {
  query: fakeQuery,
  withTransaction: async (fn) => {
    inTransaction = true;
    try { return await fn({ query: fakeQuery }); } finally { inTransaction = false; }
  },
});
stub("../src/middleware/auth", { requireAuth: (req, _res, next) => { req.user = currentUser; next(); } });
stub("../src/lib/receiptStorage", { receiptImageExists: async () => true });
stub("../src/lib/projectRules", { assertProjectActive: async () => {} });
stub("../src/lib/screenExpense", { screenExpense: async () => ({ flagTypes: [] }), screenOrFlag: async () => {} });

const expensesRouter = require("../src/routes/expenses");

function startServer() {
  const app = express();
  app.use(express.json());
  app.use("/api/expenses", expensesRouter);
  app.use((err, _req, res, _next) => res.status(err.status || 500).json({ error: err.message }));
  return new Promise((resolve) => {
    const server = http.createServer(app).listen(0, () => resolve(server));
  });
}

async function send(server, method, url, body) {
  const res = await fetch(`http://127.0.0.1:${server.address().port}${url}`, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

function callsStartingWith(prefix) {
  return db.calls.filter((c) => norm(c.sql).startsWith(prefix));
}

function reset({ user, row, updateExpensesRowCount = 1 } = {}) {
  db.calls.length = 0;
  db.row = row || null;
  db.updateExpensesRowCount = updateExpensesRowCount;
  db.notifyFails = false;
  currentUser = user || { id: "gm-1", role: "General Manager", name: "gm.general-manager" };
}

const expenseRow = (over = {}) => ({
  expenseid: "exp-1", projectid: "project-1", submittedby: "purchaser-1", status: "Pending",
  vendorname: "Cebu Builders Supply", amount: "500.00", ticketid: "ticket-1", ...over,
});

function resubmitBody() {
  return {
    vendorName: "Cebu Builders Supply",
    amount: 500,
    receiptDate: "2026-10-09",
    category: "Materials",
    lineItems: [{ description: "Portland cement 40kg", quantity: 1, amount: 500 }],
    tin: "123-456-789-000",
    birPermitNumber: "FP0123",
    birNumber: "OR 4567",
  };
}

const purchaser = { id: "purchaser-1", role: "Purchaser" };

test("resubmit: an approved expense is refused (409) and nothing is saved", async () => {
  const server = await startServer();
  try {
    reset({ user: purchaser, row: expenseRow({ status: "Approved" }) });
    const res = await send(server, "PATCH", "/api/expenses/exp-1/resubmit", resubmitBody());
    assert.equal(res.status, 409, JSON.stringify(res.body));
    assert.match(res.body.error, /Only a Rejected expense can be resubmitted/);
    assert.equal(callsStartingWith("update expenses").length, 0);
  } finally {
    server.close();
  }
});

test("resubmit: the UPDATE only touches a Rejected row", async () => {
  const server = await startServer();
  try {
    reset({ user: purchaser, row: expenseRow({ status: "Rejected" }) });
    const res = await send(server, "PATCH", "/api/expenses/exp-1/resubmit", resubmitBody());
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const [update] = callsStartingWith("update expenses");
    assert.match(norm(update.sql), /where expenseid = \$11 and status = 'rejected'/);
  } finally {
    server.close();
  }
});

test("resubmit: the project's PM is told it is back for review, in the same transaction", async () => {
  const server = await startServer();
  try {
    reset({ user: { ...purchaser, name: "Pat Purchaser" }, row: expenseRow({ status: "Rejected" }) });
    const res = await send(server, "PATCH", "/api/expenses/exp-1/resubmit", resubmitBody());
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const [note] = callsStartingWith("insert into notifications");
    assert.ok(note, "a notification was written");
    assert.equal(note.inTransaction, true);
    const [recipient, type, entityType, entityId, message] = note.params;
    assert.equal(recipient, "pm-1");
    assert.equal(type, "ExpenseResubmitted");
    assert.equal(entityType, "Expense");
    assert.equal(entityId, "exp-1");
    assert.match(message, /Pat Purchaser resubmitted an expense: Cebu Builders Supply .* on Tower A\./);
  } finally {
    server.close();
  }
});

test("resubmit: a failed notification (migration 060 not run yet) never fails the resubmit", async () => {
  const server = await startServer();
  try {
    reset({ user: { ...purchaser, name: "Pat Purchaser" }, row: expenseRow({ status: "Rejected" }) });
    db.notifyFails = true;
    const res = await send(server, "PATCH", "/api/expenses/exp-1/resubmit", resubmitBody());
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(callsStartingWith("rollback to savepoint").length, 1);
  } finally {
    server.close();
  }
});

test("resubmit: if the row stopped being Rejected before the UPDATE, 409 and no allocation change", async () => {
  const server = await startServer();
  try {
    reset({ user: purchaser, row: expenseRow({ status: "Rejected" }), updateExpensesRowCount: 0 });
    const res = await send(server, "PATCH", "/api/expenses/exp-1/resubmit", resubmitBody());
    assert.equal(res.status, 409, JSON.stringify(res.body));
    assert.equal(callsStartingWith("update receiptallocations").length, 0);
  } finally {
    server.close();
  }
});
