// A1: the attendance tables: every constraint and the insert-only triggers, against the local database.
// One transaction rolled back at the end. Skipped without DATABASE_URL.
const test = require("node:test");
const assert = require("node:assert/strict");
const { Client } = require("pg");

const run = process.env.DATABASE_URL ? test : test.skip;
let db; let ids; let n = 0;

// A statement that must fail: run it inside a savepoint so the transaction stays usable.
async function refused(sql, params, pattern) {
  await db.query("SAVEPOINT s");
  try {
    await db.query(sql, params);
  } catch (err) {
    await db.query("ROLLBACK TO SAVEPOINT s");
    if (pattern) assert.match(`${err.message} ${err.constraint || ""}`, pattern);
    return err;
  }
  await db.query("ROLLBACK TO SAVEPOINT s");
  assert.fail(`expected the database to refuse: ${sql}`);
}

const uuid = () => db.query("SELECT gen_random_uuid() AS id").then((r) => r.rows[0].id);

async function sheet(visit = "EndOfDay", over = {}) {
  n += 1;
  let checkinId = over.checkinId;
  if (checkinId === undefined && visit !== "OT") {
    checkinId = (await db.query(
      `INSERT INTO daily_progress_checkins (clientSubmissionId, projectId, submittedBy, checkinDate, slot, capturedAt, siteStatus, summary)
       VALUES (gen_random_uuid(), $1, $2, '2025-01-01'::date + $3::int, $4, '2026-03-02 09:00', 'On Track', 'ok') RETURNING checkinId`,
      [ids.project, ids.sm, n, visit]
    )).rows[0].checkinid;
  }
  const r = await db.query(
    `INSERT INTO attendance_sheets (clientSubmissionId, projectId, recordedBy, workDate, visit, checkinId, capturedAt)
     VALUES (gen_random_uuid(), $1, $2, COALESCE($3::date, '2026-04-01'::date + $4::int), $5, $6, '2026-04-01 09:00') RETURNING sheetId`,
    [ids.project, ids.sm, over.workDate || null, n, visit, checkinId || null]
  );
  return r.rows[0].sheetid;
}
const line = (sheetId, workerId, extra = "") =>
  db.query(`INSERT INTO attendance_lines (sheetId, workerId, present ${extra ? `, ${extra.cols}` : ""}) VALUES ($1, $2, TRUE ${extra ? `, ${extra.vals}` : ""})`, [sheetId, workerId]);

run("setup", async () => {
  db = new Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  await db.query("BEGIN");
  const user = async (name, role) => (await db.query(
    "INSERT INTO users (name, fullname, email, supabaseUserId, role, status) VALUES ($1, $2, $3, gen_random_uuid(), $4, 'Active') RETURNING userId",
    [name, `${name} full`, `${name}.a1test@gmail.com`, role])).rows[0].userid;
  const gm = await user("gm.a1", "General Manager");
  const sm = await user("sm.a1", "Site Manager");
  const project = (await db.query(
    `INSERT INTO projects (name, clientName, startDate, budget, status, projectManagerId, siteManagerId, createdBy)
     VALUES ('A1 project', 'Client', '2026-01-01', 1000, 'Active', $1, $2, $1) RETURNING projectId`, [gm, sm])).rows[0].projectid;
  const worker = async (name) => (await db.query("INSERT INTO workers (fullName, createdBy) VALUES ($1, $2) RETURNING workerId", [name, gm])).rows[0].workerid;
  ids = { gm, sm, project, w1: await worker("Worker A"), w2: await worker("Worker B") };
});

run("a day visit needs its check-in; an OT visit must not have one", async () => {
  await refused(
    `INSERT INTO attendance_sheets (clientSubmissionId, projectId, recordedBy, workDate, visit, capturedAt)
     VALUES (gen_random_uuid(), $1, $2, '2026-04-01', 'Morning', NOW())`, [ids.project, ids.sm], /attendance_sheets_checkin_check/);
  const checkin = (await db.query(
    `INSERT INTO daily_progress_checkins (clientSubmissionId, projectId, submittedBy, checkinDate, slot, capturedAt, siteStatus, summary)
     VALUES (gen_random_uuid(), $1, $2, '2026-03-09', 'Midday', NOW(), 'On Track', 'ok') RETURNING checkinId`, [ids.project, ids.sm])).rows[0].checkinid;
  await refused(
    `INSERT INTO attendance_sheets (clientSubmissionId, projectId, recordedBy, workDate, visit, checkinId, capturedAt)
     VALUES (gen_random_uuid(), $1, $2, '2026-04-01', 'OT', $3, NOW())`, [ids.project, ids.sm, checkin], /attendance_sheets_checkin_check/);
  assert.ok(await sheet("OT"));
  assert.ok(await sheet("Morning"));
});

run("visit must be one of the four; a check-in can belong to only one sheet", async () => {
  await refused(
    `INSERT INTO attendance_sheets (clientSubmissionId, projectId, recordedBy, workDate, visit, capturedAt)
     VALUES (gen_random_uuid(), $1, $2, '2026-04-01', 'Night', NOW())`, [ids.project, ids.sm], /visit|check/i);
  const s = await sheet("Midday");
  const checkinId = (await db.query("SELECT checkinId FROM attendance_sheets WHERE sheetId = $1", [s])).rows[0].checkinid;
  await refused(
    `INSERT INTO attendance_sheets (clientSubmissionId, projectId, recordedBy, workDate, visit, checkinId, capturedAt)
     VALUES (gen_random_uuid(), $1, $2, '2026-05-01', 'Midday', $3, NOW())`, [ids.project, ids.sm, checkinId], /checkinid|unique/i);
});

run("clientSubmissionId is unique, so a replay cannot add a second sheet", async () => {
  const cid = await uuid();
  const checkin = async () => (await db.query(
    `INSERT INTO daily_progress_checkins (clientSubmissionId, projectId, submittedBy, checkinDate, slot, capturedAt, siteStatus, summary)
     VALUES (gen_random_uuid(), $1, $2, '2026-06-01', 'Morning', NOW(), 'On Track', 'ok') ON CONFLICT DO NOTHING RETURNING checkinId`, [ids.project, ids.sm])).rows[0]?.checkinid;
  await db.query(`INSERT INTO attendance_sheets (clientSubmissionId, projectId, recordedBy, workDate, visit, capturedAt) VALUES ($1, $2, $3, '2026-06-01', 'OT', NOW())`, [cid, ids.project, ids.sm]);
  await refused(`INSERT INTO attendance_sheets (clientSubmissionId, projectId, recordedBy, workDate, visit, capturedAt) VALUES ($1, $2, $3, '2026-06-02', 'OT', NOW())`, [cid, ids.project, ids.sm], /clientsubmissionid|unique/i);
  void checkin;
});

run("one Morning/Midday/EndOfDay sheet per Site Manager, project and day; OT visits may repeat", async () => {
  await sheet("Morning", { workDate: "2026-07-01" });
  const second = await db.query(
    `INSERT INTO daily_progress_checkins (clientSubmissionId, projectId, submittedBy, checkinDate, slot, capturedAt, siteStatus, summary)
     VALUES (gen_random_uuid(), $1, $2, '2026-07-02', 'Morning', NOW(), 'On Track', 'ok') RETURNING checkinId`, [ids.project, ids.sm]);
  await refused(
    `INSERT INTO attendance_sheets (clientSubmissionId, projectId, recordedBy, workDate, visit, checkinId, capturedAt)
     VALUES (gen_random_uuid(), $1, $2, '2026-07-01', 'Morning', $3, NOW())`, [ids.project, ids.sm, second.rows[0].checkinid], /uq_attendance_sheets_one_visit/);
  await sheet("OT", { workDate: "2026-07-01" });
  await sheet("OT", { workDate: "2026-07-01" });
});

run("lines: one per worker per sheet; hours 0-24; late 0-600; absent has no hours; review needs a reason", async () => {
  const s = await sheet("EndOfDay");
  await line(s, ids.w1, { cols: "regularHours, otHours, lateMinutes", vals: "8, 2, 30" });
  await refused(`INSERT INTO attendance_lines (sheetId, workerId, present) VALUES ($1, $2, TRUE)`, [s, ids.w1], /attendance_lines_one_per_worker/);
  const s2 = await sheet("EndOfDay");
  for (const [cols, vals, name] of [
    ["regularHours", "-1", "regular_check"], ["regularHours", "24.5", "regular_check"], ["otHours", "-0.5", "ot_check"],
    ["otHours", "25", "ot_check"], ["lateMinutes", "-1", "late_check"], ["lateMinutes", "601", "late_check"],
  ]) await refused(`INSERT INTO attendance_lines (sheetId, workerId, present, ${cols}) VALUES ($1, $2, TRUE, ${vals})`, [s2, ids.w2], new RegExp(`attendance_lines_${name}`));
  await refused(`INSERT INTO attendance_lines (sheetId, workerId, present, regularHours) VALUES ($1, $2, FALSE, 8)`, [s2, ids.w2], /attendance_lines_absent_check/);
  await refused(`INSERT INTO attendance_lines (sheetId, workerId, present, needsHrReview) VALUES ($1, $2, TRUE, TRUE)`, [s2, ids.w2], /attendance_lines_review_reason_check/);
  await db.query(`INSERT INTO attendance_lines (sheetId, workerId, present, regularHours, otHours, lateMinutes) VALUES ($1, $2, TRUE, 24, 24, 600)`, [s2, ids.w2]);
  const stored = (await db.query("SELECT regularHours, otHours FROM attendance_lines WHERE sheetId = $1", [s2])).rows[0];
  assert.equal(stored.regularhours, "24.00");
});

run("photos and tags: a tag needs a photo and a worker; one tag per worker per photo", async () => {
  const s = await sheet("EndOfDay");
  const photo = (await db.query("INSERT INTO attendance_sheet_photos (sheetId, photoKey) VALUES ($1, 'attendance/x/1.jpg') RETURNING photoId", [s])).rows[0].photoid;
  await db.query("INSERT INTO attendance_photo_tags (photoId, workerId) VALUES ($1, $2)", [photo, ids.w1]);
  await refused("INSERT INTO attendance_photo_tags (photoId, workerId) VALUES ($1, $2)", [photo, ids.w1], /pkey|unique/i);
  await refused("INSERT INTO attendance_photo_tags (photoId, workerId) VALUES (gen_random_uuid(), $1)", [ids.w2], /foreign key|fkey/i);
  await refused("INSERT INTO attendance_sheet_photos (sheetId, photoKey) VALUES ($1, '  ')", [s], /photokey|check/i);
});

run("reviews: one per sheet; Flagged needs a comment", async () => {
  const s = await sheet("EndOfDay");
  await refused("INSERT INTO attendance_reviews (sheetId, reviewedBy, decision) VALUES ($1, $2, 'Flagged')", [s, ids.gm], /attendance_reviews_flag_comment_check/);
  await refused("INSERT INTO attendance_reviews (sheetId, reviewedBy, decision) VALUES ($1, $2, 'Maybe')", [s, ids.gm], /decision|check/i);
  await db.query("INSERT INTO attendance_reviews (sheetId, reviewedBy, decision) VALUES ($1, $2, 'Acknowledged')", [s, ids.gm]);
  await refused("INSERT INTO attendance_reviews (sheetId, reviewedBy, decision) VALUES ($1, $2, 'Acknowledged')", [s, ids.gm], /unique|sheetid/i);
});

run("insert-only: lines, photos and tags cannot be updated, deleted or truncated", async () => {
  const s = await sheet("EndOfDay");
  await line(s, ids.w1, { cols: "regularHours", vals: "8" });
  const photo = (await db.query("INSERT INTO attendance_sheet_photos (sheetId, photoKey) VALUES ($1, 'attendance/x/2.jpg') RETURNING photoId", [s])).rows[0].photoid;
  await db.query("INSERT INTO attendance_photo_tags (photoId, workerId) VALUES ($1, $2)", [photo, ids.w1]);
  const gone = /insert-only/;
  await refused("UPDATE attendance_lines SET regularHours = 9 WHERE sheetId = $1", [s], gone);
  await refused("DELETE FROM attendance_lines WHERE sheetId = $1", [s], gone);
  await refused("TRUNCATE attendance_lines", [], /insert-only|cannot truncate/); // attendance_corrections (D1) now points at it
  await refused("UPDATE attendance_sheet_photos SET photoKey = 'other' WHERE photoId = $1", [photo], gone);
  await refused("DELETE FROM attendance_sheet_photos WHERE photoId = $1", [photo], gone);
  await refused("TRUNCATE attendance_sheet_photos", [], /insert-only|cannot truncate/);
  await refused("UPDATE attendance_photo_tags SET workerId = $2 WHERE photoId = $1", [photo, ids.w2], gone);
  await refused("DELETE FROM attendance_photo_tags WHERE photoId = $1", [photo], gone);
  await refused("TRUNCATE attendance_photo_tags", [], gone);
});

run("insert-only: a sheet can only get more flags; every other column and a delete are refused", async () => {
  const s = await sheet("EndOfDay");
  await db.query("UPDATE attendance_sheets SET flags = flags || ARRAY['late_sync'] WHERE sheetId = $1", [s]);
  assert.deepEqual((await db.query("SELECT flags FROM attendance_sheets WHERE sheetId = $1", [s])).rows[0].flags, ["late_sync"]);
  const gone = /insert-only/;
  await refused("UPDATE attendance_sheets SET workDate = '2026-01-01' WHERE sheetId = $1", [s], gone);
  await refused("UPDATE attendance_sheets SET clockSuspect = TRUE WHERE sheetId = $1", [s], gone);
  await refused("UPDATE attendance_sheets SET recordedBy = $2 WHERE sheetId = $1", [s, ids.gm], gone);
  await refused("UPDATE attendance_sheets SET flags = flags || ARRAY['x'], syncDelayMinutes = 5 WHERE sheetId = $1", [s], gone);
  await refused("DELETE FROM attendance_sheets WHERE sheetId = $1", [s], gone);
  await refused("TRUNCATE attendance_sheets", [], /insert-only|cannot truncate/);
});

run("the migration is safe to run twice", async () => {
  const sql = require("node:fs").readFileSync(require("node:path").join(__dirname, "../../infra/db/migrations/079_site_attendance.sql"), "utf8");
  await db.query(sql);
  await db.query(sql);
});

run("teardown", async () => { await db.query("ROLLBACK"); await db.end(); });
