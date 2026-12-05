// payRuns.js (routes): /api/pay-runs (R2). HR builds, edits, submits, releases and marks paid; the GM approves or returns;
// a Project Manager reads the share of their own projects, and the gross, deductions and net of those workers (the Site Manager never sees pay).
// The Site Manager has no access: hours only, never money.
//
//   GET    /                         the runs (HR, GM: totals; PM: their share)
//   GET    /:id                      one run with its payslips and lines (PM: only lines of their projects)
//   POST   /build                    { payGroup, periodStart } build or rebuild the draft of a period (HR)
//   POST   /final                   { workerId } a separated person's final pay run, in a run of its own (HR)
//   PATCH  /:id/week-number          { weekNumber } the Week# on the payslips (HR, Draft only)
//   POST   /:id/lines              { payslipId, kind, label, amount, reason } add a manual line in a Draft (HR)
//   DELETE /:id/lines/:lineId        remove a manual line in a Draft (HR)
//   POST   /:id/submit               Draft -> Submitted (HR)
//   POST   /:id/approve              Submitted -> Approved (GM)
//   POST   /:id/return               { comment } Submitted -> Returned (GM)
//   POST   /:id/release              Approved -> Released: payslips are locked (HR)
//   POST   /:id/paid                 mark every payslip paid (HR)
//   GET    /:id/export.xlsx          the run in the old PAYROLL - SITE NEW column order (HR, GM; any status)
//   GET    /:id/payslips.pdf         every payslip, four to a page (HR, GM; Released or Paid runs)
//   GET    /payslips/:id.pdf         one payslip (HR, GM)
//   GET    /:id/received/:projectId.pdf   who receives what on one site, with signatures (HR, GM; PM of that project)
//   GET    /:id/cash-summary.pdf     cash per site and how many bills and coins to prepare (HR, GM)
//   POST   /payslips/:id/received-photo  multipart photo of the signed received sheet -> { receivedPhotoKey } (HR, Released run)
//   POST   /payslips/:id/paid        { receivedPhotoKey? } mark one payslip paid (HR)
const express = require("express");
const crypto = require("crypto");
const multer = require("multer");
const { query, withTransaction } = require("../lib/db");
const { requireAuth } = require("../middleware/auth");
const { requireRole } = require("../middleware/requireRole");
const { LIMITS, InputError, text, uuid } = require("../lib/inputRules");
const { httpError } = require("../lib/projectRules");
const { recordAudit } = require("../lib/audit");
const { notify, activeGeneralManagerIds } = require("../lib/notify");
const { getPayrollSettings } = require("../lib/payrollSettings");
const { centavosToPesos, dayInput } = require("../lib/workforceRules");
const cashAdvances = require("../lib/cashAdvances");
const { ensurePeriod, buildDraft, planRun, weekNumberOf, addDays, MANUAL_KINDS, GROUPS_BUILT } = require("../lib/payRuns");
const { lastReleasedPeriodEnd } = require("../lib/payAdjustments");
const { uploadBuffer, keyFromPublicUrl, getSignedReadUrl } = require("../lib/r2");
const { inspectUpload } = require("../lib/fileSafety");
const pdfs = require("../lib/payslipPdf");
const disputes = require("../lib/disputes");
const payExcel = require("../lib/payExcel");

const HR = "HR & Payroll Officer";
const GM = "General Manager";
const PM = "Project Manager";

const router = express.Router();
router.use(requireAuth);
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res)).catch((err) => next(err && err.code === "23505" ? httpError(409, "That pay run already exists.") : err));

const money = (c) => centavosToPesos(Number(c));
const tstamp = (v) => (v ? new Date(v).toISOString() : null);

async function activeHrIds(client) {
  const r = await client.query("SELECT userId FROM users WHERE role = $1 AND status = 'Active'", [HR]);
  return r.rows.map((x) => x.userid);
}

const label = (run) => `${run.paygroup} pay run ${run.startdate} to ${run.enddate}`;

async function lockRun(client, id) {
  const r = await client.query(
    `SELECT r.runId, r.status, r.builtAt, r.submittedAt, p.payGroup, p.startDate::text AS startdate, p.endDate::text AS enddate
       FROM pay_runs r JOIN pay_periods p USING (periodId) WHERE r.runId = $1 FOR UPDATE OF r`,
    [id]
  );
  if (r.rowCount === 0) throw httpError(404, "Pay run not found");
  return r.rows[0];
}

const needStatus = (run, ...allowed) => {
  if (!allowed.includes(run.status)) throw httpError(409, `This pay run is ${run.status}; it must be ${allowed.join(" or ")} for that.`);
};

async function audit(client, req, run, action, oldStatus, newStatus, reason) {
  await recordAudit(client, { actor: req.user, action, entityType: "PayRun", entityId: run.runid, field: "status", oldValue: oldStatus, newValue: newStatus, reason, details: { payGroup: run.paygroup, startDate: run.startdate, endDate: run.enddate } });
}

// ---------- reading ----------

const SLIP_SQL = `
  SELECT ps.payslipId, ps.workerId, w.workerCode, w.fullName, ps.grossCentavos, ps.deductionsCentavos, ps.netCentavos, ps.caBalanceAfterCentavos, ps.locked, ps.paidAt, ps.receivedPhotoKey
    FROM payslips ps JOIN workers w ON w.workerId = ps.workerId
   WHERE ps.runId = $1 ORDER BY w.fullName, w.workerCode`;
const LINE_SQL = `
  SELECT pl.lineId, pl.payslipId, pl.kind, pl.label, pl.qty::text AS qty, pl.unit, pl.rateCentavos, pl.amountCentavos, pl.projectId, pr.name AS projectName,
         pl.workDate::text AS workdate, pl.sourceType, pl.sourceIds, pl.reason
    FROM payslip_lines pl JOIN payslips ps ON ps.payslipId = pl.payslipId LEFT JOIN projects pr ON pr.projectId = pl.projectId
   WHERE ps.runId = $1 ORDER BY pl.workDate NULLS LAST, pl.kind, pl.lineId`;

const lineOut = (l) => ({
  lineId: l.lineid, kind: l.kind, label: l.label, qty: l.qty, unit: l.unit, rate: money(l.ratecentavos), amount: money(l.amountcentavos),
  amountCentavos: Number(l.amountcentavos), projectId: l.projectid, projectName: l.projectname, workDate: l.workdate,
  sourceType: l.sourcetype, sourceIds: l.sourceids, reason: l.reason,
});

// People whose assignment today is on a project this Project Manager manages. Only for them may the PM see the whole payslip.
const CURRENT_ASSIGNMENT_ON_MY_PROJECT = `EXISTS (SELECT 1 FROM worker_assignments wa JOIN projects mp ON mp.projectId = wa.projectId
    WHERE wa.workerId = ps.workerId AND mp.projectManagerId = $1 AND wa.fromDate <= (NOW() AT TIME ZONE 'Asia/Manila')::date
      AND (wa.toDate IS NULL OR wa.toDate >= (NOW() AT TIME ZONE 'Asia/Manila')::date))`;
async function myCurrentWorkerIds(client, user, runId) {
  const r = await client.query(`SELECT ps.workerId FROM payslips ps WHERE ps.runId = $2 AND ${CURRENT_ASSIGNMENT_ON_MY_PROJECT}`, [user.id, runId]);
  return new Set(r.rows.map((x) => x.workerid));
}

async function myProjectIds(user) {
  const r = await query("SELECT projectId FROM projects WHERE projectManagerId = $1", [user.id]);
  return new Set(r.rows.map((x) => x.projectid));
}

async function runDetail(client, id, user) {
  const run = (await client.query(
    `SELECT r.runId, r.status, r.builtAt, r.builtBy, r.submittedAt, r.approvedAt, r.releasedAt, r.paidAt, r.returnComment,
            p.periodId, p.payGroup, p.finalWorkerId, p.startDate::text AS startdate, p.endDate::text AS enddate, p.payday::text AS payday
       FROM pay_runs r JOIN pay_periods p USING (periodId) WHERE r.runId = $1`, [id]
  )).rows[0];
  if (!run) throw httpError(404, "Pay run not found");
  const [slips, lines] = await Promise.all([client.query(SLIP_SQL, [id]), client.query(LINE_SQL, [id])]);
  const mine = user.role === PM ? await myProjectIds(user) : null;
  const assignedHere = mine ? await myCurrentWorkerIds(client, user, id) : new Set();
  const byLines = new Map();
  for (const l of lines.rows) { if (!byLines.has(l.payslipid)) byLines.set(l.payslipid, []); byLines.get(l.payslipid).push(l); }

  const out = [];
  let totals = { gross: 0, deductions: 0, net: 0, share: 0 };
  let pmCount = 0;
  for (const s of slips.rows) {
    let ls = byLines.get(s.payslipid) || [];
    if (mine) {
      // A Project Manager always sees the lines on their own projects and their subtotal. The deductions, the net and the lines of
      // other projects are shown only for a person whose assignment today is on one of their projects.
      const own = ls.filter((l) => l.projectid && mine.has(l.projectid));
      if (own.length === 0) continue;
      const share = own.reduce((t, l) => t + Number(l.amountcentavos), 0);
      totals.share += share;
      pmCount += 1;
      const row = { payslipId: s.payslipid, workerId: s.workerid, workerCode: s.workercode, fullName: s.fullname, share: money(share), fullView: assignedHere.has(s.workerid) };
      if (row.fullView) {
        totals.gross += Number(s.grosscentavos); totals.deductions += Number(s.deductionscentavos); totals.net += Number(s.netcentavos);
        Object.assign(row, { gross: money(s.grosscentavos), deductions: money(s.deductionscentavos), net: money(s.netcentavos), lines: ls.map(lineOut) });
      } else row.lines = own.map(lineOut);
      out.push(row);
      continue;
    }
    totals = { gross: totals.gross + Number(s.grosscentavos), deductions: totals.deductions + Number(s.deductionscentavos), net: totals.net + Number(s.netcentavos), share: 0 };
    out.push({
      payslipId: s.payslipid, workerId: s.workerid, workerCode: s.workercode, fullName: s.fullname,
      gross: money(s.grosscentavos), deductions: money(s.deductionscentavos), net: money(s.netcentavos),
      caBalanceAfter: s.cabalanceaftercentavos === null ? null : money(s.cabalanceaftercentavos),
      locked: s.locked, paidAt: tstamp(s.paidat), receivedPhotoKey: s.receivedphotokey,
      receivedPhotoUrl: s.receivedphotokey ? await getSignedReadUrl(s.receivedphotokey).catch(() => null) : null,
      lines: ls.map(lineOut),
    });
  }
  const head = {
    runId: run.runid, status: run.status, payGroup: run.paygroup, startDate: run.startdate, endDate: run.enddate, payday: run.payday,
    kind: run.finalworkerid ? "final" : "regular", finalWorkerId: run.finalworkerid || null, weekNumber: await weekNumberOf(client, run.periodid),
    builtAt: tstamp(run.builtat), submittedAt: tstamp(run.submittedat), approvedAt: tstamp(run.approvedat), releasedAt: tstamp(run.releasedat),
    paidAt: tstamp(run.paidat), returnComment: run.returncomment,
  };
  const totalsOut = mine ? { share: money(totals.share), gross: money(totals.gross), deductions: money(totals.deductions), net: money(totals.net), workers: pmCount } : { gross: money(totals.gross), deductions: money(totals.deductions), net: money(totals.net), workers: out.length };
  // Warnings help HR and the GM; a Project Manager does not need them. Closed runs have nothing left to fix.
  // Sites that have a received sheet to print (a Released or Paid run): the site is where a person has most of their pay.
  let receivedSites = [];
  let receivedCheck = null;
  if (!mine && ["Released", "Paid"].includes(run.status)) {
    const printable = await pdfs.loadRunData(client, id);
    const seen = new Map();
    for (const s of printable.slips) {
      if (s.netCentavos <= 0) continue;
      const site = pdfs.siteOf(s);
      if (site.projectId && !seen.has(site.projectId)) seen.set(site.projectId, { projectId: site.projectId, name: site.name });
    }
    receivedSites = [...seen.values()].sort((a, b) => a.name.localeCompare(b.name));
    const c = pdfs.receivedCheck(printable);
    receivedCheck = { ok: c.ok, runNet: money(c.runNetCentavos), sheets: money(c.sheetsCentavos), cash: money(c.cashCentavos) };
  }
  let warnings = [];
  if (!mine && ["Draft", "Returned", "Submitted", "Approved"].includes(run.status)) warnings = (await planRun(client, id)).warnings;
  return { run: head, totals: totalsOut, payslips: out, warnings, receivedSites, receivedCheck };
}

router.get("/", requireRole(HR, GM, PM), wrap(async (req, res) => {
  const r = await query(
    `SELECT r.runId, r.status, p.payGroup, p.finalWorkerId, p.startDate::text AS startdate, p.endDate::text AS enddate, p.payday::text AS payday,
            COUNT(ps.payslipId)::int AS workers, COALESCE(SUM(ps.grossCentavos), 0) AS gross, COALESCE(SUM(ps.deductionsCentavos), 0) AS deductions, COALESCE(SUM(ps.netCentavos), 0) AS net
       FROM pay_runs r JOIN pay_periods p USING (periodId) LEFT JOIN payslips ps ON ps.runId = r.runId
      GROUP BY r.runId, p.periodId ORDER BY p.startDate DESC, p.payGroup`
  );
  if (req.user.role !== PM) {
    // The phone's Approvals tab shows how many warnings a waiting run has, without any per-worker figure.
    const warningCount = new Map();
    for (const x of r.rows.filter((row) => row.status === "Submitted")) {
      warningCount.set(x.runid, (await planRun({ query }, x.runid)).warnings.reduce((n, w) => n + w.count, 0));
    }
    return res.json({ runs: r.rows.map((x) => ({ runId: x.runid, status: x.status, payGroup: x.paygroup, startDate: x.startdate, endDate: x.enddate, payday: x.payday, kind: x.finalworkerid ? "final" : "regular", workers: x.workers, gross: money(x.gross), deductions: money(x.deductions), net: money(x.net), ...(warningCount.has(x.runid) ? { warningCount: warningCount.get(x.runid) } : {}) })) });
  }
  const share = await query(
    `SELECT ps.runId, COALESCE(SUM(pl.amountCentavos), 0) AS share, COUNT(DISTINCT ps.workerId)::int AS workers
       FROM payslip_lines pl JOIN payslips ps ON ps.payslipId = pl.payslipId JOIN projects pr ON pr.projectId = pl.projectId
      WHERE pr.projectManagerId = $1 GROUP BY ps.runId`,
    [req.user.id]
  );
  // gross, deductions and net only of the people whose assignment today is on this PM's projects
  const slipTotals = await query(
    `SELECT ps.runId, COALESCE(SUM(ps.grossCentavos), 0) AS gross, COALESCE(SUM(ps.deductionsCentavos), 0) AS deductions, COALESCE(SUM(ps.netCentavos), 0) AS net
       FROM payslips ps
      WHERE EXISTS (SELECT 1 FROM payslip_lines pl JOIN projects pr ON pr.projectId = pl.projectId
                     WHERE pl.payslipId = ps.payslipId AND pr.projectManagerId = $1)
        AND ${CURRENT_ASSIGNMENT_ON_MY_PROJECT}
      GROUP BY ps.runId`,
    [req.user.id]
  );
  const pay = new Map(slipTotals.rows.map((x) => [x.runid, x]));
  const mine = new Map(share.rows.map((x) => [x.runid, x]));
  res.json({
    runs: r.rows.filter((x) => mine.has(x.runid)).map((x) => ({ runId: x.runid, status: x.status, payGroup: x.paygroup, startDate: x.startdate, endDate: x.enddate, payday: x.payday, kind: x.finalworkerid ? "final" : "regular", workers: mine.get(x.runid).workers, share: money(mine.get(x.runid).share), gross: money(pay.get(x.runid)?.gross || 0), deductions: money(pay.get(x.runid)?.deductions || 0), net: money(pay.get(x.runid)?.net || 0) })),
  });
}));

router.get("/:id", requireRole(HR, GM, PM), wrap(async (req, res) => {
  const id = uuid(req.params.id, { field: "id", label: "Pay run" });
  const detail = await runDetail({ query }, id, req.user);
  if (req.user.role === PM && detail.payslips.length === 0) throw httpError(403, "None of the work in this pay run is on your projects");
  res.json(detail);
}));

// ---------- the Excel export (R5) ----------

router.get("/:id/export.xlsx", requireRole(HR, GM), wrap(async (req, res) => {
  const id = uuid(req.params.id, { field: "id", label: "Pay run" });
  const data = await pdfs.loadRunData({ query }, id);
  if (!data) throw httpError(404, "Pay run not found");
  const buffer = await payExcel.toBuffer(data);
  await recordAudit({ query }, { actor: req.user, action: "pay_run_excel_exported", entityType: "PayRun", entityId: id, details: { status: data.run.status } });
  res.set({
    "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "Content-Disposition": `attachment; filename="payroll-${data.run.payGroup}-${data.run.startDate}.xlsx"`,
    "Cache-Control": "private, no-store",
  });
  res.send(buffer);
}));

// ---------- the printed papers (R4) ----------

async function pdfData(runId) {
  const data = await pdfs.loadRunData({ query }, runId);
  if (!data) throw httpError(404, "Pay run not found");
  if (!["Released", "Paid"].includes(data.run.status)) throw httpError(409, "These papers can be printed once the pay run is released.");
  return data;
}
async function sendPdf(req, res, runId, document, doc, filename) {
  const buffer = await pdfs.renderPdf(doc);
  await recordAudit({ query }, { actor: req.user, action: "pay_run_pdf_printed", entityType: "PayRun", entityId: runId, details: { document } });
  res.set({ "Content-Type": "application/pdf", "Content-Disposition": `inline; filename="${filename}"`, "Cache-Control": "private, no-store" });
  res.send(buffer);
}

router.get("/:id/payslips.pdf", requireRole(HR, GM), wrap(async (req, res) => {
  const id = uuid(req.params.id, { field: "id", label: "Pay run" });
  const data = await pdfData(id);
  await sendPdf(req, res, id, "payslips", pdfs.payslipsDoc(data), `payslips-${data.run.startDate}.pdf`);
}));

router.get("/payslips/:id.pdf", requireRole(HR, GM), wrap(async (req, res) => {
  const payslipId = uuid(req.params.id, { field: "id", label: "Payslip" });
  const owner = await query("SELECT runId FROM payslips WHERE payslipId = $1", [payslipId]);
  if (owner.rowCount === 0) throw httpError(404, "Payslip not found");
  const data = await pdfData(owner.rows[0].runid);
  await sendPdf(req, res, data.run.runId, "payslip", pdfs.workerPayslipDoc(data, payslipId), `payslip-${data.run.startDate}.pdf`);
}));

router.get("/:id/received/:projectId.pdf", requireRole(HR, GM, PM), wrap(async (req, res) => {
  const id = uuid(req.params.id, { field: "id", label: "Pay run" });
  const projectId = uuid(req.params.projectId, { field: "projectId", label: "Project" });
  if (req.user.role === PM) {
    const own = await query("SELECT 1 FROM projects WHERE projectId = $1 AND projectManagerId = $2", [projectId, req.user.id]);
    if (own.rowCount === 0) throw httpError(403, "You can only print the received sheet of your own projects");
  }
  const data = await pdfData(id);
  const doc = pdfs.receivedSheetDoc(data, projectId);
  if (!doc) throw httpError(404, "No one is paid on that site in this run");
  await sendPdf(req, res, id, "received", doc, `received-${data.run.startDate}.pdf`);
}));

router.get("/:id/cash-summary.pdf", requireRole(HR, GM), wrap(async (req, res) => {
  const id = uuid(req.params.id, { field: "id", label: "Pay run" });
  const data = await pdfData(id);
  await sendPdf(req, res, id, "cash_summary", pdfs.cashSummaryDoc(data), `cash-summary-${data.run.startDate}.pdf`);
}));

// ---------- building ----------

router.post("/build", requireRole(HR), wrap(async (req, res) => {
  const payGroup = text(req.body?.payGroup, { field: "payGroup", label: "Pay group", max: 20, required: true });
  if (!GROUPS_BUILT.includes(payGroup)) throw httpError(400, "Pay runs are not available for that pay group.");
  const periodStart = dayInput(req.body?.periodStart, { field: "periodStart", label: "Period start" });
  const runId = await withTransaction(async (client) => {
    const period = await ensurePeriod(client, payGroup, periodStart);
    let run = (await client.query("SELECT runId, status FROM pay_runs WHERE periodId = $1 FOR UPDATE", [period.periodid])).rows[0];
    let before = null;
    if (!run) {
      run = (await client.query("INSERT INTO pay_runs (periodId, builtBy) VALUES ($1, $2) RETURNING runId, status", [period.periodid, req.user.id])).rows[0];
    } else if (run.status === "Returned") {
      before = "Returned";
      await client.query("UPDATE pay_runs SET status = 'Draft' WHERE runId = $1", [run.runid]);
    } else if (run.status !== "Draft") {
      throw httpError(409, `This period already has a pay run that is ${run.status}.`);
    }
    const result = await buildDraft(client, run.runid, req.user);
    await recordAudit(client, {
      actor: req.user, action: "pay_run_built", entityType: "PayRun", entityId: run.runid, field: "status", oldValue: before, newValue: "Draft",
      details: { payGroup, startDate: period.startdate, endDate: period.enddate, payslips: result.slips },
    });
    return run.runid;
  });
  res.status(201).json(await runDetail({ query }, runId, req.user));
}));

// A person's final pay (CA3): from the day after their last released period to their last working day, in one run of its own.
// The stint must be closed (W2's separation sets the last day). HR builds it again while it is a Draft or Returned.
router.post("/final", requireRole(HR), wrap(async (req, res) => {
  const workerId = uuid(req.body?.workerId, { field: "workerId", label: "Worker" });
  const runId = await withTransaction(async (client) => {
    const stint = await client.query(
      "SELECT payGroup, startDate::text AS startdate, endDate::text AS enddate FROM employment_stints WHERE workerId = $1 ORDER BY startDate DESC LIMIT 1", [workerId]
    );
    if (stint.rowCount === 0) throw httpError(404, "Worker not found");
    const last = stint.rows[0];
    if (!last.enddate) throw httpError(409, "Final pay is built after the person's last working day is recorded (Separate on their profile).");
    const existing = await client.query(
      `SELECT r.runId, r.status FROM pay_runs r JOIN pay_periods p USING (periodId) WHERE p.finalWorkerId = $1 AND p.endDate = $2::date ORDER BY r.builtAt DESC LIMIT 1 FOR UPDATE OF r`, [workerId, last.enddate]
    );
    let id;
    let before = null;
    if (existing.rowCount > 0) {
      const e = existing.rows[0];
      if (e.status === "Returned") { before = "Returned"; await client.query("UPDATE pay_runs SET status = 'Draft' WHERE runId = $1", [e.runid]); }
      else if (e.status !== "Draft") throw httpError(409, `This person's final pay is already ${e.status}.`);
      id = e.runid;
    } else {
      const lastEnd = await lastReleasedPeriodEnd(client, workerId);
      const start = lastEnd && addDays(lastEnd, 1) > last.startdate ? addDays(lastEnd, 1) : last.startdate;
      if (start > last.enddate) throw httpError(409, "Everything up to this person's last working day was already paid.");
      const today = (await client.query("SELECT (NOW() AT TIME ZONE 'Asia/Manila')::date::text AS d")).rows[0].d;
      const period = await client.query(
        `INSERT INTO pay_periods (payGroup, startDate, endDate, payday, finalWorkerId) VALUES ($1, $2, $3, $4, $5) RETURNING periodId`,
        [last.paygroup, start, last.enddate, today > last.enddate ? today : last.enddate, workerId]
      );
      id = (await client.query("INSERT INTO pay_runs (periodId, builtBy) VALUES ($1, $2) RETURNING runId", [period.rows[0].periodid, req.user.id])).rows[0].runid;
    }
    const result = await buildDraft(client, id, req.user);
    await recordAudit(client, { actor: req.user, action: "pay_run_final_built", entityType: "PayRun", entityId: id, field: "status", oldValue: before, newValue: "Draft", details: { workerId, payslips: result.slips } });
    return id;
  });
  res.status(201).json(await runDetail({ query }, runId, req.user));
}));

const SIGNED = /^-?\d{1,9}(?:\.\d{1,2})?$/;

// HR can change the Week# printed on the payslips while the run is a Draft.
router.patch("/:id/week-number", requireRole(HR), wrap(async (req, res) => {
  const id = uuid(req.params.id, { field: "id", label: "Pay run" });
  const rawWeek = String(req.body?.weekNumber ?? "").trim();
  if (!/^\d{1,2}$/.test(rawWeek) || Number(rawWeek) < 1 || Number(rawWeek) > 60) throw new InputError("Week# must be a whole number from 1 to 60", "weekNumber");
  const week = Number(rawWeek);
  await withTransaction(async (client) => {
    const run = await lockRun(client, id);
    needStatus(run, "Draft");
    const period = (await client.query("SELECT p.periodId, p.weekNumber FROM pay_runs r JOIN pay_periods p USING (periodId) WHERE r.runId = $1", [id])).rows[0];
    const before = period.weeknumber ?? (await weekNumberOf(client, period.periodid));
    await client.query("UPDATE pay_periods SET weekNumber = $2 WHERE periodId = $1", [period.periodid, week]);
    await recordAudit(client, { actor: req.user, action: "pay_run_week_number_changed", entityType: "PayRun", entityId: id, field: "weekNumber", oldValue: String(before), newValue: String(week) });
  });
  res.json(await runDetail({ query }, id, req.user));
}));

router.post("/:id/lines", requireRole(HR), wrap(async (req, res) => {
  const id = uuid(req.params.id, { field: "id", label: "Pay run" });
  const payslipId = uuid(req.body?.payslipId, { field: "payslipId", label: "Payslip" });
  const kind = text(req.body?.kind, { field: "kind", label: "Kind", max: 20, required: true });
  if (!MANUAL_KINDS.includes(kind)) throw new InputError(`Kind must be one of ${MANUAL_KINDS.join(", ")}`, "kind");
  const lineLabel = text(req.body?.label, { field: "label", label: "Label", max: 120, required: true });
  const reason = text(req.body?.reason, { field: "reason", label: "Reason", max: LIMITS.reason, required: true });
  const raw = typeof req.body?.amount === "number" ? String(req.body.amount) : String(req.body?.amount ?? "").trim();
  if (!SIGNED.test(raw)) throw new InputError("Amount must be an amount in pesos with at most 2 decimals", "amount");
  const negative = raw.startsWith("-");
  if (negative && kind !== "adjustment") throw new InputError("Only an adjustment can be negative", "amount");
  const [whole, frac = ""] = raw.replace("-", "").split(".");
  const centavos = (Number(whole) * 100 + Number(frac.padEnd(2, "0"))) * (negative ? -1 : 1);
  if (centavos === 0) throw new InputError("Amount must not be 0", "amount");

  const lineId = await withTransaction(async (client) => {
    const run = await lockRun(client, id);
    needStatus(run, "Draft");
    const slip = await client.query("SELECT workerId FROM payslips WHERE payslipId = $1 AND runId = $2", [payslipId, id]);
    if (slip.rowCount === 0) throw httpError(404, "That payslip is not in this pay run");
    const lid = crypto.randomUUID();
    // Inserted on the slip so that the rebuild finds it; the rebuild then works out every total again.
    await client.query(
      `INSERT INTO payslip_lines (lineId, payslipId, kind, label, amountCentavos, sourceType, sourceIds, reason, createdBy)
       VALUES ($1, $2, $3, $4, $5, 'manual', ARRAY[$1]::uuid[], $6, $7)`,
      [lid, payslipId, kind, lineLabel, centavos, reason, req.user.id]
    );
    await buildDraft(client, id, req.user);
    await recordAudit(client, { actor: req.user, action: "pay_run_line_added", entityType: "PayRun", entityId: id, field: kind, newValue: centavosToPesos(centavos), reason, details: { label: lineLabel, workerId: slip.rows[0].workerid } });
    return lid;
  });
  const detail = await runDetail({ query }, id, req.user);
  res.status(201).json({ lineId, ...detail });
}));

router.delete("/:id/lines/:lineId", requireRole(HR), wrap(async (req, res) => {
  const id = uuid(req.params.id, { field: "id", label: "Pay run" });
  const lineId = uuid(req.params.lineId, { field: "lineId", label: "Line" });
  await withTransaction(async (client) => {
    const run = await lockRun(client, id);
    needStatus(run, "Draft");
    const line = await client.query(
      `SELECT pl.label, pl.amountCentavos FROM payslip_lines pl JOIN payslips ps ON ps.payslipId = pl.payslipId
        WHERE pl.lineId = $1 AND ps.runId = $2 AND pl.sourceType = 'manual'`, [lineId, id]
    );
    if (line.rowCount === 0) throw httpError(404, "That line is not a manual line of this pay run");
    await client.query("DELETE FROM payslip_lines WHERE lineId = $1", [lineId]);
    await buildDraft(client, id, req.user);
    await recordAudit(client, { actor: req.user, action: "pay_run_line_removed", entityType: "PayRun", entityId: id, oldValue: centavosToPesos(Number(line.rows[0].amountcentavos)), details: { label: line.rows[0].label } });
  });
  res.json(await runDetail({ query }, id, req.user));
}));

// ---------- moving through the steps ----------

router.post("/:id/submit", requireRole(HR), wrap(async (req, res) => {
  const id = uuid(req.params.id, { field: "id", label: "Pay run" });
  await withTransaction(async (client) => {
    const run = await lockRun(client, id);
    needStatus(run, "Draft");
    const plan = await planRun(client, id);
    if (plan.warnings.some((w) => w.code === "stale_attendance")) throw httpError(409, "Attendance has changed since this pay run was built. Build it again first.");
    const settings = await getPayrollSettings(client);
    const unack = plan.warnings.find((w) => w.code === "unacknowledged_sheets");
    if (settings.pay_run_requires_pm_ack === "block" && unack) throw httpError(409, `${unack.count} attendance sheet(s) are not acknowledged by the Project Manager yet.`);
    const n = await client.query("SELECT COUNT(*)::int AS n FROM payslips WHERE runId = $1", [id]);
    if (n.rows[0].n === 0) throw httpError(409, "This pay run has no payslips to submit.");
    await client.query("UPDATE pay_runs SET status = 'Submitted', submittedAt = NOW(), submittedBy = $2, returnComment = NULL WHERE runId = $1", [id, req.user.id]);
    await audit(client, req, run, "pay_run_submitted", "Draft", "Submitted");
    await notify(client, { recipientIds: await activeGeneralManagerIds(client), excludeUserId: req.user.id, type: "PayRunSubmitted", entityType: "PayRun", entityId: id, message: `The ${label(run)} is ready for your approval.` });
  });
  res.json(await runDetail({ query }, id, req.user));
}));

router.post("/:id/approve", requireRole(GM), wrap(async (req, res) => {
  const id = uuid(req.params.id, { field: "id", label: "Pay run" });
  await withTransaction(async (client) => {
    const run = await lockRun(client, id);
    needStatus(run, "Submitted");
    const plan = await planRun(client, id);
    if (plan.warnings.some((w) => w.code === "stale_attendance")) throw httpError(409, "Attendance has changed since this pay run was built. Return it so HR can build it again.");
    await client.query("UPDATE pay_runs SET status = 'Approved', approvedAt = NOW(), approvedBy = $2 WHERE runId = $1", [id, req.user.id]);
    await audit(client, req, run, "pay_run_approved", "Submitted", "Approved");
    await notify(client, { recipientIds: await activeHrIds(client), excludeUserId: req.user.id, type: "PayRunApproved", entityType: "PayRun", entityId: id, message: `The ${label(run)} was approved. You can release it.` });
  });
  res.json(await runDetail({ query }, id, req.user));
}));

router.post("/:id/return", requireRole(GM), wrap(async (req, res) => {
  const id = uuid(req.params.id, { field: "id", label: "Pay run" });
  const comment = text(req.body?.comment, { field: "comment", label: "Comment", max: 500, required: true });
  await withTransaction(async (client) => {
    const run = await lockRun(client, id);
    needStatus(run, "Submitted");
    await client.query("UPDATE pay_runs SET status = 'Returned', returnComment = $2, submittedAt = NULL WHERE runId = $1", [id, comment]);
    await audit(client, req, run, "pay_run_returned", "Submitted", "Returned", comment);
    await notify(client, { recipientIds: await activeHrIds(client), excludeUserId: req.user.id, type: "PayRunReturned", entityType: "PayRun", entityId: id, message: `The ${label(run)} was returned: ${comment}` });
  });
  res.json(await runDetail({ query }, id, req.user));
}));

router.post("/:id/release", requireRole(HR), wrap(async (req, res) => {
  const id = uuid(req.params.id, { field: "id", label: "Pay run" });
  await withTransaction(async (client) => {
    const run = await lockRun(client, id);
    needStatus(run, "Approved");
    // The cash advance deductions go on the ledger now, once per line (a second release of the same line adds nothing).
    const caLines = await client.query(
      `SELECT pl.lineId, ps.workerId, pl.amountCentavos FROM payslip_lines pl JOIN payslips ps ON ps.payslipId = pl.payslipId
        WHERE ps.runId = $1 AND pl.kind = 'cash_advance' ORDER BY ps.workerId, pl.lineId`, [id]
    );
    for (const l of caLines.rows) {
      // eslint-disable-next-line no-await-in-loop
      await cashAdvances.writeDeductions(client, { workerId: l.workerid, payslipLineId: l.lineid, amountCentavos: Number(l.amountcentavos), actorId: req.user.id, reason: `Deducted from the ${label(run)}` });
    }
    await client.query("UPDATE payslips SET locked = TRUE WHERE runId = $1", [id]);
    await client.query("UPDATE pay_runs SET status = 'Released', releasedAt = NOW(), releasedBy = $2 WHERE runId = $1", [id, req.user.id]);
    await audit(client, req, run, "pay_run_released", "Approved", "Released");
    await disputes.closeForRun(client, id, req.user); // an upheld dispute whose correction this run pays is now closed
    // "Payslips ready" for the people of the sites in this run. No amounts in the message.
    const people = await client.query(
      `SELECT DISTINCT pr.siteManagerId, pr.projectManagerId FROM payslip_lines pl
         JOIN payslips ps ON ps.payslipId = pl.payslipId JOIN projects pr ON pr.projectId = pl.projectId WHERE ps.runId = $1`, [id]
    );
    await notify(client, {
      recipientIds: people.rows.flatMap((r) => [r.sitemanagerid, r.projectmanagerid]), excludeUserId: req.user.id,
      type: "PayRunReleased", entityType: "PayRun", entityId: id, message: `Payslips are ready for the ${label(run)}.`,
    });
  });
  res.json(await runDetail({ query }, id, req.user));
}));

async function markPaid(client, run, payslipIds, receivedPhotoKey) {
  for (const sid of payslipIds) {
    // eslint-disable-next-line no-await-in-loop
    await client.query(
      "UPDATE payslips SET paidAt = NOW(), receivedPhotoKey = COALESCE($2, receivedPhotoKey) WHERE payslipId = $1 AND paidAt IS NULL", [sid, receivedPhotoKey || null]
    );
  }
  const left = await client.query("SELECT COUNT(*)::int AS n FROM payslips WHERE runId = $1 AND paidAt IS NULL", [run.runid]);
  if (left.rows[0].n === 0) await client.query("UPDATE pay_runs SET status = 'Paid', paidAt = NOW() WHERE runId = $1", [run.runid]);
  return left.rows[0].n === 0;
}

const photoUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024, files: 1 } });
const ALLOWED_PHOTO_TYPES = ["image/jpeg", "image/png"];

router.post("/payslips/:id/received-photo", requireRole(HR), (req, res, next) => {
  photoUpload.single("photo")(req, res, (err) => {
    if (!err) return next();
    if (err instanceof multer.MulterError) return res.status(400).json({ error: err.code === "LIMIT_FILE_SIZE" ? "The photo must be 10 MB or smaller" : err.message });
    return next(err);
  });
}, wrap(async (req, res) => {
  const payslipId = uuid(req.params.id, { field: "id", label: "Payslip" });
  if (!req.file) throw httpError(400, "A photo is required");
  if (!ALLOWED_PHOTO_TYPES.includes(req.file.mimetype)) throw httpError(400, "The photo must be a JPEG or PNG");
  const slip = await query("SELECT s.runId, r.status FROM payslips s JOIN pay_runs r ON r.runId = s.runId WHERE s.payslipId = $1", [payslipId]);
  if (slip.rowCount === 0) throw httpError(404, "Payslip not found");
  if (slip.rows[0].status !== "Released") throw httpError(409, "Photos of received sheets are added while the run is Released.");
  const safe = await inspectUpload(req.file.buffer, req.file.mimetype, ALLOWED_PHOTO_TYPES); // re-encodes and strips metadata
  const url = await uploadBuffer(safe.buffer, { contentType: safe.mimetype, keyPrefix: `payslip-received/${slip.rows[0].runid}` });
  res.status(201).json({ receivedPhotoKey: keyFromPublicUrl(url) });
}));

router.post("/payslips/:id/paid", requireRole(HR), wrap(async (req, res) => {
  const payslipId = uuid(req.params.id, { field: "id", label: "Payslip" });
  const key = req.body?.receivedPhotoKey === undefined || req.body?.receivedPhotoKey === null || req.body?.receivedPhotoKey === ""
    ? null : text(req.body.receivedPhotoKey, { field: "receivedPhotoKey", label: "Photo", max: 200 });
  if (key && !/^payslip-received\/[A-Za-z0-9._\-/]+$/.test(key)) throw new InputError("That is not a photo of a received sheet", "receivedPhotoKey");
  const runId = await withTransaction(async (client) => {
    const slip = await client.query("SELECT runId, paidAt FROM payslips WHERE payslipId = $1", [payslipId]);
    if (slip.rowCount === 0) throw httpError(404, "Payslip not found");
    if (key && !key.startsWith(`payslip-received/${slip.rows[0].runid}/`)) throw new InputError("That photo belongs to another pay run", "receivedPhotoKey");
    const run = await lockRun(client, slip.rows[0].runid);
    needStatus(run, "Released");
    if (slip.rows[0].paidat) throw httpError(409, "This payslip is already marked paid.");
    const closed = await markPaid(client, run, [payslipId], key);
    await recordAudit(client, { actor: req.user, action: "payslip_paid", entityType: "PayRun", entityId: run.runid, details: { payslipId, runPaid: closed } });
    return run.runid;
  });
  res.json(await runDetail({ query }, runId, req.user));
}));

router.post("/:id/paid", requireRole(HR), wrap(async (req, res) => {
  const id = uuid(req.params.id, { field: "id", label: "Pay run" });
  await withTransaction(async (client) => {
    const run = await lockRun(client, id);
    needStatus(run, "Released");
    const open = await client.query("SELECT payslipId FROM payslips WHERE runId = $1 AND paidAt IS NULL", [id]);
    await markPaid(client, run, open.rows.map((x) => x.payslipid), null);
    await audit(client, req, run, "pay_run_paid", "Released", "Paid");
  });
  res.json(await runDetail({ query }, id, req.user));
}));

module.exports = router;
