// A2: site visits (check-in + crew sheet). Pure parse tests, then the real routes against the local database
// inside one rolled-back transaction (skipped without DATABASE_URL). Workers are "Worker A", "Worker B", ...
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const express = require("express");
const { Client } = require("pg");

function stub(relative, exports) {
  const file = require.resolve(relative);
  require.cache[file] = { id: file, filename: file, loaded: true, exports };
}

const P = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const W = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const key = (n = 1, project = P) => `attendance/${project}/2026-12-01/00000000-0000-4000-8000-00000000000${n}.jpg`;
const ago = (minutes) => new Date(Date.now() - minutes * 60000).toISOString();
const manilaDay = (d) => new Date(d.getTime() + 8 * 3600000).toISOString().slice(0, 10);
const dayBefore = (day) => { const d = new Date(`${day}T00:00:00Z`); d.setUTCDate(d.getUTCDate() - 1); return d.toISOString().slice(0, 10); };

// ---------- pure: parseVisit ----------
const { parseVisit, checkinIdFor } = require("../src/lib/siteVisit");
const goodDay = (over = {}) => ({
  clientSubmissionId: "11111111-1111-4111-8111-111111111111", projectId: P, visit: "EndOfDay", capturedAt: ago(5),
  checkin: { siteStatus: "On Track", summary: "Slab poured" }, photos: [{ photoKey: key(1) }],
  lines: [{ workerId: W, present: true, regularHours: 8, photoKeys: [key(1)] }], ...over,
});

test("parseVisit: a good End of day visit; lateMinutes defaults to 0; the check-in id is made from the visit id", () => {
  const v = parseVisit(goodDay());
  assert.equal(v.visit, "EndOfDay");
  assert.equal(v.lines[0].lateMinutes, 0);
  assert.equal(v.lines[0].regularHours, 8);
  assert.equal(v.checkinInput.slot, "EndOfDay");
  assert.equal(v.checkinInput.clientSubmissionId, checkinIdFor(v.clientSubmissionId));
  assert.notEqual(v.checkinInput.clientSubmissionId, v.clientSubmissionId);
});

test("parseVisit: each visit kind only takes the hours it should", () => {
  const withLine = (visit, line, extra = {}) => goodDay({ visit, lines: [{ workerId: W, present: true, photoKeys: [key(1)], ...line }], ...extra });
  assert.throws(() => parseVisit(withLine("Morning", { regularHours: 8 })), /only ticks who is present/);
  assert.throws(() => parseVisit(withLine("Midday", { lateMinutes: 10 })), /only ticks who is present/);
  assert.doesNotThrow(() => parseVisit(withLine("Morning", {})));
  assert.throws(() => parseVisit(withLine("EndOfDay", {})), (e) => e.code === "HOURS_REQUIRED");
  assert.throws(() => parseVisit(withLine("EndOfDay", { regularHours: 25 })), /between 0 and 24/);
  assert.throws(() => parseVisit(withLine("EndOfDay", { regularHours: 8.123 })), /2 decimals/);
  assert.throws(() => parseVisit(withLine("EndOfDay", { regularHours: 8, lateMinutes: 601 })), /0 to 600/);
  assert.throws(() => parseVisit(withLine("EndOfDay", { regularHours: 8, otHours: 1 })), /OT visit/);
  const ot = { visit: "OT", checkin: undefined };
  assert.throws(() => parseVisit(withLine("OT", {}, ot)), (e) => e.code === "HOURS_REQUIRED");
  assert.throws(() => parseVisit(withLine("OT", { otHours: 0 }, ot)), /between 0.01 and 24/);
  assert.throws(() => parseVisit(withLine("OT", { otHours: 2, regularHours: 8 }, ot)), /only records overtime/);
  assert.equal(parseVisit(withLine("OT", { otHours: 2.5 }, ot)).lines[0].otHours, 2.5);
  assert.throws(() => parseVisit(goodDay({ lines: [{ workerId: W, present: false, regularHours: 8 }] })), /not there has no hours/);
});

test("parseVisit: OT has no check-in, the others need one", () => {
  assert.throws(() => parseVisit(goodDay({ visit: "OT", lines: [{ workerId: W, present: true, otHours: 1, photoKeys: [] }], photos: [] })), /no progress check-in/);
  assert.throws(() => parseVisit(goodDay({ checkin: undefined })), /checkin is required/);
  assert.throws(() => parseVisit(goodDay({ checkin: { siteStatus: "On Track" } })), /summary/);
});

test("parseVisit: photo keys must belong to this project's visit uploads, once each, and lines may only tag listed photos", () => {
  assert.throws(() => parseVisit(goodDay({ photos: [{ photoKey: key(1, W) }] })), (e) => e.code === "MISSING_PHOTO");
  assert.throws(() => parseVisit(goodDay({ photos: [{ photoKey: "checkins/x/y.jpg" }] })), (e) => e.code === "MISSING_PHOTO");
  assert.throws(() => parseVisit(goodDay({ photos: [{ photoKey: key(1) }, { photoKey: key(1) }] })), /listed twice/);
  assert.throws(() => parseVisit(goodDay({ lines: [{ workerId: W, present: true, regularHours: 8, photoKeys: [key(2)] }] })), /photos of this visit/);
  assert.throws(() => parseVisit(goodDay({ lines: [{ workerId: W, present: true, regularHours: 8, photoKeys: [key(1)] }, { workerId: W, present: false }] })), /listed twice/);
  assert.throws(() => parseVisit(goodDay({ lines: [] })), /lines must list/);
});

test("parseVisit: workDate is the capture day, or the day before for an OT visit only", () => {
  const today = manilaDay(new Date());
  const yesterday = dayBefore(today);
  const ot = (workDate, extra = {}) => goodDay({ visit: "OT", checkin: undefined, workDate, photos: [], lines: [{ workerId: W, present: true, otHours: 2 }], ...extra });
  assert.equal(parseVisit(ot(yesterday)).previousDay, true);
  assert.equal(parseVisit(ot(today)).previousDay, false);
  assert.throws(() => parseVisit(ot(dayBefore(yesterday))), (e) => e.code === "WORK_DATE_NOT_ALLOWED");
  assert.throws(() => parseVisit(goodDay({ workDate: yesterday })), (e) => e.code === "WORK_DATE_NOT_ALLOWED");
  assert.throws(() => parseVisit(ot("2026-13-40")), /YYYY-MM-DD/);
  assert.throws(() => parseVisit(goodDay({ capturedAt: new Date(Date.now() + 3600000).toISOString() })), /future/);
  assert.throws(() => parseVisit(goodDay({ capturedAt: new Date(Date.now() - 80 * 3600000).toISOString() })), (e) => e.code === "TOO_OLD");
  assert.throws(() => parseVisit(goodDay({ visit: "Night" })), /visit must be one of/);
});

// ---------- database ----------
const run = process.env.DATABASE_URL ? test : test.skip;
let db; let server; let me; let ids; let n = 0;

async function listen() {
  stub("../src/lib/db", {
    query: (t, p) => db.query(t, p),
    withTransaction: async (fn) => {
      await db.query("SAVEPOINT tx");
      try { const r = await fn(db); await db.query("RELEASE SAVEPOINT tx"); return r; }
      catch (e) { await db.query("ROLLBACK TO SAVEPOINT tx"); throw e; }
    },
  });
  stub("../src/middleware/auth", { requireAuth: (req, _res, next) => { req.user = me; next(); } });
  stub("../src/lib/r2", {
    uploadBuffer: async () => "https://r2.test/x", keyFromPublicUrl: (u) => u, objectExists: async () => true,
    getSignedReadUrl: async (k) => `https://signed.test/${k}?sig=1`, getSignedReadUrlFromPublicUrl: async () => null,
  });
  for (const m of ["../src/lib/dailyCheckin", "../src/lib/siteVisit", "../src/routes/visits"]) delete require.cache[require.resolve(m)];
  const app = express();
  app.use(express.json());
  app.use("/api/visits", require("../src/routes/visits"));
  app.use((err, _req, res, _next) => res.status(err.status || 500).json({ error: err.message, details: err.details }));
  return new Promise((r) => { const s = http.createServer(app).listen(0, () => r(s)); });
}
async function call(method, url, body, as) {
  if (as) me = as;
  const res = await fetch(`http://127.0.0.1:${server.address().port}/api/visits${url}`, {
    method, headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}
const count = async (table) => (await db.query(`SELECT COUNT(*)::int AS n FROM ${table}`)).rows[0].n;
const cid = () => db.query("SELECT gen_random_uuid() AS id").then((r) => r.rows[0].id);

/** A project with its own Site Manager and PM, and three workers (the first two assigned to it). */
async function fresh(label) {
  n += 1;
  const user = async (name, role) => (await db.query(
    "INSERT INTO users (name, fullname, email, supabaseUserId, role, status) VALUES ($1, $2, $3, gen_random_uuid(), $4, 'Active') RETURNING userId",
    [`${name}.${label}`, `${name} ${label}`, `${name}.${label}.${n}.a2test@gmail.com`.toLowerCase(), role])).rows[0].userid;
  const sm = await user("sm", "Site Manager");
  const pm = await user("pm", "Project Manager");
  const project = (await db.query(
    `INSERT INTO projects (name, clientName, startDate, budget, status, projectManagerId, siteManagerId, createdBy)
     VALUES ($1, 'Client', '2026-01-01', 1000, 'Active', $2, $3, $2) RETURNING projectId`, [`Project ${label}`, pm, sm])).rows[0].projectid;
  const worker = async (name, assign = true) => {
    const id = (await db.query("INSERT INTO workers (fullName, createdBy) VALUES ($1, $2) RETURNING workerId", [`${name} ${label}`, ids.hr])).rows[0].workerid;
    await db.query("INSERT INTO employment_stints (workerId, payGroup, startDate) VALUES ($1, 'site', '2026-01-01')", [id]);
    if (assign) await db.query("INSERT INTO worker_assignments (workerId, projectId, fromDate) VALUES ($1, $2, '2026-01-01')", [id, project]);
    return id;
  };
  const f = { sm, pm, project, a: await worker("Worker A"), b: await worker("Worker B"), c: await worker("Worker C", false), as: { id: sm, role: "Site Manager", name: "SM" } };
  f.key = (i = 1) => `attendance/${project}/2026-12-01/00000000-0000-4000-8000-00000000000${i}.jpg`;
  return f;
}
async function visit(f, over = {}) {
  return {
    clientSubmissionId: await cid(), projectId: f.project, visit: "EndOfDay", capturedAt: ago(1),
    checkin: { siteStatus: "On Track", summary: "Work done" }, photos: [{ photoKey: f.key(1) }],
    lines: [{ workerId: f.a, present: true, regularHours: 8, photoKeys: [f.key(1)] }], ...over,
  };
}

run("setup", async () => {
  db = new Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  await db.query("BEGIN");
  const user = async (name, role) => (await db.query(
    "INSERT INTO users (name, fullname, email, supabaseUserId, role, status) VALUES ($1, $2, $3, gen_random_uuid(), $4, 'Active') RETURNING userId",
    [name, `${name} full`, `${name}.a2base@gmail.com`, role])).rows[0].userid;
  ids = { hr: await user("hr.a2", "HR & Payroll Officer"), gm: await user("gm.a2", "General Manager") };
  server = await listen();
});

run("End of day visit: the check-in and the sheet are saved together; a worker not assigned here is flagged, not refused", async () => {
  const f = await fresh("eod");
  const before = { c: await count("daily_progress_checkins"), s: await count("attendance_sheets") };
  const body = await visit(f, {
    photos: [{ photoKey: f.key(1) }, { photoKey: f.key(2) }],
    lines: [
      { workerId: f.a, present: true, regularHours: 8, lateMinutes: 30, photoKeys: [f.key(1)] },
      { workerId: f.c, present: true, regularHours: 4, photoKeys: [f.key(1), f.key(2)] },
      { workerId: f.b, present: false },
    ],
  });
  const res = await call("POST", "/", body, f.as);
  assert.equal(res.status, 201, JSON.stringify(res.body));
  assert.equal(await count("daily_progress_checkins"), before.c + 1);
  assert.equal(await count("attendance_sheets"), before.s + 1);
  const byWorker = Object.fromEntries(res.body.lines.map((l) => [l.workerId, l]));
  assert.equal(byWorker[f.a].lateMinutes, 30);
  assert.equal(byWorker[f.c].notAssignedHere, true);
  assert.equal(byWorker[f.a].notAssignedHere, false);
  assert.equal(byWorker[f.b].present, false);
  const ck = (await db.query("SELECT slot FROM daily_progress_checkins WHERE checkinId = $1", [res.body.checkinId])).rows[0];
  assert.equal(ck.slot, "EndOfDay");
  const tags = (await db.query("SELECT COUNT(*)::int AS n FROM attendance_photo_tags t JOIN attendance_sheet_photos p ON p.photoId = t.photoId WHERE p.sheetId = $1", [res.body.sheetId])).rows[0].n;
  assert.equal(tags, 3);
});

run("only the project's own Site Manager can record; PM, GM and HR are 403; a closed project is refused", async () => {
  const f = await fresh("own");
  const other = await fresh("own2");
  assert.equal((await call("POST", "/", await visit(f), other.as)).status, 403);
  for (const role of ["Project Manager", "General Manager", "HR & Payroll Officer", "Purchaser", "System Administrator"]) {
    assert.equal((await call("POST", "/", await visit(f), { id: f.pm, role })).status, 403, role);
  }
  await db.query("UPDATE projects SET status = 'Suspended' WHERE projectId = $1", [f.project]);
  const res = await call("POST", "/", await visit(f), f.as);
  assert.equal(res.status, 409);
  assert.equal(res.body.details.code, "PROJECT_NOT_ACTIVE");
});

run("a worker not employed that day is refused with their name; a separated worker too", async () => {
  const f = await fresh("emp");
  const gone = (await db.query("INSERT INTO workers (fullName, createdBy) VALUES ('Worker Gone', $1) RETURNING workerId", [ids.hr])).rows[0].workerid;
  await db.query("INSERT INTO employment_stints (workerId, payGroup, startDate, endDate, separationReason) VALUES ($1, 'site', '2026-01-01', '2026-02-01', 'Resigned')", [gone]);
  const before = await count("attendance_sheets");
  const res = await call("POST", "/", await visit(f, { lines: [{ workerId: gone, present: true, regularHours: 8, photoKeys: [f.key(1)] }] }), f.as);
  assert.equal(res.status, 422, JSON.stringify(res.body));
  assert.match(res.body.error, /Worker Gone/);
  assert.equal(await count("attendance_sheets"), before);
  assert.equal((await call("POST", "/", await visit(f, { lines: [{ workerId: W, present: true, regularHours: 8, photoKeys: [f.key(1)] }] }), f.as)).status, 422);
});

run("every present worker must be in a photo (422 naming them); nothing is saved", async () => {
  const f = await fresh("tag");
  const before = { c: await count("daily_progress_checkins"), s: await count("attendance_sheets") };
  const res = await call("POST", "/", await visit(f, { lines: [{ workerId: f.a, present: true, regularHours: 8, photoKeys: [] }] }), f.as);
  assert.equal(res.status, 422, JSON.stringify(res.body));
  assert.equal(res.body.details.code, "WORKER_NOT_IN_PHOTO");
  assert.match(res.body.error, /Worker A/);
  assert.equal(await count("attendance_sheets"), before.s);
  assert.equal(await count("daily_progress_checkins"), before.c);
});

run("the photo limit comes from the payroll setting", async () => {
  const f = await fresh("lim");
  await db.query(`INSERT INTO system_settings (settingKey, settingValue, updatedAt) VALUES ('attendance_photo_limit', '1', NOW())
                  ON CONFLICT (settingKey) DO UPDATE SET settingValue = '1'`);
  const res = await call("POST", "/", await visit(f, { photos: [{ photoKey: f.key(1) }, { photoKey: f.key(2) }] }), f.as);
  assert.equal(res.status, 400);
  assert.equal(res.body.details.code, "TOO_MANY_PHOTOS");
  await db.query("DELETE FROM system_settings WHERE settingKey = 'attendance_photo_limit'");
});

run("GET /config gives the Site Manager the visit limits (photos and hours); nobody else", async () => {
  const f = await fresh("cfg");
  const res = await call("GET", "/config", null, f.as);
  assert.equal(res.status, 200);
  assert.deepEqual(Object.keys(res.body).sort(), ["otCapHours", "photoLimit", "regularHours"]);
  assert.ok(res.body.photoLimit >= 1 && res.body.regularHours > 0);
  assert.equal((await call("GET", "/config", null, { id: f.pm, role: "Project Manager" })).status, 403);
});

run("a photo key from another project is refused", async () => {
  const f = await fresh("pk");
  const other = await fresh("pk2");
  const res = await call("POST", "/", await visit(f, { photos: [{ photoKey: other.key(1) }], lines: [{ workerId: f.a, present: true, regularHours: 8, photoKeys: [other.key(1)] }] }), f.as);
  assert.equal(res.status, 400);
  assert.equal(res.body.details.code, "MISSING_PHOTO");
});

run("OT entered the next morning for yesterday is allowed without a photo and flagged noOtPhoto; two days back is refused", async () => {
  const f = await fresh("ot");
  const today = manilaDay(new Date());
  const yesterday = dayBefore(today);
  const ot = async (workDate, lines) => ({ clientSubmissionId: await cid(), projectId: f.project, visit: "OT", capturedAt: ago(1), workDate, photos: [], lines });
  const res = await call("POST", "/", await ot(yesterday, [{ workerId: f.a, present: true, otHours: 2 }]), f.as);
  assert.equal(res.status, 201, JSON.stringify(res.body));
  assert.equal(res.body.visit, "OT");
  assert.equal(res.body.checkinId, null);
  assert.equal(res.body.workDate, yesterday);
  assert.equal(res.body.lines[0].noOtPhoto, true);
  assert.ok(res.body.flags.includes("ot_previous_day"));
  assert.equal((await call("POST", "/", await ot(dayBefore(yesterday), [{ workerId: f.a, present: true, otHours: 2 }]), f.as)).status, 400);
  // The same evening, OT needs a photo like everything else.
  const noPhoto = await call("POST", "/", await ot(today, [{ workerId: f.a, present: true, otHours: 2 }]), f.as);
  assert.equal(noPhoto.status, 422);
  const withPhoto = await call("POST", "/", { ...(await ot(today, [{ workerId: f.a, present: true, otHours: 2, photoKeys: [f.key(1)] }])), photos: [{ photoKey: f.key(1) }] }, f.as);
  assert.equal(withPhoto.status, 201, JSON.stringify(withPhoto.body));
  assert.equal(withPhoto.body.lines[0].noOtPhoto, false);
});

run("clock: a turned-back phone clock and a long sync delay are flagged, never refused", async () => {
  const f = await fresh("clk");
  const res = await call("POST", "/", await visit(f, { capturedAt: ago(40), lastServerSeenAt: ago(2) }), f.as);
  assert.equal(res.status, 201, JSON.stringify(res.body));
  assert.equal(res.body.clockSuspect, true);
  assert.ok(res.body.flags.includes("clock_suspect"));
  assert.ok(res.body.flags.includes("late_sync"));
  assert.ok(res.body.syncDelayMinutes >= 39 && res.body.syncDelayMinutes <= 42, String(res.body.syncDelayMinutes));
  const f2 = await fresh("clk2");
  const ok = await call("POST", "/", await visit(f2, { capturedAt: ago(1), lastServerSeenAt: ago(5) }), f2.as);
  assert.equal(ok.body.clockSuspect, false);
  assert.deepEqual(ok.body.flags, []);
  const stored = (await db.query("SELECT clockSuspect FROM daily_progress_checkins WHERE checkinId = $1", [res.body.checkinId])).rows[0];
  assert.equal(stored.clocksuspect, true);
});

run("double-pay guard: hours across two sites over the limit are kept but flagged for HR; both Site Managers and HR are told", async () => {
  const a = await fresh("dpA");
  const b = await fresh("dpB");
  // Worker A of project A also shows up at project B the same day.
  const shared = a.a;
  const first = await call("POST", "/", await visit(a, { lines: [{ workerId: shared, present: true, regularHours: 8, photoKeys: [a.key(1)] }] }), a.as);
  assert.equal(first.body.lines[0].status, "counted");
  const ot = await call("POST", "/", {
    clientSubmissionId: await cid(), projectId: a.project, visit: "OT", capturedAt: ago(1), photos: [{ photoKey: a.key(1) }],
    lines: [{ workerId: shared, present: true, otHours: 4, photoKeys: [a.key(1)] }],
  }, a.as);
  assert.equal(ot.body.lines[0].status, "counted", "8 regular + 4 overtime is exactly the limit");
  const second = await call("POST", "/", await visit(b, { lines: [{ workerId: shared, present: true, regularHours: 8, photoKeys: [b.key(1)] }] }), b.as);
  assert.equal(second.status, 201, JSON.stringify(second.body));
  assert.equal(second.body.lines[0].status, "needs_review");
  assert.match(second.body.lines[0].reviewReason, /20/);
  const told = (await db.query("SELECT recipientId FROM notifications WHERE type = 'AttendanceNeedsReview' AND relatedEntityId = $1", [second.body.sheetId])).rows.map((r) => r.recipientid);
  assert.ok(told.includes(ids.hr), "HR is told");
  assert.ok(told.includes(a.sm), "the other site's Site Manager is told");
  assert.ok(!told.includes(b.sm), "the person recording already knows");
  const row = (await db.query("SELECT needsHrReview FROM attendance_lines WHERE sheetId = $1", [second.body.sheetId])).rows[0];
  assert.equal(row.needshrreview, true);
});

run("replay: the same clientSubmissionId returns the stored visit (200) and adds nothing; another user gets 409", async () => {
  const f = await fresh("rep");
  const body = await visit(f);
  const first = await call("POST", "/", body, f.as);
  assert.equal(first.status, 201);
  const before = { c: await count("daily_progress_checkins"), s: await count("attendance_sheets"), l: await count("attendance_lines"), p: await count("attendance_sheet_photos") };
  const again = await call("POST", "/", body, f.as);
  assert.equal(again.status, 200);
  assert.equal(again.body.replayed, true);
  assert.equal(again.body.sheetId, first.body.sheetId);
  assert.deepEqual({ c: await count("daily_progress_checkins"), s: await count("attendance_sheets"), l: await count("attendance_lines"), p: await count("attendance_sheet_photos") }, before);
  const other = await fresh("rep2");
  assert.equal((await call("POST", "/", body, other.as)).status, 409);
});

run("a second Morning visit the same day is refused (one per Site Manager, project and day); a failure leaves no half-saved check-in", async () => {
  const f = await fresh("dup");
  const morning = async () => visit(f, { visit: "Morning", lines: [{ workerId: f.a, present: true, photoKeys: [f.key(1)] }] });
  assert.equal((await call("POST", "/", await morning(), f.as)).status, 201);
  const before = { c: await count("daily_progress_checkins"), s: await count("attendance_sheets") };
  const res = await call("POST", "/", await morning(), f.as);
  assert.equal(res.status, 409, JSON.stringify(res.body));
  assert.deepEqual({ c: await count("daily_progress_checkins"), s: await count("attendance_sheets") }, before);
});

run("GET /mine: the Site Manager sees own sheets with hours and status, and nothing about money", async () => {
  const f = await fresh("mine");
  await call("POST", "/", await visit(f), f.as);
  const other = await fresh("mine2");
  await call("POST", "/", await visit(other), other.as);
  const res = await call("GET", "/mine", null, f.as);
  assert.equal(res.status, 200);
  assert.equal(res.body.sheets.length, 1);
  assert.equal(res.body.sheets[0].lines[0].regularHours, 8);
  assert.equal(res.body.sheets[0].lines[0].status, "counted");
  const text = JSON.stringify(res.body).toLowerCase();
  for (const word of ["rate", "peso", "centavo", "amount", "salary", "wage", "payslip"]) assert.ok(!text.includes(word), `response mentions ${word}`);
  const posted = await call("POST", "/", await visit(f, { visit: "Midday", lines: [{ workerId: f.a, present: true, photoKeys: [f.key(1)] }] }), f.as);
  assert.ok(!/rate|peso|centavo/i.test(JSON.stringify(posted.body)));
  assert.equal((await call("GET", "/mine", null, { id: f.pm, role: "Project Manager" })).status, 403);
  assert.equal((await call("GET", "/mine?from=2026-13-01", null, f.as)).status, 400);
});

run("project view: the PM sees only own projects; GM and HR see all; photos come as signed links", async () => {
  const f = await fresh("pv");
  const other = await fresh("pv2");
  const sent = await call("POST", "/", await visit(f), f.as);
  assert.equal(sent.status, 201);
  const mine = await call("GET", `/project/${f.project}`, null, { id: f.pm, role: "Project Manager" });
  assert.equal(mine.status, 200);
  assert.equal(mine.body.sheets.length, 1);
  assert.match(mine.body.sheets[0].photos[0].url, /^https:\/\/signed\.test\//);
  assert.deepEqual(mine.body.sheets[0].photos[0].workerIds, [f.a]);
  assert.equal(mine.body.sheets[0].checkin.summary, "Work done");
  assert.equal((await call("GET", `/project/${f.project}`, null, { id: other.pm, role: "Project Manager" })).status, 403);
  assert.equal((await call("GET", `/project/${f.project}`, null, { id: ids.gm, role: "General Manager" })).status, 200);
  assert.equal((await call("GET", `/project/${f.project}`, null, { id: ids.hr, role: "HR & Payroll Officer" })).status, 200);
  assert.equal((await call("GET", `/project/${f.project}`, null, f.as)).status, 403);
  assert.equal((await call("GET", `/project/${W}`, null, { id: ids.gm, role: "General Manager" })).status, 404);
  assert.ok(!/rate|peso|centavo/i.test(JSON.stringify(mine.body)));
});

test("mondayOf: any day moves back to that week's Monday", () => {
  const { mondayOf } = require("../src/lib/siteVisit");
  assert.equal(mondayOf("2026-12-07"), "2026-12-07");
  assert.equal(mondayOf("2026-12-09"), "2026-12-07");
  assert.equal(mondayOf("2026-12-13"), "2026-12-07"); // Sunday belongs to the week before the next Monday
  assert.equal(mondayOf("2027-01-01"), "2026-12-28");
});

run("grid: the PM sees only own projects, GM and HR see all; cells carry visits, flag counts and the decision; hours only", async () => {
  const f = await fresh("gr");
  const other = await fresh("gr2");
  const sent = await call("POST", "/", await visit(f), f.as);
  assert.equal(sent.status, 201);
  await call("POST", "/", await visit(other), other.as);
  const today = (await db.query("SELECT (NOW() AT TIME ZONE 'Asia/Manila')::date::text AS d")).rows[0].d;
  const pm = { id: f.pm, role: "Project Manager" };
  const mine = await call("GET", `/grid?weekStart=${today}`, null, pm);
  assert.equal(mine.status, 200, JSON.stringify(mine.body));
  assert.deepEqual(mine.body.projects.map((p) => p.projectId), [f.project]);
  assert.equal(mine.body.days.length, 7);
  assert.equal(new Date(`${mine.body.weekStart}T00:00:00Z`).getUTCDay(), 1, "the week starts on a Monday");
  const cell = mine.body.projects[0].cells[today];
  assert.deepEqual(cell.map((c) => [c.visit, c.decision]), [["EndOfDay", null]]);
  assert.ok(Array.isArray(cell[0].flags) && Number.isInteger(cell[0].reviewLines));
  await call("PATCH", `/${sent.body.sheetId}/review`, { decision: "Acknowledged" }, pm);
  assert.equal((await call("GET", `/grid?weekStart=${today}`, null, pm)).body.projects[0].cells[today][0].decision, "Acknowledged");
  const all = (await call("GET", `/grid?weekStart=${today}`, null, { id: ids.gm, role: "General Manager" })).body.projects.map((p) => p.projectId);
  assert.ok(all.includes(f.project) && all.includes(other.project));
  assert.ok((await call("GET", `/grid?weekStart=${today}`, null, { id: ids.hr, role: "HR & Payroll Officer" })).body.projects.some((p) => p.projectId === other.project));
  assert.equal((await call("GET", "/grid", null, f.as)).status, 403, "a Site Manager has no grid");
  assert.equal((await call("GET", "/grid?weekStart=tomorrow", null, pm)).status, 400);
  assert.equal((await call("GET", "/grid?weekStart=2020-01-01", null, pm)).body.projects.every((p) => Object.values(p.cells).every((c) => c.length === 0)), true);
  assert.ok(!/rate|peso|centavo/i.test(JSON.stringify(mine.body)));
});

run("project crew: the PM of the project, GM and HR read names and positions; no pay; another PM and a Site Manager are refused", async () => {
  const f = await fresh("pc");
  const other = await fresh("pc2");
  const mine = await call("GET", `/project/${f.project}/crew`, null, { id: f.pm, role: "Project Manager" });
  assert.equal(mine.status, 200, JSON.stringify(mine.body));
  assert.deepEqual(mine.body.crew.map((c) => c.fullName).sort(), ["Worker A pc", "Worker B pc"]);
  assert.ok(!/rate|peso|centavo/i.test(JSON.stringify(mine.body)));
  assert.equal((await call("GET", `/project/${f.project}/crew`, null, { id: other.pm, role: "Project Manager" })).status, 403);
  assert.equal((await call("GET", `/project/${f.project}/crew`, null, { id: ids.hr, role: "HR & Payroll Officer" })).status, 200);
  assert.equal((await call("GET", `/project/${f.project}/crew`, null, f.as)).status, 403);
});

run("review: only the project's PM; Flagged needs a comment, tells the Site Manager and is audited", async () => {
  const f = await fresh("rv");
  const other = await fresh("rv2");
  const sent = await call("POST", "/", await visit(f), f.as);
  const url = `/${sent.body.sheetId}/review`;
  const pm = { id: f.pm, role: "Project Manager" };
  assert.equal((await call("PATCH", url, { decision: "Acknowledged" }, { id: other.pm, role: "Project Manager" })).status, 403);
  assert.equal((await call("PATCH", url, { decision: "Acknowledged" }, { id: ids.gm, role: "General Manager" })).status, 403);
  assert.equal((await call("PATCH", url, { decision: "Flagged" }, pm)).status, 400);
  assert.equal((await call("PATCH", url, { decision: "Maybe" }, pm)).status, 400);
  assert.equal((await call("PATCH", url, { decision: "Acknowledged" }, pm)).status, 200);
  const flagged = await call("PATCH", url, { decision: "Flagged", comment: "Worker B was not on site" }, pm);
  assert.equal(flagged.status, 200);
  assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM attendance_reviews WHERE sheetId = $1", [sent.body.sheetId])).rows[0].n, 1);
  const note = (await db.query("SELECT recipientId, message FROM notifications WHERE type = 'AttendanceFlagged' AND relatedEntityId = $1", [sent.body.sheetId])).rows;
  assert.equal(note.length, 1);
  assert.equal(note[0].recipientid, f.sm);
  const audits = (await db.query("SELECT oldValue, newValue, reason FROM audit_events WHERE entityId = $1 AND action = 'attendance_reviewed' ORDER BY oldValue NULLS FIRST", [sent.body.sheetId])).rows;
  assert.deepEqual(audits.map((a) => [a.oldvalue, a.newvalue]), [[null, "Acknowledged"], ["Acknowledged", "Flagged"]]);
  assert.equal(audits[1].reason, "Worker B was not on site");
  assert.equal((await call("PATCH", `/${W}/review`, { decision: "Acknowledged" }, pm)).status, 404);
  assert.equal((await call("PATCH", "/not-an-id/review", { decision: "Acknowledged" }, pm)).status, 404);
});

run("teardown", async () => { server.close(); await db.query("ROLLBACK"); await db.end(); });
