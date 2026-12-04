// disputeSweep.js (D3): a dispute that sits in one state for longer than the setting dispute_age_days gets one
// 'overdue' event and one alert, so nothing stalls unseen.
//
//   - Only the states that have a clock count: PMVerification, WithHR, Escalated.
//   - One 'overdue' event per state: a dispute never goes back to a state it left, so "has an overdue event for its
//     current state" means "already alerted". A state change starts a new clock (stateChangedAt) and a new state.
//   - Alerts go to the General Managers, and to HR as well while the dispute waits for the Project Manager.
//   - Safe with two servers: the whole pass runs inside one transaction that starts with a Postgres advisory lock;
//     a second server that cannot get the lock skips this round.
//   - `now` is a parameter so tests can move the clock.
const { getPayrollSettings } = require("./payrollSettings");
const { notify, activeGeneralManagerIds } = require("./notify");

const ADVISORY_LOCK_KEY = 880412; // any number no other lock in this app uses
const CLOCK_STATES = ["PMVerification", "WithHR", "Escalated"];
const HR = "HR & Payroll Officer";

const WHO = { PMVerification: "the Project Manager", WithHR: "HR", Escalated: "the General Manager" };

/** One pass on the caller's transaction client. Returns { alerted: [disputeId...] }, or { skipped: true } if another server holds the lock. */
async function sweepOverdueDisputes(client, { now = new Date() } = {}) {
  const lock = await client.query("SELECT pg_try_advisory_xact_lock($1) AS got", [ADVISORY_LOCK_KEY]);
  if (!lock.rows[0].got) return { alerted: [], skipped: true };

  const settings = await getPayrollSettings({ query: (...a) => client.query(...a) });
  const days = Number(settings.dispute_age_days);
  const due = await client.query(
    `SELECT d.disputeId, d.state, d.type, d.projectId, w.fullName,
            GREATEST(0, FLOOR(EXTRACT(EPOCH FROM ($1::timestamptz - d.stateChangedAt)) / 86400))::int AS ageDays
       FROM disputes d JOIN workers w ON w.workerId = d.workerId
      WHERE d.state = ANY($2::text[])
        AND d.stateChangedAt <= $1::timestamptz - make_interval(days => $3::int)
        AND NOT EXISTS (SELECT 1 FROM dispute_events e WHERE e.disputeId = d.disputeId AND e.comment = 'overdue' AND e.toState = d.state)
      ORDER BY d.stateChangedAt, d.disputeId`,
    [now, CLOCK_STATES, days]
  );

  const alerted = [];
  for (const d of due.rows) {
    await client.query(
      "INSERT INTO dispute_events (disputeId, fromState, toState, actorId, comment) VALUES ($1, $2, $2, NULL, 'overdue')",
      [d.disputeid, d.state]
    );
    const recipients = new Set(await activeGeneralManagerIds(client));
    if (d.state === "PMVerification") {
      const hr = await client.query("SELECT userId FROM users WHERE role = $1 AND status = 'Active'", [HR]);
      for (const r of hr.rows) recipients.add(r.userid);
    }
    await notify(client, {
      recipientIds: [...recipients], type: "DisputeOverdue", entityType: "Dispute", entityId: d.disputeid,
      message: `${d.fullname}: the ${d.type.toLowerCase()} dispute has waited ${d.ageDays} day(s) with ${WHO[d.state]}.`,
    });
    alerted.push(d.disputeid);
  }
  return { alerted };
}

module.exports = { sweepOverdueDisputes, CLOCK_STATES, ADVISORY_LOCK_KEY };
