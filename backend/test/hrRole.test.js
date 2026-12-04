// B4: the HR & Payroll Officer role. Migration text, route gates and the database CHECK (the last one
// only runs when DATABASE_URL points at a local database that has been migrated).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { requireRole } = require("../src/middleware/requireRole");
const { ROLES } = require("../src/lib/roleLimits");

const HR = "HR & Payroll Officer";

test("migration 076 adds the HR role to users.role and is written to be re-run", () => {
  const sql = fs.readFileSync(path.join(__dirname, "../../infra/db/migrations/076_hr_role.sql"), "utf8");
  assert.match(sql, /users_role_check/);
  assert.match(sql, /'HR & Payroll Officer'/);
  assert.match(sql, /IF NOT has_new/);
  for (const r of ["General Manager", "Project Manager", "Site Manager", "Purchaser", "System Administrator"]) {
    assert.ok(sql.includes(`'${r}'`), `${r} stays allowed`);
  }
});

test("HR is a limited role like the others", () => {
  assert.ok(ROLES.includes(HR));
});

function run(role, ...allowed) {
  let status = null;
  let nextCalled = false;
  const res = { status(code) { status = code; return this; }, json() { return this; } };
  requireRole(...allowed)({ user: { role } }, res, () => { nextCalled = true; });
  return { status, nextCalled };
}

test("requireRole refuses HR on GM-only and GM/PM-only routes, and lets HR through where HR is named", () => {
  assert.equal(run(HR, "General Manager").status, 403);
  assert.equal(run(HR, "General Manager", "Project Manager").status, 403);
  assert.equal(run(HR, "System Administrator").status, 403);
  assert.equal(run(HR, HR, "General Manager").nextCalled, true);
});

const dbTest = process.env.DATABASE_URL ? test : test.skip;

dbTest("users.role CHECK accepts 'HR & Payroll Officer' and still refuses an unknown role", async () => {
  const { Client } = require("pg");
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      "INSERT INTO users (name, fullname, email, supabaseUserId, role, status) VALUES ('hr.test', 'HR Test', 'hr.test.role@gmail.com', gen_random_uuid(), $1, 'Active')",
      [HR]
    );
    await client.query("SAVEPOINT bad");
    await assert.rejects(
      client.query(
        "INSERT INTO users (name, fullname, email, supabaseUserId, role, status) VALUES ('x.test', 'X Test', 'x.test.role@gmail.com', gen_random_uuid(), 'Janitor', 'Active')"
      ),
      /users_role_check/
    );
  } finally {
    await client.query("ROLLBACK");
    await client.end();
  }
});
