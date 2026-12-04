// Disputes on the phone (D2): the rules before a dispute is saved, and the shape that goes to the server.
// No React, no database. The server checks everything again (backend/src/lib/disputes.js); this only saves the
// Site Manager a failed round trip. The Site Manager never types an amount: pay and cash advance claims are words.

export const DISPUTE_TYPES = ["Attendance", "Overtime", "Late", "Pay", "CashAdvance"];
export const HOURS_TYPES = ["Attendance", "Overtime", "Late"];
export const MAX_AGE_MS = 72 * 60 * 60 * 1000;

const HOURS = /^\d{1,2}(\.\d{1,2})?$/;

/**
 * What is still missing, in plain words ([] = ready to save).
 * @param {{ workerId: string|null, type: string|null, workDate: string|null, value: string, claim: string }} input
 *   value = the hours, OT hours or late minutes the worker says are right (hours types only)
 * @param {(key: string, values?: Record<string, string|number>) => string} [t]
 */
export function disputeProblems({ workerId, type, workDate, value = "", claim = "" }, t) {
  const say = (key, english, values) => (t ? t(key, values) : english);
  const problems = [];
  if (!workerId) problems.push(say("dsp.p_worker", "Choose the worker."));
  if (!DISPUTE_TYPES.includes(type)) problems.push(say("dsp.p_type", "Choose what the dispute is about."));
  if (HOURS_TYPES.includes(type)) {
    if (!workDate) problems.push(say("dsp.p_day", "Choose the day."));
    const v = String(value).trim();
    if (type === "Late") {
      if (!/^\d{1,3}$/.test(v) || Number(v) > 600) problems.push(say("dsp.p_minutes", "Enter the minutes the worker says it was (0 to 600)."));
    } else if (!HOURS.test(v) || Number(v) > 24) {
      problems.push(say("dsp.p_hours", "Enter the hours the worker says are right (0 to 24)."));
    }
  } else if (!String(claim).trim()) {
    problems.push(say("dsp.p_claim", "Write what the worker says is right."));
  }
  return problems;
}

/**
 * The item for POST /api/sync, once the photo (if any) has a server key. Returns null while the photo key is missing.
 * @param {{ payload: any, photo_path: string|null, server_photo_key: string|null }} row
 */
export function buildDisputeData(row) {
  if (row.photo_path && !row.server_photo_key) return null;
  const p = row.payload || {};
  const value = String(p.value ?? "").trim();
  return {
    workerId: p.workerId,
    type: p.type,
    ...(p.workDate ? { workDate: p.workDate } : {}),
    ...(p.projectId ? { projectId: p.projectId } : {}),
    ...(p.type === "Attendance" ? { claimedHours: value } : {}),
    ...(p.type === "Overtime" ? { claimedOtHours: value } : {}),
    ...(p.type === "Late" ? { claimedLateMinutes: value } : {}),
    ...(String(p.claim ?? "").trim() ? { claim: String(p.claim).trim() } : {}),
    ...(String(p.note ?? "").trim() ? { note: String(p.note).trim() } : {}),
    ...(row.server_photo_key ? { photoKey: row.server_photo_key } : {}),
  };
}

/** True when a dispute is too old for the phone to send (72 hours from when it was saved). */
export const disputeTooOld = (createdAt, now = Date.now()) => now - Date.parse(createdAt) > MAX_AGE_MS;
