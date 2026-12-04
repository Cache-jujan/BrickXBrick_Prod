// payrollSettings.js: the limits the payroll rules read (W4), kept in system_settings.
//
// One definition list says, for each key: its type, default, range, group and label key. The same list
// drives reading (typed values, defaults for anything missing or malformed), checking a change, and the
// settings page. Same pattern as the check-in windows in dailyCheckin.js.
//
// Types:  int | decimal (2 places, kept as text so no float is stored) | enum | paydays
// Values are stored as text in system_settings.settingValue.
const { InputError } = require("./inputRules");

const DEFINITIONS = [
  { key: "payroll_regular_hours", group: "overtime", type: "int", default: 8, min: 1, max: 12, unit: "hours", labelKey: "payrollSettings.regular_hours" },
  { key: "payroll_ot_cap_hours", group: "overtime", type: "int", default: 4, min: 0, max: 8, unit: "hours", labelKey: "payrollSettings.ot_cap_hours" },
  { key: "payroll_ot_multiplier", group: "overtime", type: "decimal", default: "1.00", min: "1.00", max: "3.00", unit: "times", labelKey: "payrollSettings.ot_multiplier" },
  { key: "attendance_photo_limit", group: "attendance", type: "int", default: 10, min: 1, max: 30, unit: "photos", labelKey: "payrollSettings.photo_limit" },
  { key: "attendance_clock_gap_minutes", group: "attendance", type: "int", default: 15, min: 1, max: 240, unit: "minutes", labelKey: "payrollSettings.clock_gap_minutes" },
  { key: "ca_day", group: "cash_advances", type: "enum", default: "Wednesday", options: ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"], labelKey: "payrollSettings.ca_day" },
  { key: "ca_net_floor_pesos", group: "cash_advances", type: "int", default: 0, min: 0, max: 100000, unit: "pesos", labelKey: "payrollSettings.ca_net_floor_pesos" },
  { key: "ca_deduct_ojt", group: "cash_advances", type: "enum", default: "off", options: ["on", "off"], labelKey: "payrollSettings.ca_deduct_ojt" },
  { key: "ca_deduct_immersion", group: "cash_advances", type: "enum", default: "off", options: ["on", "off"], labelKey: "payrollSettings.ca_deduct_immersion" },
  { key: "office_leave_paid", group: "pay_groups", type: "enum", default: "off", options: ["on", "off"], labelKey: "payrollSettings.office_leave_paid" },
  { key: "office_paydays", group: "pay_groups", type: "paydays", default: "15,last", labelKey: "payrollSettings.office_paydays" },
  { key: "dispute_age_days", group: "disputes", type: "int", default: 3, min: 1, max: 30, unit: "days", labelKey: "payrollSettings.dispute_age_days" },
  { key: "pay_run_requires_pm_ack", group: "disputes", type: "enum", default: "warn", options: ["warn", "block", "off"], labelKey: "payrollSettings.pm_ack" },
];

const BY_KEY = new Map(DEFINITIONS.map((d) => [d.key, d]));
const GROUPS = ["attendance", "overtime", "cash_advances", "pay_groups", "disputes"];

/** Cents of a "1.5" / "1.50" style decimal as a whole number (150), or null when it is not one. No floats. */
function hundredths(text) {
  const m = /^(\d{1,3})(?:\.(\d{1,2}))?$/.exec(String(text).trim());
  return m ? Number(m[1]) * 100 + Number((m[2] || "").padEnd(2, "0")) : null;
}

/** "15,last" -> "15,last" (normalised: days 1-28 or "last", no repeats, in order). Null when not valid. */
function normalisePaydays(text) {
  const parts = String(text).split(",").map((p) => p.trim().toLowerCase()).filter(Boolean);
  if (parts.length === 0 || parts.length > 4) return null;
  const days = new Set();
  for (const p of parts) {
    if (p === "last") { days.add(99); continue; }
    if (!/^\d{1,2}$/.test(p)) return null;
    const n = Number(p);
    if (n < 1 || n > 28) return null;
    days.add(n);
  }
  return [...days].sort((a, b) => a - b).map((n) => (n === 99 ? "last" : String(n))).join(",");
}

/** The stored text of a value that passes the definition, or null when it does not. */
function normalise(def, raw) {
  if (raw === undefined || raw === null) return null;
  const s = typeof raw === "string" ? raw.trim() : typeof raw === "number" ? String(raw) : null;
  if (s === null || s === "") return null;
  switch (def.type) {
    case "int": {
      if (!/^\d{1,9}$/.test(s)) return null;
      const n = Number(s);
      return n >= def.min && n <= def.max ? String(n) : null;
    }
    case "decimal": {
      const h = hundredths(s);
      if (h === null || h < hundredths(def.min) || h > hundredths(def.max)) return null;
      return `${Math.floor(h / 100)}.${String(h % 100).padStart(2, "0")}`;
    }
    case "enum":
      return def.options.includes(s) ? s : null;
    case "paydays":
      return normalisePaydays(s);
    default:
      return null;
  }
}

/** The typed value from stored text. */
function typed(def, text) {
  return def.type === "int" ? Number(text) : text;
}

/** { key: value } for every payroll setting; a missing or malformed stored value gives the default. */
async function getPayrollSettings(client) {
  const run = client && client.query ? (sql, p) => client.query(sql, p) : require("./db").query;
  const r = await run("SELECT settingKey, settingValue FROM system_settings WHERE settingKey = ANY($1::text[])", [DEFINITIONS.map((d) => d.key)]);
  const stored = new Map(r.rows.map((row) => [row.settingkey, row.settingvalue]));
  const out = {};
  for (const def of DEFINITIONS) {
    const ok = normalise(def, stored.get(def.key));
    out[def.key] = ok === null ? def.default : typed(def, ok);
  }
  return out;
}

/** Check a change { key: value }. Returns { key: storedText }; throws InputError listing every bad value. */
function validatePayrollChanges(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new InputError("Send the settings to change", "settings");
  const entries = Object.entries(body);
  if (entries.length === 0) throw new InputError("Nothing to change", "settings");
  const out = {};
  const problems = [];
  for (const [key, raw] of entries) {
    const def = BY_KEY.get(key);
    if (!def) { problems.push({ field: key, message: `${key} is not a payroll setting` }); continue; }
    const ok = normalise(def, raw);
    if (ok === null) problems.push({ field: key, message: describeLimit(def) });
    else out[key] = ok;
  }
  if (problems.length) {
    const err = new InputError(problems.map((p) => p.message).join("; "), problems[0].field);
    err.fieldErrors = problems;
    throw err;
  }
  return out;
}

function describeLimit(def) {
  switch (def.type) {
    case "int": return `${def.key} must be a whole number from ${def.min} to ${def.max}`;
    case "decimal": return `${def.key} must be from ${def.min} to ${def.max} (up to 2 decimals)`;
    case "enum": return `${def.key} must be one of: ${def.options.join(", ")}`;
    default: return `${def.key} must be days of the month (1-28) and/or "last", separated by commas, like 15,last`;
  }
}

async function savePayrollSettings(client, values) {
  for (const [key, value] of Object.entries(values)) {
    await client.query(
      `INSERT INTO system_settings (settingKey, settingValue, updatedAt) VALUES ($1, $2, NOW())
       ON CONFLICT (settingKey) DO UPDATE SET settingValue = EXCLUDED.settingValue, updatedAt = NOW()`,
      [key, value]
    );
  }
}

/** What the settings page needs: each definition plus its current value. */
function describe(values) {
  return DEFINITIONS.map((d) => ({
    key: d.key, group: d.group, type: d.type, unit: d.unit || null, labelKey: d.labelKey,
    default: d.default, min: d.min ?? null, max: d.max ?? null, options: d.options || null, value: values[d.key],
  }));
}

module.exports = { DEFINITIONS, GROUPS, getPayrollSettings, validatePayrollChanges, savePayrollSettings, describe, normalise };
