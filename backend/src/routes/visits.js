// visits.js: site visits = the progress check-in plus the crew sheet (A2). Mounted at /api/visits.
//
//   Site Manager
//     POST  /photo            store ONE crew photo, return its key (attendance/<projectId>/<yyyy-mm-dd>/...)
//     POST  /                 record a visit (the same rules as the offline sync, lib/siteVisit.js)
//     GET   /mine             their own sheets, hours only
//     GET   /config           { photoLimit, regularHours, otCapHours } so the phone can cache the visit limits
//   Project Manager (own projects), General Manager, HR (read only)
//     GET   /grid?weekStart       the week's visits per project and day, with flag counts (a PM sees only own projects)
//     GET   /project/:projectId   the project's sheets with photos (?from=&to=)
//   Project Manager of the project
//     PATCH /:sheetId/review      Acknowledge or Flag a visit
//
// Hours only: nothing here reads or returns a rate or any peso amount.
const express = require("express");
const multer = require("multer");
const { query } = require("../lib/db");
const { requireAuth } = require("../middleware/auth");
const { requireRole } = require("../middleware/requireRole");
const { uploadBuffer, keyFromPublicUrl } = require("../lib/r2");
const { inspectUpload } = require("../lib/fileSafety");
const { isUUID } = require("../lib/uuid");
const { CheckinError, manilaParts } = require("../lib/dailyCheckin");
const siteVisit = require("../lib/siteVisit");
const { getPayrollSettings } = require("../lib/payrollSettings");

const router = express.Router();
router.use(requireAuth);

const SM = "Site Manager";
const PM = "Project Manager";
const GM = "General Manager";
const HR = "HR & Payroll Officer";
const ALLOWED_PHOTO_TYPES = ["image/jpeg", "image/png"];
const photoUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024, files: 1 } });

function receivePhoto(req, res, next) {
  photoUpload.single("photo")(req, res, (err) => {
    if (!err) return next();
    if (err instanceof multer.MulterError) {
      return res.status(400).json({ error: err.code === "LIMIT_FILE_SIZE" ? "photo must be 10MB or smaller" : err.message });
    }
    return next(err);
  });
}

router.post("/photo", requireRole(SM), receivePhoto, async (req, res, next) => {
  try {
    const projectId = req.body && req.body.projectId;
    if (!isUUID(projectId)) throw new CheckinError(404, "PROJECT_NOT_FOUND", "projectId must be the id of a project");
    const file = req.file;
    if (!file) throw new CheckinError(400, "MISSING_PHOTO", "photo is required");
    if (!ALLOWED_PHOTO_TYPES.includes(file.mimetype)) throw new CheckinError(400, "MISSING_PHOTO", "photo must be JPEG or PNG");
    let safe;
    try {
      safe = await inspectUpload(file.buffer, file.mimetype, ALLOWED_PHOTO_TYPES);
    } catch (err) {
      throw new CheckinError(400, "MISSING_PHOTO", err.message);
    }
    const project = await query("SELECT status, siteManagerId FROM projects WHERE projectId = $1", [projectId]);
    if (project.rowCount === 0) throw new CheckinError(404, "PROJECT_NOT_FOUND", `Project ${projectId} not found`);
    if (project.rows[0].sitemanagerid !== req.user.id) {
      throw new CheckinError(403, "NOT_YOUR_PROJECT", "You can only record a visit on a project you are the Site Manager of");
    }
    if (project.rows[0].status !== "Active") {
      throw new CheckinError(409, "PROJECT_NOT_ACTIVE", "Visits can only be recorded on an Active project");
    }
    const day = manilaParts(new Date()).date;
    const url = await uploadBuffer(safe.buffer, { contentType: safe.mimetype, keyPrefix: `attendance/${projectId}/${day}` });
    res.status(201).json({ photoKey: keyFromPublicUrl(url) });
  } catch (err) {
    next(err);
  }
});

router.post("/", requireRole(SM), async (req, res, next) => {
  try {
    const { sheet, checkinId, replayed } = await siteVisit.submitVisit({ user: req.user, body: req.body });
    res.status(replayed ? 200 : 201).json({ ...sheet, checkinId, replayed });
  } catch (err) {
    next(err);
  }
});

router.get("/config", requireRole(SM), async (_req, res, next) => {
  try {
    const settings = await getPayrollSettings({ query });
    res.json({
      photoLimit: Number(settings.attendance_photo_limit),
      regularHours: Number(settings.payroll_regular_hours),
      otCapHours: Number(settings.payroll_ot_cap_hours),
    });
  } catch (err) {
    next(err);
  }
});

router.get("/mine", requireRole(SM), async (req, res, next) => {
  try {
    res.json(await siteVisit.loadMine(req.user, req.query));
  } catch (err) {
    next(err);
  }
});

router.get("/grid", requireRole(PM, GM, HR), async (req, res, next) => {
  try {
    res.json(await siteVisit.loadGrid(req.user, req.query));
  } catch (err) {
    next(err);
  }
});

// The GM and HR see every project; a Project Manager only their own.
async function checkProjectAccess(req) {
  const { projectId } = req.params;
  if (!isUUID(projectId)) throw new CheckinError(404, "PROJECT_NOT_FOUND", `Project ${projectId} not found`);
  const project = await query("SELECT projectManagerId FROM projects WHERE projectId = $1", [projectId]);
  if (project.rowCount === 0) throw new CheckinError(404, "PROJECT_NOT_FOUND", `Project ${projectId} not found`);
  if (req.user.role === PM && project.rows[0].projectmanagerid !== req.user.id) {
    throw new CheckinError(403, "NOT_YOUR_PROJECT", "You do not have access to this project");
  }
  return projectId;
}

// The people assigned to the project today (names, codes and positions only: no rate, no pay).
router.get("/project/:projectId/crew", requireRole(PM, GM, HR), async (req, res, next) => {
  try {
    const projectId = await checkProjectAccess(req);
    const r = await query(
      `SELECT w.workerId, w.workerCode, w.fullName, w.nickname, s.position, s.payGroup, a.fromDate::text AS since
         FROM worker_assignments a
         JOIN workers w ON w.workerId = a.workerId
         JOIN employment_stints s ON s.workerId = a.workerId
              AND s.startDate <= (NOW() AT TIME ZONE 'Asia/Manila')::date AND (s.endDate IS NULL OR s.endDate >= (NOW() AT TIME ZONE 'Asia/Manila')::date)
        WHERE a.projectId = $1 AND a.fromDate <= (NOW() AT TIME ZONE 'Asia/Manila')::date
          AND (a.toDate IS NULL OR a.toDate >= (NOW() AT TIME ZONE 'Asia/Manila')::date)
        ORDER BY w.fullName`,
      [projectId]
    );
    res.json({
      projectId,
      crew: r.rows.map((x) => ({ workerId: x.workerid, workerCode: x.workercode, fullName: x.fullname, nickname: x.nickname, position: x.position, payGroup: x.paygroup, since: x.since })),
    });
  } catch (err) {
    next(err);
  }
});

router.get("/project/:projectId", requireRole(PM, GM, HR), async (req, res, next) => {
  try {
    const projectId = await checkProjectAccess(req);
    res.json(await siteVisit.loadProjectVisits(projectId, req.query));
  } catch (err) {
    next(err);
  }
});

router.patch("/:sheetId/review", requireRole(PM), async (req, res, next) => {
  try {
    const review = await siteVisit.reviewVisit({
      user: req.user, sheetId: req.params.sheetId, decision: req.body && req.body.decision, comment: req.body && req.body.comment,
    });
    res.json({ decision: review.decision, comment: review.comment, reviewedAt: review.reviewedat });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
