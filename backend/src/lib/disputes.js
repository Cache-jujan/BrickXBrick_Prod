// disputes.js: disputes about attendance, overtime, late minutes, pay and cash advances (D1).
//
//   fileDispute(client, user, input)            a new dispute; it moves on to PMVerification or WithHR by itself
//   transition(client, user, id, body)          one state change by the person the rules allow
//   estimateCorrection(client, id, correction)  what an upheld correction would be worth (HR, GM)
//   closeForRun(client, runId, actor)           a released run that paid a correction closes its dispute
//   loadDispute(client, user, id)               one dispute row, or 404/403 when the user may not see it
//   TRANSITIONS                                 the state machine: "From->To" -> roles that may make it
//
// States: Filed -> PMVerification (site hours) | WithHR -> Upheld | Denied; Denied -> Escalated (once) -> Upheld | Denied
// (General Manager, final); Upheld -> Closed when the run paying the correction is released.
// The original attendance line is never changed: an upheld hours dispute adds an attendance_corrections row and a
// pay_adjustments_pending row that the next pay run turns into a line. Money is whole centavos, from payCalc.
const { computeSlip } = require("./payCalc");
const { getPayrollSettings } = require("./payrollSettings");
const { httpError } = require("./projectRules");
const { recordAudit } = require("./audit");
const { notify, activeGeneralManagerIds } = require("./notify");
const { text, uuid, InputError } = require("./inputRules");
const { pesosToCentavos, centavosToPesos } = require("./workforceRules");

const HR = "HR & Payroll Officer";
const GM = "General Manager";
const PM = "Project Manager";
const SM = "Site Manager";

const TYPES = ["Attendance", "Overtime", "Late", "Pay", "CashAdvance"];
const HOURS_TYPES = ["Attendance", "Overtime", "Late"];
const STATES = ["Filed", "PMVerification", "WithHR", "Upheld", "Denied", "Escalated", "Closed"];
const OPEN_STATES = ["Filed", "PMVerification", "WithHR", "Escalated"];
const OFFICE_GROUPS = ["office", "ojt"];
const MAX_PESOS = 100000;

/** "From->To" -> who may make the change. 'auto' changes are made by the system, never by a request. */
const TRANSITIONS = {
  "Filed->PMVerification": ["auto"],
  "Filed->WithHR": ["auto"],
  "PMVerification->WithHR": [PM],
  "WithHR->Upheld": [HR],
  "WithHR->Denied": [HR],
  "Denied->Escalated": [HR, "filer"],
  "Escalated->Upheld": [GM],
  "Escalated->Denied": [GM],
  "Upheld->Closed": ["auto"],
};

const SIGNED_HOURS = /^-?\d{1,2}(\.\d{1,2})?$/;
const SIGNED_PESOS = /^-?\d{1,6}(\.\d{1,2})?$/;

const today = async (client) => (await client.query("SELECT (NOW() AT TIME ZONE 'Asia/Manila')::date::text AS d")).rows[0].d;
const hrIds = async (client) => (await client.query("SELECT userId FROM users WHERE role = $1 AND status = 'Active'", [HR])).rows.map((r) => r.userid);

async function addEvent(client, disputeId, from, to, actorId, comment) {
  await client.query("INSERT INTO dispute_events (disputeId, fromState, toState, actorId, comment) VALUES ($1, $2, $3, $4, $5)", [disputeId, from, to, actorId || null, comment || null]);
}

const DISPUTE_SQL = `
  SELECT d.disputeId, d.clientSubmissionId, d.workerId, d.type, d.filedBy, d.filedAt, d.attendanceLineId, d.payslipId, d.caId,
         d.workDate::text AS workdate, d.projectId, d.claim, d.claimedHours, d.claimedOtHours, d.claimedLateMinutes, d.claimedAmountCentavos,
         d.note, d.photoKey, d.state, d.stateChangedAt, d.escalatedOnce, d.pmConfirmed, d.decidedBy, d.decidedAt, d.decisionReason,
         w.fullName, w.workerCode, p.name AS projectName, p.projectManagerId, p.siteManagerId, uf.name AS filedByName
    FROM disputes d
    JOIN workers w ON w.workerId = d.workerId
    LEFT JOIN projects p ON p.projectId = d.projectId
    JOIN users uf ON uf.userId = d.filedBy`;

/** A dispute row the user may see: HR and GM all, a Project Manager those of their projects, a Site Manager the ones they filed. */
function mayRead(user, d) {
  if (user.role === HR || user.role === GM) return true;
  if (user.role === PM) return Boolean(d.projectmanagerid) && d.projectmanagerid === user.id;
  if (user.role === SM) return d.filedby === user.id;
  return false;
}

async function loadDispute(client, user, id, { lock = false } = {}) {
  const r = await client.query(`${DISPUTE_SQL} WHERE d.disputeId = $1${lock ? " FOR UPDATE OF d" : ""}`, [id]);
  if (r.rowCount === 0) throw httpError(404, "Dispute not found");
  const d = r.rows[0];
  if (user && !mayRead(user, d)) throw httpError(403, "You do not have access to this dispute");
  return d;
}

// ---------- filing ----------

/** The project a Site Manager or Project Manager may file for: theirs, where the worker was assigned or recorded that day. */
async function projectForFiler(client, user, workerId, day, wanted) {
  const col = user.role === SM ? "siteManagerId" : "projectManagerId";
  const r = await client.query(
    `SELECT p.projectId FROM projects p
      WHERE p.${col} = $1
        AND (EXISTS (SELECT 1 FROM worker_assignments a WHERE a.workerId = $2 AND a.projectId = p.projectId AND a.fromDate <= $3::date AND (a.toDate IS NULL OR a.toDate >= $3::date))
          OR EXISTS (SELECT 1 FROM attendance_lines l JOIN attendance_sheets s ON s.sheetId = l.sheetId
                      WHERE l.workerId = $2 AND s.projectId = p.projectId AND s.workDate BETWEEN $3::date - 14 AND $3::date + 14))
      ORDER BY (p.projectId = $4::uuid) DESC NULLS LAST, p.name`,
    [user.id, workerId, day, wanted || null]
  );
  if (r.rowCount === 0) throw httpError(403, "That person is not on one of your projects");
  if (wanted && !r.rows.some((x) => x.projectid === wanted)) throw httpError(403, "That person is not on that project of yours");
  return wanted || r.rows[0].projectid;
}

function hoursField(value, field, label, max) {
  if (value === undefined || value === null || value === "") return null;
  const raw = String(value).trim();
  if (!/^\d{1,2}(\.\d{1,2})?$/.test(raw) || Number(raw) > max) throw new InputError(`${label} must be a number from 0 to ${max} with at most 2 decimals`, field);
  return raw;
}

async function fileDispute(client, user, input = {}) {
  if (![SM, PM, HR].includes(user.role)) throw httpError(403, "Only a Site Manager, Project Manager or HR files a dispute");
  const workerId = uuid(input.workerId, { field: "workerId", label: "Worker" });
  const type = text(input.type, { field: "type", label: "Type", max: 12, required: true });
  if (!TYPES.includes(type)) throw new InputError(`Type must be one of ${TYPES.join(", ")}`, "type");
  const clientSubmissionId = input.clientSubmissionId ? uuid(input.clientSubmissionId, { field: "clientSubmissionId", label: "Submission id" }) : null;
  if (clientSubmissionId) {
    // A phone that sends the same dispute again (a lost reply) gets the one already filed.
    const again = await client.query("SELECT disputeId FROM disputes WHERE clientSubmissionId = $1", [clientSubmissionId]);
    if (again.rowCount > 0) {
      if ((await client.query("SELECT 1 FROM disputes WHERE disputeId = $1 AND filedBy = $2", [again.rows[0].disputeid, user.id])).rowCount === 0) throw httpError(409, "That submission id is already used");
      return { dispute: await loadDispute(client, user, again.rows[0].disputeid), replayed: true };
    }
  }
  const worker = await client.query("SELECT workerId FROM workers WHERE workerId = $1", [workerId]);
  if (worker.rowCount === 0) throw httpError(404, "Worker not found");

  const todayText = await today(client);
  const isHours = HOURS_TYPES.includes(type);
  const workDateRaw = input.workDate === undefined || input.workDate === null || input.workDate === "" ? null : String(input.workDate).trim();
  if (isHours && !workDateRaw) throw new InputError("Pick the day", "workDate");
  if (workDateRaw && (!/^\d{4}-\d{2}-\d{2}$/.test(workDateRaw) || Number.isNaN(Date.parse(`${workDateRaw}T00:00:00Z`)))) throw new InputError("The day must be a date (YYYY-MM-DD)", "workDate");
  if (workDateRaw && workDateRaw > todayText) throw new InputError("The day cannot be in the future", "workDate");
  const workDate = workDateRaw;

  const stintDay = workDate || todayText;
  const stint = await client.query(
    `SELECT payGroup FROM employment_stints WHERE workerId = $1 AND startDate <= $2::date ORDER BY startDate DESC LIMIT 1`, [workerId, stintDay]
  );
  const group = stint.rows[0]?.paygroup || null;
  const office = OFFICE_GROUPS.includes(group);
  if (office && user.role !== HR) throw httpError(403, "Disputes of office and OJT staff are filed by HR");

  let projectId = input.projectId ? uuid(input.projectId, { field: "projectId", label: "Project" }) : null;
  if (user.role === SM || user.role === PM) projectId = await projectForFiler(client, user, workerId, stintDay, projectId);

  // The original line the claim is about: the newest End of day line (or OT line) of that person and day.
  let attendanceLineId = null;
  if (isHours) {
    const line = await client.query(
      `SELECT l.lineId, s.projectId FROM attendance_lines l JOIN attendance_sheets s ON s.sheetId = l.sheetId
        WHERE l.workerId = $1 AND s.workDate = $2::date AND s.visit = ANY($3::text[]) AND ($4::uuid IS NULL OR s.projectId = $4)
        ORDER BY s.submittedAt DESC LIMIT 1`,
      [workerId, workDate, type === "Overtime" ? ["OT"] : ["EndOfDay"], projectId]
    );
    if (line.rowCount > 0) { attendanceLineId = line.rows[0].lineid; projectId = projectId || line.rows[0].projectid; }
  }

  const claimedHours = type === "Attendance" ? hoursField(input.claimedHours, "claimedHours", "Hours", 24) : null;
  const claimedOtHours = type === "Overtime" ? hoursField(input.claimedOtHours, "claimedOtHours", "Overtime hours", 24) : null;
  let claimedLateMinutes = null;
  if (type === "Late" && input.claimedLateMinutes !== undefined && input.claimedLateMinutes !== null && input.claimedLateMinutes !== "") {
    const raw = String(input.claimedLateMinutes).trim();
    if (!/^\d{1,3}$/.test(raw) || Number(raw) > 600) throw new InputError("Late minutes must be a whole number from 0 to 600", "claimedLateMinutes");
    claimedLateMinutes = Number(raw);
  }
  if (type === "Attendance" && claimedHours === null) throw new InputError("Say how many hours the worker says were worked", "claimedHours");
  if (type === "Overtime" && claimedOtHours === null) throw new InputError("Say how many overtime hours the worker says were worked", "claimedOtHours");
  if (type === "Late" && claimedLateMinutes === null) throw new InputError("Say how many minutes late the worker says it was", "claimedLateMinutes");

  // Only the people who may see pay type an amount; the Site Manager describes the claim in words.
  let claimedAmountCentavos = null;
  if (!isHours && user.role !== SM && input.claimedAmount !== undefined && input.claimedAmount !== null && input.claimedAmount !== "") {
    const raw = String(input.claimedAmount).trim();
    if (!SIGNED_PESOS.test(raw)) throw new InputError("The amount must be in pesos with at most 2 decimals", "claimedAmount");
    claimedAmountCentavos = pesosToCentavos(raw.replace("-", ""), { field: "claimedAmount", label: "Amount", max: MAX_PESOS }) * (raw.startsWith("-") ? -1 : 1);
    if (claimedAmountCentavos === 0) throw new InputError("The amount must not be 0", "claimedAmount");
  }

  let payslipId = null;
  if (input.payslipId) {
    payslipId = uuid(input.payslipId, { field: "payslipId", label: "Payslip" });
    if ((await client.query("SELECT 1 FROM payslips WHERE payslipId = $1 AND workerId = $2", [payslipId, workerId])).rowCount === 0) throw new InputError("That payslip is not this person's", "payslipId");
  }
  let caId = null;
  if (input.caId) {
    caId = uuid(input.caId, { field: "caId", label: "Cash advance" });
    if ((await client.query("SELECT 1 FROM cash_advances WHERE caId = $1 AND workerId = $2", [caId, workerId])).rowCount === 0) throw new InputError("That cash advance is not this person's", "caId");
  }

  const composed = type === "Attendance" ? `Hours worked: ${claimedHours}` : type === "Overtime" ? `Overtime hours: ${claimedOtHours}` : type === "Late" ? `Minutes late: ${claimedLateMinutes}` : "";
  const typed = text(input.claim, { field: "claim", label: "What the worker says is right", max: 1000, required: !composed, multiline: true });
  const claim = [composed, typed].filter(Boolean).join(". ");
  const note = input.note ? text(input.note, { field: "note", label: "Note", max: 1000, multiline: true }) : null;
  let photoKey = null;
  if (input.photoKey) {
    photoKey = text(input.photoKey, { field: "photoKey", label: "Photo", max: 200 });
    if (!photoKey.startsWith(`disputes/${user.id}/`) || !/^disputes\/[A-Za-z0-9._\-/]+$/.test(photoKey) || photoKey.includes("..")) throw new InputError("That photo was not uploaded by you", "photoKey");
  }

  const open = await client.query(
    `SELECT 1 FROM disputes WHERE workerId = $1 AND type = $2 AND workDate IS NOT DISTINCT FROM $3::date AND state = ANY($4::text[])`, [workerId, type, workDate, OPEN_STATES]
  );
  if (open.rowCount > 0) throw httpError(409, "There is already an open dispute for this person, day and type.");

  const ins = await client.query(
    `INSERT INTO disputes (clientSubmissionId, workerId, type, filedBy, attendanceLineId, payslipId, caId, workDate, projectId, claim,
                           claimedHours, claimedOtHours, claimedLateMinutes, claimedAmountCentavos, note, photoKey)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8::date, $9, $10, $11, $12, $13, $14, $15, $16) RETURNING disputeId`,
    [clientSubmissionId, workerId, type, user.id, attendanceLineId, payslipId, caId, workDate, projectId, claim, claimedHours, claimedOtHours, claimedLateMinutes, claimedAmountCentavos, note, photoKey]
  );
  const id = ins.rows[0].disputeid;
  await addEvent(client, id, null, "Filed", user.id, note);
  await recordAudit(client, { actor: user, action: "dispute_filed", entityType: "Dispute", entityId: id, projectId, field: "state", newValue: "Filed", details: { type, workerId } });

  // Site hours of a site worker are checked by the project's Project Manager first (unless the Project Manager filed it).
  const proj = projectId ? (await client.query("SELECT projectManagerId FROM projects WHERE projectId = $1", [projectId])).rows[0] : null;
  const toPm = isHours && !office && user.role !== PM && proj?.projectmanagerid;
  const next = toPm ? "PMVerification" : "WithHR";
  await client.query("UPDATE disputes SET state = $2, stateChangedAt = NOW() WHERE disputeId = $1", [id, next]);
  await addEvent(client, id, "Filed", next, null, null);
  const who = (await client.query("SELECT fullName FROM workers WHERE workerId = $1", [workerId])).rows[0].fullname;
  await notify(client, {
    recipientIds: toPm ? [proj.projectmanagerid] : await hrIds(client), excludeUserId: user.id, type: "DisputeFiled", entityType: "Dispute", entityId: id,
    message: toPm ? `${who}: a ${type.toLowerCase()} dispute waits for your check.` : `${who}: a ${type.toLowerCase()} dispute waits for HR.`,
  });
  return { dispute: await loadDispute(client, user, id), replayed: false };
}

// ---------- the correction an upheld dispute makes ----------

const strip = (v) => String(v).replace(/^-/, "");
const sign = (v) => (String(v).startsWith("-") ? -1 : 1);

/** Parse the correction of an hours dispute: signed hours, OT hours and late minutes, at least one not zero. */
function parseHoursCorrection(c = {}) {
  const field = (name, label, whole) => {
    const v = c[name];
    if (v === undefined || v === null || v === "") return "0";
    const raw = String(v).trim();
    if (!(whole ? /^-?\d{1,3}$/ : SIGNED_HOURS).test(raw)) throw new InputError(`${label} must be a ${whole ? "whole " : ""}number (a minus sign takes time away)`, name);
    return raw === "-0" ? "0" : raw;
  };
  const out = { deltaRegularHours: field("deltaRegularHours", "Regular hours", false), deltaOtHours: field("deltaOtHours", "Overtime hours", false), deltaLateMinutes: field("deltaLateMinutes", "Late minutes", true) };
  if (Number(out.deltaRegularHours) === 0 && Number(out.deltaOtHours) === 0 && Number(out.deltaLateMinutes) === 0) throw new InputError("The correction has no hours to add or take away", "deltaRegularHours");
  if (Math.abs(Number(out.deltaRegularHours)) > 24 || Math.abs(Number(out.deltaOtHours)) > 24 || Math.abs(Number(out.deltaLateMinutes)) > 600) throw new InputError("That correction is larger than a day", "deltaRegularHours");
  return out;
}

/** Centavos an hours correction is worth at the rate in force on the work day (positive = the person is owed more). */
async function hoursMoney(client, workerId, workDate, delta) {
  const rate = (await client.query(
    "SELECT rateKind, dailyRateCentavos FROM worker_rates WHERE workerId = $1 AND effectiveDate <= $2::date ORDER BY effectiveDate DESC LIMIT 1", [workerId, workDate]
  )).rows[0];
  if (!rate) throw httpError(400, "This person has no rate on that day, so the correction cannot be priced.");
  if (rate.ratekind === "flat_weekly") throw httpError(400, "This person is paid a flat weekly amount, so hours change nothing. Use a Pay dispute for an amount.");
  const settings = await getPayrollSettings(client);
  const base = { date: workDate, rateCentavos: Number(rate.dailyratecentavos), rateKind: rate.ratekind };
  const calc = (extra) => computeSlip({ days: [{ ...base, ...extra }], settings: { otMultiplier: settings.payroll_ot_multiplier } });
  let total = 0;
  if (Number(delta.deltaRegularHours) !== 0) total += sign(delta.deltaRegularHours) * calc({ regularHours: strip(delta.deltaRegularHours) }).grossCentavos;
  if (Number(delta.deltaOtHours) !== 0) total += sign(delta.deltaOtHours) * calc({ otHours: strip(delta.deltaOtHours) }).grossCentavos;
  if (Number(delta.deltaLateMinutes) !== 0) total -= sign(delta.deltaLateMinutes) * calc({ lateMinutes: strip(delta.deltaLateMinutes) }).deductionsCentavos;
  return { amountCentavos: total, rateKind: rate.ratekind };
}

function parseMoney(value, field, label) {
  const raw = String(value ?? "").trim();
  if (!SIGNED_PESOS.test(raw)) throw new InputError(`${label} must be an amount in pesos with at most 2 decimals`, field);
  const c = pesosToCentavos(raw.replace("-", ""), { field, label, max: MAX_PESOS }) * (raw.startsWith("-") ? -1 : 1);
  return c;
}

/** What the correction in `body` would do, without doing it: { kind, amountCentavos, ... }. */
async function estimateCorrection(client, d, body = {}) {
  if (HOURS_TYPES.includes(d.type)) {
    const delta = parseHoursCorrection(body);
    const m = await hoursMoney(client, d.workerid, d.workdate, delta);
    if (m.amountCentavos === 0) throw httpError(400, "That correction is worth nothing. Check the hours.");
    return { kind: "hours", ...delta, amountCentavos: m.amountCentavos };
  }
  if (d.type === "Pay") {
    const amountCentavos = parseMoney(body.amount, "amount", "Amount");
    if (amountCentavos === 0) throw new InputError("Amount must not be 0", "amount");
    return { kind: "pay", amountCentavos };
  }
  // Cash advance: the ledger changes by `amount` (+ owes more, - owes less); `refund` is pay owed back to the person.
  const ledger = parseMoney(body.amount, "amount", "Ledger change");
  if (ledger === 0) throw new InputError("The ledger change must not be 0", "amount");
  const refund = body.refund === undefined || body.refund === null || body.refund === "" ? 0 : parseMoney(body.refund, "refund", "Refund");
  if (refund < 0) throw new InputError("The refund cannot be negative", "refund");
  const bal = (await client.query("SELECT COALESCE(SUM(amountCentavos), 0)::bigint AS b FROM cash_advance_ledger WHERE workerId = $1", [d.workerid])).rows[0].b;
  if (Number(bal) + ledger < 0) throw new InputError("That would take the cash advance balance below 0", "amount");
  return { kind: "cash_advance", amountCentavos: ledger, refundCentavos: refund };
}

async function applyCorrection(client, user, d, body, reason) {
  const est = await estimateCorrection(client, d, body);
  const pay = (amountCentavos, sourceId, why) => client.query(
    `INSERT INTO pay_adjustments_pending (workerId, amountCentavos, reason, sourceType, sourceId, workDate, projectId)
     VALUES ($1, $2, $3, 'correction', $4, $5::date, $6)`,
    [d.workerid, amountCentavos, why, sourceId, d.workdate, d.projectid]
  );
  if (est.kind === "hours") {
    const c = await client.query(
      `INSERT INTO attendance_corrections (disputeId, attendanceLineId, workerId, workDate, projectId, deltaRegularHours, deltaOtHours, deltaLateMinutes, reason, createdBy)
       VALUES ($1, $2, $3, $4::date, $5, $6, $7, $8, $9, $10) RETURNING correctionId`,
      [d.disputeid, d.attendancelineid, d.workerid, d.workdate, d.projectid, est.deltaRegularHours, est.deltaOtHours, est.deltaLateMinutes, reason, user.id]
    );
    await pay(est.amountCentavos, c.rows[0].correctionid, `Dispute upheld for ${d.workdate}: ${reason}`);
    return { queued: true, est };
  }
  if (est.kind === "pay") {
    await pay(est.amountCentavos, d.disputeid, `Dispute upheld: ${reason}`);
    return { queued: true, est };
  }
  await client.query(
    `INSERT INTO cash_advance_ledger (workerId, caId, kind, amountCentavos, reason, createdBy) VALUES ($1, $2, 'correction', $3, $4, $5)`,
    [d.workerid, d.caid, est.amountCentavos, `Dispute upheld: ${reason}`, user.id]
  );
  if (est.refundCentavos > 0) { await pay(est.refundCentavos, d.disputeid, `Dispute upheld, refund: ${reason}`); return { queued: true, est }; }
  return { queued: false, est };
}

// ---------- state changes ----------

async function nextActors(client, d, to) {
  if (to === "WithHR") return hrIds(client);
  if (to === "Escalated") return activeGeneralManagerIds(client);
  if (to === "PMVerification") return d.projectmanagerid ? [d.projectmanagerid] : [];
  return [];
}

async function transition(client, user, id, body = {}) {
  const d = await loadDispute(client, user, id, { lock: true });
  const to = text(body.toState, { field: "toState", label: "New state", max: 14, required: true });
  if (!STATES.includes(to)) throw new InputError(`State must be one of ${STATES.join(", ")}`, "toState");
  const from = d.state;
  const allowed = TRANSITIONS[`${from}->${to}`];
  if (!allowed || allowed.includes("auto")) throw httpError(409, `A dispute in ${from} cannot move to ${to}.`);
  const isFiler = d.filedby === user.id;
  const okRole = allowed.includes(user.role) || (allowed.includes("filer") && isFiler);
  if (!okRole) throw httpError(403, "You cannot make that change to this dispute");
  if (from === "PMVerification" && d.projectmanagerid !== user.id) throw httpError(403, "Only the Project Manager of this project can answer");
  // The Project Manager's answer, an upheld decision and a denial are always written down.
  const comment = text(body.comment, { field: "comment", label: "Comment", max: 1000, required: from === "PMVerification" || to === "Upheld" || to === "Denied", multiline: true }) || null;
  if (to === "Escalated" && d.escalatedonce) throw httpError(409, "A dispute can be escalated only once.");

  let pmConfirmed = d.pmconfirmed;
  if (from === "PMVerification") {
    if (typeof body.confirms !== "boolean") throw new InputError("Say whether you confirm the claim (true) or disagree (false)", "confirms");
    pmConfirmed = body.confirms;
  }
  let queued = false;
  if (to === "Upheld") {
    const r = await applyCorrection(client, user, d, body.correction || {}, comment);
    queued = r.queued;
  }
  await client.query(
    `UPDATE disputes SET state = $2::text, stateChangedAt = NOW(), escalatedOnce = escalatedOnce OR $3::boolean, pmConfirmed = $4::boolean,
            decidedBy = CASE WHEN $2::text IN ('Upheld', 'Denied') THEN $5::uuid ELSE decidedBy END,
            decidedAt = CASE WHEN $2::text IN ('Upheld', 'Denied') THEN NOW() ELSE decidedAt END,
            decisionReason = CASE WHEN $2::text IN ('Upheld', 'Denied') THEN $6::text ELSE decisionReason END
      WHERE disputeId = $1`,
    [id, to, to === "Escalated", pmConfirmed, user.id, comment]
  );
  await addEvent(client, id, from, to, user.id, comment);
  await recordAudit(client, { actor: user, action: `dispute_${to.toLowerCase()}`, entityType: "Dispute", entityId: id, projectId: d.projectid, field: "state", oldValue: from, newValue: to, reason: comment, details: { type: d.type, workerId: d.workerid } });

  let finalState = to;
  if (to === "Upheld" && !queued) {
    // Nothing for a pay run to pay (a ledger-only cash advance fix): the dispute is done.
    await client.query("UPDATE disputes SET state = 'Closed', stateChangedAt = NOW() WHERE disputeId = $1", [id]);
    await addEvent(client, id, "Upheld", "Closed", null, "Nothing to pay in a pay run");
    finalState = "Closed";
  }
  const label = `${d.fullname}: your ${d.type.toLowerCase()} dispute is now ${finalState === "WithHR" ? "with HR" : finalState === "Closed" ? "settled" : finalState.toLowerCase()}.`;
  await notify(client, { recipientIds: [d.filedby], excludeUserId: user.id, type: to === "Escalated" ? "DisputeEscalated" : "DisputeUpdated", entityType: "Dispute", entityId: id, message: label });
  const next = await nextActors(client, d, to);
  if (next.length) {
    await notify(client, {
      recipientIds: next, excludeUserId: user.id, type: to === "Escalated" ? "DisputeEscalated" : "DisputeFiled", entityType: "Dispute", entityId: id,
      message: to === "Escalated" ? `${d.fullname}: a denied ${d.type.toLowerCase()} dispute was escalated to you.` : `${d.fullname}: a ${d.type.toLowerCase()} dispute waits for HR.`,
    });
  }
  return loadDispute(client, user, id);
}

/** A released run that took a correction's adjustment closes the dispute behind it. Returns how many were closed. */
async function closeForRun(client, runId, actor) {
  const r = await client.query(
    `SELECT d.disputeId FROM disputes d
      WHERE d.state = 'Upheld' AND EXISTS (
        SELECT 1 FROM pay_adjustments_pending a JOIN payslips ps ON ps.payslipId = a.consumedByPayslipId
         WHERE ps.runId = $1 AND a.sourceType = 'correction'
           AND (a.sourceId = d.disputeId OR a.sourceId IN (SELECT c.correctionId FROM attendance_corrections c WHERE c.disputeId = d.disputeId)))`,
    [runId]
  );
  for (const row of r.rows) {
    // eslint-disable-next-line no-await-in-loop
    await client.query("UPDATE disputes SET state = 'Closed', stateChangedAt = NOW(), closedByRunId = $2 WHERE disputeId = $1", [row.disputeid, runId]);
    // eslint-disable-next-line no-await-in-loop
    await addEvent(client, row.disputeid, "Upheld", "Closed", actor?.id, "Paid in a released pay run");
    // eslint-disable-next-line no-await-in-loop
    await recordAudit(client, { actor, action: "dispute_closed", entityType: "Dispute", entityId: row.disputeid, field: "state", oldValue: "Upheld", newValue: "Closed", details: { runId } });
    // eslint-disable-next-line no-await-in-loop
    const d = (await client.query("SELECT d.filedBy, w.fullName FROM disputes d JOIN workers w ON w.workerId = d.workerId WHERE d.disputeId = $1", [row.disputeid])).rows[0];
    // eslint-disable-next-line no-await-in-loop
    await notify(client, { recipientIds: [d.filedby], excludeUserId: actor?.id, type: "DisputeUpdated", entityType: "Dispute", entityId: row.disputeid, message: `${d.fullname}: the dispute was settled and paid.` });
  }
  return r.rowCount;
}

module.exports = {
  TYPES, HOURS_TYPES, STATES, OPEN_STATES, TRANSITIONS, mayRead, loadDispute, fileDispute, transition, estimateCorrection, closeForRun,
  parseHoursCorrection, hoursMoney, DISPUTE_SQL, centavosToPesos,
};
