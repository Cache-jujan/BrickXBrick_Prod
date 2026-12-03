// B5: a settings change writes exactly one audit row per changed key (lib/settingsAudit.js).
const test = require("node:test");
const assert = require("node:assert/strict");
const { saveSettingsWithAudit } = require("../src/lib/settingsAudit");
const { saveRoleLimits, settingKey } = require("../src/lib/roleLimits");

function fakeClient(initial) {
  const settings = new Map(Object.entries(initial));
  const audits = [];
  return {
    settings, audits,
    async query(sql, params = []) {
      const text = String(sql).replace(/\s+/g, " ").trim().toLowerCase();
      if (text.startsWith("select settingkey")) {
        return { rows: params[0].filter((k) => settings.has(k)).map((k) => ({ key: k, value: settings.get(k) })) };
      }
      if (text.startsWith("insert into system_settings")) { settings.set(params[0], params[1]); return { rows: [] }; }
      if (text.startsWith("insert into audit_events")) { audits.push(params); return { rows: [{ eventid: "x" }] }; }
      throw new Error(`unexpected: ${text}`);
    },
  };
}
const GM = { id: "11111111-1111-4111-8111-111111111111", role: "General Manager" };

test("two keys saved, one actually different: exactly one audit row, with old and new value", async () => {
  const c = fakeClient({ max_accounts_project_manager: "2", max_accounts_purchaser: "2" });
  const limits = { "Project Manager": 4, "Purchaser": 2 };
  const n = await saveSettingsWithAudit(c, GM, Object.keys(limits).map(settingKey), (cl) => saveRoleLimits((s, p) => cl.query(s, p), limits));
  assert.equal(n, 1);
  assert.equal(c.audits.length, 1);
  const [, , action, entityType, entityId, , field, oldValue, newValue] = c.audits[0];
  assert.deepEqual([action, entityType, entityId, field, oldValue, newValue],
    ["setting_changed", "Setting", null, "max_accounts_project_manager", "2", "4"]);
});

test("a key that had no row before is recorded with an empty old value", async () => {
  const c = fakeClient({});
  await saveSettingsWithAudit(c, GM, ["max_accounts_hr_payroll_officer"], (cl) =>
    saveRoleLimits((s, p) => cl.query(s, p), { "HR & Payroll Officer": 3 }));
  assert.equal(c.audits.length, 1);
  assert.equal(c.audits[0][7], null);
  assert.equal(c.audits[0][8], "3");
});

test("saving the same values writes no audit row", async () => {
  const c = fakeClient({ max_accounts_site_manager: "3" });
  await saveSettingsWithAudit(c, GM, ["max_accounts_site_manager"], (cl) => saveRoleLimits((s, p) => cl.query(s, p), { "Site Manager": 3 }));
  assert.equal(c.audits.length, 0);
});
