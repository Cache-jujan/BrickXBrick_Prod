// laborCost.js: X1. Actual labor cost per project, from payroll.
//
// Sum of the earning lines (regular, ot, late, weekly, allowance, adjustment) of payslips in Released or Paid runs,
// grouped by project and by week. Lines without a project (office pay, allowances typed without a site) are reported
// separately as "unallocated". Amounts are integer centavos here; the route turns them into pesos strings.
// A run counts in the range when its pay period ENDS inside it.

const { loadBudgetedLabor } = require("./reportSummary");

const EARNING_KINDS = ["regular", "ot", "late", "weekly", "allowance", "adjustment"];

function httpError(status, message) {
  const e = new Error(message);
  e.status = status;
  return e;
}

// Monday of the week of an ISO day (the report chart groups by week).
function weekStart(iso) {
  const d = new Date(`${iso}T00:00:00Z`);
  const back = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - back);
  return d.toISOString().slice(0, 10);
}

/**
 * laborCost(client, { projectIds?, from, to })
 * projectIds omitted = every project (GM). Pass an array to scope (PM: their own ids; [] returns nothing).
 * Returns { projects: [{ projectId, name, actualCentavos, plannedCentavos|null, weeks: [{ weekStart, centavos }] }],
 *           unallocatedCentavos, totalCentavos }.
 * Unallocated lines are only reported when projectIds is omitted (a PM never sees pay that is not theirs).
 */
async function laborCost(client, { projectIds, from, to }) {
  const scoped = Array.isArray(projectIds);
  if (scoped && projectIds.length === 0) return { projects: [], unallocatedCentavos: 0, totalCentavos: 0 };
  const rows = (await client.query(
    `SELECT pl.projectId, COALESCE(pl.workDate, pp.endDate) AS day, SUM(pl.amountCentavos)::text AS centavos
       FROM payslip_lines pl
       JOIN payslips ps ON ps.payslipId = pl.payslipId
       JOIN pay_runs r ON r.runId = ps.runId
       JOIN pay_periods pp ON pp.periodId = r.periodId
      WHERE r.status IN ('Released', 'Paid') AND pl.kind = ANY($1::text[])
        AND pp.endDate BETWEEN $2::date AND $3::date
        AND ($4::uuid[] IS NULL OR pl.projectId = ANY($4::uuid[]))
      GROUP BY pl.projectId, COALESCE(pl.workDate, pp.endDate)`,
    [EARNING_KINDS, from, to, scoped ? projectIds : null])).rows;
  const names = (await client.query(
    "SELECT projectId, name FROM projects WHERE ($1::uuid[] IS NULL OR projectId = ANY($1::uuid[])) ORDER BY name",
    [scoped ? projectIds : null])).rows;
  const byProject = new Map();
  let unallocated = 0;
  for (const r of rows) {
    const c = Number(r.centavos);
    if (!r.projectid) { if (!scoped) unallocated += c; continue; }
    const p = byProject.get(r.projectid) || { total: 0, weeks: new Map() };
    const day = typeof r.day === "string" ? r.day : new Date(r.day.getTime() - r.day.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
    const w = weekStart(day);
    p.total += c;
    p.weeks.set(w, (p.weeks.get(w) || 0) + c);
    byProject.set(r.projectid, p);
  }
  const ids = names.filter((n) => byProject.has(n.projectid)).map((n) => n.projectid);
  const planned = new Map(ids.length ? (await loadBudgetedLabor((t, p) => client.query(t, p), ids)).map((x) => [x.projectId, x.budgetedLabor]) : []);
  const projects = names.filter((n) => byProject.has(n.projectid)).map((n) => {
    const p = byProject.get(n.projectid);
    const pl = planned.get(n.projectid);
    return {
      projectId: n.projectid, name: n.name, actualCentavos: p.total,
      plannedCentavos: pl === undefined || pl === null ? null : Math.round(Number(pl) * 100),
      weeks: [...p.weeks.entries()].sort().map(([w, centavos]) => ({ weekStart: w, centavos })),
    };
  });
  return { projects, unallocatedCentavos: unallocated, totalCentavos: projects.reduce((n, p) => n + p.actualCentavos, 0) + unallocated };
}

// Actual payroll labor to date for the margin report: a Map projectId -> centavos, only projects with a released line.
async function actualLaborToDate(client, projectIds, to) {
  if (!projectIds.length) return new Map();
  const r = await client.query(
    `SELECT pl.projectId, SUM(pl.amountCentavos)::text AS centavos
       FROM payslip_lines pl JOIN payslips ps ON ps.payslipId = pl.payslipId
       JOIN pay_runs r ON r.runId = ps.runId JOIN pay_periods pp ON pp.periodId = r.periodId
      WHERE r.status IN ('Released', 'Paid') AND pl.kind = ANY($1::text[]) AND pl.projectId = ANY($2::uuid[]) AND pp.endDate <= $3::date
      GROUP BY pl.projectId`, [EARNING_KINDS, projectIds, to]);
  return new Map(r.rows.map((x) => [x.projectid, Number(x.centavos)]));
}

module.exports = { laborCost, actualLaborToDate, weekStart, EARNING_KINDS, httpError };
