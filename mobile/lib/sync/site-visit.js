// Site visits on the phone (A3): the pure rules before a visit is saved, and the shape that goes to the server.
// No React, no database. The server checks everything again (backend/src/lib/siteVisit.js); this only saves the
// Site Manager a failed round trip.
//
// A queued visit is stored as { checkin?, workDate?, lines: [{ workerId, present, regularHours?, otHours?,
// lateMinutes?, photoIdx: [0, 1] }], photoCapturedAt: [...] } plus a list of local photo files. photoIdx points into
// that list. When the photos have been uploaded, buildVisitItem() swaps the numbers for the server's photo keys.

export const VISITS = ["Morning", "Midday", "EndOfDay", "OT"];
export const VISIT_LABEL = { Morning: "Morning", Midday: "Midday", EndOfDay: "End of day", OT: "Overtime" };
export const MAX_AGE_MS = 72 * 60 * 60 * 1000;

const MANILA_MS = 8 * 60 * 60 * 1000;
export const manilaDay = (when = new Date()) => new Date(new Date(when).getTime() + MANILA_MS).toISOString().slice(0, 10);

/**
 * What is still missing, in plain words ([] = ready to save).
 * @param {{ projectId: string|null, visit: string|null, lines: any[], photoCount: number, photoLimit?: number,
 *           checkin?: { siteStatus?: string|null, summary?: string|null }|null, previousDay?: boolean }} input
 * @param {(key: string, values?: Record<string, string|number>) => string} [t]
 */
export function visitProblems({ projectId, visit, lines, photoCount, photoLimit = 10, checkin = null, previousDay = false }, t) {
  const say = (key, english, values) => (t ? t(key, values) : english);
  const problems = [];
  if (!projectId) problems.push(say("sv.p_project", "Choose a project."));
  if (!VISITS.includes(visit)) problems.push(say("sv.p_visit", "Choose the kind of visit."));
  if (visit && visit !== "OT") {
    if (!checkin || !(checkin.summary ?? "").trim()) problems.push(say("sv.p_summary", "Write a short summary of the site."));
    if (!checkin || !checkin.siteStatus) problems.push(say("sv.p_status", "Choose how the site is going."));
  }
  if (!lines || lines.length === 0) problems.push(say("sv.p_crew", "Add the workers of this visit."));
  if (photoCount > photoLimit) problems.push(say("sv.p_photos_max", `Add at most ${photoLimit} photos.`, { max: photoLimit }));
  for (const l of lines || []) {
    if (!l.present) continue;
    if (visit === "EndOfDay" && !(Number.isFinite(l.regularHours) && l.regularHours >= 0 && l.regularHours <= 24)) {
      problems.push(say("sv.p_hours", "Enter the hours of everyone who was present."));
      break;
    }
    if (visit === "OT" && !(Number.isFinite(l.otHours) && l.otHours > 0 && l.otHours <= 24)) {
      problems.push(say("sv.p_ot_hours", "Enter the overtime hours of everyone who was present."));
      break;
    }
  }
  if ((lines || []).some((l) => l.present && (!l.photoIdx || l.photoIdx.length === 0)) && !previousDay) {
    problems.push(say("sv.p_photo_tag", "Everyone who was present must be in at least one photo."));
  }
  return problems;
}

/**
 * The item for POST /api/sync, once every photo has a server key. Returns null while a photo key is missing.
 * @param {{ client_id: string, project_id: string, visit: string, work_date: string, captured_at: string,
 *           payload: any, server_photo_keys: string[], photo_paths: string[] }} row
 */
export function buildVisitData(row) {
  const keys = row.server_photo_keys;
  if (keys.length < row.photo_paths.length) return null;
  const p = row.payload || {};
  const stamps = p.photoCapturedAt || [];
  return {
    projectId: row.project_id,
    visit: row.visit,
    capturedAt: row.captured_at,
    workDate: row.work_date,
    ...(row.visit !== "OT" && p.checkin ? { checkin: p.checkin } : {}),
    photos: keys.map((photoKey, i) => ({ photoKey, ...(stamps[i] ? { capturedAt: stamps[i] } : {}) })),
    lines: (p.lines || []).map((l) => ({
      workerId: l.workerId,
      present: l.present,
      ...(l.regularHours !== undefined && l.regularHours !== null ? { regularHours: l.regularHours } : {}),
      ...(l.otHours !== undefined && l.otHours !== null ? { otHours: l.otHours } : {}),
      ...(l.lateMinutes !== undefined && l.lateMinutes !== null ? { lateMinutes: l.lateMinutes } : {}),
      photoKeys: (l.photoIdx || []).map((i) => keys[i]).filter(Boolean),
    })),
  };
}

/** True when a visit is too old for the server to take (72 hours from the phone time it was captured). */
export const visitTooOld = (capturedAt, now = Date.now()) => now - Date.parse(capturedAt) > MAX_AGE_MS;
