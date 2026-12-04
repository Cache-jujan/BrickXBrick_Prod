// payAdjustments.js: money found after a run was approved waits for the person's next run (R2).
//
//   queueLateAttendance(client, sheet, lines)   attendance saved after the run for its day was approved
//   queueRateBackdate(client, {workerId, effectiveDate, actor})  a rate back-dated into released days
//   lastReleasedPeriodEnd(client, workerId)     the end of the last Approved, Released or Paid period the person is on
//
// Both write pay_adjustments_pending rows, in the caller's transaction. A row becomes a line of the next run.
const { computeSlip } = require("./payCalc");
const { getPayrollSettings } = require("./payrollSettings");

const CLOSED = ["Approved", "Released", "Paid"];

async function lastReleasedPeriodEnd(client, workerId) {
  const r = await client.query(
    `SELECT MAX(p.endDate)::text AS d FROM payslips s
       JOIN pay_runs r ON r.runId = s.runId AND r.status IN ('Approved', 'Released', 'Paid')
       JOIN pay_periods p ON p.periodId = r.periodId
      WHERE s.workerId = $1`,
    [workerId]
  );
  return r.rows[0]?.d || null;
}

/**
 * `sheet`: { sheetId, projectId, workDate, visit }; `lines`: [{ lineId, workerId, present, regularHours, otHours, lateMinutes }].
 * For each present line whose day is inside a run that is already approved, queue the money that line is worth.
 */
async function queueLateAttendance(client, sheet, lines) {
  if (!["EndOfDay", "OT"].includes(sheet.visit)) return 0;
  const settings = await getPayrollSettings(client);
  let queued = 0;
  for (const l of lines) {
    if (!l.present) continue;
    // eslint-disable-next-line no-await-in-loop
    const st = await client.query(
      `SELECT s.payGroup FROM employment_stints s WHERE s.workerId = $1 AND s.startDate <= $2::date AND (s.endDate IS NULL OR s.endDate >= $2::date)`,
      [l.workerId, sheet.workDate]
    );
    const group = st.rows[0]?.paygroup;
    if (!group) continue;
    // eslint-disable-next-line no-await-in-loop
    const run = await client.query(
      `SELECT r.runId FROM pay_runs r JOIN pay_periods p ON p.periodId = r.periodId
        WHERE p.payGroup = $1 AND $2::date BETWEEN p.startDate AND p.endDate AND r.status = ANY($3::text[]) AND r.approvedAt IS NOT NULL`,
      [group, sheet.workDate, CLOSED]
    );
    if (run.rowCount === 0) continue;
    // eslint-disable-next-line no-await-in-loop
    const rate = await client.query(
      "SELECT rateKind, dailyRateCentavos FROM worker_rates WHERE workerId = $1 AND effectiveDate <= $2::date ORDER BY effectiveDate DESC LIMIT 1",
      [l.workerId, sheet.workDate]
    );
    if (rate.rowCount === 0) continue; // no rate: nothing can be worked out; the missing-rate warning shows it
    const kind = rate.rows[0].ratekind;
    if (kind === "flat_weekly") continue; // the week was paid as a whole
    // eslint-disable-next-line no-await-in-loop
    const done = await client.query(
      // an EndOfDay or OT line for the same person, project and day that the run already counted
      `SELECT 1 FROM payslip_lines pl JOIN payslips ps ON ps.payslipId = pl.payslipId
        WHERE ps.runId = $1 AND ps.workerId = $2 AND pl.projectId = $3 AND pl.workDate = $4::date
          AND pl.kind = ANY($5::text[])`,
      [run.rows[0].runid, l.workerId, sheet.projectId, sheet.workDate, sheet.visit === "OT" ? ["ot"] : ["regular", "late"]]
    );
    if (done.rowCount > 0) continue;
    const slip = computeSlip({
      payGroup: group,
      days: [{ date: sheet.workDate, projectId: sheet.projectId, regularHours: l.regularHours, otHours: l.otHours, lateMinutes: l.lateMinutes, rateCentavos: Number(rate.rows[0].dailyratecentavos), rateKind: kind }],
      settings: { otMultiplier: settings.payroll_ot_multiplier },
    });
    const amount = slip.grossCentavos - slip.deductionsCentavos; // unrounded: the run rounds the whole net
    if (amount === 0) continue;
    // eslint-disable-next-line no-await-in-loop
    const ins = await client.query(
      `INSERT INTO pay_adjustments_pending (workerId, amountCentavos, reason, sourceType, sourceId, workDate, projectId)
       VALUES ($1, $2, $3, 'late_arrival', $4, $5::date, $6) ON CONFLICT DO NOTHING`,
      [l.workerId, amount, `Attendance for ${sheet.workDate} was received after that week's pay run was approved`, l.lineId, sheet.workDate, sheet.projectId]
    );
    queued += ins.rowCount;
  }
  return queued;
}

/**
 * A rate that starts on `effectiveDate` changes what the person's released days were worth. For every attendance-based
 * line of an Approved, Released or Paid run on or after that day, queue (new amount - old amount) for the next run. Lines already
 * corrected by an earlier back-dated rate are only adjusted by the remaining difference.
 */
async function queueRateBackdate(client, { workerId, effectiveDate }) {
  const settings = await getPayrollSettings(client);
  const lines = await client.query(
    `SELECT pl.lineId, pl.kind, pl.qty::text AS qty, pl.amountCentavos, pl.projectId, pl.workDate::text AS workdate, pl.rateCentavos
       FROM payslip_lines pl
       JOIN payslips ps ON ps.payslipId = pl.payslipId
       JOIN pay_runs r ON r.runId = ps.runId AND r.status IN ('Approved', 'Released', 'Paid')
      WHERE ps.workerId = $1 AND pl.workDate >= $2::date AND pl.sourceType IN ('attendance_line', 'weekly_rate') AND pl.kind IN ('regular', 'ot', 'late', 'weekly')`,
    [workerId, effectiveDate]
  );
  let queued = 0;
  for (const l of lines.rows) {
    // eslint-disable-next-line no-await-in-loop
    const rate = await client.query(
      "SELECT rateKind, dailyRateCentavos FROM worker_rates WHERE workerId = $1 AND effectiveDate <= $2::date ORDER BY effectiveDate DESC LIMIT 1",
      [workerId, l.workdate]
    );
    if (rate.rowCount === 0) continue;
    const { ratekind: kind, dailyratecentavos } = rate.rows[0];
    const matches = (l.kind === "weekly") === (kind === "flat_weekly");
    if (!matches) continue; // the kind of pay changed: HR corrects it with a manual line
    const day = { date: l.workdate, projectId: l.projectid, rateCentavos: Number(dailyratecentavos), rateKind: kind };
    // An allowance line's qty is the part of a day (1 = a whole day = 8 hours).
    if (l.kind === "regular") day.regularHours = kind === "weekly_allowance" ? (Math.round(Number(l.qty) * 800) / 100).toFixed(2) : l.qty;
    if (l.kind === "ot") day.otHours = l.qty;
    if (l.kind === "late") day.lateMinutes = l.qty;
    const now = computeSlip({ days: [day], settings: { otMultiplier: settings.payroll_ot_multiplier } });
    const newAmount = now.lines.find((x) => x.kind === l.kind)?.amountCentavos ?? 0;
    const diff = (newAmount - Number(l.amountcentavos)) * (l.kind === "late" ? -1 : 1);
    // eslint-disable-next-line no-await-in-loop
    const prior = await client.query(
      "SELECT COALESCE(SUM(amountCentavos), 0)::bigint AS s FROM pay_adjustments_pending WHERE sourceType = 'rate_backdate' AND sourceId = $1", [l.lineid]
    );
    const remaining = diff - Number(prior.rows[0].s);
    if (remaining === 0) continue;
    // eslint-disable-next-line no-await-in-loop
    await client.query(
      `INSERT INTO pay_adjustments_pending (workerId, amountCentavos, reason, sourceType, sourceId, workDate, projectId)
       VALUES ($1, $2, $3, 'rate_backdate', $4, $5::date, $6)`,
      [workerId, remaining, `Rate changed from ${effectiveDate}: difference for ${l.workdate}`, l.lineid, l.workdate, l.projectid]
    );
    queued += 1;
  }
  return queued;
}

module.exports = { queueLateAttendance, queueRateBackdate, lastReleasedPeriodEnd };
