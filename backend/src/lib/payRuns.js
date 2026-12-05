// payRuns.js: building a pay run from attendance (R2).
//
//   periodFor(group, date)            pure: the Monday-Saturday period a day belongs to (a Sunday goes to the next one)
//   ensurePeriod(client, group, date) the pay_periods row, created when missing
//   planRun(client, runId)            works out every payslip and the warnings; writes nothing
//   buildDraft(client, runId, actor)  deletes a Draft's slips and rebuilds them (manual lines are kept)
//
// What is paid: EndOfDay lines (regular hours, late minutes) and OT lines of the people whose pay group is the run's,
// each day at the rate in force that day (the rule of workforce.rateOn, read in bulk), plus the pending adjustments of
// each person and the manual lines HR typed. A flat weekly person is paid once per period and their attendance hours are
// not used. The arithmetic is payCalc.computeSlip, nothing else.
const { computeSlip } = require("./payCalc");
const { getPayrollSettings } = require("./payrollSettings");
const { httpError } = require("./projectRules");
const cashAdvances = require("./cashAdvances");

const SEMI_MONTHLY = ["office", "ojt"]; // 1st-15th and 16th-last day, from the office attendance (office_days)
const GROUPS_BUILT = ["site", "immersion", ...SEMI_MONTHLY];
const DAY = /^\d{4}-\d{2}-\d{2}$/;

function addDays(day, n) {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/**
 * The semi-monthly period of a day (1st-15th or 16th-last) and its payday. The payday comes from the setting office_paydays
 * ("15,last"): the first entry inside the period; a payday on a Sunday is paid the Saturday before (an unconfirmed default).
 */
function semiMonthlyPeriod(date, paydaysSetting = "15,last") {
  const [y, m, d] = date.split("-").map(Number);
  const pad = (n) => String(n).padStart(2, "0");
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const first = d <= 15;
  const startDate = `${y}-${pad(m)}-${first ? "01" : "16"}`;
  const endDate = `${y}-${pad(m)}-${pad(first ? 15 : lastDay)}`;
  const candidates = String(paydaysSetting).split(",").map((s) => s.trim()).filter(Boolean)
    .map((s) => (s === "last" ? lastDay : Math.min(Number(s), lastDay))).filter((n) => Number.isInteger(n) && n >= 1)
    .map((n) => `${y}-${pad(m)}-${pad(n)}`).filter((day) => day >= startDate && day <= endDate).sort();
  let payday = candidates[0] || endDate;
  if (new Date(`${payday}T00:00:00Z`).getUTCDay() === 0) payday = addDays(payday, -1);
  return { startDate, endDate, payday };
}

/** { startDate, endDate, payday } of the period of a day. Weekly groups: Monday to Saturday, paid on the Saturday. Office and OJT: semi-monthly. */
function periodFor(group, date, settings = {}) {
  if (!GROUPS_BUILT.includes(group)) throw httpError(400, "Pay runs are not available for that pay group.");
  if (!DAY.test(String(date)) || Number.isNaN(Date.parse(`${date}T00:00:00Z`))) throw httpError(400, "The date must be a day (YYYY-MM-DD).");
  if (SEMI_MONTHLY.includes(group)) return semiMonthlyPeriod(date, settings.office_paydays);
  const dow = new Date(`${date}T00:00:00Z`).getUTCDay(); // 0 Sunday
  const startDate = dow === 0 ? addDays(date, 1) : addDays(date, 1 - dow);
  const endDate = addDays(startDate, 5);
  return { startDate, endDate, payday: endDate };
}

async function ensurePeriod(client, group, date) {
  const p = periodFor(group, date, await getPayrollSettings(client));
  await client.query(
    `INSERT INTO pay_periods (payGroup, startDate, endDate, payday) VALUES ($1, $2, $3, $4)
     ON CONFLICT (payGroup, startDate) WHERE finalWorkerId IS NULL DO NOTHING`,
    [group, p.startDate, p.endDate, p.payday]
  );
  const r = await client.query(
    `SELECT periodId, payGroup, startDate::text AS startdate, endDate::text AS enddate, payday::text AS payday
       FROM pay_periods WHERE payGroup = $1 AND startDate = $2 AND finalWorkerId IS NULL`,
    [group, p.startDate]
  );
  return r.rows[0];
}

/**
 * The Week# of a period: released (or paid) regular runs of the same pay group that started earlier in the same calendar
 * year, plus one. A stored number (HR may type another while the run is a Draft) wins.
 */
async function weekNumberOf(client, periodId) {
  const r = await client.query(
    `SELECT p.weekNumber,
            (SELECT COUNT(*)::int FROM pay_runs r2 JOIN pay_periods p2 USING (periodId)
              WHERE p2.payGroup = p.payGroup AND p2.finalWorkerId IS NULL AND r2.status IN ('Released', 'Paid')
                AND p2.periodId <> p.periodId
                AND EXTRACT(YEAR FROM p2.startDate) = EXTRACT(YEAR FROM p.startDate)) + 1 AS counted
       FROM pay_periods p WHERE p.periodId = $1`,
    [periodId]
  );
  if (r.rowCount === 0) return null;
  return r.rows[0].weeknumber ?? r.rows[0].counted;
}

const stintAt = (stints, date) => stints.find((s) => s.startdate <= date && (!s.enddate || s.enddate >= date)) || null;
const rateAt = (rates, date) => { let hit = null; for (const r of rates) if (r.effectivedate <= date) hit = r; return hit; };
// Cash advances are no longer typed in: the ledger (CA1) decides what a run deducts.
const MANUAL_KINDS = ["allowance", "adjustment", "deduction"];

/** Every payslip of the run and the warnings, from the data as it is now. Writes nothing. */
async function planRun(client, runId) {
  const runRes = await client.query(
    `SELECT r.runId, r.status, r.builtAt, p.periodId, p.payGroup, p.finalWorkerId, p.startDate::text AS startdate, p.endDate::text AS enddate
       FROM pay_runs r JOIN pay_periods p USING (periodId) WHERE r.runId = $1`,
    [runId]
  );
  const run = runRes.rows[0];
  if (!run) throw httpError(404, "Pay run not found");
  const group = run.paygroup;
  const { startdate: start, enddate: end } = run;
  const settings = await getPayrollSettings(client);

  // The people: employed in this group during the period, or waiting on an adjustment.
  const isFinal = Boolean(run.finalworkerid);
  const cand = isFinal ? { rows: [{ workerid: run.finalworkerid }] } : await client.query(
    `SELECT DISTINCT workerId FROM employment_stints
      WHERE payGroup = $1 AND startDate <= $3::date AND (endDate IS NULL OR endDate >= $2::date)
     UNION
     SELECT a.workerId FROM pay_adjustments_pending a
       JOIN LATERAL (SELECT payGroup FROM employment_stints s WHERE s.workerId = a.workerId ORDER BY startDate DESC LIMIT 1) g ON g.payGroup = $1
      WHERE a.consumedByPayslipId IS NULL OR a.consumedByPayslipId IN (SELECT payslipId FROM payslips WHERE runId = $4)`,
    [group, start, end, runId]
  );
  // A person with a final pay run over these days is paid there, not on the weekly run.
  const finals = isFinal ? { rows: [] } : await client.query(
    `SELECT DISTINCT finalWorkerId FROM pay_periods WHERE finalWorkerId IS NOT NULL AND startDate <= $2::date AND endDate >= $1::date`, [start, end]
  );
  const inFinal = new Set(finals.rows.map((r) => r.finalworkerid));
  const workerIds = cand.rows.map((r) => r.workerid).filter((w) => !inFinal.has(w));
  if (workerIds.length === 0) return { run, slips: [], warnings: [] };

  const isSemi = SEMI_MONTHLY.includes(group);
  // Cash advance installments are taken from site and office pay always, and from OJT and immersion pay only when the setting is on.
  const caOn = group === "ojt" ? settings.ca_deduct_ojt === "on" : group === "immersion" ? settings.ca_deduct_immersion === "on" : true;
  const caBy = caOn ? await cashAdvances.balances(client, workerIds) : new Map();
  const caFloor = Number(settings.ca_net_floor_pesos || 0) * 100;
  const [people, stintRows, rateRows, assignRows, lineRows, pendingRows, manualRows, officeRows] = await Promise.all([
    client.query("SELECT workerId, workerCode, fullName FROM workers WHERE workerId = ANY($1::uuid[])", [workerIds]),
    client.query("SELECT workerId, payGroup, startDate::text AS startdate, endDate::text AS enddate FROM employment_stints WHERE workerId = ANY($1::uuid[]) ORDER BY startDate", [workerIds]),
    client.query("SELECT workerId, rateId, rateKind, dailyRateCentavos, effectiveDate::text AS effectivedate FROM worker_rates WHERE workerId = ANY($1::uuid[]) ORDER BY effectiveDate", [workerIds]),
    client.query("SELECT workerId, projectId, fromDate::text AS fromdate, toDate::text AS todate FROM worker_assignments WHERE workerId = ANY($1::uuid[]) ORDER BY fromDate", [workerIds]),
    isSemi ? { rows: [] } : client.query(
      `SELECT l.lineId, l.workerId, s.sheetId, s.projectId, pr.name AS projectName, s.workDate::text AS workdate, s.visit, s.submittedAt,
              l.regularHours::text AS regularhours, l.otHours::text AS othours, l.lateMinutes, l.needsHrReview, l.reviewReason,
              rv.decision
         FROM attendance_lines l
         JOIN attendance_sheets s ON s.sheetId = l.sheetId
         JOIN projects pr ON pr.projectId = s.projectId
         LEFT JOIN attendance_reviews rv ON rv.sheetId = s.sheetId
        WHERE l.workerId = ANY($1::uuid[]) AND l.present AND s.workDate BETWEEN $2::date AND $3::date AND s.visit IN ('EndOfDay', 'OT')
        ORDER BY s.submittedAt, l.lineId`,
      [workerIds, start, end]
    ),
    client.query(
      `SELECT adjId, workerId, amountCentavos, reason, sourceType, sourceId, workDate::text AS workdate, projectId
         FROM pay_adjustments_pending
        WHERE workerId = ANY($1::uuid[]) AND (consumedByPayslipId IS NULL OR consumedByPayslipId IN (SELECT payslipId FROM payslips WHERE runId = $2))
        ORDER BY createdAt, adjId`,
      [workerIds, runId]
    ),
    client.query(
      `SELECT pl.lineId, ps.workerId, pl.kind, pl.label, pl.amountCentavos, pl.reason, pl.createdBy
         FROM payslip_lines pl JOIN payslips ps ON ps.payslipId = pl.payslipId
        WHERE ps.runId = $1 AND pl.sourceType = 'manual' ORDER BY pl.lineId`,
      [runId]
    ),
    // Office and OJT: the computed days of the office attendance (O1), not site visits.
    isSemi ? client.query(
      `SELECT workerId, workDate::text AS workdate, regularHours::text AS regularhours, otHours::text AS othours, lateMinutes, status
         FROM office_days WHERE workerId = ANY($1::uuid[]) AND workDate BETWEEN $2::date AND $3::date ORDER BY workDate`,
      [workerIds, start, end]
    ) : { rows: [] },
  ]);
  const by = (rows) => { const m = new Map(); for (const r of rows) { if (!m.has(r.workerid)) m.set(r.workerid, []); m.get(r.workerid).push(r); } return m; };
  const stintsBy = by(stintRows.rows); const ratesBy = by(rateRows.rows); const assignBy = by(assignRows.rows);
  const linesBy = by(lineRows.rows); const pendingBy = by(pendingRows.rows); const manualBy = by(manualRows.rows); const officeBy = by(officeRows.rows);

  const warnings = new Map();
  const warn = (code, item) => { if (!warnings.has(code)) warnings.set(code, []); warnings.get(code).push(item); };
  const slips = [];

  for (const person of people.rows) {
    const id = person.workerid;
    const stints = stintsBy.get(id) || []; const rates = ratesBy.get(id) || []; const assigns = assignBy.get(id) || [];
    const who = { workerId: id, workerCode: person.workercode, fullName: person.fullname };
    const days = [];
    const adjMeta = new Map(); // adjId or manual lineId -> { source, ... }
    const projectNames = new Map();

    // Attendance: one EndOfDay line per person, project and day (the first one received); OT lines add up.
    const eod = new Map(); const ot = new Map(); let missingRate = false; let lastProject = null;
    for (const l of linesBy.get(id) || []) {
      const st = stintAt(stints, l.workdate);
      if (!st || st.paygroup !== group) continue; // paid in another group that day
      projectNames.set(l.projectid, l.projectname);
      if (l.needshrreview) warn("needs_hr_review", { ...who, sheetId: l.sheetid, workDate: l.workdate, reason: l.reviewreason });
      if (!l.decision) warn("unacknowledged_sheets", { sheetId: l.sheetid, projectId: l.projectid, projectName: l.projectname, workDate: l.workdate, visit: l.visit });
      else if (l.decision === "Flagged") warn("flagged_sheets", { sheetId: l.sheetid, projectId: l.projectid, projectName: l.projectname, workDate: l.workdate, visit: l.visit });
      const rate = rateAt(rates, l.workdate);
      if (!rate) { missingRate = true; continue; }
      if (rate.ratekind === "flat_weekly") { lastProject = l.projectid; continue; } // paid once for the period, below
      lastProject = l.projectid;
      const key = `${l.projectid}|${l.workdate}`;
      if (l.visit === "EndOfDay") {
        if (eod.has(key)) { warn("duplicate_visit", { ...who, projectName: l.projectname, workDate: l.workdate }); continue; }
        eod.set(key, { l, rate });
      } else {
        const cur = ot.get(key) || { l, rate, hours: 0, ids: [] };
        cur.hours += Math.round(Number(l.othours || 0) * 100); cur.ids.push(l.lineid);
        ot.set(key, cur);
      }
    }
    // Office and OJT: one line per computed office day. Present = its hours, late minutes and overtime; Leave is paid as a
    // regular day only when the setting says so; Absent and days with no record earn nothing.
    for (const od of officeBy.get(id) || []) {
      const st = stintAt(stints, od.workdate);
      if (!st || st.paygroup !== group) continue;
      const rate = rateAt(rates, od.workdate);
      if (!rate || rate.ratekind !== "daily") { missingRate = true; continue; }
      if (od.status === "Incomplete") warn("office_incomplete", { ...who, workDate: od.workdate });
      if (od.status === "Absent") continue;
      if (od.status === "Leave") {
        if (settings.office_leave_paid === "on") days.push({ date: od.workdate, projectId: null, regularHours: String(settings.payroll_regular_hours), rateCentavos: Number(rate.dailyratecentavos), rateKind: "daily", sourceIds: [] });
        continue;
      }
      days.push({ date: od.workdate, projectId: null, regularHours: od.regularhours, otHours: od.othours, lateMinutes: od.lateminutes || 0, rateCentavos: Number(rate.dailyratecentavos), rateKind: "daily", sourceIds: [] });
    }
    if (missingRate) warn("missing_rate", who);
    for (const { l, rate } of eod.values()) {
      days.push({ date: l.workdate, projectId: l.projectid, regularHours: l.regularhours, lateMinutes: l.lateminutes || 0, rateCentavos: Number(rate.dailyratecentavos), rateKind: rate.ratekind, sourceIds: [l.lineid] });
    }
    for (const { l, rate, hours, ids } of ot.values()) {
      days.push({ date: l.workdate, projectId: l.projectid, otHours: (hours / 100).toFixed(2), rateCentavos: Number(rate.dailyratecentavos), rateKind: rate.ratekind, sourceIds: ids });
    }

    // Flat weekly: the first day of the period that the person is employed in this group on a flat weekly rate.
    for (let d = start; !isSemi && d <= end; d = addDays(d, 1)) {
      const st = stintAt(stints, d); const rate = rateAt(rates, d);
      if (st && st.paygroup === group && rate && rate.ratekind === "flat_weekly") {
        const assign = assigns.find((a) => a.fromdate <= d && (!a.todate || a.todate >= d));
        days.push({ date: d, projectId: assign?.projectid || lastProject || null, rateCentavos: Number(rate.dailyratecentavos), rateKind: "flat_weekly", sourceIds: [rate.rateid] });
        if (!isFinal) break; // a final run can span weeks: payCalc pays one amount per Monday-Sunday week
      }
    }

    const allowances = []; const adjustments = []; const deductions = [];
    for (const a of pendingBy.get(id) || []) {
      adjustments.push({ label: a.sourcetype === "rate_backdate" ? "Back pay: rate change" : "Late attendance", amountCentavos: Number(a.amountcentavos), sourceId: a.adjid });
      adjMeta.set(a.adjid, { type: "pending", adj: a });
    }
    for (const m of manualBy.get(id) || []) {
      if (m.kind === "cash_advance") continue; // an older typed line: the ledger decides now
      const entry = { label: m.label, amountCentavos: Number(m.amountcentavos), sourceId: m.lineid, kind: m.kind === "cash_advance" ? "cash_advance" : "other" };
      if (m.kind === "allowance") allowances.push(entry);
      else if (m.kind === "adjustment") adjustments.push(entry);
      else deductions.push(entry);
      adjMeta.set(m.lineid, { type: "manual", m });
    }
    if (days.length === 0 && adjustments.length === 0 && allowances.length === 0 && deductions.length === 0) continue;
    const calc = (extra) => computeSlip({ payGroup: group, days, allowances, adjustments, deductions: [...deductions, ...extra], settings: { otMultiplier: settings.payroll_ot_multiplier } });
    let slip = calc([]);
    if (slip.lines.length === 0) continue;
    // The cash advance: the installment (or the whole balance), but never taking the net under the floor.
    const ca = caBy.get(id);
    let caBalanceAfter = null;
    if (ca) {
      const planned = cashAdvances.plannedDeduction(ca);
      // A final run takes the whole balance, whatever the installment was; the floor still applies.
      const wanted = isFinal ? ca.balanceCentavos : planned;
      const take = cashAdvances.applyFloor(slip.grossCentavos - slip.deductionsCentavos, wanted, caFloor);
      if (take > 0) slip = calc([{ kind: "cash_advance", label: "Cash advance", amountCentavos: take }]);
      caBalanceAfter = ca.balanceCentavos - take;
      if (take < wanted) warn("ca_carried_forward", { ...who, plannedCentavos: wanted, deductedCentavos: take, carriedCentavos: wanted - take });
    }
    slips.push({ worker: who, slip, adjMeta, projectNames, caBalanceAfter });
  }

  // Attendance saved after the run was built: the run must be rebuilt before it moves on.
  const stale = isSemi
    ? await client.query(
      "SELECT COUNT(*)::int AS n FROM office_days WHERE workDate BETWEEN $1::date AND $2::date AND computedAt > $3 AND workerId = ANY($4::uuid[])",
      [start, end, run.builtat, workerIds]
    )
    : await client.query(
      `SELECT COUNT(*)::int AS n FROM attendance_sheets s
        WHERE s.workDate BETWEEN $1::date AND $2::date AND s.visit IN ('EndOfDay', 'OT') AND s.submittedAt > $3
          AND EXISTS (SELECT 1 FROM attendance_lines l WHERE l.sheetId = s.sheetId AND l.workerId = ANY($4::uuid[]))`,
      [start, end, run.builtat, workerIds]
    );
  if (stale.rows[0].n > 0) warn("stale_attendance", { count: stale.rows[0].n });

  // A final run pays every unpaid day, however long ago. When it covers more than two weeks HR looks again before submitting.
  if (isFinal) {
    const days = Math.round((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86400000) + 1;
    if (days > 14) warn("long_final_period", { days });
  }

  const order = ["stale_attendance", "long_final_period", "ca_carried_forward", "missing_rate", "office_incomplete", "needs_hr_review", "flagged_sheets", "unacknowledged_sheets", "duplicate_visit"];
  const out = order.filter((c) => warnings.has(c)).map((code) => {
    const items = warnings.get(code);
    const seen = new Set();
    const unique = items.filter((i) => { const k = JSON.stringify(i); if (seen.has(k)) return false; seen.add(k); return true; });
    return { code, count: unique.length, items: unique.slice(0, 50) };
  });
  return { run, slips, warnings: out, settings };
}

function sourceTypeOf(line, meta) {
  if (line.kind === "weekly") return "weekly_rate";
  if (line.kind === "rounding") return "rounding";
  if (line.kind === "cash_advance") return "ca_ledger";
  if (["regular", "ot", "late"].includes(line.kind)) return "attendance_line";
  const m = line.sourceIds[0] ? meta.get(line.sourceIds[0]) : null;
  if (m && m.type === "pending") return m.adj.sourcetype;
  return "manual";
}

/** Rebuild a Draft: the slips are deleted and worked out again; manual lines and open adjustments are carried over. */
async function buildDraft(client, runId, actor) {
  const locked = await client.query("SELECT status, periodId FROM pay_runs WHERE runId = $1 FOR UPDATE", [runId]);
  if (locked.rowCount === 0) throw httpError(404, "Pay run not found");
  if (locked.rows[0].status !== "Draft") throw httpError(409, "Only a draft pay run can be rebuilt");
  // The Week# is fixed the first time the run is built; a rebuild keeps what is stored (and what HR typed).
  await client.query("UPDATE pay_periods SET weekNumber = $2 WHERE periodId = $1 AND weekNumber IS NULL", [locked.rows[0].periodid, await weekNumberOf(client, locked.rows[0].periodid)]);

  const plan = await planRun(client, runId); // reads the manual lines and the adjustments before they are cleared
  await client.query(
    "UPDATE pay_adjustments_pending SET consumedByPayslipId = NULL WHERE consumedByPayslipId IN (SELECT payslipId FROM payslips WHERE runId = $1)", [runId]
  );
  await client.query("DELETE FROM payslip_lines WHERE payslipId IN (SELECT payslipId FROM payslips WHERE runId = $1)", [runId]);
  await client.query("DELETE FROM payslips WHERE runId = $1", [runId]);

  for (const { worker, slip, adjMeta, caBalanceAfter } of plan.slips) {
    const ins = await client.query(
      `INSERT INTO payslips (runId, workerId, grossCentavos, deductionsCentavos, netCentavos, caBalanceAfterCentavos) VALUES ($1, $2, $3, $4, $5, $6) RETURNING payslipId`,
      [runId, worker.workerId, slip.grossCentavos, slip.deductionsCentavos, slip.netRoundedCentavos, caBalanceAfter]
    );
    const payslipId = ins.rows[0].payslipid;
    for (const line of slip.lines) {
      const meta = line.sourceIds[0] ? adjMeta.get(line.sourceIds[0]) : null;
      const sourceType = sourceTypeOf(line, adjMeta);
      let { projectId, date } = line;
      let sourceIds = line.sourceIds;
      let reason = null; let createdBy = null; let lineId = null;
      if (meta && meta.type === "pending") {
        projectId = meta.adj.projectid; date = meta.adj.workdate; reason = meta.adj.reason;
        sourceIds = [meta.adj.sourceid, meta.adj.adjid].filter(Boolean);
      } else if (meta && meta.type === "manual") {
        reason = meta.m.reason; createdBy = meta.m.createdby; lineId = meta.m.lineid; // a manual line keeps its id across rebuilds
      }
      const kind = line.kind;
      // eslint-disable-next-line no-await-in-loop
      await client.query(
        `INSERT INTO payslip_lines (lineId, payslipId, kind, label, qty, unit, rateCentavos, amountCentavos, projectId, workDate, sourceType, sourceIds, reason, createdBy)
         VALUES (COALESCE($1::uuid, gen_random_uuid()), $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::uuid[], $13, $14)`,
        [lineId, payslipId, kind, line.label, line.qty, line.unit, line.rateCentavos, line.amountCentavos, projectId, date, sourceType, sourceIds, reason, createdBy]
      );
    }
    const adjIds = [...adjMeta.values()].filter((m) => m.type === "pending").map((m) => m.adj.adjid);
    if (adjIds.length) {
      // eslint-disable-next-line no-await-in-loop
      await client.query("UPDATE pay_adjustments_pending SET consumedByPayslipId = $1 WHERE adjId = ANY($2::uuid[])", [payslipId, adjIds]);
    }
  }
  await client.query("UPDATE pay_runs SET builtAt = clock_timestamp(), builtBy = $2 WHERE runId = $1", [runId, actor.id]);
  // Just built: nothing can be newer than the build (planRun compared with the previous build time).
  return { slips: plan.slips.length, warnings: plan.warnings.filter((w) => w.code !== "stale_attendance") };
}

module.exports = { periodFor, semiMonthlyPeriod, ensurePeriod, weekNumberOf, planRun, buildDraft, addDays, MANUAL_KINDS, GROUPS_BUILT, SEMI_MONTHLY };
