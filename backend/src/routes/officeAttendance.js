// officeAttendance.js (routes): /api/office-attendance (O1). Office and OJT attendance from the fingerprint machine's standard CSV
// or typed by HR. Money never appears here: hours, late minutes and overtime only.
//
//   GET  /grid?from=&to=   people x days for a period: computed days and the punches behind them (HR, GM)
//   POST /preview          CSV upload (field "file") -> per person per day results and flags. Nothing is saved. (HR)
//   POST /commit           the same CSV -> saves the new punches (exact duplicates skipped), recomputes the days (HR)
//   POST /manual           { workerId, punchAt, punchType, reason } one typed punch, saved as MANUAL (HR)
//   POST /day-status       { workerId, workDate, status: Absent|Leave, reason } (HR)
const express = require("express");
const multer = require("multer");
const { query, withTransaction } = require("../lib/db");
const { requireAuth } = require("../middleware/auth");
const { requireRole } = require("../middleware/requireRole");
const { text, uuid, InputError } = require("../lib/inputRules");
const { httpError } = require("../lib/projectRules");
const { recordAudit } = require("../lib/audit");
const { inspectTextUpload } = require("../lib/fileSafety");
const oa = require("../lib/officeAttendance");

const HR = "HR & Payroll Officer";
const GM = "General Manager";
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_GRID_DAYS = 31;

const router = express.Router();
router.use(requireAuth);
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res)).catch(next);
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 2 * 1024 * 1024, files: 1 } });
const uploadOne = (req, res, next) => upload.single("file")(req, res, (err) => {
  if (err instanceof multer.MulterError) return next(httpError(400, err.code === "LIMIT_FILE_SIZE" ? "That file is larger than 2 MB." : "The upload did not work."));
  return next(err);
});

function dayOf(value, field, label) {
  if (typeof value !== "string" || !DAY_RE.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00Z`))) throw new InputError(`${label} must be a date (YYYY-MM-DD)`, field);
  return value;
}
const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

/** People who are (or were) on an office or OJT stint on any day of [from, to]. */
async function officeWorkers(client, from, to) {
  const r = await client.query(
    `SELECT DISTINCT w.workerId, w.workerCode, w.fullName, w.biometricCode, s.payGroup
       FROM workers w JOIN employment_stints s ON s.workerId = w.workerId
      WHERE s.payGroup IN ('office', 'ojt') AND s.startDate <= $2::date AND (s.endDate IS NULL OR s.endDate >= $1::date)
      ORDER BY w.fullName`, [from, to]
  );
  return r.rows.map((w) => ({ workerId: w.workerid, workerCode: w.workercode, fullName: w.fullname, biometricCode: w.biometriccode, payGroup: w.paygroup }));
}

/** Read the uploaded CSV through the file checks and the parser. */
function readUpload(req) {
  if (!req.file) throw httpError(400, "Choose the CSV file to upload.");
  const { text: body } = inspectTextUpload(req.file.buffer, req.file.mimetype);
  return { ...oa.parseStandardCsv(body), fileName: String(req.file.originalname || "upload.csv").slice(0, 200) };
}

/** What the file would do, with nothing saved: new punches, duplicates, unknown codes, and each affected day paired. */
async function buildPreview(client, parsed) {
  const codes = [...new Set(parsed.rows.map((r) => r.code))];
  const people = (await client.query(
    `SELECT w.workerId, w.workerCode, w.fullName, w.biometricCode,
            EXISTS (SELECT 1 FROM employment_stints s WHERE s.workerId = w.workerId AND s.payGroup IN ('office', 'ojt')) AS isoffice
       FROM workers w WHERE w.biometricCode = ANY($1::text[])`, [codes]
  )).rows;
  const byCode = new Map(people.map((p) => [p.biometriccode, p]));
  const unknown = []; const fresh = []; let duplicates = 0;
  const days = [...new Set(parsed.rows.map((r) => r.punchAt.slice(0, 10)))];
  const lo = days.sort()[0]; const hi = days[days.length - 1];
  const existing = new Map(); // workerId|day -> [{ punchAt, punchType, deviceId }]
  const keys = new Set();
  if (people.length && lo) {
    const r = await client.query(
      `SELECT workerId, to_char(punchAt, 'YYYY-MM-DD HH24:MI:SS') AS punchat, punchType, deviceId FROM biometric_punches
        WHERE workerId = ANY($1::uuid[]) AND punchAt >= $2::date AND punchAt < $3::date + 1`, [people.map((p) => p.workerid), lo, hi]
    );
    for (const p of r.rows) {
      keys.add(`${p.workerid}|${p.punchat}|${p.deviceid}`);
      const k = `${p.workerid}|${p.punchat.slice(0, 10)}`;
      existing.set(k, [...(existing.get(k) || []), { punchAt: p.punchat, punchType: p.punchtype }]);
    }
  }
  const perDay = new Map();
  for (const [k, list] of existing) perDay.set(k, { punches: list, added: 0 });
  for (const row of parsed.rows) {
    const person = byCode.get(row.code);
    if (!person || !person.isoffice) { unknown.push({ line: row.line, code: row.code, name: row.name, reason: person ? "not_office" : "unknown_code" }); continue; }
    const key = `${person.workerid}|${row.punchAt}|${row.deviceId}`;
    if (keys.has(key)) { duplicates += 1; continue; }
    keys.add(key);
    fresh.push({ ...row, workerId: person.workerid });
    const dk = `${person.workerid}|${row.punchAt.slice(0, 10)}`;
    const cur = perDay.get(dk) || { punches: [], added: 0 };
    cur.punches.push({ punchAt: row.punchAt, punchType: row.punchType });
    cur.added += 1;
    perDay.set(dk, cur);
  }
  const schedules = await oa.loadSchedules(client);
  const nameOf = new Map(people.map((p) => [p.workerid, p]));
  const out = [];
  for (const [k, v] of perDay) {
    if (v.added === 0) continue; // untouched by this file
    const [workerId, workDate] = k.split("|");
    const group = await oa.payGroupOn(client, workerId, workDate);
    const result = oa.pairPunches(v.punches, schedules[group] || oa.DEFAULT_SCHEDULE);
    const p = nameOf.get(workerId);
    out.push({ workerId, workerCode: p.workercode, fullName: p.fullname, workDate, newPunches: v.added, ...result });
  }
  out.sort((a, b) => (a.fullName + a.workDate < b.fullName + b.workDate ? -1 : 1));
  return {
    summary: { rows: parsed.rows.length + parsed.errors.length, readable: parsed.rows.length, errors: parsed.errors.length, newPunches: fresh.length, duplicates, unknown: unknown.length, flaggedDays: out.filter((d) => d.flags.length).length },
    errors: parsed.errors, unknown, days: out, fresh,
  };
}

router.get("/grid", requireRole(HR, GM), wrap(async (req, res) => {
  const from = dayOf(req.query.from, "from", "From");
  const to = dayOf(req.query.to, "to", "To");
  if (to < from) throw httpError(400, "To must not be before From");
  if (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`) > (MAX_GRID_DAYS - 1) * 86400000) throw httpError(400, `Choose at most ${MAX_GRID_DAYS} days`);
  const workers = await officeWorkers({ query }, from, to);
  const ids = workers.map((w) => w.workerId);
  const days = (await query(
    `SELECT workerId, workDate::text AS workdate, regularHours, lateMinutes, otHours, status, flags FROM office_days
      WHERE workerId = ANY($1::uuid[]) AND workDate BETWEEN $2::date AND $3::date`, [ids, from, to]
  )).rows.map((d) => ({ workerId: d.workerid, workDate: d.workdate, regularHours: String(Number(d.regularhours)), lateMinutes: d.lateminutes, otHours: String(Number(d.othours)), status: d.status, flags: d.flags ? d.flags.split(",") : [] }));
  const punches = (await query(
    `SELECT workerId, to_char(punchAt, 'YYYY-MM-DD HH24:MI:SS') AS punchat, punchType, verifyMethod, reason FROM biometric_punches
      WHERE workerId = ANY($1::uuid[]) AND punchAt >= $2::date AND punchAt < $3::date + 1 ORDER BY punchAt`, [ids, from, to]
  )).rows.map((p) => ({ workerId: p.workerid, punchAt: p.punchat, punchType: p.punchtype, verifyMethod: p.verifymethod, reason: p.reason }));
  res.json({ from, to, workers, days, punches });
}));

router.post("/preview", requireRole(HR), uploadOne, wrap(async (req, res) => {
  const parsed = readUpload(req);
  const { fresh, ...preview } = await buildPreview({ query }, parsed);
  res.json({ fileName: parsed.fileName, ...preview });
}));

router.post("/commit", requireRole(HR), uploadOne, wrap(async (req, res) => {
  const parsed = readUpload(req);
  if (parsed.errors.length) throw httpError(400, `The file has ${parsed.errors.length} row(s) that cannot be read (first: line ${parsed.errors[0].line}: ${parsed.errors[0].message}). Fix the file and upload it again.`);
  const result = await withTransaction(async (client) => {
    const preview = await buildPreview(client, parsed);
    const imp = (await client.query(
      "INSERT INTO biometric_imports (fileName, uploadedBy, rowCount, savedCount, committedAt) VALUES ($1, $2, $3, $4, NOW()) RETURNING importId",
      [parsed.fileName, req.user.id, parsed.rows.length, preview.fresh.length]
    )).rows[0].importid;
    const pairs = [];
    let saved = 0;
    for (const p of preview.fresh) {
      const r = await client.query(
        `INSERT INTO biometric_punches (importId, workerId, punchAt, punchType, deviceId, verifyMethod, sourceRef, reason, createdBy)
         VALUES ($1, $2, $3::timestamp, $4, $5, $6, $7, $8, $9) ON CONFLICT (workerId, punchAt, deviceId) DO NOTHING`,
        // A punch the file marks MANUAL is a hand entry: it needs a reason, so the file's source_ref (or a plain note) is kept as one.
        [imp, p.workerId, p.punchAt, p.punchType, p.deviceId, p.verifyMethod, p.sourceRef, p.verifyMethod === "MANUAL" ? (p.sourceRef || "Entered by hand in the imported file") : null, req.user.id]
      );
      saved += r.rowCount;
      pairs.push([p.workerId, p.punchAt.slice(0, 10)]);
    }
    await client.query("UPDATE biometric_imports SET savedCount = $2 WHERE importId = $1", [imp, saved]);
    const computed = await oa.recomputeDays(client, pairs);
    await recordAudit(client, {
      actor: req.user, action: "office_punches_imported", entityType: "OfficeAttendance", entityId: imp, field: "punches", newValue: saved,
      details: { fileName: parsed.fileName, rows: parsed.rows.length, duplicates: preview.summary.duplicates, unknown: preview.summary.unknown },
    });
    return { importId: imp, saved, duplicates: preview.summary.duplicates, unknown: preview.unknown, days: computed.length, flaggedDays: computed.filter((d) => d.flags.length).length };
  });
  res.status(201).json(result);
}));

router.post("/manual", requireRole(HR), wrap(async (req, res) => {
  const b = req.body || {};
  const workerId = uuid(b.workerId, { field: "workerId", label: "Person" });
  const punchAt = oa.normaliseDateTime(typeof b.punchAt === "string" ? b.punchAt : "");
  if (!punchAt) throw new InputError("The punch time must be YYYY-MM-DD HH:MM[:SS]", "punchAt");
  const punchType = b.punchType ? String(b.punchType).toUpperCase() : null;
  if (punchType && !oa.PUNCH_TYPES.includes(punchType)) throw new InputError(`Punch type must be one of ${oa.PUNCH_TYPES.join(", ")}`, "punchType");
  const reason = text(b.reason, { field: "reason", label: "Reason", max: 300, required: true });
  const out = await withTransaction(async (client) => {
    const group = await oa.payGroupOn(client, workerId, punchAt.slice(0, 10));
    if (group !== "office" && group !== "ojt") throw httpError(400, "This person is not on the office or OJT payroll on that day.");
    let id;
    try {
      id = (await client.query(
        `INSERT INTO biometric_punches (workerId, punchAt, punchType, deviceId, verifyMethod, reason, createdBy)
         VALUES ($1, $2::timestamp, $3, 'MANUAL', 'MANUAL', $4, $5) RETURNING punchId`, [workerId, punchAt, punchType, reason, req.user.id]
      )).rows[0].punchid;
    } catch (err) {
      if (err.code === "23505") throw httpError(409, "A manual punch at that exact time already exists.");
      throw err;
    }
    const [day] = await oa.recomputeDays(client, [[workerId, punchAt.slice(0, 10)]]);
    await recordAudit(client, {
      actor: req.user, action: "office_punch_added", entityType: "OfficeAttendance", entityId: workerId, field: "punch", newValue: `${punchAt} ${punchType || ""}`.trim(), reason,
      details: { punchId: id },
    });
    return { punchId: id, day };
  });
  res.status(201).json(out);
}));

router.post("/day-status", requireRole(HR), wrap(async (req, res) => {
  const b = req.body || {};
  const workerId = uuid(b.workerId, { field: "workerId", label: "Person" });
  const workDate = dayOf(b.workDate, "workDate", "Day");
  if (!["Absent", "Leave"].includes(b.status)) throw new InputError("Status must be Absent or Leave", "status");
  const reason = text(b.reason, { field: "reason", label: "Reason", max: 300, required: true });
  const out = await withTransaction(async (client) => {
    const group = await oa.payGroupOn(client, workerId, workDate);
    if (group !== "office" && group !== "ojt") throw httpError(400, "This person is not on the office or OJT payroll on that day.");
    await client.query("INSERT INTO office_day_marks (workerId, workDate, status, reason, createdBy) VALUES ($1, $2::date, $3, $4, $5)", [workerId, workDate, b.status, reason, req.user.id]);
    const [day] = await oa.recomputeDays(client, [[workerId, workDate]]);
    await recordAudit(client, { actor: req.user, action: "office_day_marked", entityType: "OfficeAttendance", entityId: workerId, field: `status ${workDate}`, newValue: b.status, reason });
    return { day };
  });
  res.status(201).json(out);
}));

module.exports = router;
