// audit.js (routes): read the audit trail (table audit_events, see lib/audit.js). Read-only.
//
//   GET /api/projects/:projectId/audit   the General Manager and the project's own Project Manager
//   GET /api/audit                       the General Manager and the HR & Payroll Officer (read-only): everything, with a project filter
//
// Filters: entityType (one or several, comma-separated), from, to (YYYY-MM-DD, Philippine days),
// limit (default 100, at most 500), offset. Newest first.
const express = require("express");
const { query } = require("../lib/db");
const { requireAuth } = require("../middleware/auth");
const { requireRole } = require("../middleware/requireRole");
const { httpError } = require("../lib/projectRules");
const { isUUID } = require("../lib/uuid");
const { GENERIC_ERROR_MESSAGE } = require("../lib/errorMessages");

const GM = "General Manager";
const HR = "HR & Payroll Officer";
const PM = "Project Manager";
const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 500;
const ENTITY_TYPES = ["Bom", "BomItem", "BomSection", "Contract", "Payment", "Expense", "Task", "User", "Project", "Setting", "Worker", "AttendanceSheet", "PayRun", "CashAdvance", "Dispute", "OfficeAttendance"];
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Turn the query string into a SQL filter: { where, params }. Throws 400 on a bad value. */
function filtersFrom(q, { projectId = null } = {}) {
  const where = [];
  const params = [];
  const add = (sql, value) => {
    params.push(value);
    where.push(sql.replace("?", `$${params.length}`));
  };

  if (projectId) add("e.projectId = ?::uuid", projectId);
  else if (q.projectId !== undefined && q.projectId !== "") {
    if (!isUUID(String(q.projectId))) throw httpError(400, "projectId is not a valid id");
    add("e.projectId = ?::uuid", String(q.projectId));
  }

  if (q.entityType !== undefined && q.entityType !== "") {
    const types = String(q.entityType).split(",").map((t) => t.trim()).filter(Boolean);
    if (!types.length || types.some((t) => !ENTITY_TYPES.includes(t))) {
      throw httpError(400, `entityType must be one of: ${ENTITY_TYPES.join(", ")}`);
    }
    add("e.entityType = ANY(?::text[])", types);
  }
  for (const [key, op] of [["from", ">="], ["to", "<"]]) {
    if (q[key] === undefined || q[key] === "") continue;
    const day = String(q[key]);
    if (!ISO_DAY.test(day) || Number.isNaN(Date.parse(`${day}T00:00:00Z`))) throw httpError(400, `${key} must be a date (YYYY-MM-DD)`);
    // days are Philippine days; "to" includes the whole last day
    if (key === "from") add(`e.occurredAt ${op} (?::date)::timestamp AT TIME ZONE 'Asia/Manila'`, day);
    else add(`e.occurredAt ${op} ((?::date) + 1)::timestamp AT TIME ZONE 'Asia/Manila'`, day);
  }
  return { where: where.length ? `WHERE ${where.join(" AND ")}` : "", params };
}

function pageFrom(q) {
  const limit = Math.min(MAX_LIMIT, Math.max(1, Number.parseInt(q.limit, 10) || DEFAULT_LIMIT));
  const offset = Math.max(0, Number.parseInt(q.offset, 10) || 0);
  return { limit, offset };
}

async function readEvents({ where, params }, { limit, offset }) {
  const total = await query(`SELECT COUNT(*)::int AS n FROM audit_events e ${where}`, params);
  const rows = await query(
    `SELECT e.eventId, e.occurredAt, e.actorId, e.actorRole, u.name AS actorName, e.action, e.entityType, e.entityId,
            e.projectId, p.name AS projectName, e.field, e.oldValue, e.newValue, e.reason, e.details
       FROM audit_events e
       LEFT JOIN users u ON u.userId = e.actorId
       LEFT JOIN projects p ON p.projectId = e.projectId
       ${where}
      ORDER BY e.occurredAt DESC, e.eventId DESC
      LIMIT ${limit} OFFSET ${offset}`,
    params
  );
  return {
    total: total.rows[0].n,
    events: rows.rows.map((r) => ({
      id: r.eventid,
      occurredAt: r.occurredat,
      actor: { id: r.actorid, name: r.actorname || null, role: r.actorrole || null },
      action: r.action,
      entityType: r.entitytype,
      entityId: r.entityid,
      projectId: r.projectid,
      projectName: r.projectname || null,
      field: r.field,
      oldValue: r.oldvalue,
      newValue: r.newvalue,
      reason: r.reason,
      details: r.details || null,
    })),
  };
}

function sendError(res, err) {
  if (err.status) return res.status(err.status).json({ error: err.message, ...(err.details || {}) });
  console.error("Audit request failed:", err);
  return res.status(500).json({ error: GENERIC_ERROR_MESSAGE });
}

// One project's trail. The Project Manager sees only their own project.
const projectRouter = express.Router({ mergeParams: true });
projectRouter.use(requireAuth);
projectRouter.get("/", requireRole(GM, PM), async (req, res) => {
  try {
    const { projectId } = req.params;
    if (!isUUID(String(projectId))) throw httpError(404, "Project not found");
    const found = await query("SELECT projectManagerId FROM projects WHERE projectId = $1::uuid", [projectId]);
    if (found.rowCount === 0) throw httpError(404, "Project not found");
    if (req.user.role === PM && found.rows[0].projectmanagerid !== req.user.id) {
      throw httpError(403, "You do not have access to this project's history");
    }
    res.json(await readEvents(filtersFrom(req.query, { projectId }), pageFrom(req.query)));
  } catch (err) {
    sendError(res, err);
  }
});

// Everything, for the Activity Log of the General Manager and the HR & Payroll Officer (read-only).
const allRouter = express.Router();
allRouter.use(requireAuth);
allRouter.get("/", requireRole(GM, HR), async (req, res) => {
  try {
    res.json(await readEvents(filtersFrom(req.query), pageFrom(req.query)));
  } catch (err) {
    sendError(res, err);
  }
});

// Project names for the Activity log filter. Read-only, no budget or money, so HR can use it
// without being given the project list.
allRouter.get("/projects", requireRole(GM, HR), async (_req, res) => {
  try {
    const result = await query("SELECT projectid, name, status FROM projects ORDER BY name");
    res.json(result.rows.map((r) => ({ projectId: r.projectid, name: r.name, status: r.status })));
  } catch (err) {
    sendError(res, err);
  }
});

module.exports = { projectRouter, allRouter, filtersFrom, ENTITY_TYPES };
