// workforce.js: who works where, at what rate, on a given day (W1).
//
// Every function takes `client` (the pool or a transaction client) and a Philippine day as
// "YYYY-MM-DD". Plain SQL, no caching: a rate or assignment added a second ago is seen at once.
//
//   rateOn(client, workerId, date)        the rate row in force on `date`, or null when the first
//                                         rate starts later (the caller must handle null: no pay
//                                         can be worked out without a rate)
//   stintOn(client, workerId, date)       the employment stint that covers `date`, or null
//   assignmentOn(client, workerId, date)  the project assignment that covers `date`, or null
//   crewForProject(client, projectId, date)
//                                         the people assigned to the project on `date` whose stint
//                                         is also open that day, with their pay group and rate
//
// A stint or assignment with no end date is still open. Both ends are included.
// Dates come back as "YYYY-MM-DD" text (never JavaScript Dates, which shift a day across time zones).

const DAY = /^\d{4}-\d{2}-\d{2}$/;

function day(value) {
  const s = value instanceof Date ? value.toISOString().slice(0, 10) : String(value ?? "");
  if (!DAY.test(s) || Number.isNaN(Date.parse(`${s}T00:00:00Z`))) {
    throw new Error(`Expected a day as YYYY-MM-DD, got "${value}"`);
  }
  return s;
}

async function rateOn(client, workerId, date) {
  const r = await client.query(
    `SELECT rateId, workerId, rateKind, dailyRateCentavos, effectiveDate::text AS effectivedate, reason
       FROM worker_rates
      WHERE workerId = $1::uuid AND effectiveDate <= $2::date
      ORDER BY effectiveDate DESC
      LIMIT 1`,
    [workerId, day(date)]
  );
  return r.rows[0] || null;
}

async function stintOn(client, workerId, date) {
  const r = await client.query(
    `SELECT stintId, workerId, payGroup, position, startDate::text AS startdate, endDate::text AS enddate, separationReason
       FROM employment_stints
      WHERE workerId = $1::uuid AND startDate <= $2::date AND (endDate IS NULL OR endDate >= $2::date)
      LIMIT 1`,
    [workerId, day(date)]
  );
  return r.rows[0] || null;
}

async function assignmentOn(client, workerId, date) {
  const r = await client.query(
    `SELECT assignmentId, workerId, projectId, fromDate::text AS fromdate, toDate::text AS todate
       FROM worker_assignments
      WHERE workerId = $1::uuid AND fromDate <= $2::date AND (toDate IS NULL OR toDate >= $2::date)
      LIMIT 1`,
    [workerId, day(date)]
  );
  return r.rows[0] || null;
}

async function crewForProject(client, projectId, date) {
  const d = day(date);
  const r = await client.query(
    `SELECT w.workerId, w.workerCode, w.fullName, w.nickname, w.biometricCode,
            s.payGroup, s.position, a.assignmentId, a.fromDate::text AS fromdate, a.toDate::text AS todate
       FROM worker_assignments a
       JOIN workers w ON w.workerId = a.workerId
       JOIN employment_stints s ON s.workerId = a.workerId
                               AND s.startDate <= $2::date AND (s.endDate IS NULL OR s.endDate >= $2::date)
      WHERE a.projectId = $1::uuid
        AND a.fromDate <= $2::date AND (a.toDate IS NULL OR a.toDate >= $2::date)
      ORDER BY w.fullName, w.workerCode`,
    [projectId, d]
  );
  return r.rows;
}

// The last day of the newest pay period that was RELEASED for this person, as "YYYY-MM-DD", or null.
// Payslips do not exist yet (R2 builds them); until that table is there nothing has been released.
// R2 replaces this body with a query on released payslips, and W2's rate route starts flagging
// backdated rates without any other change.
// eslint-disable-next-line no-unused-vars
async function lastReleasedPeriodEnd(client, workerId) {
  return null;
}

module.exports = { rateOn, stintOn, assignmentOn, crewForProject, day, lastReleasedPeriodEnd };
