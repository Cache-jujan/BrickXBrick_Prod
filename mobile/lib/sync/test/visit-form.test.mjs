// The visit screen's rules (A4): photo tagging and the hours defaults. Run from mobile/:  npm test
import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";

register("./hooks.mjs", import.meta.url);
const f = await import("../visit-form.js");
const { visitProblems } = await import("../site-visit.js");

const A = "worker-a";
const B = "worker-b";
const C = "worker-c";
const crew = (visit) => [f.newRow(A, visit), f.newRow(B, visit), f.newRow(C, visit)];

test("hours defaults: End of day starts at 8 hours and 0 minutes late; Morning, Midday and OT start empty", () => {
  assert.deepEqual(f.newRow(A, "EndOfDay"), { workerId: A, present: false, regularHours: "8", otHours: "", lateMinutes: "0", photoIdx: [] });
  assert.equal(f.newRow(A, "Morning").regularHours, "");
  assert.equal(f.newRow(A, "OT").otHours, "");
  assert.equal(f.newRow(A, "EndOfDay", { regularHours: 9 }).regularHours, "9");
});

test("parseHours and parseMinutes accept typed numbers and refuse the rest", () => {
  assert.equal(f.parseHours("8"), 8);
  assert.equal(f.parseHours("7,5"), 7.5);
  assert.equal(f.parseHours(" 4.25 "), 4.25);
  for (const bad of ["", "abc", "-1", "8.123", "123"]) assert.equal(f.parseHours(bad), null, bad);
  assert.equal(f.parseMinutes("15"), 15);
  for (const bad of ["", "1.5", "-3", "x"]) assert.equal(f.parseMinutes(bad), null, bad);
});

test("tagging: the first photo tags everyone present; one added later tags nobody", () => {
  let rows = f.setPresent(crew("Morning"), A, true, 0);
  rows = f.setPresent(rows, B, true, 0);
  assert.deepEqual(f.needsPhoto(rows), [A, B], "present with no photo yet");
  rows = f.afterPhotoAdded(rows, 0);
  assert.deepEqual(rows.map((r) => r.photoIdx), [[0], [0], []]);
  assert.deepEqual(f.needsPhoto(rows), []);
  rows = f.afterPhotoAdded(rows, 1);
  assert.deepEqual(rows.map((r) => r.photoIdx), [[0], [0], []]);
});

test("someone ticked present after the photos exist starts in photo 1; unticking clears their tags", () => {
  let rows = f.setPresent(crew("Midday"), C, true, 2);
  assert.deepEqual(rows[2].photoIdx, [0]);
  rows = f.setPresent(rows, C, false, 2);
  assert.deepEqual(rows[2].photoIdx, []);
  assert.equal(rows[2].present, false);
});

test("tap a photo to untag and tag; 'Needs a photo' shows for a present worker in no photo", () => {
  let rows = f.setPresent(crew("Morning"), A, true, 2);
  rows = f.toggleTag(rows, A, 1);
  assert.deepEqual(rows[0].photoIdx, [0, 1]);
  rows = f.toggleTag(rows, A, 0);
  rows = f.toggleTag(rows, A, 1);
  assert.deepEqual(f.needsPhoto(rows), [A]);
  rows = f.tagInNewest(rows, A, 3);
  assert.deepEqual(rows[0].photoIdx, [2]);
  assert.deepEqual(f.needsPhoto(rows), []);
});

test("removing a photo drops its tags and renumbers the later ones", () => {
  let rows = f.setPresent(f.setPresent(crew("Morning"), A, true, 3), B, true, 3);
  rows = f.toggleTag(f.toggleTag(rows, A, 1), A, 2);
  rows = f.toggleTag(rows, B, 2);
  rows = f.afterPhotoRemoved(rows, 1);
  assert.deepEqual(rows[0].photoIdx, [0, 1]);
  assert.deepEqual(rows[1].photoIdx, [0, 1]);
  rows = f.afterPhotoRemoved(rows, 0);
  assert.deepEqual(rows[0].photoIdx, [0]);
});

test("Send stays blocked until every present worker is tagged and the required fields are filled", () => {
  const checkin = { siteStatus: "On Track", summary: "Slab poured" };
  const check = (visit, rows, extra = {}) => visitProblems({ projectId: "p", visit, lines: f.buildVisitLines(visit, rows), photoCount: 1, checkin, ...extra });
  let rows = f.setPresent(crew("EndOfDay"), A, true, 0);
  assert.ok(check("EndOfDay", rows).some((p) => /photo/.test(p)), "present but not in a photo");
  rows = f.afterPhotoAdded(rows, 0);
  assert.deepEqual(check("EndOfDay", rows), []);
  rows = rows.map((r) => (r.workerId === A ? { ...r, regularHours: "" } : r));
  assert.ok(check("EndOfDay", rows).some((p) => /hours/.test(p)), "hours of someone present are required");
  // nobody present: no tag is needed
  assert.deepEqual(visitProblems({ projectId: "p", visit: "EndOfDay", lines: f.buildVisitLines("EndOfDay", crew("EndOfDay")), photoCount: 0, checkin }), []);
});

test("a visit where nobody is present needs no tags, and Morning lines carry no hours", () => {
  const lines = f.buildVisitLines("Morning", f.setPresent(crew("Morning"), A, true, 1));
  assert.deepEqual(lines[0], { workerId: A, present: true, photoIdx: [0] });
  assert.deepEqual(lines[1], { workerId: B, present: false, photoIdx: [] });
  assert.equal("regularHours" in lines[0], false);
});

test("End of day lines carry hours and late minutes only for people present; absent people carry none", () => {
  let rows = f.setPresent(f.setPresent(crew("EndOfDay"), A, true, 1), B, true, 1);
  rows = rows.map((r) => (r.workerId === B ? { ...r, regularHours: "4", lateMinutes: "30" } : r));
  const lines = f.buildVisitLines("EndOfDay", rows);
  assert.deepEqual(lines[0], { workerId: A, present: true, photoIdx: [0], regularHours: 8, lateMinutes: 0 });
  assert.deepEqual(lines[1], { workerId: B, present: true, photoIdx: [0], regularHours: 4, lateMinutes: 30 });
  assert.deepEqual(lines[2], { workerId: C, present: false, photoIdx: [] });
});

test("OT lists only the people who worked overtime; yesterday's OT needs no photo", () => {
  let rows = f.setPresent(crew("OT"), A, true, 0);
  rows = rows.map((r) => (r.workerId === A ? { ...r, otHours: "2" } : r));
  const lines = f.buildVisitLines("OT", rows);
  assert.deepEqual(lines, [{ workerId: A, present: true, otHours: 2, photoIdx: [] }]);
  assert.deepEqual(visitProblems({ projectId: "p", visit: "OT", lines, photoCount: 0, previousDay: true }), []);
  assert.ok(visitProblems({ projectId: "p", visit: "OT", lines, photoCount: 0 }).some((p) => /photo/.test(p)));
  assert.equal(f.dayBefore("2026-03-01"), "2026-02-28");
});

test("buildVisitPayload: the check-in answers, the phone time of each photo and the lines; none for OT", () => {
  const rows = f.setPresent(crew("Morning"), A, true, 1);
  const p = f.buildVisitPayload({ visit: "Morning", rows, checkin: { siteStatus: "Delayed", summary: " Rain ", issues: " ", needsPmAction: true }, photoTimes: ["2026-12-01T01:00:00.000Z"] });
  assert.deepEqual(p.checkin, { siteStatus: "Delayed", summary: "Rain", needsPmAction: true });
  assert.deepEqual(p.photoCapturedAt, ["2026-12-01T01:00:00.000Z"]);
  assert.equal(p.lines.length, 3);
  assert.equal("checkin" in f.buildVisitPayload({ visit: "OT", rows, checkin: { siteStatus: "On Track", summary: "x" }, photoTimes: [] }), false);
});
