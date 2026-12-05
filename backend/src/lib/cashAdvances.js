// cashAdvances.js: the cash advance ledger (CA1). The balance of a worker is the sum of their ledger rows; there is no
// stored balance. A pay run deducts an installment (or the whole balance) per worker, never taking the net below the
// floor setting; what it cannot take stays on the ledger and rolls forward.
//
//   balances(client, workerIds)      Map workerId -> { balanceCentavos, advances: [{ caId, remainingCentavos, installmentCentavos }] }
//   plannedDeduction(entry)          what the next run would like to take (pure)
//   applyFloor(netBefore, planned, floor)  what it can take without the net going under the floor (pure)
//   allocate(amount, advances)       oldest advance first, then the rest without an advance (pure)
//   writeDeductions(client, ...)     the ledger rows of a released payslip line (once)
const { httpError } = require("./projectRules");

const centavosInt = (v) => Number(v);

/** Balance and open advances per worker. A worker with nothing has no entry. */
async function balances(client, workerIds) {
  const out = new Map();
  if (!workerIds.length) return out;
  const bal = await client.query(
    "SELECT workerId, balanceCentavos FROM cash_advance_balances WHERE workerId = ANY($1::uuid[]) AND balanceCentavos <> 0", [workerIds]
  );
  for (const r of bal.rows) out.set(r.workerid, { balanceCentavos: centavosInt(r.balancecentavos), advances: [] });
  if (out.size === 0) return out;
  const open = await client.query(
    `SELECT a.caId, a.workerId, a.installmentCentavos, COALESCE(SUM(l.amountCentavos), 0) AS remaining
       FROM cash_advances a LEFT JOIN cash_advance_ledger l ON l.caId = a.caId
      WHERE a.workerId = ANY($1::uuid[]) AND a.status = 'Released'
      GROUP BY a.caId HAVING COALESCE(SUM(l.amountCentavos), 0) > 0
      ORDER BY a.releasedAt, a.caId`,
    [[...out.keys()]]
  );
  for (const r of open.rows) {
    out.get(r.workerid).advances.push({
      caId: r.caid, remainingCentavos: centavosInt(r.remaining), installmentCentavos: r.installmentcentavos === null ? null : centavosInt(r.installmentcentavos),
    });
  }
  return out;
}

async function balance(client, workerId) {
  const r = await client.query("SELECT COALESCE(SUM(amountCentavos), 0) AS b FROM cash_advance_ledger WHERE workerId = $1", [workerId]);
  return centavosInt(r.rows[0].b);
}

/**
 * The installment of every open advance (the whole remainder when it has none), plus any balance that belongs to no advance
 * (an opening balance, a correction), all capped at the balance. 0 when nothing is owed.
 */
function plannedDeduction(entry) {
  if (!entry || entry.balanceCentavos <= 0) return 0;
  let covered = 0;
  let planned = 0;
  for (const a of entry.advances) {
    covered += a.remainingCentavos;
    planned += a.installmentCentavos === null ? a.remainingCentavos : Math.min(a.installmentCentavos, a.remainingCentavos);
  }
  planned += Math.max(0, entry.balanceCentavos - covered);
  return Math.min(planned, entry.balanceCentavos);
}

/** The deduction that leaves the net at the floor or above. The net before the cash advance can already be under it: then 0. */
function applyFloor(netBeforeCentavos, plannedCentavos, floorCentavos = 0) {
  const room = Math.max(0, netBeforeCentavos - floorCentavos);
  return Math.max(0, Math.min(plannedCentavos, room));
}

/** Split a deduction over the open advances, oldest first; what no advance covers goes to a row without an advance. */
function allocate(amountCentavos, advances) {
  const parts = [];
  let left = amountCentavos;
  for (const a of advances) {
    if (left <= 0) break;
    const take = Math.min(left, a.remainingCentavos);
    if (take > 0) { parts.push({ caId: a.caId, amountCentavos: take }); left -= take; }
  }
  if (left > 0) parts.push({ caId: null, amountCentavos: left });
  return parts;
}

/**
 * The deduction rows of one released payslip line. Refuses when the balance no longer covers it (another run was released
 * first): the run must be built again. A second call for the same line adds nothing (unique index).
 */
async function writeDeductions(client, { workerId, payslipLineId, amountCentavos, actorId, reason }) {
  if (payslipLineId) {
    const done = await client.query("SELECT 1 FROM cash_advance_ledger WHERE payslipLineId = $1 AND kind = 'deduction' LIMIT 1", [payslipLineId]);
    if (done.rowCount > 0) return 0; // written already
  }
  const have = await balance(client, workerId);
  if (have < amountCentavos) throw httpError(409, "A worker's cash advance balance is now lower than this pay run takes. Build the pay run again.");
  const entry = (await balances(client, [workerId])).get(workerId) || { advances: [] };
  let written = 0;
  for (const part of allocate(amountCentavos, entry.advances)) {
    // eslint-disable-next-line no-await-in-loop
    const r = await client.query(
      `INSERT INTO cash_advance_ledger (workerId, caId, kind, amountCentavos, payslipLineId, reason, createdBy)
       VALUES ($1, $2, 'deduction', $3, $4, $5, $6)
       ON CONFLICT (payslipLineId, COALESCE(caId, '00000000-0000-0000-0000-000000000000'::uuid)) WHERE kind = 'deduction' AND payslipLineId IS NOT NULL DO NOTHING`,
      [workerId, part.caId, -part.amountCentavos, payslipLineId, reason || "Deducted from payslip", actorId || null]
    );
    written += r.rowCount;
  }
  return written;
}

module.exports = { balances, balance, plannedDeduction, applyFloor, allocate, writeDeductions };
