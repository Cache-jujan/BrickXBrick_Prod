// workforceImport.js (routes): the one-time masterfile import (W5). Mounted at /api/workforce/import. HR only.
//
//   POST /preview   upload the .xlsx -> proposed workers with flags. Nothing is written; the file is not stored.
//   POST /commit    the rows HR confirmed (edited on screen) -> hired in one transaction, or none at all.
const express = require("express");
const multer = require("multer");
const { query, withTransaction } = require("../lib/db");
const { requireAuth } = require("../middleware/auth");
const { requireRole } = require("../middleware/requireRole");
const { InputError, text, uuid } = require("../lib/inputRules");
const { httpError } = require("../lib/projectRules");
const { parseMasterfileWorkbook, MAX_ROWS } = require("../lib/masterfileImport");
const workforceRules = require("../lib/workforceRules");
const { dayInput, pesosToCentavos, nameTokens } = workforceRules;
const workforce = require("./workforce");

const HR = "HR & Payroll Officer";
const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const AUDIT_REASON = "masterfile import";

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, cb) => {
    if (!String(file.originalname || "").toLowerCase().endsWith(".xlsx")) {
      return cb(httpError(400, "Upload the masterfile as an Excel .xlsx file (.xls and macro files .xlsm are not accepted)."));
    }
    if (![XLSX_MIME, "application/octet-stream", ""].includes(file.mimetype)) {
      return cb(httpError(400, `Unsupported file type: ${file.mimetype}. Upload an .xlsx file.`));
    }
    cb(null, true);
  },
});

const router = express.Router();
router.use(requireAuth);
router.use(requireRole(HR));

function sendUploadError(err, res, next) {
  if (err instanceof multer.MulterError) {
    return res.status(400).json({ error: err.code === "LIMIT_FILE_SIZE" ? "The file is larger than 5 MB." : err.message });
  }
  return next(err);
}

const firstWord = (name) => String(name || "").toLowerCase().trim().split(/\s+/)[0] || "";

/** Open projects by lower-case name, to match the site text of each row. */
async function projectIndex() {
  const r = await query("SELECT projectId, name FROM projects WHERE status NOT IN ('Completed', 'Cancelled', 'Archived')");
  const byName = new Map();
  for (const p of r.rows) byName.set(String(p.name).trim().toLowerCase(), { projectId: p.projectid, name: p.name });
  return { byName, list: r.rows.map((p) => ({ projectId: p.projectid, name: p.name })).sort((a, b) => a.name.localeCompare(b.name)) };
}

/** For each proposed name, the people already on the list that look the same (one query for the whole file). */
async function similarExisting(names) {
  if (names.length === 0) return new Map();
  const r = await query(
    `SELECT i.idx::int AS idx, w.workerId, w.workerCode, w.fullName, w.status
       FROM unnest($1::text[]) WITH ORDINALITY AS i(name, idx)
       JOIN workers w ON lower(w.fullName) = lower(i.name)
         OR similarity(lower(w.fullName), lower(i.name)) > 0.4
         OR similarity(lower(COALESCE(w.nickname, '')), lower(i.name)) > 0.4`,
    [names]
  );
  const out = new Map();
  for (const row of r.rows) {
    const list = out.get(row.idx - 1) || [];
    if (list.length < 3) list.push({ workerId: row.workerid, workerCode: row.workercode, fullName: row.fullname, status: row.status });
    out.set(row.idx - 1, list);
  }
  return out;
}

router.post("/preview", (req, res, next) => {
  upload.single("file")(req, res, (err) => (err ? sendUploadError(err, res, next) : next()));
}, async (req, res, next) => {
  try {
    if (!req.file) throw httpError(400, 'Attach the masterfile in the "file" field');
    const parsed = await parseMasterfileWorkbook(req.file.buffer); // the bytes stay in memory; nothing is stored
    const projects = await projectIndex();
    const similar = await similarExisting(parsed.workers.map((w) => w.name));

    const firstCounts = new Map();
    for (const w of parsed.workers) firstCounts.set(firstWord(w.name), (firstCounts.get(firstWord(w.name)) || 0) + 1);

    const rows = parsed.workers.map((w, i) => {
      const flags = [];
      const tokens = nameTokens(w.name);
      if (!tokens) flags.push("first_name_only");
      if (firstCounts.get(firstWord(w.name)) > 1) flags.push("same_first_name");
      if ((similar.get(i) || []).length > 0) flags.push("similar_existing");
      const rate = w.weeklyAllowance !== undefined ? w.weeklyAllowance : w.dailyRate;
      if (w.flatWeekly) flags.push("flat_weekly"); // flat weekly pay: HR types the weekly amount by hand
      else if (!rate) flags.push("missing_rate");
      let projectId = null;
      if (w.site) {
        const hit = projects.byName.get(w.site.trim().toLowerCase());
        if (hit) projectId = hit.projectId; else flags.push("unknown_site");
      }
      return { ...w, rate: rate || null, rateKind: w.flatWeekly ? "flat_weekly" : undefined, projectId, flags, similarExisting: similar.get(i) || [] };
    });
    res.json({ sheets: parsed.sheets, rows, projects: projects.list, maxRows: MAX_ROWS });
  } catch (err) {
    next(err);
  }
});

const GROUPS = workforce.PAY_GROUPS;

/** One confirmed row -> the values hirePerson takes. Throws InputError naming the field. */
function readRow(row, today) {
  if (!row || typeof row !== "object") throw new InputError("This row is not valid", "row");
  const fullName = text(row.name, { field: "name", label: "Name", max: 150, required: true });
  const payGroup = text(row.payGroup, { field: "payGroup", label: "Pay group", max: 20, required: true });
  if (!GROUPS.includes(payGroup)) throw new InputError("Pay group must be site, office, ojt or immersion", "payGroup");
  return {
    person: { fullName, nickname: text(row.nickname, { field: "nickname", label: "Nickname", max: 60 }), contactNumber: null, biometricCode: null },
    payGroup,
    position: text(row.position, { field: "position", label: "Position", max: 80 }),
    startDate: dayInput(row.startDate, { field: "startDate", label: "Start date", required: false }) || today,
    centavos: pesosToCentavos(row.rate),
    rateKind: (() => {
      const kind = workforceRules.chooseRateKind(payGroup, row.rateKind);
      if (!kind) throw new InputError("Rate kind must be daily or flat_weekly", "rateKind");
      return kind;
    })(),
    projectId: uuid(row.projectId, { field: "projectId", label: "Site", required: false }),
  };
}

router.post("/commit", async (req, res, next) => {
  try {
    const rows = req.body?.rows;
    if (!Array.isArray(rows) || rows.length === 0) throw httpError(400, "Send the rows to import.");
    if (rows.length > MAX_ROWS) throw httpError(400, `Import at most ${MAX_ROWS} workers at a time.`);
    const today = (await query("SELECT (NOW() AT TIME ZONE 'Asia/Manila')::date::text AS d")).rows[0].d;

    // Check every row first. If any is wrong, nothing is hired and HR is told which rows.
    const parsed = [];
    const rowErrors = [];
    rows.forEach((row, i) => {
      try {
        const d = readRow(row, today);
        d.effectiveDate = d.startDate;
        d.assignFrom = d.startDate;
        d.auditReason = AUDIT_REASON;
        parsed.push(d);
      } catch (err) {
        if (!(err instanceof InputError)) throw err;
        rowErrors.push({ row: i, field: err.field || null, message: err.message });
      }
    });

    // A person already on the list with exactly this name is refused unless HR ticked "this is a different person".
    if (rowErrors.length === 0) {
      const names = parsed.map((d) => d.person.fullName);
      const dup = await query(
        `SELECT i.idx::int AS idx, w.workerCode FROM unnest($1::text[]) WITH ORDINALITY AS i(name, idx)
           JOIN workers w ON lower(btrim(w.fullName)) = lower(btrim(i.name))`, [names]
      );
      for (const d of dup.rows) {
        if (rows[d.idx - 1]?.allowDuplicate !== true) {
          rowErrors.push({ row: d.idx - 1, field: "name", message: `${names[d.idx - 1]} is already on the list (${d.workercode}). Tick "different person" to add anyway.` });
        }
      }
    }
    if (rowErrors.length > 0) {
      return res.status(422).json({ error: `${rowErrors.length} row${rowErrors.length === 1 ? " is" : "s are"} not valid. Nothing was imported.`, rowErrors });
    }

    const created = await withTransaction(async (client) => {
      const made = [];
      for (const d of parsed) made.push(await workforce.hirePerson(client, req.user, d));
      return made;
    });
    res.status(201).json({ imported: created.length, workers: created });
  } catch (err) {
    // The database's own refusals (a closed project, a bad id) come back as a clear message, nothing imported.
    next(err);
  }
});

module.exports = router;
