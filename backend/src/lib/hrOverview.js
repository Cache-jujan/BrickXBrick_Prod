// hrOverview.js: the counts on HR's home page. Counts only: no names, no money.
// It reuses the rules the other screens use: periodFor (pay periods), mondayOf (the visit week), the dispute clock states and
// dispute_age_days, the cash advance statuses, office_days status and the pay group of an employment stint.
const { periodFor } = require("./payRuns");
const { mondayOf } = require("./siteVisit");
const { getPayrollSettings } = require("./payrollSettings");

const ACTIVE_DISPUTE_STATES = ["PMVerification", "WithHR", "Escalated"]; // the states that have a clock (D3)
const GROUPS = ["site", "office", "ojt", "immersion"];

const addDays = (day, n) => {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

async function runStatus(client, group, period) {
  const r = await client.query(
    `SELECT r.runId, r.status FROM pay_runs r JOIN pay_periods p USING (periodId)
      WHERE p.payGroup = $1 AND p.startDate = $2::date AND p.finalWorkerId IS NULL`, [group, period.startDate]);
  return { group, startDate: period.startDate, endDate: period.endDate, payday: period.payday, status: r.rows[0]?.status || "NotBuilt", runId: r.rows[0]?.runid || null };
}

/** today: YYYY-MM-DD in Manila. */
async function hrOverview(client, today) {
  const settings = await getPayrollSettings(client);
  const sitePeriod = periodFor("site", today, settings);
  const officePeriod = periodFor("office", today, settings);
  const weekStart = mondayOf(today);
  const weekEnd = addDays(weekStart, 6);

  const [site, office, ojt] = await Promise.all([
    runStatus(client, "site", sitePeriod), runStatus(client, "office", officePeriod), runStatus(client, "ojt", periodFor("ojt", today, settings)),
  ]);

  const visits = (await client.query(
    `SELECT COUNT(*) FILTER (WHERE s.clockSuspect)::int AS clock,
            COUNT(*) FILTER (WHERE 'late_sync' = ANY(s.flags))::int AS late,
            COUNT(*) FILTER (WHERE EXISTS (SELECT 1 FROM attendance_lines l WHERE l.sheetId = s.sheetId AND l.needsHrReview))::int AS review,
            COUNT(*) FILTER (WHERE s.clockSuspect OR 'late_sync' = ANY(s.flags)
                               OR EXISTS (SELECT 1 FROM attendance_lines l WHERE l.sheetId = s.sheetId AND l.needsHrReview))::int AS total
       FROM attendance_sheets s WHERE s.workDate BETWEEN $1::date AND $2::date`, [weekStart, weekEnd])).rows[0];

  const cash = (await client.query(
    `SELECT COUNT(*) FILTER (WHERE status = 'Requested')::int AS waiting_approval, COUNT(*) FILTER (WHERE status = 'Approved')::int AS waiting_release
       FROM cash_advances`)).rows[0];

  const dueDays = Number(settings.dispute_age_days);
  const disputes = (await client.query(
    `SELECT COUNT(*) FILTER (WHERE state = 'WithHR')::int AS with_hr,
            COUNT(*) FILTER (WHERE state = ANY($1::text[]) AND stateChangedAt <= NOW() - make_interval(days => $2::int))::int AS overdue
       FROM disputes`, [ACTIVE_DISPUTE_STATES, dueDays])).rows[0];

  const incomplete = (await client.query(
    `SELECT COUNT(*)::int AS n FROM office_days WHERE status = 'Incomplete' AND workDate BETWEEN $1::date AND $2::date`,
    [officePeriod.startDate, officePeriod.endDate])).rows[0].n;

  const perGroup = (await client.query(
    `SELECT s.payGroup, COUNT(DISTINCT s.workerId)::int AS n FROM employment_stints s
      WHERE s.startDate <= $1::date AND (s.endDate IS NULL OR s.endDate >= $1::date) GROUP BY s.payGroup`, [today])).rows;
  const noRate = (await client.query(
    `SELECT COUNT(DISTINCT s.workerId)::int AS n FROM employment_stints s
      WHERE s.startDate <= $1::date AND (s.endDate IS NULL OR s.endDate >= $1::date)
        AND NOT EXISTS (SELECT 1 FROM worker_rates r WHERE r.workerId = s.workerId AND r.effectiveDate <= $1::date)`, [today])).rows[0].n;

  return {
    asOf: today,
    payRuns: { site, semiMonthly: [office, ojt] },
    attendance: { weekStart, weekEnd, needsAttention: visits.total, clockSuspect: visits.clock, lateSync: visits.late, hrReview: visits.review },
    cashAdvances: { waitingApproval: cash.waiting_approval, waitingRelease: cash.waiting_release },
    disputes: { withHr: disputes.with_hr, overdue: disputes.overdue, dueDays },
    officeAttendance: { startDate: officePeriod.startDate, endDate: officePeriod.endDate, incompleteDays: incomplete },
    workforce: { byGroup: Object.fromEntries(GROUPS.map((g) => [g, perGroup.find((x) => x.paygroup === g)?.n || 0])), withoutRate: noRate },
  };
}

module.exports = { hrOverview };
