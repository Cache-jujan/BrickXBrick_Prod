// F1: "Enforce change password upon login" and safe role changes.
//
//   1. The System Administrator can only SEND a password email; no route
//      accepts a password typed by an admin.
//   2. A role change or deactivation is refused while the person still holds
//      open work (projects, tasks, material requests), naming what to reassign.
//
// The routes run for real; the database, auth and Supabase are replaced.
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const express = require("express");
const { describeOpenWork, hasOpenWork } = require("../src/lib/userOpenWork");

process.env.FRONTEND_URL = "http://127.0.0.1:5173";

function stub(relative, exports) {
  const file = require.resolve(relative);
  require.cache[file] = { id: file, filename: file, loaded: true, exports };
}

const USER_ID = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const state = {
  user: null, // the Users row
  authUser: null, // the Supabase auth user
  openProjects: [],
  openTasks: 0,
  openRequests: 0,
  activeInRole: {}, // active accounts per role, for the account limits
  calls: [],
  me: { id: "admin-1", role: "System Administrator" },
  emailTaken: false, // the duplicate-email pre-check finds an account
  insertError: null, // thrown by the INSERT (e.g. a unique violation)
  deletedAuthUsers: [],
};

/** Record SQL calls and return user and open-work fixtures for the admin route tests. */
async function fakeQuery(sql, params = []) {
  const text = String(sql).replace(/\s+/g, " ").trim().toLowerCase();
  state.calls.push({ text, params });
  if (text.startsWith("select 1 from users where lower(email)")) {
    return state.emailTaken ? { rowCount: 1, rows: [{ "?column?": 1 }] } : { rowCount: 0, rows: [] };
  }
  if (text.startsWith("insert into users")) {
    if (state.insertError) throw state.insertError;
    return { rowCount: 1, rows: [{ userid: "new-1", name: params[0], email: params[1], role: params[3], status: "Active" }] };
  }
  if (text.startsWith("select userid, name, email, role, status, supabaseuserid from users")) {
    return state.user ? { rowCount: 1, rows: [state.user] } : { rowCount: 0, rows: [] };
  }
  if (text.startsWith("select name, case when projectmanagerid")) {
    return { rowCount: state.openProjects.length, rows: state.openProjects.map((name) => ({ name, asrole: "Project Manager" })) };
  }
  if (text.includes("from tasks t")) return { rowCount: 1, rows: [{ n: state.openTasks }] };
  if (text.includes("from tickets")) return { rowCount: 1, rows: [{ n: state.openRequests }] };
  if (text.startsWith("update users set role")) {
    return { rowCount: 1, rows: [{ ...state.user, role: params[0] || state.user.role, status: params[1] || state.user.status }] };
  }
  if (text.startsWith("select count(*)::int as n from users")) {
    return { rowCount: 1, rows: [{ n: state.activeInRole[params[0]] || 0 }] };
  }
  if (text.startsWith("update users set status = 'inactive'")) return { rowCount: 1, rows: [{ userid: USER_ID, status: "Inactive" }] };
  return { rowCount: 1, rows: [] };
}

const supabase = { recovery: [], invites: [], inviteOpts: [], passwordUpdates: [] };
stub("../src/lib/db", { query: fakeQuery, withTransaction: async (fn) => fn({ query: fakeQuery }) });
stub("../src/middleware/auth", {
  requireAuth: (req, _res, next) => {
    req.user = state.me;
    next();
  },
});
stub("../src/lib/supabaseAdmin", {
  supabaseAdmin: {
    auth: {
      admin: {
        getUserById: async () => ({ data: { user: state.authUser }, error: null }),
        /** Capture the invite recipient and options, then return a synthetic auth user. */
        inviteUserByEmail: async (email, opts) => {
          supabase.invites.push(email);
          supabase.inviteOpts.push(opts);
          return { data: { user: { id: "auth-1" } }, error: null };
        },
        deleteUser: async (id) => {
          state.deletedAuthUsers.push(id);
          return { data: {}, error: null };
        },
        updateUserById: async (id, attrs) => {
          supabase.passwordUpdates.push({ id, attrs });
          return { data: {}, error: null };
        },
      },
    },
  },
});
stub("../src/lib/supabaseAnon", {
  supabaseAnon: {
    auth: {
      resetPasswordForEmail: async (email, opts) => {
        supabase.recovery.push({ email, opts });
        return { data: {}, error: null };
      },
    },
  },
});

const adminRouter = require("../src/routes/adminUsers");

/** Restore the user, auth state, open work, and captured calls before each route test. */
function reset({ confirmed = true, status = "Active" } = {}) {
  state.user = {
    userid: USER_ID,
    name: "Test PM",
    email: "testpm.sample@gmail.com",
    role: "Project Manager",
    status,
    supabaseuserid: "auth-1",
  };
  state.authUser = { id: "auth-1", email_confirmed_at: confirmed ? "2026-09-01T00:00:00Z" : null };
  state.openProjects = [];
  state.openTasks = 0;
  state.openRequests = 0;
  state.activeInRole = {};
  state.emailTaken = false;
  state.insertError = null;
  state.deletedAuthUsers.length = 0;
  state.calls.length = 0;
  state.me = { id: "admin-1", role: "System Administrator" };
  supabase.recovery.length = 0;
  supabase.invites.length = 0;
  supabase.inviteOpts.length = 0;
  supabase.passwordUpdates.length = 0;
}

async function call(method, url, body) {
  const app = express();
  app.use(express.json());
  app.use("/api/admin/users", adminRouter);
  const server = await new Promise((resolve) => {
    const s = http.createServer(app).listen(0, () => resolve(s));
  });
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}${url}`, {
      method,
      headers: { "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: await res.json().catch(() => ({})) };
  } finally {
    server.close();
  }
}

// 1. password emails

test("send password email to an active account: recovery link, current password untouched, lockout cleared", async () => {
  reset({ confirmed: true });
  const res = await call("POST", `/api/admin/users/${USER_ID}/send-password-email`);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.channel, "recovery");
  assert.equal(supabase.recovery.length, 1);
  assert.equal(supabase.recovery[0].email, "testpm.sample@gmail.com");
  assert.equal(supabase.recovery[0].opts.redirectTo, "http://127.0.0.1:5173/set-password");
  assert.equal(supabase.passwordUpdates.length, 0, "the current password is not changed until the user sets a new one");
  assert.ok(state.calls.some((c) => c.text.includes("lockoutuntil = null")), "lockout cleared");
});

test("send password email to an account that never set a password: the invite is sent again", async () => {
  reset({ confirmed: false });
  const res = await call("POST", `/api/admin/users/${USER_ID}/send-password-email`);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.channel, "invite");
  assert.deepEqual(supabase.invites, ["testpm.sample@gmail.com"]);
  assert.equal(supabase.inviteOpts[0].redirectTo, "http://127.0.0.1:5173/set-password");
  assert.equal(supabase.recovery.length, 0);
});

test("a new account's invite email opens the Set your password page, not Sign in", async () => {
  reset();
  const res = await call("POST", "/api/admin/users", {
    name: "Sample Purchaser",
    email: "samplebuyer@gmail.com",
    role: "Purchaser",
  });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  assert.deepEqual(supabase.invites, ["samplebuyer@gmail.com"]);
  assert.equal(supabase.inviteOpts[0].redirectTo, "http://127.0.0.1:5173/set-password");
  assert.deepEqual(supabase.inviteOpts[0].data, { role: "Purchaser" });
});

test("a deactivated account gets no password email", async () => {
  reset({ status: "Inactive" });
  const res = await call("POST", `/api/admin/users/${USER_ID}/send-password-email`);
  assert.equal(res.status, 409);
  assert.equal(supabase.recovery.length + supabase.invites.length, 0);
});

test("no route accepts an admin-typed password any more", async () => {
  reset();
  const res = await call("POST", `/api/admin/users/${USER_ID}/reset-password`, { newPassword: "Chosen-By-Admin-1" });
  assert.equal(res.status, 404);
  assert.equal(supabase.passwordUpdates.length, 0);
});

test("only a System Administrator can send password emails", async () => {
  reset();
  state.me = { id: "gm-1", role: "General Manager" };
  const res = await call("POST", `/api/admin/users/${USER_ID}/send-password-email`);
  assert.equal(res.status, 403);
});

// 2. role change / deactivation guard

test("changing the role of a PM who still manages open projects is refused, naming them", async () => {
  reset();
  state.openProjects = ["Mandaue Riverside Food Park", "PickleHaus Indoor Courts"];
  const res = await call("PATCH", `/api/admin/users/${USER_ID}`, { role: "Purchaser" });
  assert.equal(res.status, 409);
  assert.equal(res.body.code, "user_has_open_work");
  assert.match(res.body.error, /Test PM still manages 2 open projects \(Mandaue Riverside Food Park, PickleHaus Indoor Courts\)/);
  assert.ok(!state.calls.some((c) => c.text.startsWith("update users set role")), "nothing changed");
});

test("deactivating someone with unfinished tasks is refused", async () => {
  reset();
  state.openTasks = 3;
  const res = await call("POST", `/api/admin/users/${USER_ID}/deactivate`);
  assert.equal(res.status, 409);
  assert.match(res.body.error, /has 3 unfinished tasks/);
});

test("deactivating through PATCH status is guarded the same way", async () => {
  reset();
  state.openRequests = 1;
  const res = await call("PATCH", `/api/admin/users/${USER_ID}`, { status: "Inactive" });
  assert.equal(res.status, 409);
  assert.match(res.body.error, /1 material request waiting on them/);
});

test("with no open work, the role change goes through", async () => {
  reset();
  const res = await call("PATCH", `/api/admin/users/${USER_ID}`, { role: "Purchaser" });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.role, "Purchaser");
});

test("reactivating or saving the same role is never blocked", async () => {
  reset({ status: "Inactive" });
  state.openProjects = ["Old Project"];
  const reactivate = await call("PATCH", `/api/admin/users/${USER_ID}`, { status: "Active" });
  assert.equal(reactivate.status, 200);
  reset();
  state.openProjects = ["Old Project"];
  const sameRole = await call("PATCH", `/api/admin/users/${USER_ID}`, { role: "Project Manager" });
  assert.equal(sameRole.status, 200);
});

test("the open-work message lists at most three projects and joins the parts", () => {
  const work = { projects: ["A", "B", "C", "D"].map((name) => ({ name })), openTasks: 1, openRequests: 2 };
  assert.ok(hasOpenWork(work));
  assert.equal(
    describeOpenWork("Juan", work),
    "Juan still manages 4 open projects (A, B, C, +1 more), has 1 unfinished task and has 2 material requests waiting on them. Reassign them first, then try again."
  );
  assert.equal(hasOpenWork({ projects: [], openTasks: 0, openRequests: 0 }), false);
});

test("PATCH refuses a status other than Active or Inactive", async () => {
  reset();
  for (const bad of ["Suspended", "", null, 5]) {
    const res = await call("PATCH", `/api/admin/users/${USER_ID}`, { status: bad });
    assert.equal(res.status, 400, `status ${JSON.stringify(bad)} refused`);
    assert.match(res.body.error, /Active or Inactive/);
  }
  assert.ok(!state.calls.some((c) => c.text.startsWith("update users")), "nothing written");
});


// 3. account limits: how many active accounts each role may have

const NEW_ACCOUNT = { name: "Ana Reyes", email: "ana.reyes01@gmail.com" };

test("creating an account in a full role is refused before any invitation is sent", async () => {
  reset();
  state.activeInRole = { "Project Manager": 2 };
  const res = await call("POST", "/api/admin/users", { ...NEW_ACCOUNT, role: "Project Manager" });
  assert.equal(res.status, 409, JSON.stringify(res.body));
  assert.equal(res.body.code, "role_limit_reached");
  assert.equal(res.body.limit, 2);
  assert.equal(supabase.invites.length, 0, "no invitation sent");
  assert.ok(!state.calls.some((c) => c.text.startsWith("insert into users")), "nothing saved");
});

test("an HR & Payroll Officer account can be created, and the HR role has its own limit of 2", async () => {
  reset();
  state.activeInRole = { "HR & Payroll Officer": 1 };
  const ok = await call("POST", "/api/admin/users", { ...NEW_ACCOUNT, role: "HR & Payroll Officer" });
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  reset();
  state.activeInRole = { "HR & Payroll Officer": 2 };
  const full = await call("POST", "/api/admin/users", { ...NEW_ACCOUNT, role: "HR & Payroll Officer" });
  assert.equal(full.status, 409, JSON.stringify(full.body));
  assert.equal(full.body.code, "role_limit_reached");
  assert.equal(full.body.limit, 2);
});

test("a role with room still gets its new account", async () => {
  reset();
  state.activeInRole = { "Project Manager": 1 };
  const res = await call("POST", "/api/admin/users", { ...NEW_ACCOUNT, role: "Project Manager" });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  assert.equal(supabase.invites.length, 1);
});

test("changing someone into a full role is refused and nothing is written", async () => {
  reset();
  state.activeInRole = { Purchaser: 2 };
  const res = await call("PATCH", `/api/admin/users/${USER_ID}`, { role: "Purchaser" });
  assert.equal(res.status, 409, JSON.stringify(res.body));
  assert.equal(res.body.code, "role_limit_reached");
  assert.ok(!state.calls.some((c) => c.text.startsWith("update users")), "nothing written");
});

test("reactivating an inactive account whose role is full is refused; saving the same role is not", async () => {
  reset({ status: "Inactive" });
  state.activeInRole = { "Project Manager": 2 };
  const reactivate = await call("PATCH", `/api/admin/users/${USER_ID}`, { status: "Active" });
  assert.equal(reactivate.status, 409, JSON.stringify(reactivate.body));
  reset();
  state.activeInRole = { "Project Manager": 2 };
  const sameRole = await call("PATCH", `/api/admin/users/${USER_ID}`, { role: "Project Manager" });
  assert.equal(sameRole.status, 200, "an account already in the role takes no new place");
});

test("the System Administrator reads and changes the limits; bad numbers and other roles are refused", async () => {
  reset();
  const read = await call("GET", "/api/admin/users/limits");
  assert.equal(read.status, 200);
  assert.equal(read.body.roles.length, 6);
  const save = await call("PATCH", "/api/admin/users/limits", { limits: { "Project Manager": 4 } });
  assert.equal(save.status, 200, JSON.stringify(save.body));
  assert.ok(state.calls.some((c) => c.text.startsWith("insert into system_settings") && c.params[0] === "max_accounts_project_manager" && c.params[1] === "4"));
  const bad = await call("PATCH", "/api/admin/users/limits", { limits: { "Project Manager": 0 } });
  assert.equal(bad.status, 400);
  state.me = { id: "gm-1", role: "General Manager" };
  assert.equal((await call("GET", "/api/admin/users/limits")).status, 403);
  assert.equal((await call("PATCH", "/api/admin/users/limits", { limits: { "Project Manager": 3 } })).status, 403);
});


// 4. C2: a duplicate email is a friendly 409, whatever the capital letters

test("an email that already has an account (in any case) is refused with a clear 409", async () => {
  reset();
  state.emailTaken = true;
  const res = await call("POST", "/api/admin/users", { name: "Ana Reyes", email: "Ana.Reyes01@Gmail.com", role: "Purchaser" });
  assert.equal(res.status, 409, JSON.stringify(res.body));
  assert.equal(res.body.error, "An account with this email already exists.");
  assert.equal(res.body.field, "email");
  const check = state.calls.find((c) => c.text.startsWith("select 1 from users where lower(email)"));
  assert.deepEqual(check.params, ["ana.reyes01@gmail.com"], "the lookup uses the lower-cased email");
  assert.equal(supabase.invites.length, 0, "no invitation sent");
});

test("two admins adding the same email at once: the database's unique error becomes the same 409 and the invite is undone", async () => {
  reset();
  state.insertError = Object.assign(new Error("duplicate key value violates unique constraint"), {
    code: "23505",
    constraint: "users_email_lower_uq",
  });
  const res = await call("POST", "/api/admin/users", { ...NEW_ACCOUNT, role: "Purchaser" });
  assert.equal(res.status, 409, JSON.stringify(res.body));
  assert.equal(res.body.error, "An account with this email already exists.");
  assert.deepEqual(state.deletedAuthUsers, ["auth-1"], "the Supabase user created for the invite is removed");
});

test("any other database failure while creating an account is still a plain 500", async () => {
  reset();
  state.insertError = Object.assign(new Error("boom"), { code: "23505", constraint: "users_supabaseuserid_key" });
  const res = await call("POST", "/api/admin/users", { ...NEW_ACCOUNT, role: "Purchaser" });
  assert.equal(res.status, 500);
});
