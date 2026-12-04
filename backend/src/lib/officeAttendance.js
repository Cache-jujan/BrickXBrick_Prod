// officeAttendance.js (O1): office and OJT attendance from fingerprint punches.
//
//   parseStandardCsv(text)            the standard punch format -> { rows, errors }
//   pairPunches(punches, schedule)    one person's punches of one day -> { regularHours, lateMinutes, otHours, status, flags, punches }
//   recomputeDays(client, pairs)      rebuild office_days for the given [workerId, 'YYYY-MM-DD'] pairs from the saved punches and marks
//   loadSchedules / scheduleFor       the working day per pay group
//
// Times are Philippine local time as the machine wrote them ("2026-12-01 07:52:10"), kept as text so nothing shifts with the
// server's time zone. Hours come from whole seconds and are rounded to 2 decimals once at the end.
//
// Rules (defaults to confirm with the client):
//   - Regular hours are the worked time inside the schedule windows (am and pm). Lunch is outside the windows, so a person who
//     never punches for lunch still gets 8 hours for 8:00-17:00. Time before the day starts or after it ends is not counted.
//   - Overtime counts only between an OT_IN and an OT_OUT punch.
//   - Late minutes: the first IN after amIn + grace counts from amIn (whole minutes), plus a BREAK_IN after pmIn + grace counts from pmIn.
//   - A day with a missing time-out, a single punch or punches out of order is "Incomplete": HR adds a manual punch to fix it.
//   - Days that cross midnight are not supported.
const { InputError } = require("./inputRules");

const PUNCH_TYPES = ["IN", "OUT", "BREAK_OUT", "BREAK_IN", "OT_IN", "OT_OUT"];
const VERIFY_METHODS = ["FINGERPRINT", "FACE", "CARD", "PASSWORD", "MANUAL"];
const MAX_ROWS = 5000;
const DATETIME_RE = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})$/;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const REQUIRED_HEADERS = ["employee_code", "punch_datetime"];
const KNOWN_HEADERS = ["employee_code", "employee_name", "punch_datetime", "punch_type", "device_id", "verify_method", "source_ref"];

// ---------------------------------------------------------------------------------------------
// CSV
// ---------------------------------------------------------------------------------------------

/** Split CSV text into rows of cells. Quotes ("a,b", "" for a quote) and CRLF are handled; blank lines are dropped. */
function splitCsv(text) {
  const rows = [];
  let row = []; let cell = ""; let quoted = false; let line = 1; let rowLine = 1;
  const endRow = () => {
    row.push(cell); cell = "";
    if (row.some((c) => c.trim() !== "")) rows.push({ line: rowLine, cells: row });
    row = [];
  };
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i += 1; }
      else if (ch === '"') quoted = false;
      else { if (ch === "\n") line += 1; cell += ch; }
    } else if (ch === '"') quoted = true;
    else if (ch === ",") { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i += 1;
      endRow(); line += 1; rowLine = line;
    } else cell += ch;
  }
  if (quoted) throw new InputError("The file has a quote that is never closed.", "file");
  if (cell !== "" || row.length) endRow();
  return rows;
}

/** A real date and time? Returns the normalised "YYYY-MM-DD HH:MM:SS" or null. */
function normaliseDateTime(value) {
  const m = DATETIME_RE.exec(String(value || "").trim());
  if (!m) return null;
  const [, y, mo, d, h, mi, s] = m.map(Number);
  const probe = new Date(Date.UTC(y, mo - 1, d, h, mi, s));
  if (probe.getUTCFullYear() !== y || probe.getUTCMonth() !== mo - 1 || probe.getUTCDate() !== d || h > 23 || mi > 59 || s > 59) return null;
  return `${m[1]}-${m[2]}-${m[3]} ${m[4]}:${m[5]}:${m[6]}`;
}

/**
 * The standard punch format: employee_code (required), employee_name (ignored for matching), punch_datetime (required,
 * YYYY-MM-DD HH:MM:SS Philippine time), punch_type, device_id, verify_method, source_ref.
 * Returns { rows: [{ line, code, name, punchAt, punchType, deviceId, verifyMethod, sourceRef }], errors: [{ line, message }] }.
 * A bad header throws an InputError; bad rows are reported, not thrown, so the preview can show them all.
 */
function parseStandardCsv(text) {
  if (typeof text !== "string" || text.trim() === "") throw new InputError("The file is empty.", "file");
  const all = splitCsv(text);
  const header = all[0].cells.map((h) => h.trim().toLowerCase());
  const missing = REQUIRED_HEADERS.filter((h) => !header.includes(h));
  if (missing.length) throw new InputError(`The first row must have the columns ${KNOWN_HEADERS.join(", ")}. Missing: ${missing.join(", ")}.`, "file");
  const unknown = header.filter((h) => h && !KNOWN_HEADERS.includes(h));
  if (unknown.length) throw new InputError(`Unknown column(s): ${unknown.join(", ")}. Use ${KNOWN_HEADERS.join(", ")}.`, "file");
  if (new Set(header).size !== header.length) throw new InputError("A column name is repeated in the first row.", "file");
  if (all.length - 1 > MAX_ROWS) throw new InputError(`The file has more than ${MAX_ROWS} rows. Upload it in smaller parts.`, "file");
  const col = (cells, name) => {
    const i = header.indexOf(name);
    return i < 0 ? "" : String(cells[i] ?? "").trim();
  };
  const rows = []; const errors = [];
  for (const { line, cells } of all.slice(1)) {
    const code = col(cells, "employee_code");
    const punchAt = normaliseDateTime(col(cells, "punch_datetime"));
    const type = col(cells, "punch_type").toUpperCase();
    const verify = col(cells, "verify_method").toUpperCase();
    const device = col(cells, "device_id");
    const problems = [];
    if (!code) problems.push("employee_code is empty");
    else if (code.length > 40) problems.push("employee_code is longer than 40 characters");
    if (!punchAt) problems.push("punch_datetime must be YYYY-MM-DD HH:MM:SS");
    if (type && !PUNCH_TYPES.includes(type)) problems.push(`punch_type must be one of ${PUNCH_TYPES.join(", ")} or blank`);
    if (verify && !VERIFY_METHODS.includes(verify)) problems.push(`verify_method must be one of ${VERIFY_METHODS.join(", ")} or blank`);
    if (device.length > 40) problems.push("device_id is longer than 40 characters");
    if (problems.length) { errors.push({ line, message: problems.join("; ") }); continue; }
    rows.push({
      line, code, name: col(cells, "employee_name").slice(0, 120), punchAt, punchType: type || null,
      deviceId: device || "IMPORT", verifyMethod: verify || null, sourceRef: col(cells, "source_ref").slice(0, 200) || null,
    });
  }
  return { rows, errors };
}

// ---------------------------------------------------------------------------------------------
// Pairing
// ---------------------------------------------------------------------------------------------

const toSecs = (time) => { const [h, m, s] = String(time).split(":").map(Number); return h * 3600 + m * 60 + (s || 0); };
const secsOfDay = (punchAt) => toSecs(String(punchAt).slice(11, 19));
const hours2 = (secs) => Math.round(secs / 36) / 100;

/** The type of each punch, explicit ones kept, blank ones inferred from the order (IN, BREAK_OUT, BREAK_IN, OUT). */
function inferTypes(sorted) {
  const regularIdx = sorted.map((p, i) => i).filter((i) => !String(sorted[i].punchType || "").startsWith("OT_"));
  const types = sorted.map((p) => p.punchType || null);
  let prev = null;
  regularIdx.forEach((i, pos) => {
    const last = pos === regularIdx.length - 1;
    if (!types[i]) {
      if (!prev || prev === "OUT") types[i] = "IN";
      else if (prev === "IN") types[i] = last ? "OUT" : "BREAK_OUT";
      else if (prev === "BREAK_OUT") types[i] = "BREAK_IN";
      else types[i] = last ? "OUT" : "BREAK_OUT"; // after BREAK_IN
    }
    prev = types[i];
  });
  return types;
}

/**
 * One person's punches of one day -> the day's result.
 *   punches   [{ punchAt: "YYYY-MM-DD HH:MM:SS", punchType: string|null }]
 *   schedule  { amIn, amOut, pmIn, pmOut, graceMinutes } (times "HH:MM[:SS]")
 * Returns { regularHours, lateMinutes, otHours, status: 'Present'|'Incomplete', flags: [...], punches: [{ punchAt, punchType, inferred }] }.
 * Flags: missing_out, single_punch, odd_order.
 */
function pairPunches(punches, schedule) {
  const sorted = [...punches].sort((a, b) => (a.punchAt < b.punchAt ? -1 : a.punchAt > b.punchAt ? 1 : 0));
  const flags = [];
  if (sorted.length === 0) return { regularHours: 0, lateMinutes: 0, otHours: 0, status: "Incomplete", flags, punches: [] };
  const types = inferTypes(sorted);
  const win = [[toSecs(schedule.amIn), toSecs(schedule.amOut)], [toSecs(schedule.pmIn), toSecs(schedule.pmOut)]];
  const grace = Number(schedule.graceMinutes || 0) * 60;

  let open = null; let openOt = null; let workedSecs = 0; let otSecs = 0; let odd = false;
  let late = 0; let sawIn = false; let breakOutSeen = false;
  const close = (from, to) => {
    for (const [a, b] of win) workedSecs += Math.max(0, Math.min(to, b) - Math.max(from, a));
  };
  sorted.forEach((p, i) => {
    const t = types[i]; const s = secsOfDay(p.punchAt);
    if (t === "IN") {
      if (open !== null) odd = true; // two INs in a row
      open = s;
      if (!sawIn) { sawIn = true; if (s - win[0][0] > grace) late += Math.floor((s - win[0][0]) / 60); }
    } else if (t === "BREAK_OUT") {
      if (open === null) odd = true; else { close(open, s); open = null; }
      breakOutSeen = true;
    } else if (t === "BREAK_IN") {
      if (open !== null || !breakOutSeen) odd = true;
      open = s;
      if (breakOutSeen && s - win[1][0] > grace) late += Math.floor((s - win[1][0]) / 60);
    } else if (t === "OUT") {
      if (open === null) odd = true; else { close(open, s); open = null; }
    } else if (t === "OT_IN") {
      if (openOt !== null) odd = true;
      openOt = s;
    } else if (t === "OT_OUT") {
      if (openOt === null) odd = true; else { otSecs += Math.max(0, s - openOt); openOt = null; }
    }
  });
  if (sorted.length === 1) flags.push("single_punch");
  else if (open !== null || openOt !== null) flags.push("missing_out");
  if (odd || types.filter((t) => t && !t.startsWith("OT_")).length > 4) flags.push("odd_order");
  return {
    regularHours: hours2(workedSecs), lateMinutes: late, otHours: hours2(otSecs),
    status: flags.length ? "Incomplete" : "Present", flags,
    punches: sorted.map((p, i) => ({ punchAt: p.punchAt, punchType: types[i], inferred: !p.punchType })),
  };
}

// ---------------------------------------------------------------------------------------------
// Schedules and saved days
// ---------------------------------------------------------------------------------------------

/** { office: {amIn, amOut, pmIn, pmOut, graceMinutes}, ojt: {...} } */
async function loadSchedules(client) {
  const r = await client.query("SELECT payGroup, amIn::text, amOut::text, pmIn::text, pmOut::text, graceMinutes FROM office_schedules");
  const out = {};
  for (const s of r.rows) out[s.paygroup] = { amIn: s.amin, amOut: s.amout, pmIn: s.pmin, pmOut: s.pmout, graceMinutes: s.graceminutes };
  return out;
}

const DEFAULT_SCHEDULE = { amIn: "08:00:00", amOut: "12:00:00", pmIn: "13:00:00", pmOut: "17:00:00", graceMinutes: 0 };

/** The pay group a person was in on a day (office or ojt), or null. */
async function payGroupOn(client, workerId, day) {
  const r = await client.query(
    `SELECT payGroup FROM employment_stints WHERE workerId = $1 AND startDate <= $2::date AND (endDate IS NULL OR endDate >= $2::date) ORDER BY startDate DESC LIMIT 1`,
    [workerId, day]
  );
  return r.rows[0] ? r.rows[0].paygroup : null;
}

/** Rebuild office_days for each [workerId, day] pair from the saved punches and marks. A day with neither has no row. */
async function recomputeDays(client, pairs) {
  const schedules = await loadSchedules(client);
  const seen = new Set();
  const out = [];
  for (const [workerId, day] of pairs) {
    if (!DAY_RE.test(day)) continue;
    const key = `${workerId}|${day}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const punches = (await client.query(
      `SELECT to_char(punchAt, 'YYYY-MM-DD HH24:MI:SS') AS punchat, punchType FROM biometric_punches
        WHERE workerId = $1 AND punchAt >= $2::date AND punchAt < $2::date + 1 ORDER BY punchAt`, [workerId, day]
    )).rows.map((p) => ({ punchAt: p.punchat, punchType: p.punchtype }));
    const mark = (await client.query(
      "SELECT status FROM office_day_marks WHERE workerId = $1 AND workDate = $2::date ORDER BY createdAt DESC, markId DESC LIMIT 1", [workerId, day]
    )).rows[0];
    if (punches.length === 0 && !mark) {
      await client.query("DELETE FROM office_days WHERE workerId = $1 AND workDate = $2::date", [workerId, day]);
      continue;
    }
    const group = await payGroupOn(client, workerId, day);
    const r = punches.length
      ? pairPunches(punches, schedules[group] || DEFAULT_SCHEDULE)
      : { regularHours: 0, lateMinutes: 0, otHours: 0, status: mark.status, flags: [] };
    await client.query(
      `INSERT INTO office_days (workerId, workDate, regularHours, lateMinutes, otHours, status, flags, computedAt)
       VALUES ($1, $2::date, $3, $4, $5, $6, $7, NOW())
       ON CONFLICT (workerId, workDate) DO UPDATE SET regularHours = EXCLUDED.regularHours, lateMinutes = EXCLUDED.lateMinutes,
         otHours = EXCLUDED.otHours, status = EXCLUDED.status, flags = EXCLUDED.flags, computedAt = NOW()`,
      [workerId, day, r.regularHours, r.lateMinutes, r.otHours, r.status, r.flags.join(",")]
    );
    out.push({ workerId, workDate: day, ...r });
  }
  return out;
}

module.exports = { parseStandardCsv, pairPunches, inferTypes, recomputeDays, loadSchedules, payGroupOn, normaliseDateTime, DEFAULT_SCHEDULE, PUNCH_TYPES, VERIFY_METHODS, MAX_ROWS };
