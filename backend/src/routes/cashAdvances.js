// cashAdvances.js (routes): /api/cash-advances (CA2). Request, approve, release; balances and ledgers.
//
//   POST /                       { workerId, projectId?, amount, note? } a request (Site Manager, PM, HR for office/OJT staff)
//   POST /:id/approve            { amount?, installment? } (PM of the project, GM; GM only for office/OJT staff)
//   POST /:id/reject             { reason }
//   POST /:id/cancel             the requester withdraws a request that is still waiting
//   POST /:id/slip-photo         multipart photo of the signed slip -> { slipPhotoKey } (HR, Approved)
//   POST /:id/release            { slipPhotoKey? } cash handed over: writes the 'advance' ledger row (HR)
//   GET  /mine                   the caller's own requests: status and the amount they typed, never a balance
//   GET  /pending                requests waiting for the caller to approve (PM own projects, GM all), with the worker's balance
//   GET  /to-release             approved, not yet handed over (HR, GM)
//   GET  /balances               who owes what (HR, GM; PM only people on their projects)
//   GET  /worker/:id/ledger      one person's ledger (same access)
//
// Money: typed in pesos, kept as whole centavos. The Site Manager never sees a balance. Every decision is audited.
const express = require("express");
const multer = require("multer");
const { query, withTransaction } = require("../lib/db");
const { requireAuth } = require("../middleware/auth");
const { requireRole } = require("../middleware/requireRole");
const { LIMITS, InputError, text, uuid } = require("../lib/inputRules");
const { httpError } = require("../lib/projectRules");
const { recordAudit } = require("../lib/audit");
const { notify, activeGeneralManagerIds } = require("../lib/notify");
const { getPayrollSettings } = require("../lib/payrollSettings");
const { pesosToCentavos, centavosToPesos } = require("../lib/workforceRules");
const cashAdvances = require("../lib/cashAdvances");
const { uploadBuffer, keyFromPublicUrl } = require("../lib/r2");
const { inspectUpload } = require("../lib/fileSafety");

const HR = "HR & Payroll Officer";
const GM = "General Manager";
const PM = "Project Manager";
const SM = "Site Manager";
const MAX_PESOS = 100000;
const OFFICE_GROUPS = ["office", "ojt"];

const router = express.Router();
router.use(requireAuth);
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res)).catch(next);
const money = (c) => centavosToPesos(Number(c));
const tstamp = (v) => (v ? new Date(v).toISOString() : null);
const peso = (v, field, label) => pesosToCentavos(v, { field, label, max: MAX_PESOS });

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
async function manilaToday(client) {
  const r = await client.query("SELECT (NOW() AT TIME ZONE 'Asia/Manila')::date::text AS d, EXTRACT(DOW FROM NOW() AT TIME ZONE 'Asia/Manila')::int AS dow");
  return { day: r.rows[0].d, weekday: WEEKDAYS[r.rows[0].dow] };
}
async function activeHrIds(client) {
  return (await client.query("SELECT userId FROM users WHERE role = $1 AND status = 'Active'", [HR])).rows.map((x) => x.userid);
}

/** The person today: employed now, pay group, and the project they are assigned to (if any). */
async function workerToday(client, workerId, day) {
  const r = await client.query(
    `SELECT w.workerId, w.workerCode, w.fullName,
            (SELECT s.payGroup FROM employment_stints s WHERE s.workerId = w.workerId AND s.startDate <= $2::date AND (s.endDate IS NULL OR s.endDate >= $2::date) LIMIT 1) AS paygroup,
            (SELECT a.projectId FROM worker_assignments a WHERE a.workerId = w.workerId AND a.fromDate <= $2::date AND (a.toDate IS NULL OR a.toDate >= $2::date) LIMIT 1) AS projectid
       FROM workers w WHERE w.workerId = $1`, [workerId, day]
  );
  return r.rows[0] || null;
}

const CA_COLUMNS = `a.caId, a.workerId, w.workerCode, w.fullName, a.projectId, p.name AS projectName, a.requestedBy, a.requestedAt, a.requestedCentavos, a.requestNote,
  a.status, a.approvedBy, a.approvedAt, a.approvedCentavos, a.rejectReason, a.releasedAt, a.installmentCentavos, a.slipPhotoKey,
  COALESCE(ru.fullName, ru.name) AS requestedByName`;
const CA_FROM = `FROM cash_advances a JOIN workers w ON w.workerId = a.workerId LEFT JOIN projects p ON p.projectId = a.projectId LEFT JOIN users ru ON ru.userId = a.requestedBy`;

function caOut(r, { forRequester = false } = {}) {
  const base = {
    caId: r.caid, workerId: r.workerid, workerCode: r.workercode, fullName: r.fullname, projectId: r.projectid, projectName: r.projectname,
    requestedAt: tstamp(r.requestedat), requested: money(r.requestedcentavos), note: r.requestnote, status: r.status, rejectReason: r.rejectreason,
    requestedByName: r.requestedbyname,
  };
  if (forRequester) return base; // the person who typed it sees what they typed and where it stands
  return { ...base, approved: r.approvedcentavos === null ? null : money(r.approvedcentavos), approvedAt: tstamp(r.approvedat),
    installment: r.installmentcentavos === null ? null : money(r.installmentcentavos), releasedAt: tstamp(r.releasedat), hasSlipPhoto: Boolean(r.slipphotokey) };
}

/** May this user decide on / see requests of this project? The GM always; a PM only for their own project. */
async function canDecide(client, user, ca) {
  if (user.role === GM) return true;
  if (user.role !== PM || !ca.projectid) return false;
  const r = await client.query("SELECT 1 FROM projects WHERE projectId = $1 AND projectManagerId = $2", [ca.projectid, user.id]);
  return r.rowCount > 0;
}
async function lockAdvance(client, id) {
  const r = await client.query(`SELECT a.*, w.fullName FROM cash_advances a JOIN workers w ON w.workerId = a.workerId WHERE a.caId = $1 FOR UPDATE OF a`, [id]);
  if (r.rowCount === 0) throw httpError(404, "Cash advance not found");
  return r.rows[0];
}
const needStatus = (ca, ...allowed) => {
  if (!allowed.includes(ca.status)) throw httpError(409, `This request is ${ca.status}, so that cannot be done now.`);
};

// ---------- request ----------

router.post("/", requireRole(SM, PM, HR), wrap(async (req, res) => {
  const workerId = uuid(req.body?.workerId, { field: "workerId", label: "Worker" });
  const amount = peso(req.body?.amount, "amount", "Amount");
  const note = req.body?.note === undefined || req.body?.note === null || String(req.body.note).trim() === ""
    ? null : text(req.body.note, { field: "note", label: "Note", max: LIMITS.reason });
  const projectInput = req.body?.projectId ? uuid(req.body.projectId, { field: "projectId", label: "Project" }) : null;

  const created = await withTransaction(async (client) => {
    const today = await manilaToday(client);
    const settings = await getPayrollSettings(client);
    const worker = await workerToday(client, workerId, today.day);
    if (!worker) throw httpError(404, "Worker not found");
    if (!worker.paygroup) throw httpError(409, "This person is not employed now, so a cash advance cannot be requested.");
    const office = OFFICE_GROUPS.includes(worker.paygroup);

    let projectId = null;
    if (office) {
      if (req.user.role !== HR) throw httpError(403, "Cash advances for office and OJT staff are requested by HR.");
    } else {
      if (req.user.role === HR) throw httpError(403, "Cash advances for site workers are requested by their Site Manager or Project Manager.");
      if (!projectInput) throw new InputError("Project is required", "projectId");
      const project = await client.query("SELECT siteManagerId, projectManagerId FROM projects WHERE projectId = $1", [projectInput]);
      if (project.rowCount === 0) throw httpError(404, "Project not found");
      const own = req.user.role === SM ? project.rows[0].sitemanagerid === req.user.id : project.rows[0].projectmanagerid === req.user.id;
      if (!own) throw httpError(403, "You can only request a cash advance for workers on your own projects.");
      const onSite = await client.query(
        `SELECT 1 FROM worker_assignments a WHERE a.workerId = $1 AND a.projectId = $2 AND a.fromDate <= $3::date AND (a.toDate IS NULL OR a.toDate >= $3::date)
         UNION
         SELECT 1 FROM attendance_lines l JOIN attendance_sheets sh ON sh.sheetId = l.sheetId WHERE l.workerId = $1 AND sh.projectId = $2 AND sh.workDate >= $3::date - 14 LIMIT 1`,
        [workerId, projectInput, today.day]
      );
      if (onSite.rowCount === 0) throw httpError(403, "This worker is not on that project.");
      projectId = projectInput;
    }
    if (today.weekday !== settings.ca_day && !note) throw new InputError(`Today is not the cash advance day (${settings.ca_day}). Say why it is needed.`, "note");

    const pmFiled = req.user.role === PM;
    const ins = await client.query(
      `INSERT INTO cash_advances (workerId, projectId, requestedBy, requestedCentavos, requestNote, status, approvedBy, approvedAt, approvedCentavos)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING caId`,
      [workerId, projectId, req.user.id, amount, note, pmFiled ? "Approved" : "Requested", pmFiled ? req.user.id : null, pmFiled ? new Date() : null, pmFiled ? amount : null]
    );
    const caId = ins.rows[0].caid;
    await recordAudit(client, { actor: req.user, action: pmFiled ? "cash_advance_requested_approved" : "cash_advance_requested", entityType: "CashAdvance", entityId: caId, projectId,
      field: "amount", newValue: centavosToPesos(amount), reason: note, details: { workerId } });
    if (pmFiled) {
      await notify(client, { recipientIds: await activeHrIds(client), excludeUserId: req.user.id, type: "CashAdvanceApproved", entityType: "CashAdvance", entityId: caId, message: `A cash advance for ${worker.fullname} was approved and is ready to release.` });
    } else {
      let approvers;
      if (office || !projectId) approvers = await activeGeneralManagerIds(client);
      else approvers = [(await client.query("SELECT projectManagerId FROM projects WHERE projectId = $1", [projectId])).rows[0].projectmanagerid];
      await notify(client, { recipientIds: approvers, excludeUserId: req.user.id, type: "CashAdvanceRequested", entityType: "CashAdvance", entityId: caId, message: `${worker.fullname} has a cash advance request waiting for you.` });
    }
    return caId;
  });
  const row = (await query(`SELECT ${CA_COLUMNS} ${CA_FROM} WHERE a.caId = $1`, [created])).rows[0];
  res.status(201).json(caOut(row, { forRequester: req.user.role === SM }));
}));

// ---------- decide ----------

router.post("/:id/approve", requireRole(PM, GM), wrap(async (req, res) => {
  const id = uuid(req.params.id, { field: "id", label: "Cash advance" });
  const out = await withTransaction(async (client) => {
    const ca = await lockAdvance(client, id);
    needStatus(ca, "Requested");
    if (!(await canDecide(client, req.user, ca))) throw httpError(403, "Only the Project Manager of this project or the General Manager can decide on this request.");
    const requested = Number(ca.requestedcentavos);
    const amount = req.body?.amount === undefined || req.body?.amount === null || req.body.amount === "" ? requested : peso(req.body.amount, "amount", "Amount");
    if (amount > requested) throw new InputError("The approved amount cannot be more than what was requested", "amount");
    const hasInstallment = !(req.body?.installment === undefined || req.body?.installment === null || req.body.installment === "");
    const installment = hasInstallment ? peso(req.body.installment, "installment", "Installment") : null;
    if (installment !== null && installment > amount) throw new InputError("The installment cannot be more than the approved amount", "installment");
    await client.query(
      "UPDATE cash_advances SET status = 'Approved', approvedBy = $2, approvedAt = NOW(), approvedCentavos = $3, installmentCentavos = $4 WHERE caId = $1", [id, req.user.id, amount, installment]
    );
    await recordAudit(client, { actor: req.user, action: "cash_advance_approved", entityType: "CashAdvance", entityId: id, projectId: ca.projectid, field: "amount",
      oldValue: centavosToPesos(requested), newValue: centavosToPesos(amount), details: { workerId: ca.workerid, installment: installment === null ? null : centavosToPesos(installment) } });
    const msg = `The cash advance for ${ca.fullname} was approved.`;
    await notify(client, { recipientIds: [ca.requestedby, ...(await activeHrIds(client))], excludeUserId: req.user.id, type: "CashAdvanceApproved", entityType: "CashAdvance", entityId: id, message: msg });
    return id;
  });
  const row = (await query(`SELECT ${CA_COLUMNS} ${CA_FROM} WHERE a.caId = $1`, [out])).rows[0];
  res.json(caOut(row));
}));

router.post("/:id/reject", requireRole(PM, GM), wrap(async (req, res) => {
  const id = uuid(req.params.id, { field: "id", label: "Cash advance" });
  const reason = text(req.body?.reason, { field: "reason", label: "Reason", max: LIMITS.reason, required: true });
  await withTransaction(async (client) => {
    const ca = await lockAdvance(client, id);
    needStatus(ca, "Requested");
    if (!(await canDecide(client, req.user, ca))) throw httpError(403, "Only the Project Manager of this project or the General Manager can decide on this request.");
    await client.query("UPDATE cash_advances SET status = 'Rejected', approvedBy = $2, approvedAt = NOW(), rejectReason = $3 WHERE caId = $1", [id, req.user.id, reason]);
    await recordAudit(client, { actor: req.user, action: "cash_advance_rejected", entityType: "CashAdvance", entityId: id, projectId: ca.projectid, reason, details: { workerId: ca.workerid } });
    await notify(client, { recipientIds: [ca.requestedby, ...(await activeHrIds(client))], excludeUserId: req.user.id, type: "CashAdvanceRejected", entityType: "CashAdvance", entityId: id, message: `The cash advance for ${ca.fullname} was not approved: ${reason}` });
  });
  const row = (await query(`SELECT ${CA_COLUMNS} ${CA_FROM} WHERE a.caId = $1`, [id])).rows[0];
  res.json(caOut(row));
}));

router.post("/:id/cancel", requireRole(SM, PM, HR), wrap(async (req, res) => {
  const id = uuid(req.params.id, { field: "id", label: "Cash advance" });
  await withTransaction(async (client) => {
    const ca = await lockAdvance(client, id);
    if (ca.requestedby !== req.user.id) throw httpError(403, "You can only withdraw your own request.");
    needStatus(ca, "Requested");
    await client.query("UPDATE cash_advances SET status = 'Cancelled' WHERE caId = $1", [id]);
    await recordAudit(client, { actor: req.user, action: "cash_advance_cancelled", entityType: "CashAdvance", entityId: id, projectId: ca.projectid, details: { workerId: ca.workerid } });
  });
  const row = (await query(`SELECT ${CA_COLUMNS} ${CA_FROM} WHERE a.caId = $1`, [id])).rows[0];
  res.json(caOut(row, { forRequester: req.user.role === SM }));
}));

// ---------- release ----------

const photoUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024, files: 1 } });
const ALLOWED_PHOTO_TYPES = ["image/jpeg", "image/png"];

router.post("/:id/slip-photo", requireRole(HR), photoUpload.single("photo"), wrap(async (req, res) => {
  const id = uuid(req.params.id, { field: "id", label: "Cash advance" });
  if (!req.file) throw httpError(400, "A photo is required");
  if (!ALLOWED_PHOTO_TYPES.includes(req.file.mimetype)) throw httpError(400, "The photo must be a JPEG or PNG");
  const ca = await query("SELECT status FROM cash_advances WHERE caId = $1", [id]);
  if (ca.rowCount === 0) throw httpError(404, "Cash advance not found");
  if (ca.rows[0].status !== "Approved") throw httpError(409, "The signed slip is attached when the advance is released.");
  const safe = await inspectUpload(req.file.buffer, req.file.mimetype, ALLOWED_PHOTO_TYPES);
  const url = await uploadBuffer(safe.buffer, { contentType: safe.mimetype, keyPrefix: `cash-advance-slip/${id}` });
  res.status(201).json({ slipPhotoKey: keyFromPublicUrl(url) });
}));

router.post("/:id/release", requireRole(HR), wrap(async (req, res) => {
  const id = uuid(req.params.id, { field: "id", label: "Cash advance" });
  const key = req.body?.slipPhotoKey === undefined || req.body?.slipPhotoKey === null || req.body?.slipPhotoKey === ""
    ? null : text(req.body.slipPhotoKey, { field: "slipPhotoKey", label: "Photo", max: 200 });
  if (key && !key.startsWith(`cash-advance-slip/${id}/`)) throw new InputError("That photo belongs to another cash advance", "slipPhotoKey");
  if (key && !/^cash-advance-slip\/[A-Za-z0-9._\-/]+$/.test(key)) throw new InputError("That is not a photo of a signed slip", "slipPhotoKey");
  await withTransaction(async (client) => {
    const ca = await lockAdvance(client, id);
    needStatus(ca, "Approved");
    const amount = Number(ca.approvedcentavos);
    await client.query("UPDATE cash_advances SET status = 'Released', releasedBy = $2, releasedAt = NOW(), slipPhotoKey = $3 WHERE caId = $1", [id, req.user.id, key]);
    await client.query(
      `INSERT INTO cash_advance_ledger (workerId, caId, kind, amountCentavos, reason, createdBy) VALUES ($1, $2, 'advance', $3, 'Cash advance released', $4)`,
      [ca.workerid, id, amount, req.user.id]
    );
    await recordAudit(client, { actor: req.user, action: "cash_advance_released", entityType: "CashAdvance", entityId: id, projectId: ca.projectid, field: "amount", newValue: centavosToPesos(amount), details: { workerId: ca.workerid, slipPhoto: Boolean(key) } });
    await notify(client, { recipientIds: [ca.requestedby], excludeUserId: req.user.id, type: "CashAdvanceReleased", entityType: "CashAdvance", entityId: id, message: `The cash advance for ${ca.fullname} was released.` });
  });
  const row = (await query(`SELECT ${CA_COLUMNS} ${CA_FROM} WHERE a.caId = $1`, [id])).rows[0];
  res.json(caOut(row));
}));

// ---------- opening balances and write-off (CA3) ----------

const OPENING_REASON = "Opening balance from Excel";

// Who can be given an opening balance: everyone on the list, with the one already typed (read-only) and what they owe now.
router.get("/opening-balances", requireRole(HR, GM), wrap(async (_req, res) => {
  const r = await query(
    `SELECT w.workerId, w.workerCode, w.fullName, w.status,
            (SELECT SUM(l.amountCentavos) FROM cash_advance_ledger l WHERE l.workerId = w.workerId AND l.kind = 'correction' AND l.reason = $1) AS opening,
            (SELECT SUM(l.amountCentavos) FROM cash_advance_ledger l WHERE l.workerId = w.workerId) AS balance
       FROM workers w ORDER BY w.fullName, w.workerCode`, [OPENING_REASON]
  );
  res.json({ workers: r.rows.map((x) => ({ workerId: x.workerid, workerCode: x.workercode, fullName: x.fullname, status: x.status,
    opening: x.opening === null ? null : money(x.opening), balance: x.balance === null ? "0.00" : money(x.balance) })) });
}));

// The balances from the old tracker, typed once per person. All or nothing: one repeat refuses the whole list.
router.post("/opening-balances", requireRole(HR), wrap(async (req, res) => {
  const items = Array.isArray(req.body?.balances) ? req.body.balances : null;
  if (!items || items.length === 0) throw new InputError("Add at least one balance", "balances");
  if (items.length > 500) throw new InputError("At most 500 balances at a time", "balances");
  const parsed = items.map((it, i) => ({ workerId: uuid(it?.workerId, { field: `balances.${i}.workerId`, label: "Worker" }), amount: peso(it?.amount, `balances.${i}.amount`, "Amount") }));
  if (new Set(parsed.map((p) => p.workerId)).size !== parsed.length) throw new InputError("A person is on the list twice", "balances");
  await withTransaction(async (client) => {
    for (const p of parsed) {
      // eslint-disable-next-line no-await-in-loop
      const w = await client.query("SELECT fullName FROM workers WHERE workerId = $1", [p.workerId]);
      if (w.rowCount === 0) throw httpError(404, "A worker on the list was not found");
      // eslint-disable-next-line no-await-in-loop
      const had = await client.query("SELECT 1 FROM cash_advance_ledger WHERE workerId = $1 AND kind = 'correction' AND reason = $2", [p.workerId, OPENING_REASON]);
      if (had.rowCount > 0) throw httpError(409, `${w.rows[0].fullname} already has an opening balance. Use a correction to change it.`);
      // eslint-disable-next-line no-await-in-loop
      await client.query("INSERT INTO cash_advance_ledger (workerId, kind, amountCentavos, reason, createdBy) VALUES ($1, 'correction', $2, $3, $4)", [p.workerId, p.amount, OPENING_REASON, req.user.id]);
      // eslint-disable-next-line no-await-in-loop
      await recordAudit(client, { actor: req.user, action: "cash_advance_opening_balance", entityType: "Worker", entityId: p.workerId, field: "cashAdvanceBalance", newValue: centavosToPesos(p.amount), reason: OPENING_REASON });
    }
  });
  res.status(201).json({ saved: parsed.length });
}));

// Money that will not come back: the General Manager only, with a reason. Never more than the person owes.
router.post("/worker/:id/write-off", requireRole(GM), wrap(async (req, res) => {
  const workerId = uuid(req.params.id, { field: "id", label: "Worker" });
  const amount = peso(req.body?.amount, "amount", "Amount");
  const reason = text(req.body?.reason, { field: "reason", label: "Reason", max: LIMITS.reason, required: true });
  const balance = await withTransaction(async (client) => {
    const w = await client.query("SELECT fullName FROM workers WHERE workerId = $1", [workerId]);
    if (w.rowCount === 0) throw httpError(404, "Worker not found");
    const owed = await cashAdvances.balance(client, workerId);
    if (amount > owed) throw new InputError(`This person owes ${centavosToPesos(Math.max(owed, 0))}; a write-off cannot be more than that.`, "amount");
    await client.query("INSERT INTO cash_advance_ledger (workerId, kind, amountCentavos, reason, createdBy) VALUES ($1, 'write_off', $2, $3, $4)", [workerId, -amount, reason, req.user.id]);
    await recordAudit(client, { actor: req.user, action: "cash_advance_written_off", entityType: "Worker", entityId: workerId, field: "cashAdvanceBalance", oldValue: centavosToPesos(owed), newValue: centavosToPesos(owed - amount), reason });
    return owed - amount;
  });
  res.status(201).json({ balance: money(balance) });
}));

// ---------- reading ----------

router.get("/mine", requireRole(SM, PM, HR), wrap(async (req, res) => {
  const r = await query(`SELECT ${CA_COLUMNS} ${CA_FROM} WHERE a.requestedBy = $1 ORDER BY a.requestedAt DESC LIMIT 100`, [req.user.id]);
  // The note is required on days other than the cash advance day: the phone says so before sending.
  const today = await manilaToday({ query });
  const settings = await getPayrollSettings({ query });
  res.json({ caDay: settings.ca_day, isCaDay: today.weekday === settings.ca_day, requests: r.rows.map((x) => caOut(x, { forRequester: req.user.role === SM })) });
}));

router.get("/pending", requireRole(PM, GM), wrap(async (req, res) => {
  const scope = req.user.role === GM ? "" : "AND p.projectManagerId = $1";
  const r = await query(`SELECT ${CA_COLUMNS} ${CA_FROM} WHERE a.status = 'Requested' ${scope} ORDER BY a.requestedAt`, req.user.role === GM ? [] : [req.user.id]);
  const bal = await cashAdvances.balances({ query }, r.rows.map((x) => x.workerid));
  res.json({ requests: r.rows.map((x) => ({ ...caOut(x), balance: money(bal.get(x.workerid)?.balanceCentavos || 0) })) });
}));

router.get("/to-release", requireRole(HR, GM), wrap(async (req, res) => {
  const r = await query(`SELECT ${CA_COLUMNS} ${CA_FROM} WHERE a.status = 'Approved' ORDER BY a.approvedAt`);
  const bal = await cashAdvances.balances({ query }, r.rows.map((x) => x.workerid));
  res.json({ requests: r.rows.map((x) => ({ ...caOut(x), balance: money(bal.get(x.workerid)?.balanceCentavos || 0) })) });
}));

/** People whose balances this user may see: HR and GM all; a PM only those assigned to a project they manage. */
function scopeSql(user, param) {
  if (user.role === PM) {
    return { sql: `AND EXISTS (SELECT 1 FROM worker_assignments wa JOIN projects pr ON pr.projectId = wa.projectId WHERE wa.workerId = l.workerId AND pr.projectManagerId = ${param} AND wa.fromDate <= (NOW() AT TIME ZONE 'Asia/Manila')::date AND (wa.toDate IS NULL OR wa.toDate >= (NOW() AT TIME ZONE 'Asia/Manila')::date))`, params: [user.id] };
  }
  return { sql: "", params: [] };
}

router.get("/balances", requireRole(HR, GM, PM), wrap(async (req, res) => {
  const scope = scopeSql(req.user, "$1");
  const r = await query(
    `SELECT l.workerId, w.workerCode, w.fullName, SUM(l.amountCentavos) AS balance, MAX(l.createdAt) AS lastAt
       FROM cash_advance_ledger l JOIN workers w ON w.workerId = l.workerId
      WHERE TRUE ${scope.sql} GROUP BY l.workerId, w.workerCode, w.fullName HAVING SUM(l.amountCentavos) <> 0 ORDER BY w.fullName`, scope.params
  );
  const total = r.rows.reduce((s, x) => s + Number(x.balance), 0);
  res.json({ total: money(total), balances: r.rows.map((x) => ({ workerId: x.workerid, workerCode: x.workercode, fullName: x.fullname, balance: money(x.balance), lastEntryAt: tstamp(x.lastat) })) });
}));

router.get("/worker/:id/ledger", requireRole(HR, GM, PM), wrap(async (req, res) => {
  const workerId = uuid(req.params.id, { field: "id", label: "Worker" });
  if (req.user.role === PM) {
    const ok = await query(
      `SELECT 1 FROM worker_assignments wa JOIN projects pr ON pr.projectId = wa.projectId WHERE wa.workerId = $1 AND pr.projectManagerId = $2 AND wa.fromDate <= (NOW() AT TIME ZONE 'Asia/Manila')::date AND (wa.toDate IS NULL OR wa.toDate >= (NOW() AT TIME ZONE 'Asia/Manila')::date) LIMIT 1`, [workerId, req.user.id]
    );
    if (ok.rowCount === 0) throw httpError(403, "You can only see the cash advances of workers on your own projects.");
  }
  const w = await query("SELECT workerId, workerCode, fullName FROM workers WHERE workerId = $1", [workerId]);
  if (w.rowCount === 0) throw httpError(404, "Worker not found");
  const isPm = req.user.role === PM;
  // A Project Manager sees the entries of advances filed under their own projects (the advance itself and what was deducted from it),
  // and the worker's current balance: not entries from other projects, opening balances or write-offs.
  const r = await query(
    `SELECT l.entryId, l.caId, l.kind, l.amountCentavos, l.reason, l.createdAt, l.payslipLineId
       FROM cash_advance_ledger l ${isPm ? "JOIN cash_advances a ON a.caId = l.caId JOIN projects pr ON pr.projectId = a.projectId AND pr.projectManagerId = $2" : ""}
      WHERE l.workerId = $1 ORDER BY l.createdAt, l.entryId`, isPm ? [workerId, req.user.id] : [workerId]
  );
  const total = Number((await query("SELECT COALESCE(SUM(amountCentavos), 0) AS b FROM cash_advance_ledger WHERE workerId = $1", [workerId])).rows[0].b);
  let running = 0;
  const entries = r.rows.map((x) => {
    running += Number(x.amountcentavos);
    // a running balance over only some entries would be wrong, so a Project Manager gets none
    return { entryId: x.entryid, caId: x.caid, kind: x.kind, amount: money(x.amountcentavos), ...(isPm ? {} : { balanceAfter: money(running) }), reason: x.reason, createdAt: tstamp(x.createdat), fromPayslip: Boolean(x.payslipLineId) };
  });
  const pending = await query(
    `SELECT COUNT(*)::int AS n FROM cash_advances a WHERE a.workerId = $1 AND a.status IN ('Requested', 'Approved')
        ${isPm ? "AND EXISTS (SELECT 1 FROM projects pr WHERE pr.projectId = a.projectId AND pr.projectManagerId = $2)" : ""}`, isPm ? [workerId, req.user.id] : [workerId]
  );
  res.json({ worker: { workerId, workerCode: w.rows[0].workercode, fullName: w.rows[0].fullname }, balance: money(total), pendingRequests: pending.rows[0].n, entries: entries.reverse() });
}));

module.exports = router;
