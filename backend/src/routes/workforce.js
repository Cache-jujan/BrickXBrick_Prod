// workforce.js (routes): the people list and what happens to a person (W2). Mounted at /api/workforce.
//
//   GET   /workers                      list (search by code, name, nickname; filter status, payGroup, project)
//   GET   /crew?projectId               the crew of a project for its Site Manager (names only)
//   GET   /projects                     open projects (id, name) for the pickers
//   GET   /workers/:id                  one person: stints, rates, assignments
//   POST  /workers/similar              "is this person already on the list?" (call before hiring)
//   POST  /workers                      hire: person + first stint + first rate + optional first assignment
//   POST  /workers/:id/rehire           a new stint for a separated person
//   POST  /workers/:id/transfer         move to another project from a day
//   POST  /workers/:id/separate         last day, reason, note (final pay is CA3, not here)
//   POST  /workers/:id/rates            a new rate from a day (rates are never edited)
//
// The HR & Payroll Officer writes; the General Manager can read. Money is typed in pesos and kept as
// whole centavos. Every write is one transaction, with an audit row per changed value.
const express = require("express");
const { query, withTransaction } = require("../lib/db");
const { requireAuth } = require("../middleware/auth");
const { requireRole } = require("../middleware/requireRole");
const { LIMITS, InputError, text, uuid } = require("../lib/inputRules");
const { httpError } = require("../lib/projectRules");
const { recordAudit } = require("../lib/audit");
const { notify } = require("../lib/notify");
const { lastReleasedPeriodEnd } = require("../lib/workforce");
const { queueRateBackdate } = require("../lib/payAdjustments");
const {
  SEPARATION_REASONS, dayInput, pesosToCentavos, centavosToPesos, nameTokens, rateKindFor, dayBefore, chooseRateKind,
} = require("../lib/workforceRules");

const HR = "HR & Payroll Officer";
const GM = "General Manager";
const PAY_GROUPS = ["site", "office", "ojt", "immersion"];
const CLOSED_PROJECT = ["Completed", "Cancelled", "Archived"];

const router = express.Router();
router.use(requireAuth);
const canRead = requireRole(HR, GM);
const canWrite = requireRole(HR);

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res)).catch((err) => next(mapDbError(err)));

// The database is the last line of defence; turn its refusals into a clear 409.
function mapDbError(err) {
  if (err && err.code === "23P01") {
    return httpError(409, "These dates overlap another record of the same person. Close or move the earlier one first.");
  }
  if (err && err.code === "23505") {
    const what = /biometric/i.test(err.constraint || err.detail || "")
      ? "Another person already has this biometric code."
      : /one_per_day/.test(err.constraint || "")
        ? "This person already has a rate from that date. Use a later date for a new rate."
        : "This record already exists.";
    return httpError(409, what);
  }
  return err;
}

const todayManila = () => query("SELECT (NOW() AT TIME ZONE 'Asia/Manila')::date::text AS d").then((r) => r.rows[0].d);

// ---------- reading ----------

const LIST_SQL = `
  SELECT w.workerId, w.workerCode, w.fullName, w.nickname, w.contactNumber, w.biometricCode, w.status,
         s.payGroup, s.position, s.startDate::text AS stintStart, s.endDate::text AS stintEnd,
         a.projectId, p.name AS projectName
    FROM workers w
    LEFT JOIN LATERAL (
      SELECT * FROM employment_stints es WHERE es.workerId = w.workerId ORDER BY es.startDate DESC LIMIT 1
    ) s ON TRUE
    LEFT JOIN LATERAL (
      SELECT * FROM worker_assignments wa
       WHERE wa.workerId = w.workerId AND wa.fromDate <= $1::date AND (wa.toDate IS NULL OR wa.toDate >= $1::date)
       LIMIT 1
    ) a ON TRUE
    LEFT JOIN projects p ON p.projectId = a.projectId`;

function listRow(r) {
  return {
    workerId: r.workerid, workerCode: r.workercode, fullName: r.fullname, nickname: r.nickname,
    contactNumber: r.contactnumber, biometricCode: r.biometriccode, status: r.status,
    payGroup: r.paygroup, position: r.position, stintStart: r.stintstart, stintEnd: r.stintend,
    projectId: r.projectid, projectName: r.projectname,
  };
}

router.get("/workers", canRead, wrap(async (req, res) => {
  const where = [];
  const params = [await todayManila()];
  const add = (sql, v) => { params.push(v); where.push(sql.replace("?", `$${params.length}`)); };
  const q = text(req.query.search, { field: "search", label: "Search", max: 100 });
  if (q) {
    params.push(`%${q.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`);
    const n = params.length;
    where.push(`(w.workerCode ILIKE $${n} OR w.fullName ILIKE $${n} OR COALESCE(w.nickname, '') ILIKE $${n})`);
  }
  if (req.query.status) {
    if (!["active", "separated"].includes(req.query.status)) throw new InputError("status must be active or separated", "status");
    add("w.status = ?", req.query.status);
  }
  if (req.query.payGroup) {
    if (!PAY_GROUPS.includes(req.query.payGroup)) throw new InputError("payGroup is not a known pay group", "payGroup");
    add("s.payGroup = ?", req.query.payGroup);
  }
  if (req.query.projectId) add("a.projectId = ?::uuid", uuid(req.query.projectId, { field: "projectId", label: "Project" }));
  const limit = Math.min(200, Math.max(1, Number.parseInt(req.query.limit, 10) || 50));
  const offset = Math.max(0, Number.parseInt(req.query.offset, 10) || 0);
  const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const total = await query(`SELECT COUNT(*)::int AS n FROM (${LIST_SQL} ${clause}) x`, params);
  const rows = await query(`${LIST_SQL} ${clause} ORDER BY w.fullName, w.workerCode LIMIT ${limit} OFFSET ${offset}`, params);
  res.json({ total: total.rows[0].n, workers: rows.rows.map(listRow) });
}));

// The crew a Site Manager can pick from on a visit (A3): everyone assigned to the project today, plus people this Site
// Manager recorded on it in the last 14 days who are still employed. Names and codes only: no rates, no money.
router.get("/crew", requireRole("Site Manager"), wrap(async (req, res) => {
  const projectId = uuid(req.query.projectId, { field: "projectId", label: "Project" });
  const project = await query("SELECT siteManagerId FROM projects WHERE projectId = $1", [projectId]);
  if (project.rowCount === 0) throw httpError(404, "Project not found");
  if (project.rows[0].sitemanagerid !== req.user.id) throw httpError(403, "You can only see the crew of a project you are the Site Manager of");
  const today = await todayManila();
  const r = await query(
    `SELECT w.workerId, w.workerCode, w.fullName, w.nickname, 'assigned' AS source
       FROM worker_assignments a
       JOIN workers w ON w.workerId = a.workerId
       JOIN employment_stints s ON s.workerId = a.workerId AND s.startDate <= $2::date AND (s.endDate IS NULL OR s.endDate >= $2::date)
      WHERE a.projectId = $1 AND a.fromDate <= $2::date AND (a.toDate IS NULL OR a.toDate >= $2::date)
     UNION
     SELECT w.workerId, w.workerCode, w.fullName, w.nickname, 'recent' AS source
       FROM attendance_lines l
       JOIN attendance_sheets sh ON sh.sheetId = l.sheetId
       JOIN workers w ON w.workerId = l.workerId
       JOIN employment_stints s ON s.workerId = w.workerId AND s.startDate <= $2::date AND (s.endDate IS NULL OR s.endDate >= $2::date)
      WHERE sh.projectId = $1 AND sh.recordedBy = $3 AND sh.workDate >= $2::date - 14
        AND NOT EXISTS (SELECT 1 FROM worker_assignments a2 WHERE a2.workerId = w.workerId AND a2.projectId = $1
                          AND a2.fromDate <= $2::date AND (a2.toDate IS NULL OR a2.toDate >= $2::date))
      ORDER BY fullName, workerCode`,
    [projectId, today, req.user.id]
  );
  res.json({
    projectId, today,
    crew: r.rows.map((x) => ({ workerId: x.workerid, workerCode: x.workercode, fullName: x.fullname, nickname: x.nickname, source: x.source })),
  });
}));

// "Add worker from another site": a Site Manager of the project searches everyone employed today by name, nickname or
// code. Names and codes only; at most 20 rows; a search needs 2 or more characters.
router.get("/crew/search", requireRole("Site Manager"), wrap(async (req, res) => {
  const projectId = uuid(req.query.projectId, { field: "projectId", label: "Project" });
  const q = text(req.query.q, { field: "q", label: "Search", max: 60, required: true });
  const project = await query("SELECT siteManagerId FROM projects WHERE projectId = $1", [projectId]);
  if (project.rowCount === 0) throw httpError(404, "Project not found");
  if (project.rows[0].sitemanagerid !== req.user.id) throw httpError(403, "You can only search for the crew of a project you are the Site Manager of");
  if (q.length < 2) return res.json({ results: [] });
  const today = await todayManila();
  const like = "%" + q.replace(/[\\%_]/g, (c) => "\\" + c) + "%";
  const r = await query(
    `SELECT w.workerId, w.workerCode, w.fullName, w.nickname
       FROM workers w
       JOIN employment_stints s ON s.workerId = w.workerId AND s.startDate <= $2::date AND (s.endDate IS NULL OR s.endDate >= $2::date)
      WHERE (w.fullName ILIKE $1 OR w.nickname ILIKE $1 OR w.workerCode ILIKE $1)
      GROUP BY w.workerId ORDER BY w.fullName LIMIT 20`,
    [like, today]
  );
  res.json({ results: r.rows.map((x) => ({ workerId: x.workerid, workerCode: x.workercode, fullName: x.fullname, nickname: x.nickname, source: "other" })) });
}));

// Open projects for the Hire and Transfer pickers: id and name only (HR cannot read /api/projects, and no money is sent).
router.get("/projects", canRead, wrap(async (_req, res) => {
  const r = await query(
    "SELECT projectId, name, status FROM projects WHERE status NOT IN ('Completed', 'Cancelled', 'Archived') ORDER BY name"
  );
  res.json({ projects: r.rows.map((p) => ({ projectId: p.projectid, name: p.name, status: p.status })) });
}));

// Registered before /workers/:id so "similar" is not read as an id.
router.post("/workers/similar", canRead, wrap(async (req, res) => {
  const name = text(req.body?.name ?? req.query.name, { field: "name", label: "Name", max: LIMITS.userName, required: true });
  const tokens = nameTokens(name);
  const r = await query(
    `SELECT workerId, workerCode, fullName, nickname, status,
            GREATEST(similarity(lower(fullName), lower($1)), similarity(lower(COALESCE(nickname, '')), lower($1))) AS score
       FROM workers
      WHERE similarity(lower(fullName), lower($1)) > 0.4
         OR similarity(lower(COALESCE(nickname, '')), lower($1)) > 0.4
         OR ($2::text IS NOT NULL
             AND (regexp_split_to_array(lower(btrim(fullName)), '\\s+'))[1] = $2
             AND (regexp_split_to_array(lower(btrim(fullName)), '\\s+'))[array_length(regexp_split_to_array(lower(btrim(fullName)), '\\s+'), 1)] = $3)
      ORDER BY score DESC, fullName
      LIMIT 10`,
    [name, tokens ? tokens.first : null, tokens ? tokens.last : null]
  );
  res.json({
    similar: r.rows.map((x) => ({
      workerId: x.workerid, workerCode: x.workercode, fullName: x.fullname, nickname: x.nickname, status: x.status,
      score: Math.round(Number(x.score) * 100) / 100,
    })),
  });
}));

router.get("/workers/:id", canRead, wrap(async (req, res) => {
  const id = uuid(req.params.id, { field: "id", label: "Worker" });
  const w = await query(
    `SELECT workerId, workerCode, fullName, nickname, contactNumber, biometricCode, status, createdAt FROM workers WHERE workerId = $1`, [id]
  );
  if (w.rowCount === 0) throw httpError(404, "Worker not found");
  const [stints, rates, assignments, caBal, finalRun] = await Promise.all([
    query(`SELECT stintId, payGroup, position, startDate::text AS startdate, endDate::text AS enddate, separationReason, separationNote
             FROM employment_stints WHERE workerId = $1 ORDER BY startDate DESC`, [id]),
    query(`SELECT rateId, rateKind, dailyRateCentavos, effectiveDate::text AS effectivedate, reason, createdAt
             FROM worker_rates WHERE workerId = $1 ORDER BY effectiveDate DESC`, [id]),
    query(`SELECT a.assignmentId, a.projectId, p.name AS projectName, a.fromDate::text AS fromdate, a.toDate::text AS todate
             FROM worker_assignments a JOIN projects p ON p.projectId = a.projectId
            WHERE a.workerId = $1 ORDER BY a.fromDate DESC`, [id]),
    query("SELECT COALESCE(SUM(amountCentavos), 0) AS b FROM cash_advance_ledger WHERE workerId = $1", [id]),
    query(`SELECT r.runId, r.status FROM pay_runs r JOIN pay_periods p USING (periodId) WHERE p.finalWorkerId = $1 ORDER BY r.builtAt DESC LIMIT 1`, [id]),
  ]);
  const r = w.rows[0];
  res.json({
    workerId: r.workerid, workerCode: r.workercode, fullName: r.fullname, nickname: r.nickname,
    contactNumber: r.contactnumber, biometricCode: r.biometriccode, status: r.status, createdAt: r.createdat,
    // What the person still owes on cash advances (kept across separation and rehire), and where their final pay stands.
    caBalance: centavosToPesos(caBal.rows[0].b),
    finalPay: finalRun.rows[0] ? { runId: finalRun.rows[0].runid, status: finalRun.rows[0].status } : null,
    stints: stints.rows.map((s) => ({
      stintId: s.stintid, payGroup: s.paygroup, position: s.position, startDate: s.startdate, endDate: s.enddate,
      separationReason: s.separationreason, separationNote: s.separationnote,
    })),
    rates: rates.rows.map((x) => ({
      rateId: x.rateid, rateKind: x.ratekind, dailyRateCentavos: x.dailyratecentavos, rate: centavosToPesos(x.dailyratecentavos),
      effectiveDate: x.effectivedate, reason: x.reason, createdAt: x.createdat,
    })),
    assignments: assignments.rows.map((x) => ({
      assignmentId: x.assignmentid, projectId: x.projectid, projectName: x.projectname, fromDate: x.fromdate, toDate: x.todate,
    })),
  });
}));

// ---------- writing ----------

/** The typed fields of a person. */
function readPerson(body) {
  return {
    fullName: text(body?.fullName, { field: "fullName", label: "Full name", max: 150, required: true }),
    nickname: text(body?.nickname, { field: "nickname", label: "Nickname", max: 60 }),
    contactNumber: text(body?.contactNumber, { field: "contactNumber", label: "Contact number", max: 40 }),
    biometricCode: text(body?.biometricCode, { field: "biometricCode", label: "Biometric code", max: 40 }),
  };
}

function readPayGroup(value) {
  const g = text(value, { field: "payGroup", label: "Pay group", max: 20, required: true });
  if (!PAY_GROUPS.includes(g)) throw new InputError("Pay group must be site, office, ojt or immersion", "payGroup");
  return g;
}

/** The rate kind from the request, checked against the pay group. */
function readRateKind(value, payGroup) {
  const kind = chooseRateKind(payGroup, value);
  if (!kind) throw new InputError(payGroup === "immersion" ? "Immersion students are paid a weekly allowance" : "Rate kind must be daily or flat_weekly", "rateKind");
  return kind;
}

/** A project that can still take people. */
async function openProject(client, projectId) {
  const r = await client.query("SELECT projectId, name, status, siteManagerId FROM projects WHERE projectId = $1::uuid", [projectId]);
  if (r.rowCount === 0) throw httpError(404, "Project not found");
  if (CLOSED_PROJECT.includes(r.rows[0].status)) throw httpError(409, `This project is ${r.rows[0].status} and cannot take workers`);
  return r.rows[0];
}

async function addRate(client, user, { workerId, workerCode, centavos, kind, effectiveDate, reason, previous }) {
  await client.query(
    `INSERT INTO worker_rates (workerId, rateKind, dailyRateCentavos, effectiveDate, reason, createdBy)
     VALUES ($1, $2, $3, $4::date, $5, $6)`,
    [workerId, kind, centavos, effectiveDate, reason || null, user.id]
  );
  await recordAudit(client, {
    actor: user, action: "worker_rate_set", entityType: "Worker", entityId: workerId, field: "rate",
    oldValue: previous == null ? null : centavosToPesos(previous), newValue: centavosToPesos(centavos), reason,
    details: { workerCode, effectiveDate, rateKind: kind },
  });
}

async function addAssignment(client, user, { workerId, workerCode, project, fromDate, reason }) {
  await client.query(
    "INSERT INTO worker_assignments (workerId, projectId, fromDate, createdBy) VALUES ($1, $2, $3::date, $4)",
    [workerId, project.projectid, fromDate, user.id]
  );
  await recordAudit(client, {
    actor: user, projectId: project.projectid, action: "worker_assigned", entityType: "Worker", entityId: workerId,
    field: "project", oldValue: null, newValue: project.name, reason: reason || undefined, details: { workerCode, fromDate },
  });
}

/**
 * Hire one person inside the caller's transaction: the person, the first stint, the first rate and
 * (when a project is given) the first assignment, each with its audit row. The masterfile import (W5)
 * calls this same function, passing `auditReason`.
 */
async function hirePerson(client, user, d) {
  const project = d.projectId ? await openProject(client, d.projectId) : null;
  const w = await client.query(
    `INSERT INTO workers (fullName, nickname, contactNumber, biometricCode, createdBy)
     VALUES ($1, $2, $3, $4, $5) RETURNING workerId, workerCode`,
    [d.person.fullName, d.person.nickname, d.person.contactNumber, d.person.biometricCode, user.id]
  );
  const { workerid: workerId, workercode: workerCode } = w.rows[0];
  await client.query(
    "INSERT INTO employment_stints (workerId, payGroup, position, startDate, createdBy) VALUES ($1, $2, $3, $4::date, $5)",
    [workerId, d.payGroup, d.position, d.startDate, user.id]
  );
  await recordAudit(client, {
    actor: user, action: "worker_hired", entityType: "Worker", entityId: workerId, field: "status",
    oldValue: null, newValue: "active", reason: d.auditReason || undefined,
    details: { workerCode, fullName: d.person.fullName, payGroup: d.payGroup, position: d.position, startDate: d.startDate },
  });
  await addRate(client, user, {
    workerId, workerCode, centavos: d.centavos, kind: d.rateKind || rateKindFor(d.payGroup), effectiveDate: d.effectiveDate,
    reason: d.auditReason || "First rate", previous: null,
  });
  if (project) await addAssignment(client, user, { workerId, workerCode, project, fromDate: d.assignFrom, reason: d.auditReason });
  return { workerId, workerCode };
}

router.post("/workers", canWrite, wrap(async (req, res) => {
  const person = readPerson(req.body);
  const payGroup = readPayGroup(req.body?.payGroup);
  const position = text(req.body?.position, { field: "position", label: "Position", max: 80 });
  const startDate = dayInput(req.body?.startDate, { field: "startDate", label: "Start date" });
  const centavos = pesosToCentavos(req.body?.rate);
  const rateKind = readRateKind(req.body?.rateKind, payGroup);
  const effectiveDate = dayInput(req.body?.effectiveDate, { field: "effectiveDate", label: "Rate effective date", required: false }) || startDate;
  const projectId = uuid(req.body?.projectId, { field: "projectId", label: "Project", required: false });
  const assignFrom = dayInput(req.body?.assignmentFrom, { field: "assignmentFrom", label: "Assignment start", required: false }) || startDate;

  const created = await withTransaction((client) =>
    hirePerson(client, req.user, { person, payGroup, position, startDate, centavos, rateKind, effectiveDate, projectId, assignFrom })
  );
  res.status(201).json(created);
}));

/** Lock the person's row for the rest of the transaction, so two actions on one person cannot interleave. */
async function lockWorker(client, id) {
  const r = await client.query("SELECT workerId, workerCode, fullName, status FROM workers WHERE workerId = $1::uuid FOR UPDATE", [id]);
  if (r.rowCount === 0) throw httpError(404, "Worker not found");
  return r.rows[0];
}

router.post("/workers/:id/rehire", canWrite, wrap(async (req, res) => {
  const id = uuid(req.params.id, { field: "id", label: "Worker" });
  const payGroup = readPayGroup(req.body?.payGroup);
  const position = text(req.body?.position, { field: "position", label: "Position", max: 80 });
  const startDate = dayInput(req.body?.startDate, { field: "startDate", label: "Start date" });
  const centavos = pesosToCentavos(req.body?.rate);
  const rateKind = readRateKind(req.body?.rateKind, payGroup);
  const effectiveDate = dayInput(req.body?.effectiveDate, { field: "effectiveDate", label: "Rate effective date", required: false }) || startDate;
  const projectId = uuid(req.body?.projectId, { field: "projectId", label: "Project", required: false });
  const assignFrom = dayInput(req.body?.assignmentFrom, { field: "assignmentFrom", label: "Assignment start", required: false }) || startDate;

  await withTransaction(async (client) => {
    const w = await lockWorker(client, id);
    const open = await client.query("SELECT 1 FROM employment_stints WHERE workerId = $1 AND endDate IS NULL", [id]);
    if (open.rowCount > 0) throw httpError(409, "This person is still employed. Separate them first, then rehire.");
    const last = await client.query("SELECT MAX(endDate)::text AS d FROM employment_stints WHERE workerId = $1", [id]);
    if (last.rows[0].d && startDate <= last.rows[0].d) {
      throw httpError(409, `The new start date must be after the last day of the earlier stint (${last.rows[0].d}).`);
    }
    const project = projectId ? await openProject(client, projectId) : null;
    await client.query(
      "INSERT INTO employment_stints (workerId, payGroup, position, startDate, createdBy) VALUES ($1, $2, $3, $4::date, $5)",
      [id, payGroup, position, startDate, req.user.id]
    );
    await client.query("UPDATE workers SET status = 'active' WHERE workerId = $1", [id]);
    await recordAudit(client, {
      actor: req.user, action: "worker_rehired", entityType: "Worker", entityId: id, field: "status",
      oldValue: w.status, newValue: "active", details: { workerCode: w.workercode, payGroup, position, startDate },
    });
    const prev = await client.query("SELECT dailyRateCentavos FROM worker_rates WHERE workerId = $1 ORDER BY effectiveDate DESC LIMIT 1", [id]);
    await addRate(client, req.user, {
      workerId: id, workerCode: w.workercode, centavos, kind: rateKind, effectiveDate, reason: "Rehired",
      previous: prev.rows[0]?.dailyratecentavos ?? null,
    });
    if (project) await addAssignment(client, req.user, { workerId: id, workerCode: w.workercode, project, fromDate: assignFrom });
  });
  res.status(201).json({ workerId: id });
}));

/** Site Manager of a project (as a list of user ids). */
const siteManagerOf = (project) => (project && project.sitemanagerid ? [project.sitemanagerid] : []);

router.post("/workers/:id/transfer", canWrite, wrap(async (req, res) => {
  const id = uuid(req.params.id, { field: "id", label: "Worker" });
  const projectId = uuid(req.body?.projectId, { field: "projectId", label: "Project" });
  const fromDate = dayInput(req.body?.fromDate, { field: "fromDate", label: "From date" });

  await withTransaction(async (client) => {
    const w = await lockWorker(client, id);
    const stint = await client.query(
      "SELECT 1 FROM employment_stints WHERE workerId = $1 AND startDate <= $2::date AND (endDate IS NULL OR endDate >= $2::date)", [id, fromDate]
    );
    if (stint.rowCount === 0) throw httpError(409, "This person is not employed on that date, so they cannot be moved.");
    const target = await openProject(client, projectId);
    const cur = await client.query(
      `SELECT a.assignmentId, a.projectId, a.fromDate::text AS fromdate, p.name, p.siteManagerId
         FROM worker_assignments a JOIN projects p ON p.projectId = a.projectId
        WHERE a.workerId = $1 AND a.toDate IS NULL`, [id]
    );
    const current = cur.rows[0] || null;
    if (current) {
      if (current.projectid === projectId) throw httpError(409, "This person is already on that project.");
      if (current.fromdate >= fromDate) {
        throw httpError(409, `They started on the current project on ${current.fromdate}. Pick a later day to move them.`);
      }
      await client.query("UPDATE worker_assignments SET toDate = $2::date WHERE assignmentId = $1", [current.assignmentid, dayBefore(fromDate)]);
    }
    await addAssignment(client, req.user, { workerId: id, workerCode: w.workercode, project: target, fromDate });
    await recordAudit(client, {
      actor: req.user, projectId, action: "worker_transferred", entityType: "Worker", entityId: id, field: "project",
      oldValue: current ? current.name : null, newValue: target.name, details: { workerCode: w.workercode, fromDate },
    });
    const message = `${w.fullname} (${w.workercode}) ${current ? `moves from ${current.name} to ${target.name}` : `is assigned to ${target.name}`} on ${fromDate}.`;
    await notify(client, {
      recipientIds: [...siteManagerOf(target), ...siteManagerOf(current ? { sitemanagerid: current.sitemanagerid } : null)],
      excludeUserId: req.user.id, type: "WorkerTransferred", entityType: "Worker", entityId: id, message,
    });
  });
  res.json({ workerId: id });
}));

router.post("/workers/:id/separate", canWrite, wrap(async (req, res) => {
  const id = uuid(req.params.id, { field: "id", label: "Worker" });
  const lastDay = dayInput(req.body?.lastDay, { field: "lastDay", label: "Last day" });
  const reason = text(req.body?.reason, { field: "reason", label: "Reason", max: 40, required: true });
  if (!SEPARATION_REASONS.includes(reason)) throw new InputError(`Reason must be one of: ${SEPARATION_REASONS.join(", ")}`, "reason");
  const note = text(req.body?.note, { field: "note", label: "Note", max: LIMITS.note, multiline: true });

  await withTransaction(async (client) => {
    const w = await lockWorker(client, id);
    const stint = await client.query("SELECT stintId, startDate::text AS startdate FROM employment_stints WHERE workerId = $1 AND endDate IS NULL", [id]);
    if (stint.rowCount === 0) throw httpError(409, "This person has no open employment to end.");
    if (lastDay < stint.rows[0].startdate) throw httpError(409, `The last day cannot be before the start date (${stint.rows[0].startdate}).`);
    await client.query(
      "UPDATE employment_stints SET endDate = $2::date, separationReason = $3, separationNote = $4 WHERE stintId = $1",
      [stint.rows[0].stintid, lastDay, reason, note]
    );
    const cur = await client.query(
      `SELECT a.assignmentId, a.fromDate::text AS fromdate, p.projectId, p.name, p.siteManagerId
         FROM worker_assignments a JOIN projects p ON p.projectId = a.projectId
        WHERE a.workerId = $1 AND a.toDate IS NULL`, [id]
    );
    const current = cur.rows[0] || null;
    if (current) {
      // An assignment that would start after the last day just ends on its first day.
      await client.query("UPDATE worker_assignments SET toDate = GREATEST($2::date, fromDate) WHERE assignmentId = $1", [current.assignmentid, lastDay]);
    }
    await client.query("UPDATE workers SET status = 'separated' WHERE workerId = $1", [id]);
    await recordAudit(client, {
      actor: req.user, projectId: current ? current.projectid : null, action: "worker_separated", entityType: "Worker", entityId: id,
      field: "status", oldValue: w.status, newValue: "separated", reason: note ? `${reason}: ${note}` : reason,
      details: { workerCode: w.workercode, lastDay },
    });
    if (current) {
      await notify(client, {
        recipientIds: siteManagerOf({ sitemanagerid: current.sitemanagerid }), excludeUserId: req.user.id,
        type: "WorkerSeparated", entityType: "Worker", entityId: id,
        message: `${w.fullname} (${w.workercode}) leaves ${current.name}. Last day: ${lastDay}.`,
      });
    }
  });
  res.json({ workerId: id });
}));

router.post("/workers/:id/rates", canWrite, wrap(async (req, res) => {
  const id = uuid(req.params.id, { field: "id", label: "Worker" });
  const centavos = pesosToCentavos(req.body?.amount, { field: "amount", label: "Amount" });
  const effectiveDate = dayInput(req.body?.effectiveDate, { field: "effectiveDate", label: "Effective date" });
  const reason = text(req.body?.reason, { field: "reason", label: "Reason", max: LIMITS.reason, required: true });

  const result = await withTransaction(async (client) => {
    const w = await lockWorker(client, id);
    const prev = await client.query(
      "SELECT rateKind, dailyRateCentavos FROM worker_rates WHERE workerId = $1 ORDER BY effectiveDate DESC LIMIT 1", [id]
    );
    const g = await client.query("SELECT payGroup FROM employment_stints WHERE workerId = $1 ORDER BY startDate DESC LIMIT 1", [id]);
    const payGroup = g.rows[0]?.paygroup;
    // The kind stays what it was unless the request changes it (a daily-rate person can move to a flat weekly amount).
    let kind = prev.rows[0]?.ratekind || rateKindFor(payGroup);
    if (req.body?.rateKind !== undefined && req.body?.rateKind !== null && req.body?.rateKind !== "") kind = readRateKind(req.body.rateKind, payGroup);
    await addRate(client, req.user, {
      workerId: id, workerCode: w.workercode, centavos, kind, effectiveDate, reason, previous: prev.rows[0]?.dailyratecentavos ?? null,
    });
    // A rate back-dated into a pay period that is already approved or paid: the difference waits for the next run (R2).
    const releasedUntil = await lastReleasedPeriodEnd(client, id);
    const backdated = Boolean(releasedUntil && effectiveDate <= releasedUntil);
    const queued = backdated ? await queueRateBackdate(client, { workerId: id, effectiveDate }) : 0;
    return { kind, backdated, lastReleasedPeriodEnd: releasedUntil, queuedAdjustments: queued };
  });
  res.status(201).json({ workerId: id, rate: centavosToPesos(centavos), dailyRateCentavos: centavos, rateKind: result.kind, effectiveDate, backdated: result.backdated, lastReleasedPeriodEnd: result.lastReleasedPeriodEnd, queuedAdjustments: result.queuedAdjustments });
}));

module.exports = router;
module.exports.hirePerson = hirePerson;
module.exports.readPayGroup = readPayGroup;
module.exports.PAY_GROUPS = PAY_GROUPS;
