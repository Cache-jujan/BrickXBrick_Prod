# Session 2 of 5: Workforce screens and site attendance backend

Workforce web pages, masterfile import, attendance tables, the visit rules and the offline queue.

## How to run this session

1. Read CLAUDE.md and PROGRESS.md first. Work on branch `session-2` (create it from the previous session's branch, or from `main` for session 1).
2. Do the items below in this order: W3, W5, A1, A2, A3. One commit per item.
3. If an item is blocked by a missing input or an unclear decision, follow its own instructions (mark it BLOCKED-INPUT or add a default to "Defaults to confirm" in PROGRESS.md) and continue with the next item. Never invent client data.
4. When every item is done, run the recheck at the end of this file before you say the session is finished.

---

## W3

```text
Task W3 - Workforce web screens

(Rules: CLAUDE.md. Background: this item's section in IMPLEMENTATION_PLAN.md.)

How it works today: /api/workforce exists (W2). Read an existing list + detail page pair in frontend/src/pages (for example Projects) and copy its layout, data loading, error display and i18n usage.

What to change:
1. frontend/src/api/workforceApi.js for every W2 endpoint.
2. pages/Workforce/WorkforceListPage.jsx: table of workers (code, name, nickname, position, pay group, current site, status), search box, filters, "Hire" button (HR only).
3. pages/Workforce/WorkerProfilePage.jsx: header (code, name, nickname, status, current rate, current site) and tabs Employment, Rates, Assignments; tabs Attendance, Payslips, Cash advances, Disputes render a "coming soon" note for now.
4. Dialogs: Hire (calls /workers/similar on name blur and shows matches with "This is the same person - rehire instead"), Rehire, Transfer (project picker of active projects), Separate (last day, reason dropdown, note; confirm step), Change rate (amount, effective date, reason; warns when the date is in the past).
5. RoleRoute: HR full access; General Manager read-only (no buttons). Sidebar entry under HR.
6. Every label in shared/i18n/messages.json in English and Bisaya; pesos shown with the existing money formatter.

Why: HR does every worker change here instead of the Excel.

Done when: in the browser, HR hires a worker, transfers them, separates them and rehires them, and the profile shows both stints; GM sees it read-only. Web build and lint pass.

Write a short plan to docs/plans/W3.md, then build it. Finish with the "Done when" checks and record the result in PROGRESS.md.
```

---

## W5

```text
Task W5 - One-time masterfile import

(Rules: CLAUDE.md. Background: this item's section in IMPLEMENTATION_PLAN.md.)

How it works today: the BOM import already reads .xlsx safely (lib/bomImport.js, lib/zipGuard.js); reuse its reader and zip-bomb guard. The client's workbook is NOT in the repo and must never be committed.

What to change:
1. Read inputs/masterfile-headers.md for the workbook's sheet names and column headers. If that file is missing, build steps 2-4 against a generic layout (one sheet: Name, Position, Site, Daily rate), mark W5 BLOCKED-INPUT in PROGRESS.md, and move on. Never guess the real layout. Then write backend/src/lib/masterfileImport.js that reads the site payroll sheet(s), office and OJT sheets and the immersion sheet into proposed rows: { sourceSheet, sourceRow, name, position, payGroup, site, dailyRate or weeklyAllowance }.
2. POST /api/workforce/import/preview (HR, .xlsx only, size limit, zipGuard): returns proposed rows plus flags: same first name twice, name similar to an existing worker, missing rate, unknown site (match sites to projects by name, case-insensitive; unmatched -> HR picks).
3. POST /api/workforce/import/commit: takes the rows HR confirmed (edited on screen) and creates each through the same functions W2 uses, in one transaction, with audit reason "masterfile import". Refuse if any row is invalid; report which.
4. Web page pages/Workforce/MasterfileImportPage.jsx: upload, editable preview table (name, nickname, position, pay group, site, rate, start date default today), row flags, "Confirm all" button.
5. Tests with a small anonymized .xlsx fixture you generate in the test (Worker A, Worker B, ...), never real names.

Why: typing 40 people invites mistakes, and first-name-only sheets need a human check.

Done when: the fixture import works in tests; on a dev database, HR uploads the real file, confirms, and the Workforce list matches the sheet. The file is never written to disk or R2.

Write a short plan to docs/plans/W5.md, then build it. Finish with the "Done when" checks and record the result in PROGRESS.md.
```

---

## A1

```text
Task A1 - Attendance tables, merged with daily check-ins

(Rules: CLAUDE.md. Background: this item's section in IMPLEMENTATION_PLAN.md.)

How it works today: read the daily check-in part of 000_baseline.sql (daily_progress_checkins, daily_checkin_photos, daily_progress_reviews), lib/dailyCheckin.js and routes/checkins.js. Slots are Morning, Midday, EndOfDay; clientSubmissionId is unique; capturedAt is phone time, submittedAt server time.

What to change (migration 110_site_attendance.sql):
1. attendance_sheets: sheetId, clientSubmissionId UUID UNIQUE, projectId, recordedBy (users), workDate DATE, visit ('Morning','Midday','EndOfDay','OT'), checkinId UUID NULL UNIQUE REFERENCES daily_progress_checkins (required for the three day visits, NULL for OT; enforce with a CHECK), capturedAt, lastServerSeenAt NULL, clockSuspect BOOLEAN NOT NULL DEFAULT FALSE, submittedAt DEFAULT now(), syncDelayMinutes INTEGER, flags TEXT[] DEFAULT '{}'. UNIQUE (projectId, workDate, visit, recordedBy) WHERE visit <> 'OT' (partial unique index).
2. attendance_sheet_photos: photoId, sheetId, photoKey (R2 key), capturedAt, sortOrder.
3. attendance_lines: lineId, sheetId, workerId, present BOOLEAN, regularHours NUMERIC(4,2) NULL, otHours NUMERIC(4,2) NULL, lateMinutes INTEGER NULL, notAssignedHere BOOLEAN, noOtPhoto BOOLEAN, needsHrReview BOOLEAN, reviewReason TEXT. UNIQUE (sheetId, workerId). CHECKs: hours >= 0, regularHours <= 24, otHours <= 24, lateMinutes 0-600.
4. attendance_photo_tags: (photoId, workerId) PK.
5. attendance_reviews: reviewId, sheetId UNIQUE, reviewedBy, decision ('Acknowledged','Flagged'), comment, reviewedAt (copy daily_progress_reviews' rules).
6. Insert-only trigger on attendance_lines, attendance_sheet_photos, attendance_photo_tags and attendance_sheets (allow UPDATE only of flags on sheets, by a function used by A2).
7. attendance_corrections is NOT in this task (D1).
8. Tests: each constraint and the insert-only trigger.

Why: one visit = one thing for the Site Manager, and the PM already reviews check-ins.

Done when: the constraint tests pass and npm run migrate works on a fresh database.

Write a short plan to docs/plans/A1.md, then build it. Finish with the "Done when" checks and record the result in PROGRESS.md.
```

---

## A2

```text
Task A2 - Submit a visit: server rules

(Rules: CLAUDE.md. Background: this item's section in IMPLEMENTATION_PLAN.md.)

How it works today: routes/checkins.js POST / and POST /photo; lib/dailyCheckin.js parses and validates (isUUID, capturedAt checks, slot windows -> onTime, clockCheck.isClockSuspect -> clockSuspect); lib/fileSafety.js inspectUpload(); lib/clockCheck.js; lib/r2.js. A1 added the attendance tables; W1 added lib/workforce.js; W4 added getPayrollSettings().

What to change:
1. backend/src/lib/siteVisit.js: parseVisit(body, now) and saveVisit(client, user, parsed). Reuse dailyCheckin.js for the progress part (do not duplicate its rules). Visit 'OT' has no progress part.
2. POST /api/visits (Site Manager): body { clientSubmissionId, projectId, visit, capturedAt, lastServerSeenAt, workDate?, checkin? {siteStatus, summary, issues, needsPmAction, taskIds}, photos: [{photoKey, capturedAt}], lines: [{workerId, present, regularHours?, otHours?, lateMinutes?, photoKeys: [...] }] }. Photos are uploaded first through POST /api/visits/photo (same validation as check-in photos, stored under attendance/<projectId>/<yyyy-mm-dd>/).
3. Rules, all server-side:
   - recordedBy must be the project's assigned Site Manager.
   - each worker: stintOn(workDate) must exist, else 422 naming the worker; assignmentOn(workDate) != projectId -> notAssignedHere=true.
   - every present worker has >= 1 tag; photos.length <= attendance_photo_limit; each photoKey belongs to this upload session's prefix.
   - visit EndOfDay: regularHours required for present workers (0-24), lateMinutes default 0; Morning/Midday: present ticks only; OT: otHours required. workDate before capturedAt's date (OT entered next morning) -> allowed only for visit OT and only for the previous day; mark noOtPhoto=true.
   - clock: read lastServerSeenAt exactly as dailyCheckin.js does (readLastServerSeenAt); clockSuspect = clockCheck.isClockSuspect(...) -> flag 'clock_suspect'; syncDelayMinutes = round((submittedAt - capturedAt)/60000), above attendance_clock_gap_minutes -> flag 'late_sync'. Both still saved.
   - double-pay guard: sum regular+OT for the worker on workDate across all sheets; if > payroll_regular_hours + payroll_ot_cap_hours -> needsHrReview=true with reason; notify both projects' Site Managers and all HR users (new notification type AttendanceNeedsReview).
   - replay: an existing clientSubmissionId returns 200 with the stored sheet, no new rows.
4. GET /api/visits/mine?from&to (Site Manager): own sheets with lines, hours only, each line's status (counted / needs review / corrected later). GET /api/visits/project/:projectId?from&to (PM own projects, GM, HR) with photo signed URLs.
5. PATCH /api/visits/:sheetId/review (PM of the project): Acknowledged or Flagged with comment, like check-in reviews; recordAudit().
6. Tests for every rule, the replay, PM scoping (other PM gets 403), and that no response to a Site Manager contains a rate or peso amount.

Why: this makes the photo non-negotiable and stops double pay without losing honest offline work.

Done when: all the tests above pass and npm test is green.

Write a short plan to docs/plans/A2.md, then build it. Finish with the "Done when" checks and record the result in PROGRESS.md.
```

---

## A3

```text
Task A3 - Visits in the offline queue

(Rules: CLAUDE.md. Background: this item's section in IMPLEMENTATION_PLAN.md.)

How it works today: mobile/lib/sync/{db.js, sync.js, checkin.js, task-photo.js, offline-cache.js, server-clock.js}; backend routes/sync.js dispatches item types 'expense' and 'daily_checkin' (syncDailyCheckin) and records synced_actions; limits 72 h / 100 items.

What to change:
1. Backend routes/sync.js: add type 'site_visit' -> siteVisit.saveVisit (A2), same replay safety as daily_checkin. Keep 'daily_checkin' working for old queued items.
2. Mobile: mobile/lib/sync/site-visit.js modelled on checkin.js: store the visit with local photo file paths, capturedAt and lastServerSeenAt (server-clock.js, as checkin.js does); on sync upload each photo through POST /api/visits/photo, swap in the returned keys, then send the item. A failed photo upload keeps the item queued.
3. offline-cache.js: cache GET /api/workforce/crew?projectId (new endpoint: crewForProject for today + workers the SM recorded there in the last 14 days; name, nickname, code, no rates) per assigned project.
4. Tests in mobile/lib/sync/test: queued visit with photos survives restart; replay sends the same clientSubmissionId; item older than 72 h is reported, not sent.

Why: sites have weak signal; an offline visit must arrive later with its original phone time and photos.

Done when: the tests pass; manual check: airplane mode -> record a visit with 2 photos -> back online -> it appears on the web once.

Write a short plan to docs/plans/A3.md, then build it. Finish with the "Done when" checks and record the result in PROGRESS.md.
```

---

## Recheck before you finish this session

1. Run `npm test` in backend (and in mobile if mobile changed), the web build and lint, and the i18n check (`npm run i18n:check` in frontend). Fix anything red.
2. Go through every item's "Done when" list again and tick it in PROGRESS.md with the evidence (test names or output).
3. Screens touched in this session (W3, W5): use the impeccable skill to find UI mistakes, then the frontend-design skill so the screens look intentional and consistent with the existing app (not generic AI styling). Keep the existing layout, colours and components; fix, don't redesign.
4. Run a security review of this session's changes (your security-audit skill, or securitymaxxing:diff): access per role, PM project scoping, no money in Site Manager responses, uploads through fileSafety, no float math on money. Fix High findings; list the rest in PROGRESS.md.
5. Update PROGRESS.md: items done (with commit hashes), BLOCKED-INPUT items, defaults to confirm, cleanup later. Do not push to or merge `main`.
