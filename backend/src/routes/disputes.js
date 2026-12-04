// disputes.js (routes): /api/disputes (D1).
//
//   POST /photo               multipart photo of the claim -> { photoKey } (Site Manager, Project Manager, HR)
//   POST /                    file a dispute (Site Manager for their crew, Project Manager for theirs, HR for anyone)
//   GET  /                    the queue: ?state=&type=&overdue=1 (HR, GM all; Project Manager own projects; Site Manager the ones they filed)
//   GET  /worker/:workerId    one person's disputes (HR, GM)
//   GET  /:id                 one dispute with its events and the original record next to the claim
//   POST /:id/estimate        { deltaRegularHours, deltaOtHours, deltaLateMinutes | amount, refund } what an upheld correction is worth (HR, GM)
//   POST /:id/transition      { toState, comment, confirms?, correction? } one state change by the person the rules allow
//
// The Site Manager gets hours and words only: no amount, no rate, no balance, no payslip line.
const express = require("express");
const multer = require("multer");
const { query, withTransaction } = require("../lib/db");
const { requireAuth } = require("../middleware/auth");
const { requireRole } = require("../middleware/requireRole");
const { uuid, InputError } = require("../lib/inputRules");
const { httpError } = require("../lib/projectRules");
const { getPayrollSettings } = require("../lib/payrollSettings");
const { centavosToPesos } = require("../lib/workforceRules");
const { uploadBuffer, keyFromPublicUrl, getSignedReadUrl } = require("../lib/r2");
const { inspectUpload } = require("../lib/fileSafety");
const disputes = require("../lib/disputes");

const HR = "HR & Payroll Officer";
const GM = "General Manager";
const PM = "Project Manager";
const SM = "Site Manager";
const ACTIVE = ["PMVerification", "WithHR", "Escalated"]; // states that have a clock (D3)
const ALLOWED_PHOTO_TYPES = ["image/jpeg", "image/png"];

const router = express.Router();
router.use(requireAuth);
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res)).catch(next);
const money = (c) => (c === null || c === undefined ? null : centavosToPesos(Number(c)));
const tstamp = (v) => (v ? new Date(v).toISOString() : null);
const hours = (v) => (v === null || v === undefined ? null : String(Number(v)));

const photoUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024, files: 1 } });

function summary(d, user, dueDays) {
  const ageDays = Math.floor(Number(d.agesecs || 0) / 86400);
  return {
    disputeId: d.disputeid, workerId: d.workerid, workerCode: d.workercode, workerName: d.fullname, type: d.type, state: d.state,
    workDate: d.workdate, projectId: d.projectid, projectName: d.projectname, filedBy: d.filedby, filedByName: d.filedbyname, filedAt: tstamp(d.filedat),
    claim: d.claim, claimedHours: hours(d.claimedhours), claimedOtHours: hours(d.claimedothours), claimedLateMinutes: d.claimedlateminutes,
    // only the people who may see pay see the amount a person claims
    ...(user.role === SM ? {} : { claimedAmount: money(d.claimedamountcentavos) }),
    note: d.note, hasPhoto: Boolean(d.photokey), pmConfirmed: d.pmconfirmed, escalatedOnce: d.escalatedonce,
    decisionReason: d.decisionreason, decidedAt: tstamp(d.decidedat), stateChangedAt: tstamp(d.statechangedat),
    ageDays, overdue: ACTIVE.includes(d.state) && ageDays >= dueDays,
  };
}

async function loadWithAge(client, user, id) {
  const d = await disputes.loadDispute(client, user, id);
  const age = await client.query("SELECT EXTRACT(EPOCH FROM (NOW() - stateChangedAt))::bigint AS secs FROM disputes WHERE disputeId = $1", [id]);
  d.agesecs = age.rows[0].secs;
  return d;
}

router.post("/photo", requireRole(SM, PM, HR), (req, res, next) => {
  photoUpload.single("photo")(req, res, (err) => {
    if (!err) return next();
    if (err instanceof multer.MulterError) return res.status(400).json({ error: err.code === "LIMIT_FILE_SIZE" ? "The photo must be 10 MB or smaller" : err.message });
    return next(err);
  });
}, wrap(async (req, res) => {
  if (!req.file) throw httpError(400, "A photo is required");
  if (!ALLOWED_PHOTO_TYPES.includes(req.file.mimetype)) throw httpError(400, "The photo must be a JPEG or PNG");
  const safe = await inspectUpload(req.file.buffer, req.file.mimetype, ALLOWED_PHOTO_TYPES); // re-encodes and strips metadata
  const url = await uploadBuffer(safe.buffer, { contentType: safe.mimetype, keyPrefix: `disputes/${req.user.id}` });
  res.status(201).json({ photoKey: keyFromPublicUrl(url) });
}));

router.post("/", requireRole(SM, PM, HR), wrap(async (req, res) => {
  const { dispute, replayed } = await withTransaction((client) => disputes.fileDispute(client, req.user, req.body || {}));
  const settings = await getPayrollSettings({ query });
  const full = await loadWithAge({ query }, req.user, dispute.disputeid);
  res.status(replayed ? 200 : 201).json(summary(full, req.user, Number(settings.dispute_age_days)));
}));

router.get("/", requireRole(SM, PM, HR, GM), wrap(async (req, res) => {
  const where = [];
  const params = [];
  const add = (sql, value) => { params.push(value); where.push(sql.replace("?", `$${params.length}`)); };
  if (req.query.state) {
    if (!disputes.STATES.includes(String(req.query.state))) throw new InputError("Unknown state", "state");
    add("d.state = ?", String(req.query.state));
  }
  if (req.query.type) {
    if (!disputes.TYPES.includes(String(req.query.type))) throw new InputError("Unknown type", "type");
    add("d.type = ?", String(req.query.type));
  }
  if (req.query.workerId) add("d.workerId = ?", uuid(req.query.workerId, { field: "workerId", label: "Worker" }));
  if (req.user.role === SM) add("d.filedBy = ?", req.user.id);
  if (req.user.role === PM) add("p.projectManagerId = ?", req.user.id);
  const settings = await getPayrollSettings({ query });
  const dueDays = Number(settings.dispute_age_days);
  const r = await query(
    `${disputes.DISPUTE_SQL.replace("FROM disputes d", ", EXTRACT(EPOCH FROM (NOW() - d.stateChangedAt))::bigint AS ageSecs FROM disputes d")}
      ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY d.stateChangedAt ASC LIMIT 500`, params
  );
  let rows = r.rows.map((d) => summary(d, req.user, dueDays));
  if (req.query.overdue === "1") rows = rows.filter((x) => x.overdue);
  res.json({ dueDays, disputes: rows });
}));

router.get("/worker/:workerId", requireRole(HR, GM), wrap(async (req, res) => {
  const workerId = uuid(req.params.workerId, { field: "workerId", label: "Worker" });
  const settings = await getPayrollSettings({ query });
  const r = await query(
    `${disputes.DISPUTE_SQL.replace("FROM disputes d", ", EXTRACT(EPOCH FROM (NOW() - d.stateChangedAt))::bigint AS ageSecs FROM disputes d")} WHERE d.workerId = $1 ORDER BY d.filedAt DESC`, [workerId]
  );
  res.json({ dueDays: Number(settings.dispute_age_days), disputes: r.rows.map((d) => summary(d, req.user, Number(settings.dispute_age_days))) });
}));

router.get("/:id", requireRole(SM, PM, HR, GM), wrap(async (req, res) => {
  const id = uuid(req.params.id, { field: "id", label: "Dispute" });
  const settings = await getPayrollSettings({ query });
  const d = await loadWithAge({ query }, req.user, id);
  const out = summary(d, req.user, Number(settings.dispute_age_days));
  const events = (await query(
    `SELECT e.fromState, e.toState, e.comment, e.createdAt, u.name AS actorName, u.role AS actorRole
       FROM dispute_events e LEFT JOIN users u ON u.userId = e.actorId WHERE e.disputeId = $1 ORDER BY e.createdAt, e.eventId`, [id]
  )).rows.map((e) => ({ from: e.fromstate, to: e.tostate, comment: e.comment, at: tstamp(e.createdat), actorName: e.actorname || "System", actorRole: e.actorrole }));

  // The original record the claim is about: hours and photos of the visit; pay and balances only for HR and the GM.
  const original = {};
  if (d.attendancelineid) {
    const l = (await query(
      `SELECT l.lineId, l.present, l.regularHours, l.otHours, l.lateMinutes, s.sheetId, s.visit, s.workDate::text AS workdate, s.capturedAt, s.submittedAt, p.name AS projectName
         FROM attendance_lines l JOIN attendance_sheets s ON s.sheetId = l.sheetId JOIN projects p ON p.projectId = s.projectId WHERE l.lineId = $1`, [d.attendancelineid]
    )).rows[0];
    if (l) {
      const photos = (await query("SELECT photoId, photoKey FROM attendance_sheet_photos WHERE sheetId = $1 ORDER BY sortOrder", [l.sheetid])).rows;
      original.line = { present: l.present, regularHours: hours(l.regularhours), otHours: hours(l.othours), lateMinutes: l.lateminutes, visit: l.visit, workDate: l.workdate, projectName: l.projectname, capturedAt: tstamp(l.capturedat) };
      original.photos = await Promise.all(photos.map(async (p) => ({ photoId: p.photoid, url: await getSignedReadUrl(p.photokey).catch(() => null) })));
    }
  }
  if (d.photokey) original.claimPhotoUrl = await getSignedReadUrl(d.photokey).catch(() => null);
  const corr = (await query("SELECT deltaRegularHours, deltaOtHours, deltaLateMinutes, reason, createdAt FROM attendance_corrections WHERE disputeId = $1", [id])).rows[0];
  if (corr) original.correction = { deltaRegularHours: hours(corr.deltaregularhours), deltaOtHours: hours(corr.deltaothours), deltaLateMinutes: corr.deltalateminutes, reason: corr.reason, at: tstamp(corr.createdat) };
  if (req.user.role === HR || req.user.role === GM) {
    if (d.payslipid) {
      const lines = await query("SELECT kind, label, amountCentavos, workDate::text AS workdate FROM payslip_lines WHERE payslipId = $1 ORDER BY workDate NULLS LAST, kind", [d.payslipid]);
      original.payslipLines = lines.rows.map((x) => ({ kind: x.kind, label: x.label, amount: money(x.amountcentavos), workDate: x.workdate }));
    }
    const bal = await query("SELECT COALESCE(SUM(amountCentavos), 0)::bigint AS b FROM cash_advance_ledger WHERE workerId = $1", [d.workerid]);
    original.caBalance = money(bal.rows[0].b);
  }
  res.json({ ...out, events, original });
}));

router.post("/:id/estimate", requireRole(HR, GM), wrap(async (req, res) => {
  const id = uuid(req.params.id, { field: "id", label: "Dispute" });
  const d = await disputes.loadDispute({ query }, req.user, id);
  const est = await disputes.estimateCorrection({ query }, d, req.body || {});
  res.json({ kind: est.kind, amount: money(est.amountCentavos), ...(est.refundCentavos ? { refund: money(est.refundCentavos) } : {}) });
}));

router.post("/:id/transition", requireRole(SM, PM, HR, GM), wrap(async (req, res) => {
  const id = uuid(req.params.id, { field: "id", label: "Dispute" });
  await withTransaction((client) => disputes.transition(client, req.user, id, req.body || {}));
  const settings = await getPayrollSettings({ query });
  res.json(summary(await loadWithAge({ query }, req.user, id), req.user, Number(settings.dispute_age_days)));
}));

module.exports = router;
