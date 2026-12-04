// The visit screen's rules (A4), with no React and no database so they run under node --test.
// A "row" is one worker on the screen: { workerId, present, regularHours, otHours, lateMinutes, photoIdx }.
// Hours are kept as the text the person typed ("8", "7.5") and turned into numbers by buildVisitPayload().
// The server checks everything again; this only helps the Site Manager earlier.

export const DEFAULT_REGULAR_HOURS = 8;
export const DEFAULT_LATE_MINUTES = 0;

/** A new row for a crew member. End of day starts at the default hours and 0 late minutes; OT starts empty. */
export function newRow(workerId, visit, { regularHours = DEFAULT_REGULAR_HOURS, present = false } = {}) {
  return {
    workerId,
    present,
    regularHours: visit === "EndOfDay" ? String(regularHours) : "",
    otHours: "",
    lateMinutes: visit === "EndOfDay" ? String(DEFAULT_LATE_MINUTES) : "",
    photoIdx: [],
  };
}

/** "8" -> 8, "7.5" -> 7.5, "7,5" -> 7.5, "" or junk -> null. */
export function parseHours(text) {
  const s = String(text ?? "").trim().replace(",", ".");
  if (!/^\d{1,2}(\.\d{1,2})?$/.test(s)) return null;
  return Number(s);
}

/** Whole minutes: "15" -> 15, "" or junk -> null. */
export function parseMinutes(text) {
  const s = String(text ?? "").trim();
  return /^\d{1,4}$/.test(s) ? Number(s) : null;
}

const replaceRow = (rows, workerId, change) => rows.map((r) => (r.workerId === workerId ? { ...r, ...change(r) } : r));

/** Mark a worker present or absent. Someone who becomes present while photos exist starts tagged to the first photo. */
export function setPresent(rows, workerId, present, photoCount) {
  return replaceRow(rows, workerId, (r) => ({
    present,
    photoIdx: present ? (r.photoIdx.length === 0 && photoCount > 0 ? [0] : r.photoIdx) : [],
  }));
}

/** Tag or untag one worker in one photo. */
export function toggleTag(rows, workerId, photo) {
  return replaceRow(rows, workerId, (r) => ({
    photoIdx: r.photoIdx.includes(photo) ? r.photoIdx.filter((i) => i !== photo) : [...r.photoIdx, photo].sort((a, b) => a - b),
  }));
}

/** A photo was just added at index `photo` (the new last one). The very first photo tags everyone present. */
export function afterPhotoAdded(rows, photo) {
  if (photo !== 0) return rows;
  return rows.map((r) => (r.present && r.photoIdx.length === 0 ? { ...r, photoIdx: [0] } : r));
}

/** Photo `photo` was removed: its tags go and later photo numbers shift down by one. */
export function afterPhotoRemoved(rows, photo) {
  return rows.map((r) => ({ ...r, photoIdx: r.photoIdx.filter((i) => i !== photo).map((i) => (i > photo ? i - 1 : i)) }));
}

/** Tag a worker in the newest photo only (the "Needs a photo" button: take their photo, then they are in it). */
export function tagInNewest(rows, workerId, photoCount) {
  return replaceRow(rows, workerId, (r) => (photoCount > 0 && !r.photoIdx.includes(photoCount - 1)
    ? { photoIdx: [...r.photoIdx, photoCount - 1] } : {}));
}

/** The ids of everyone present who is in no photo ("Needs a photo"). */
export function needsPhoto(rows) {
  return rows.filter((r) => r.present && r.photoIdx.length === 0).map((r) => r.workerId);
}

/**
 * The lines for visitProblems() and the queue. Morning and Midday list the crew with their present ticks (no hours);
 * End of day adds the hours of everyone present; OT lists only the people who worked overtime.
 * Text that is not a number becomes undefined, so visitProblems() reports it.
 */
export function buildVisitLines(visit, rows) {
  if (visit === "OT") {
    return rows.filter((r) => r.present).map((r) => ({ workerId: r.workerId, present: true, otHours: parseHours(r.otHours) ?? undefined, photoIdx: r.photoIdx }));
  }
  return rows.map((r) => {
    const line = { workerId: r.workerId, present: r.present, photoIdx: r.present ? r.photoIdx : [] };
    if (visit === "EndOfDay" && r.present) {
      line.regularHours = parseHours(r.regularHours) ?? undefined;
      line.lateMinutes = parseMinutes(r.lateMinutes) ?? DEFAULT_LATE_MINUTES;
    }
    return line;
  });
}

/** The saved payload (db.queueVisit): the check-in answers, the phone time of each photo and the lines. */
export function buildVisitPayload({ visit, rows, checkin, photoTimes }) {
  return {
    ...(visit !== "OT" && checkin ? { checkin: { siteStatus: checkin.siteStatus, summary: (checkin.summary ?? "").trim(), ...(checkin.issues?.trim() ? { issues: checkin.issues.trim() } : {}), ...(checkin.needsPmAction ? { needsPmAction: true } : {}) } } : {}),
    photoCapturedAt: photoTimes,
    lines: buildVisitLines(visit, rows),
  };
}

/** Yesterday (Manila) for the "Record yesterday's OT" choice. */
export function dayBefore(day) {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}
