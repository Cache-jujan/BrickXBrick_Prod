// siteVisit.js: one site VISIT = the progress check-in (Morning, Midday, EndOfDay) plus the crew sheet of who
// was there, saved together (A2). An 'OT' visit has no progress part; it only records overtime hours.
//
// parseVisit(body, now)            pure: checks the shape of what the phone sent, throws CheckinError (400)
// saveVisit(client, user, parsed)  inside the caller's transaction: the rules that need the database
// submitVisit({ user, body })      parse + one transaction + replay safety (the route and the offline sync call this)
//
// The progress part is NOT re-implemented: lib/dailyCheckin.js submitCheckin() does it, on the same transaction
// client, so its rules (project Active, Site Manager, slot windows, clock check, one per slot) stay in one place.
//
// Hours are hours, never money. Nothing in this file reads a rate, and no response carries one.
const crypto = require("crypto");
const db = require("./db");
const r2 = require("./r2");
const { isUUID } = require("./uuid");
const { isIsoDate } = require("./projectRules");
const { recordAudit } = require("./audit");
const { notify } = require("./notify");
const { isClockSuspect } = require("./clockCheck");
const { getPayrollSettings } = require("./payrollSettings");
const { stintOn, assignmentOn } = require("./workforce");
const { queueLateAttendance } = require("./payAdjustments");
const dailyCheckin = require("./dailyCheckin");

const { CheckinError, manilaParts } = dailyCheckin;

const VISITS = ["Morning", "Midday", "EndOfDay", "OT"];
const MAX_LINES = 500;
const PHOTO_KEY = (projectId) => new RegExp(`^attendance/${projectId}/\\d{4}-\\d{2}-\\d{2}/[0-9a-f-]{36}\\.(jpg|png)$`, "i");
const HOURS = /^\d{1,2}(\.\d{1,2})?$/;

const bad = (message, code = "INVALID_FIELDS", details) => new CheckinError(400, code, message, details);

/** The progress check-in of a visit gets an id made from the visit's own id, so a replay can never collide. */
function checkinIdFor(clientSubmissionId) {
  const h = crypto.createHash("sha1").update(`visit-checkin:${clientSubmissionId}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

function addDays(day, delta) {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + delta);
  return d.toISOString().slice(0, 10);
}

/** 8 or "8.5" -> 8.5 ; throws a 400 naming the field. `max` inclusive, `min` inclusive. */
function hoursField(value, field, { min = 0, max = 24 } = {}) {
  const s = typeof value === "number" ? String(value) : typeof value === "string" ? value.trim() : "";
  if (!HOURS.test(s)) throw bad(`${field} must be hours with at most 2 decimals`);
  const n = Number(s);
  if (n < min || n > max) throw bad(`${field} must be between ${min} and ${max}`);
  return n;
}

const given = (v) => v !== undefined && v !== null && v !== "";

function parseLine(raw, visit, index, photoKeys) {
  const where = `lines[${index}]`;
  if (!raw || typeof raw !== "object") throw bad(`${where} is not valid`);
  if (!isUUID(raw.workerId)) throw bad(`${where}.workerId must be a worker id`);
  if (typeof raw.present !== "boolean") throw bad(`${where}.present must be true or false`);
  const line = { workerId: raw.workerId, present: raw.present, regularHours: null, otHours: null, lateMinutes: null, photoKeys: [] };

  const keys = raw.photoKeys === undefined || raw.photoKeys === null ? [] : raw.photoKeys;
  if (!Array.isArray(keys) || !keys.every((k) => typeof k === "string" && photoKeys.has(k))) {
    throw bad(`${where}.photoKeys must be photos of this visit`);
  }
  line.photoKeys = [...new Set(keys)];

  const hasRegular = given(raw.regularHours);
  const hasOt = given(raw.otHours);
  const hasLate = given(raw.lateMinutes);
  if (!raw.present) {
    if (hasRegular || hasOt || hasLate) throw bad(`${where}: a worker who was not there has no hours`);
    return line;
  }
  if (visit === "Morning" || visit === "Midday") {
    if (hasRegular || hasOt || hasLate) throw bad(`${where}: the ${visit} visit only ticks who is present; hours go in the End of day visit`);
  } else if (visit === "EndOfDay") {
    if (hasOt) throw bad(`${where}: overtime is recorded in an OT visit`);
    if (!hasRegular) throw bad(`${where}.regularHours is required for a worker who was present`, "HOURS_REQUIRED");
    line.regularHours = hoursField(raw.regularHours, `${where}.regularHours`);
    if (hasLate) {
      if (!Number.isInteger(raw.lateMinutes) || raw.lateMinutes < 0 || raw.lateMinutes > 600) throw bad(`${where}.lateMinutes must be a whole number from 0 to 600`);
      line.lateMinutes = raw.lateMinutes;
    } else line.lateMinutes = 0;
  } else {
    if (hasRegular || hasLate) throw bad(`${where}: an OT visit only records overtime hours`);
    if (!hasOt) throw bad(`${where}.otHours is required for a worker who was present`, "HOURS_REQUIRED");
    line.otHours = hoursField(raw.otHours, `${where}.otHours`, { min: 0.01 });
  }
  return line;
}

/**
 * Check what the phone sent. Pure; `now` is injectable. Returns the normalised visit:
 *   { clientSubmissionId, projectId, visit, capturedAt, lastServerSeenAt, workDate, previousDay, checkinInput|null,
 *     photos: [{ photoKey, capturedAt }], lines: [...] }
 */
function parseVisit(body, now = new Date()) {
  const data = body || {};
  if (!isUUID(data.clientSubmissionId)) throw bad("clientSubmissionId must be a UUID");
  if (!isUUID(data.projectId)) throw new CheckinError(400, "PROJECT_NOT_FOUND", "projectId must be the id of a project");
  if (!VISITS.includes(data.visit)) throw bad(`visit must be one of: ${VISITS.join(", ")}`);
  const visit = data.visit;

  // capturedAt and lastServerSeenAt follow the check-in rules exactly (not in the future, at most 72 hours old).
  // For an OT visit there is no progress part, so a placeholder check-in is only used to run those same rules.
  const checkin = data.checkin && typeof data.checkin === "object" ? data.checkin : null;
  if (visit === "OT" && data.checkin) throw bad("An OT visit has no progress check-in");
  if (visit !== "OT" && !checkin) throw bad("checkin is required for a Morning, Midday or End of day visit");
  const checkinInput = {
    clientSubmissionId: checkinIdFor(data.clientSubmissionId),
    projectId: data.projectId,
    slot: visit === "OT" ? "EndOfDay" : visit,
    capturedAt: data.capturedAt,
    lastServerSeenAt: data.lastServerSeenAt,
    siteStatus: visit === "OT" ? "On Track" : checkin.siteStatus,
    summary: visit === "OT" ? "OT" : checkin.summary,
    issues: visit === "OT" ? undefined : checkin.issues,
    needsPmAction: visit === "OT" ? false : checkin.needsPmAction,
    taskIds: visit === "OT" ? [] : checkin.taskIds,
    photoUrls: [],
  };
  const normal = dailyCheckin.normalizeCheckin(checkinInput, now);

  const capturedDay = normal.checkinDate;
  let workDate = capturedDay;
  let previousDay = false;
  if (given(data.workDate)) {
    if (!isIsoDate(data.workDate)) throw bad("workDate must be a date (YYYY-MM-DD)");
    if (data.workDate === addDays(capturedDay, -1)) {
      if (visit !== "OT") throw bad("Only an OT visit can be entered for the day before", "WORK_DATE_NOT_ALLOWED");
      previousDay = true;
    } else if (data.workDate !== capturedDay) {
      throw bad(
        visit === "OT" ? "An OT visit can be for the day it is recorded or the day before" : "workDate must be the day the visit is recorded",
        "WORK_DATE_NOT_ALLOWED"
      );
    }
    workDate = data.workDate;
  }

  const photosIn = data.photos === undefined || data.photos === null ? [] : data.photos;
  if (!Array.isArray(photosIn)) throw bad("photos must be a list");
  const re = PHOTO_KEY(data.projectId);
  const seen = new Set();
  const photos = photosIn.map((p, i) => {
    const key = p && p.photoKey;
    if (typeof key !== "string" || !re.test(key)) {
      throw new CheckinError(400, "MISSING_PHOTO", `photos[${i}] is not a photo uploaded for this project's visits`);
    }
    if (seen.has(key)) throw bad(`photos[${i}] is listed twice`);
    seen.add(key);
    let capturedAt = null;
    if (given(p.capturedAt)) {
      capturedAt = new Date(p.capturedAt);
      if (typeof p.capturedAt !== "string" || Number.isNaN(capturedAt.getTime())) throw bad(`photos[${i}].capturedAt must be a date and time`);
    }
    return { photoKey: key, capturedAt };
  });

  if (!Array.isArray(data.lines) || data.lines.length === 0) throw bad("lines must list the workers of this visit");
  if (data.lines.length > MAX_LINES) throw bad(`A visit can list at most ${MAX_LINES} workers`);
  const lines = data.lines.map((l, i) => parseLine(l, visit, i, seen));
  const ids = new Set();
  for (const l of lines) {
    if (ids.has(l.workerId)) throw bad("A worker is listed twice in this visit");
    ids.add(l.workerId);
  }

  return {
    clientSubmissionId: data.clientSubmissionId,
    projectId: data.projectId,
    visit,
    capturedAt: normal.capturedAt,
    lastServerSeenAt: normal.lastServerSeenAt,
    workDate,
    previousDay,
    checkinInput: visit === "OT" ? null : checkinInput,
    photos,
    lines,
  };
}

// ---------- saving ----------

async function loadSheetByClientId(client, clientSubmissionId) {
  const r = await client.query("SELECT * FROM attendance_sheets WHERE clientSubmissionId = $1", [clientSubmissionId]);
  return r.rows[0] || null;
}

/** The stored sheet, as the recorder sees it: hours only. */
async function sheetSummary(client, sheetId) {
  const sheet = (await client.query("SELECT * FROM attendance_sheets WHERE sheetId = $1", [sheetId])).rows[0];
  const lines = await client.query(
    `SELECT l.workerId, w.workerCode, w.fullName, l.present, l.regularHours, l.otHours, l.lateMinutes,
            l.notAssignedHere, l.noOtPhoto, l.needsHrReview, l.reviewReason
       FROM attendance_lines l JOIN workers w ON w.workerId = l.workerId WHERE l.sheetId = $1 ORDER BY w.fullName`,
    [sheetId]
  );
  return {
    sheetId: sheet.sheetid,
    checkinId: sheet.checkinid,
    projectId: sheet.projectid,
    workDate: dayText(sheet.workdate),
    visit: sheet.visit,
    capturedAt: sheet.capturedat,
    submittedAt: sheet.submittedat,
    clockSuspect: sheet.clocksuspect,
    syncDelayMinutes: sheet.syncdelayminutes,
    flags: sheet.flags,
    lines: lines.rows.map(lineOut),
  };
}

function dayText(value) {
  if (typeof value === "string") return value.slice(0, 10);
  const pad = (n) => String(n).padStart(2, "0");
  const d = new Date(value);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

const num = (v) => (v === null || v === undefined ? null : Number(v));
function lineOut(r) {
  return {
    workerId: r.workerid, workerCode: r.workercode, fullName: r.fullname, present: r.present,
    regularHours: num(r.regularhours), otHours: num(r.othours), lateMinutes: r.lateminutes,
    notAssignedHere: r.notassignedhere, noOtPhoto: r.nootphoto,
    // 'corrected' (D1): an upheld dispute added a correction. The original hours above stay as they were recorded.
    status: r.correctionreason ? "corrected" : r.needshrreview ? "needs_review" : "counted",
    reviewReason: r.correctionreason || r.reviewreason,
    ...(r.lineid ? { lineId: r.lineid } : {}),
  };
}

/**
 * Save a parsed visit on the caller's transaction client. Returns { sheet, checkinId, replayed }.
 *   deps.verifyPhoto  optional async (photoKey) => boolean; the offline sync passes a storage check.
 *   deps.now          injectable clock for tests.
 */
async function saveVisit(client, user, parsed, deps = {}) {
  const now = deps.now || new Date();

  // Replay first: a retried sync returns what was stored, even if the project has been closed since.
  const existing = await loadSheetByClientId(client, parsed.clientSubmissionId);
  if (existing) {
    if (existing.recordedby === user.id && existing.projectid === parsed.projectId) {
      return { sheet: await sheetSummary(client, existing.sheetid), checkinId: existing.checkinid, replayed: true };
    }
    throw new CheckinError(409, "CLIENT_ID_IN_USE", "clientSubmissionId is already in use by a different visit");
  }

  const p = await client.query("SELECT projectId, name, status, siteManagerId FROM projects WHERE projectId = $1", [parsed.projectId]);
  if (p.rowCount === 0) throw new CheckinError(404, "PROJECT_NOT_FOUND", `Project ${parsed.projectId} not found`);
  const project = p.rows[0];
  if (project.sitemanagerid !== user.id) {
    throw new CheckinError(403, "NOT_YOUR_PROJECT", "You can only record a visit on a project you are the Site Manager of");
  }
  if (project.status !== "Active") {
    throw new CheckinError(409, "PROJECT_NOT_ACTIVE", `This project is ${project.status}; visits can only be recorded on an Active project`);
  }

  const settings = await getPayrollSettings(client);
  if (parsed.photos.length > settings.attendance_photo_limit) {
    throw new CheckinError(400, "TOO_MANY_PHOTOS", `A visit can have at most ${settings.attendance_photo_limit} photos`);
  }
  if (deps.verifyPhoto) {
    for (const ph of parsed.photos) {
      if (!(await deps.verifyPhoto(ph.photoKey))) throw new CheckinError(400, "MISSING_PHOTO", "A photo could not be found. Please add it again.");
    }
  }

  // Every present worker is in at least one photo. The one exception is overtime entered the next morning for
  // yesterday: that is allowed without a photo and flagged for the Project Manager (noOtPhoto).
  for (const l of parsed.lines) {
    if (l.present && l.photoKeys.length === 0 && !parsed.previousDay) {
      const who = await client.query("SELECT fullName, workerCode FROM workers WHERE workerId = $1", [l.workerId]);
      const label = who.rows[0] ? `${who.rows[0].fullname} (${who.rows[0].workercode})` : l.workerId;
      throw new CheckinError(422, "WORKER_NOT_IN_PHOTO", `${label} is marked present but is not in any photo of this visit`, { workerIds: [l.workerId] });
    }
  }

  // Each worker must exist and be employed on the work date; one who is not assigned here is allowed and flagged.
  const people = await client.query(
    "SELECT workerId, workerCode, fullName FROM workers WHERE workerId = ANY($1::uuid[])", [parsed.lines.map((l) => l.workerId)]
  );
  const byId = new Map(people.rows.map((w) => [w.workerid, w]));
  const notEmployed = [];
  const assignedElsewhere = new Set();
  for (const l of parsed.lines) {
    const w = byId.get(l.workerId);
    if (!w) { notEmployed.push(`unknown worker ${l.workerId}`); continue; }
    if (!(await stintOn(client, l.workerId, parsed.workDate))) { notEmployed.push(`${w.fullname} (${w.workercode})`); continue; }
    const a = await assignmentOn(client, l.workerId, parsed.workDate);
    if (!a || a.projectid !== parsed.projectId) assignedElsewhere.add(l.workerId);
  }
  if (notEmployed.length > 0) {
    throw new CheckinError(422, "WORKER_NOT_EMPLOYED", `Not employed on ${parsed.workDate}: ${notEmployed.join(", ")}`, { workers: notEmployed });
  }

  // The progress part, by the existing check-in rules, on this same transaction.
  let checkinId = null;
  if (parsed.checkinInput) {
    const saved = await dailyCheckin.submitCheckin(
      { user, input: parsed.checkinInput, now },
      { query: (sql, params) => client.query(sql, params), withTransaction: (fn) => fn(client) }
    );
    checkinId = saved.checkin.checkinid;
  }

  const clockSuspect = isClockSuspect({ capturedAt: parsed.capturedAt, lastServerSeenAt: parsed.lastServerSeenAt, now });
  const syncDelayMinutes = Math.max(0, Math.round((now.getTime() - parsed.capturedAt.getTime()) / 60000));
  const flags = [];
  if (clockSuspect) flags.push("clock_suspect");
  if (syncDelayMinutes > settings.attendance_clock_gap_minutes) flags.push("late_sync");
  if (parsed.previousDay) flags.push("ot_previous_day");

  const sheet = (await client.query(
    `INSERT INTO attendance_sheets
       (clientSubmissionId, projectId, recordedBy, workDate, visit, checkinId, capturedAt, lastServerSeenAt, clockSuspect, syncDelayMinutes, flags)
     VALUES ($1, $2, $3, $4::date, $5, $6, $7, $8, $9, $10, $11) RETURNING sheetId`,
    [parsed.clientSubmissionId, parsed.projectId, user.id, parsed.workDate, parsed.visit, checkinId, parsed.capturedAt,
      parsed.lastServerSeenAt, clockSuspect, syncDelayMinutes, flags]
  )).rows[0];
  const sheetId = sheet.sheetid;

  const photoIds = new Map();
  for (let i = 0; i < parsed.photos.length; i += 1) {
    const ph = parsed.photos[i];
    const r = await client.query(
      "INSERT INTO attendance_sheet_photos (sheetId, photoKey, capturedAt, sortOrder) VALUES ($1, $2, $3, $4) RETURNING photoId",
      [sheetId, ph.photoKey, ph.capturedAt, i + 1]
    );
    photoIds.set(ph.photoKey, r.rows[0].photoid);
  }

  // Double-pay guard: a worker's hours that day across every site must not pass the regular day plus the OT cap.
  const limit = Number(settings.payroll_regular_hours) + Number(settings.payroll_ot_cap_hours);
  const flaggedWorkers = [];
  const savedLines = [];
  for (const l of parsed.lines) {
    let needsHrReview = false;
    let reviewReason = null;
    const thisLine = (l.regularHours || 0) + (l.otHours || 0);
    if (l.present && thisLine > 0) {
      const other = await client.query(
        `SELECT COALESCE(SUM(COALESCE(l.regularHours, 0) + COALESCE(l.otHours, 0)), 0) AS hours
           FROM attendance_lines l JOIN attendance_sheets s ON s.sheetId = l.sheetId
          WHERE l.workerId = $1 AND s.workDate = $2::date AND l.present`,
        [l.workerId, parsed.workDate]
      );
      const total = Number(other.rows[0].hours) + thisLine;
      if (total > limit) {
        needsHrReview = true;
        reviewReason = `Hours on ${parsed.workDate} across all sites add up to ${total}, more than the limit of ${limit} (${settings.payroll_regular_hours} regular + ${settings.payroll_ot_cap_hours} overtime).`;
        flaggedWorkers.push({ workerId: l.workerId, total });
      }
    }
    const noOtPhoto = parsed.previousDay && l.present && l.photoKeys.length === 0;
    const savedLine = await client.query(
      `INSERT INTO attendance_lines
         (sheetId, workerId, present, regularHours, otHours, lateMinutes, notAssignedHere, noOtPhoto, needsHrReview, reviewReason)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING lineId`,
      [sheetId, l.workerId, l.present, l.regularHours, l.otHours, l.lateMinutes, assignedElsewhere.has(l.workerId), noOtPhoto, needsHrReview, reviewReason]
    );
    savedLines.push({ lineId: savedLine.rows[0].lineid, workerId: l.workerId, present: l.present, regularHours: l.regularHours, otHours: l.otHours, lateMinutes: l.lateMinutes });
    for (const key of l.photoKeys) {
      await client.query("INSERT INTO attendance_photo_tags (photoId, workerId) VALUES ($1, $2)", [photoIds.get(key), l.workerId]);
    }
  }

  // Attendance that arrives after the pay run for its day was approved waits for the person's next run (R2).
  await queueLateAttendance(client, { sheetId, projectId: parsed.projectId, workDate: parsed.workDate, visit: parsed.visit }, savedLines);

  if (flaggedWorkers.length > 0) {
    const names = flaggedWorkers.map((f) => `${byId.get(f.workerId).fullname} (${byId.get(f.workerId).workercode})`).join(", ");
    const sms = await client.query(
      `SELECT DISTINCT p.siteManagerId FROM attendance_lines l
         JOIN attendance_sheets s ON s.sheetId = l.sheetId JOIN projects p ON p.projectId = s.projectId
        WHERE l.workerId = ANY($1::uuid[]) AND s.workDate = $2::date AND p.siteManagerId IS NOT NULL`,
      [flaggedWorkers.map((f) => f.workerId), parsed.workDate]
    );
    const hr = await client.query("SELECT userId FROM users WHERE role = 'HR & Payroll Officer' AND status = 'Active'");
    await notify(client, {
      recipientIds: [...sms.rows.map((r) => r.sitemanagerid), ...hr.rows.map((r) => r.userid)],
      excludeUserId: user.id,
      type: "AttendanceNeedsReview",
      entityType: "AttendanceSheet",
      entityId: sheetId,
      message: `Hours for ${names} on ${parsed.workDate} are over the limit when all sites are counted. HR will review.`,
    });
  }

  return { sheet: await sheetSummary(client, sheetId), checkinId, replayed: false };
}

/**
 * Parse and save one visit in its own transaction (the route and the offline sync use this).
 * Returns { sheet, checkinId, replayed }.
 */
async function submitVisit({ user, body, verifyPhoto, now = new Date() }, deps = {}) {
  const withTransaction = deps.withTransaction || db.withTransaction;
  const parsed = parseVisit(body, now);
  try {
    return await withTransaction((client) => saveVisit(client, user, parsed, { verifyPhoto, now }));
  } catch (error) {
    if (error.code === "23505") {
      // Two sends of the same visit racing each other, or the one-visit-per-slot rule.
      const query = deps.query || db.query;
      const again = await loadSheetByClientId({ query }, parsed.clientSubmissionId);
      if (again && again.recordedby === user.id) {
        return { sheet: await sheetSummary({ query }, again.sheetid), checkinId: again.checkinid, replayed: true };
      }
      throw new CheckinError(409, "VISIT_EXISTS", `You already recorded the ${parsed.visit} visit for this project on ${parsed.workDate}`);
    }
    throw error;
  }
}

// ---------- reading ----------

const MAX_RANGE_DAYS = 31;

function rangeFrom(query, now = new Date()) {
  const today = manilaParts(now).date;
  const to = query.to || today;
  const from = query.from || addDays(to, -6);
  for (const v of [query.from, query.to]) if (v !== undefined && !isIsoDate(v)) throw bad("from and to must be dates (YYYY-MM-DD)");
  if (from > to) throw bad("from can't be after to");
  if ((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000 > MAX_RANGE_DAYS - 1) {
    throw bad(`Choose a range of ${MAX_RANGE_DAYS} days or fewer`);
  }
  return { from, to };
}

async function loadSheets(client, where, params) {
  const sheets = await client.query(
    `SELECT s.sheetId, s.projectId, p.name AS projectName, s.visit, s.workDate, s.capturedAt, s.submittedAt, s.checkinId,
            s.clockSuspect, s.syncDelayMinutes, s.flags, u.name AS recordedByName,
            r.decision, r.comment AS reviewComment, r.reviewedAt
       FROM attendance_sheets s
       JOIN projects p ON p.projectId = s.projectId
       JOIN users u ON u.userId = s.recordedBy
       LEFT JOIN attendance_reviews r ON r.sheetId = s.sheetId
      WHERE ${where}
      ORDER BY s.workDate DESC, s.capturedAt DESC`,
    params
  );
  const ids = sheets.rows.map((s) => s.sheetid);
  const lines = ids.length
    ? await client.query(
        `SELECT l.lineId, l.sheetId, l.workerId, w.workerCode, w.fullName, l.present, l.regularHours, l.otHours, l.lateMinutes,
                l.notAssignedHere, l.noOtPhoto, l.needsHrReview, l.reviewReason,
                (SELECT c.reason FROM attendance_corrections c WHERE c.attendanceLineId = l.lineId ORDER BY c.createdAt DESC LIMIT 1) AS correctionReason
           FROM attendance_lines l JOIN workers w ON w.workerId = l.workerId
          WHERE l.sheetId = ANY($1::uuid[]) ORDER BY w.fullName`, [ids])
    : { rows: [] };
  return { sheets: sheets.rows, lines: lines.rows };
}

/** The Site Manager's own sheets: hours and status only, never money. */
async function loadMine(user, query, { now = new Date(), client = { query: db.query } } = {}) {
  const { from, to } = rangeFrom(query, now);
  const { sheets, lines } = await loadSheets(client, "s.recordedBy = $1 AND s.workDate BETWEEN $2::date AND $3::date", [user.id, from, to]);
  return {
    from, to,
    sheets: sheets.map((s) => ({
      sheetId: s.sheetid, projectId: s.projectid, projectName: s.projectname, visit: s.visit, workDate: dayText(s.workdate),
      capturedAt: s.capturedat, submittedAt: s.submittedat, flags: s.flags,
      review: s.decision ? { decision: s.decision, comment: s.reviewcomment, reviewedAt: s.reviewedat } : null,
      lines: lines.filter((l) => l.sheetid === s.sheetid).map(lineOut),
    })),
  };
}

/** One project's sheets with photos (signed links) and tags. The caller has already checked who may see the project. */
async function loadProjectVisits(projectId, query, { now = new Date(), client = { query: db.query }, sign = r2.getSignedReadUrl } = {}) {
  const { from, to } = rangeFrom(query, now);
  const { sheets, lines } = await loadSheets(client, "s.projectId = $1 AND s.workDate BETWEEN $2::date AND $3::date", [projectId, from, to]);
  const ids = sheets.map((s) => s.sheetid);
  const photos = ids.length
    ? (await client.query(
        `SELECT ph.sheetId, ph.photoId, ph.photoKey, ph.capturedAt,
                COALESCE((SELECT array_agg(t.workerId) FROM attendance_photo_tags t WHERE t.photoId = ph.photoId), '{}') AS workerIds
           FROM attendance_sheet_photos ph WHERE ph.sheetId = ANY($1::uuid[]) ORDER BY ph.sortOrder`, [ids])).rows
    : [];
  const checkins = ids.length
    ? (await client.query(
        `SELECT s.sheetId, c.siteStatus, c.summary, c.issues, c.needsPmAction, c.onTime
           FROM attendance_sheets s JOIN daily_progress_checkins c ON c.checkinId = s.checkinId WHERE s.sheetId = ANY($1::uuid[])`, [ids])).rows
    : [];
  const out = [];
  for (const s of sheets) {
    const mine = photos.filter((p) => p.sheetid === s.sheetid);
    const ck = checkins.find((c) => c.sheetid === s.sheetid);
    out.push({
      sheetId: s.sheetid, visit: s.visit, workDate: dayText(s.workdate), capturedAt: s.capturedat, submittedAt: s.submittedat,
      recordedByName: s.recordedbyname, clockSuspect: s.clocksuspect, syncDelayMinutes: s.syncdelayminutes, flags: s.flags,
      checkin: ck ? { siteStatus: ck.sitestatus, summary: ck.summary, issues: ck.issues, needsPmAction: ck.needspmaction, onTime: ck.ontime } : null,
      photos: await Promise.all(mine.map(async (p) => ({ photoId: p.photoid, url: await sign(p.photokey), capturedAt: p.capturedat, workerIds: p.workerids }))),
      review: s.decision ? { decision: s.decision, comment: s.reviewcomment, reviewedAt: s.reviewedat } : null,
      lines: lines.filter((l) => l.sheetid === s.sheetid).map(lineOut),
    });
  }
  return { from, to, sheets: out };
}

/** The Project Manager of the project Acknowledges or Flags a visit. A flag needs a comment and tells the Site Manager. */
async function reviewVisit({ user, sheetId, decision, comment }, deps = {}) {
  const withTransaction = deps.withTransaction || db.withTransaction;
  if (!isUUID(sheetId)) throw new CheckinError(404, "SHEET_NOT_FOUND", "Visit not found");
  if (!["Acknowledged", "Flagged"].includes(decision)) throw bad("decision must be Acknowledged or Flagged");
  const typed = typeof comment === "string" ? comment.trim() : "";
  if (comment !== undefined && comment !== null && typeof comment !== "string") throw bad("comment must be text");
  if (typed.length > 500) throw bad("comment must be 500 characters or fewer");
  if (decision === "Flagged" && !typed) throw bad("Say what is wrong when you flag a visit");

  return withTransaction(async (client) => {
    const found = await client.query(
      `SELECT s.sheetId, s.projectId, s.visit, s.recordedBy, s.workDate, p.name AS projectName, p.projectManagerId
         FROM attendance_sheets s JOIN projects p ON p.projectId = s.projectId WHERE s.sheetId = $1`, [sheetId]);
    if (found.rowCount === 0) throw new CheckinError(404, "SHEET_NOT_FOUND", "Visit not found");
    const s = found.rows[0];
    if (s.projectmanagerid !== user.id) {
      throw new CheckinError(403, "NOT_YOUR_PROJECT", "Only the Project Manager of this project can review its visits");
    }
    const before = await client.query("SELECT decision FROM attendance_reviews WHERE sheetId = $1", [sheetId]);
    const saved = await client.query(
      `INSERT INTO attendance_reviews (sheetId, reviewedBy, decision, comment) VALUES ($1, $2, $3, $4)
       ON CONFLICT (sheetId) DO UPDATE SET reviewedBy = EXCLUDED.reviewedBy, decision = EXCLUDED.decision,
              comment = EXCLUDED.comment, reviewedAt = NOW()
       RETURNING *`,
      [sheetId, user.id, decision, typed || null]
    );
    await recordAudit(client, {
      actor: user, projectId: s.projectid, action: "attendance_reviewed", entityType: "AttendanceSheet", entityId: sheetId,
      field: "review", oldValue: before.rows[0]?.decision || null, newValue: decision, reason: typed || undefined,
      details: { visit: s.visit, workDate: dayText(s.workdate) },
    });
    if (decision === "Flagged") {
      await notify(client, {
        recipientIds: [s.recordedby], excludeUserId: user.id, type: "AttendanceFlagged", entityType: "AttendanceSheet", entityId: sheetId,
        message: `Your ${s.visit} visit on "${s.projectname}" (${dayText(s.workdate)}) was flagged: ${typed}`,
      });
    }
    return saved.rows[0];
  });
}

/** The Monday on or before a date (YYYY-MM-DD). */
function mondayOf(day) {
  const dow = new Date(`${day}T00:00:00Z`).getUTCDay(); // 0 = Sunday
  return addDays(day, -((dow + 6) % 7));
}

/**
 * The week grid (A5): one row per project, one column per day (Monday to Sunday), each cell the visits recorded that day
 * with their flag counts and the Project Manager's decision. A Project Manager only gets their own projects; the
 * General Manager and HR get all of them. Hours only: no rate or amount of money is read here.
 *   query.weekStart  any date in the week (default: this week, Manila time); it is moved back to the Monday
 */
async function loadGrid(user, query, { now = new Date(), client = { query: db.query } } = {}) {
  if (query.weekStart !== undefined && !isIsoDate(query.weekStart)) throw bad("weekStart must be a date (YYYY-MM-DD)");
  const weekStart = mondayOf(query.weekStart || manilaParts(now).date);
  const weekEnd = addDays(weekStart, 6);
  const days = Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));
  const scope = user.role === "Project Manager" ? "AND p.projectManagerId = $3" : "";
  const params = user.role === "Project Manager" ? [weekStart, weekEnd, user.id] : [weekStart, weekEnd];
  const projects = await client.query(
    `SELECT p.projectId, p.name, p.status
       FROM projects p
      WHERE (p.status NOT IN ('Completed', 'Cancelled', 'Archived')
             OR EXISTS (SELECT 1 FROM attendance_sheets s WHERE s.projectId = p.projectId AND s.workDate BETWEEN $1::date AND $2::date))
        ${scope}
      ORDER BY p.name`,
    params
  );
  const ids = projects.rows.map((p) => p.projectid);
  const sheets = ids.length
    ? (await client.query(
        `SELECT s.sheetId, s.projectId, s.workDate, s.visit, s.flags, s.clockSuspect, r.decision,
                (SELECT COUNT(*)::int FROM attendance_lines l WHERE l.sheetId = s.sheetId AND l.needsHrReview) AS reviewLines
           FROM attendance_sheets s LEFT JOIN attendance_reviews r ON r.sheetId = s.sheetId
          WHERE s.projectId = ANY($1::uuid[]) AND s.workDate BETWEEN $2::date AND $3::date
          ORDER BY s.workDate, s.capturedAt`,
        [ids, weekStart, weekEnd])).rows
    : [];
  return {
    weekStart, weekEnd, days,
    projects: projects.rows.map((p) => ({
      projectId: p.projectid, name: p.name, status: p.status,
      cells: Object.fromEntries(days.map((d) => [d, sheets
        .filter((s) => s.projectid === p.projectid && dayText(s.workdate) === d)
        .map((s) => ({ sheetId: s.sheetid, visit: s.visit, flags: s.flags, reviewLines: s.reviewlines, clockSuspect: s.clocksuspect, decision: s.decision || null }))])),
    })),
  };
}

module.exports = {
  VISITS, parseVisit, saveVisit, submitVisit, loadMine, loadProjectVisits, reviewVisit, checkinIdFor, rangeFrom, loadGrid, mondayOf,
};
