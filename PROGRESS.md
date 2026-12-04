# Progress

Update this file at the end of every item and session.

## Session 2 setup check (2026-12-04)

- Local Postgres: was down after a restart; started with the pg_ctl command in CLAUDE.md. `pg_isready` on 5433 accepts connections; `npm run migrate` prints "nothing to apply" (001-078). Neon not used.
- git status: clean on `session-2` (created from `session-1`, which carries the review fixes: HR project filter, CLAUDE.md port 5433).
- inputs/: README.md, attendance-import-standard.csv. `masterfile-headers.md` is missing, so W5 is built on the generic layout and marked BLOCKED-INPUT. W3, A1, A2, A3 need no input files.

## Session 1 setup check (2026-12-04)

- Local Postgres: the WSL Postgres 16 on 5432 is not reachable from Windows (a Windows Postgres 17 owns that port and rejects the password). Fix used: a private Postgres 16 cluster started as a normal WSL user (no sudo), on port 5433: `wsl -e bash -c 'cd ~/pgjjcr && /usr/lib/postgresql/16/bin/pg_ctl -D data -o "-p 5433 -c listen_addresses=127.0.0.1 -c unix_socket_directories=/tmp" -l log.txt start'`. Use `DATABASE_URL=postgresql://postgres:postgres@localhost:5433/jjcr_dev` (port 5433, not 5432). Migrations 001-076 apply, and a second `npm run migrate` prints "nothing to apply". Neon was never used. (B1-B2 were built before this was set up; their database checks were rerun afterwards, see items.)
- git status: clean apart from the kit files (committed as the first commit on `session-1`).
- inputs/: README.md, attendance-import-standard.csv. Session 1 needs no input files (the CSV is for O1, session 5). No item in this session is blocked by inputs.

## Sessions

- [x] Session 1: Foundation (B1, B2, B4, B5, W1, W2, W4) - all done on branch session-1, owner to review
- [x] Session 2: Workforce screens and site attendance backend (W3, W5, A1, A2, A3) - W3, A1, A2, A3 done; W5 finished in session 3 (real sheets), owner to review
- [x] Session 3: Phone, attendance review and push (A4, A5, P1, P2). A4 and A5 DONE; P1 and P2 PARTIAL (device run needed)
- [ ] Session 4: Money (R1, R2, R3, R4, R5, CA1, CA2, CA3)
- [ ] Session 5: Disputes, office pay, reports and final pass (D1, D2, D3, O1, O2, X1, X2)

Skipped in the 5-session build: B3 (fresh baseline schema). Not a coding item: R6 (three weekly runs compared with the Excel, done by people before the Excel stops).

## Items

| Item | Status | Commit | Manual test | Notes |
| --- | --- | --- | --- | --- |
| B1 | DONE | d71f35d | Open the web app: title and login say JJC-R; run the phone build config and see package com.jjcr.hr. | Files: mobile/app.config.js, README.md, frontend/backend/shared text, env examples, ci.yaml, docker-compose. Left on purpose: migration setting name brickxbrick.allow_audit_edit, docs/test-evidence. Plan: docs/plans/B1.md. Backend 1060, mobile 206 tests green; web builds; i18n OK. |
| B2 | DONE | 31795b6 | Approve an expense and download a report PDF (needs the local DB, not run here: covered by mocked route tests). Sidebar has no Tamper alerts; GM dashboard has no audit card. | Files: backend server.js/expenses/reports/legal/adminOverview, frontend sidebar/dashboards/expenses/project/reports, i18n, blockchain/ deleted. Backend 1005, mobile 206 tests green; web builds, lint and i18n OK. Plan: docs/plans/B2.md. Not run against a database. |
| B4 | DONE | 20477e7 | As System Administrator create an HR user (Gmail address), sign in on the web: only HR & Payroll and Notifications show. Sign in as a GM on the phone: Manager view. | Files: infra/db/migrations/076_hr_role.sql, roleLimits/adminUsers/auth/displayName, web App/Sidebar/HRHomePage, mobile role-routes/auth/app/manager. Migration 076 applied twice on the local database; the DB CHECK test (hrRole.test.js) passes. Backend 1009, mobile 209 tests green. Plan: docs/plans/B4.md. |
| B5 | DONE | 1b5057c | As HR open Activity log (sidebar). As GM or Admin change an account limit, then look in Activity log, filter Settings: old and new value show. | Files: backend lib/settingsAudit.js, routes/audit.js, adminUsers.js, projects.js; frontend App/Sidebar/ActivityLogPage; i18n. Backend 1017 tests incl. auditRead, settingsAudit; DB-only checks (trigger refuses UPDATE) are written but need DATABASE_URL, not run here. HR cannot use the per-project filter (see plan). Plan: docs/plans/B5.md. |
| W1 | DONE | 4b5e8b3 | Run npm test in backend with DATABASE_URL set to the local database: the 10 workforce tests pass. Run npm run migrate twice: second prints nothing to apply. | Files: infra/db/migrations/077_workforce.sql, backend/src/lib/workforce.js, backend/test/workforce.test.js. Plan: docs/plans/W1.md. Backend 1029 tests green with the database. Extra (not in the prompt): deletes of workers/stints/assignments are refused by trigger. |
| W2 | DONE | f195240 | With a local HR login and the API (no screen until W3): POST /api/workforce/workers to hire, then /transfer, /rates, /separate, /rehire; each shows in Activity log (type Workers). | Files: infra/db/migrations/078_workforce_actions.sql, backend routes/workforce.js, lib/workforceRules.js, server.js, audit labels, notification meta. Plan: docs/plans/W2.md. 13 database route tests + access + rules tests, backend 1050 green with the local database; mobile 209. |
| W4 | DONE | 5acdd23 | Log in as HR, open HR & Payroll > Payroll settings, change Overtime cap to 6, Save, then open Activity log (type Settings): one row, old value empty, new value 6. Try 9: the field shows an error and nothing saves. | Files: backend lib/payrollSettings.js, routes/payrollSettings.js, server.js; frontend pages/Payroll/PayrollSettingsPage, api, App.jsx, Sidebar; i18n. Plan: docs/plans/W4.md. payrollSettings.test.js (10 tests incl. PM cannot PATCH, out of range, defaults, audit). Backend 1060 green on the local database. |
| W3 | DONE | 5d23da7 | Log in as HR, open Workforce (sidebar): Hire a worker (type a name like an existing one: the match box appears), open the profile, Transfer, Change rate (a past date shows a warning), Separate (two steps), then Rehire: Employment tab shows both stints. Log in as GM: same screens, no buttons. | Files: backend routes/workforce.js (GET /projects picker), frontend api/workforceApi.js, pages/Workforce/*, App.jsx, Sidebar, i18n (101 keys, en/ceb/fil). Plan: docs/plans/W3.md. Web lint, build and i18n:check pass; backend access test extended. Not clicked through in a browser here (login needs Supabase): needs the owner's manual test. |
| A4 | DONE | ef98d52 | On a dev build as a Site Manager with an assigned site: Visits tab > Today shows Morning / Lunchtime / Afternoon / Overtime cards (Done / Due now / Late). Open Afternoon: take 2 photos, tick people present, set hours (default 8) and late minutes, tap a photo then a worker's 'In photo' to tag, add someone from another site by search; Send is blocked until everyone present is in a photo. Airplane mode: same flow, it says Saved on this phone, then syncs. History shows it read-only with hours only. Crew segment lists names, nicknames and codes. | NOT run on a phone or emulator here (the Expo native build is not available in this session), so the screens are type-checked and their rules unit-tested only: owner must run the manual test. Files: mobile app/site-manager/{visits.tsx, visit/[projectId]/[visit].tsx}, components/{crew-list,sm-bottom-bar}.tsx, lib/{api,cached-api}.ts, lib/sync/visit-form.js (+11 tests), dashboards' buttons; backend GET /api/visits/config, GET /api/workforce/crew/search (+3 tests); i18n (~70 keys). The AGENTS.md names Expo v57 docs but the app uses expo ~58: only calls already used by batch-capture.tsx were used. Plan: docs/plans/A4.md. |
| A5 | DONE | 61f8a04 | Log in as a Project Manager: sidebar > Attendance shows only your sites for the week; click a cell (e.g. Tuesday) to open the day drawer with photos (hover a photo to see who is tagged), phone time against server time, the lines and checks; Acknowledge, or Flag with a comment, and the dot colour changes. As HR or GM: every site, review buttons hidden. 'Only flagged' filters. Project page > Crew & Attendance lists today's crew and opens the grid for that project. | Backend tests: grid scoping (PM own only, GM and HR all, Site Manager 403, bad date 400), project crew access, mondayOf. Web lint, build and i18n pass. NOT clicked through in a browser here (sign-in needs Supabase): owner to run the manual test. Files: backend routes/visits.js, lib/siteVisit.js; frontend pages/Attendance/*, components/attendance/ProjectCrewAttendance.jsx, api/visitsApi.js, ProjectDetailPage, Sidebar, App.jsx, notificationMeta.js, i18n (~55 keys). Plan: docs/plans/A5.md. |
| P1 | PARTIAL (needs device run) | 63b9d13 | Needs an EAS dev build and Firebase (FCM) set up, with PUSH_ENABLED=true on the server and GOOGLE_SERVICES_JSON / EAS_PROJECT_ID set for the build. Sign in on the phone as a Site Manager, accept the notification permission, close the app. On the web as that visit's PM, flag a visit: the phone buzzes within about 10 s and tapping opens Visits. | Backend done and tested (11 database tests: rows start pending, sender with a fake Expo marks sent, no token -> none, dead token deleted, retry then give up after 5, chunks of 100, rollback leaves nothing, token routes). Phone code written and unit-tested for the payload only (3 tests); not run on a device, and expo-notifications is added to package.json and the lock but not installed in this checkout. Files: migration 082_push.sql, backend lib/pushSender.js, routes/me.js, server.js; mobile lib/push.ts, lib/push-data.js, lib/auth.ts (logout), app/_layout.tsx, app.config.js. Plan: docs/plans/P1.md. |
| P2 | PARTIAL (needs device run) | e090fd8 | On a dev build: sign in as a Project Manager. Tabs Alerts, Attendance, Approvals, Disputes, Account. Attendance lists your sites with today's visits (M/L/A/OT chips); open a site, see photos and hours, Acknowledge, or Flag with a comment. Sign in as HR or GM: same list, no review buttons. Approvals and Disputes show an explanation. With P1 working, a flag on the web makes the Site Manager's phone buzz and a PM's attendance notice opens Attendance. | Mobile tests pass (manager-routes: routing per role, only the PM reviews, hours text has no money). The screens are type-checked and not run on a device here. Files: mobile app/manager/{_layout,index,attendance,approvals,disputes,account}.tsx, app/manager/visit/[projectId].tsx, lib/manager-routes.js, lib/notificationMeta.ts, app/notifications.tsx, lib/push.ts, lib/api.ts, lib/cached-api.ts, i18n. Plan: docs/plans/P2.md. |
| R1 | DONE | cbbc2c2 | In backend run: node --test test/payCalc.test.js. Every fixture row (121 hourly, 6 flat weekly) equals the Excel net. | Pure lib/payCalc.js (integer centavos, hours as hundredths, half-up lines, net rounded to the peso as its own line). Kinds: daily, weekly_allowance (A/6 a day, OT A/48), flat_weekly (once per Monday-Sunday week). 13 tests; no rounding adjustment was needed (docs/plans/R1-rounding.md not needed). The 4 negative-net hourly rows match the Excel before the cash advance floor; CA1 tests them as 'deduction capped, rest carried forward'. Files: backend/src/lib/payCalc.js, test/payCalc.test.js, test/fixtures/payroll-site.json (the anonymized input, copied). Plan: docs/plans/R1.md. |
| R2 | DONE | f69b08e | With a local HR login and the API (screens come in R3): POST /api/pay-runs/build {payGroup:'site', periodStart:'2026-03-02'}, add a line, submit; GM approve; HR release. In psql, UPDATE payslips SET netCentavos = 1 on a released slip is refused. | Backend only; 14 database tests (payRuns.test.js): slips equal payCalc, mid-week rate, flat weekly, split day, warnings, manual lines kept across rebuilds, stale attendance blocks submit, wrong-order and wrong-role refusals, audit and notices, late attendance and back-dated rate queued once and paid on the next run, PM sees only own share (no net), release locks (triggers refuse update/delete/insert), paying. Files: migration 083_pay_runs.sql, lib/payRuns.js, lib/payAdjustments.js, routes/payRuns.js, server.js, siteVisit.js (late hook), workforce.js (backdate hook), routes/audit.js. Office and OJT runs are refused until session 5. Plan with the defaults to confirm: docs/plans/R2.md. Backend 1159 pass. |
| R3 | DONE (screens not clicked) | 3056b96 | As HR on the web: Pay runs > Build this week, open a worker row to see the lines and where they come from, Add a line (allowance 200 with a reason), Submit. As GM on the phone (dev build): Approvals shows the run with total net, workers and warnings; Approve. As HR: Release (confirm), open a worker, attach a photo and Mark paid, then Mark all paid. As PM: Pay runs shows only the pay on your projects, no net. | Backend: photo upload and warning counts covered in payRuns.test.js (14 tests, 1159 backend pass). Web lint, build, i18n and 23 util tests pass; impeccable detector found nothing. Mobile 243 tests pass (peso text, routing, waiting runs). NOT clicked through in a browser or run on a phone here (sign-in needs Supabase, no device): owner to run the manual test. Files: frontend pages/Payroll/{PayRunsPage,PayRunDetailPage}.jsx + PayRuns.css, api/payRunsApi.js, utils/money.js, App.jsx, Sidebar.jsx, notificationMeta.js; mobile app/manager/approvals.tsx, lib/{api.ts,peso-text.js,manager-routes.js,notificationMeta.ts}; backend routes/payRuns.js. Plan: docs/plans/R3.md. |
| R4 | DONE | c95aba2 | As HR open a Released run (API for now, buttons arrive with R5's run page work): GET /api/pay-runs/<id>/payslips.pdf, /payslips/<slipId>.pdf, /<id>/received/<projectId>.pdf, /<id>/cash-summary.pdf, and print on A4: four payslips a page with cut lines; the cash summary bill counts times their value equal each site total. | 10+ backend tests: denominations add up for every envelope and site, payslip field order and hidden zero lines, flat weekly line, mid-week raise rows, received sheet totals, real PDFs with the right page count; routes: 409 before release, HR/GM only, a PM only for their own site's received sheet, SM refused, each print audited. Files: backend lib/payslipPdf.js, routes/payRuns.js, test/payslipPdf.test.js. Not visually checked on paper or in a PDF viewer here: owner to print one. Plan with defaults to confirm: docs/plans/R4.md. |
| R5 | DONE | 4ba798d | As HR or GM open a pay run, click Download Excel, open the file next to the old workbook: same columns and order; paste the old net into Excel net and read Difference. | Tests: header row equals inputs/payroll-site-headers.md exactly, numbers not text, totals equal run totals, flat weekly row, formula column, route roles (PM/SM refused). Web button + R4 print buttons (payslips, cash summary, received sheet per site, single payslip) added to the run page, not clicked through here. Files: backend lib/payExcel.js, routes/payRuns.js, frontend PayRunDetailPage.jsx, api/payRunsApi.js, i18n. Plan: docs/plans/R5.md. |
| W2b | DONE | 12799bb | HR > a worker > Change rate: pick 'Flat weekly pay', type a weekly amount; the Rates tab shows the kind and the profile says 'per week'. Hire and rehire have the same 'How paid' choice (not for immersion). | Migration 081 allows worker_rates.rateKind 'flat_weekly' (amount per week in dailyRateCentavos, no hours, no OT, no late); R1 pays it. Server: chooseRateKind in workforceRules, rateKind on hire, rehire, rate change and the import commit. Tests in workforceRoutes.test.js and masterfileImport.test.js. Immersion stays weekly_allowance. |
| W5 | DONE | 8880e64 | Log in as HR, Workforce > Import masterfile, upload a copy of the masterfile: only the sheets PAYROLL - SITE NEW, Payroll-Office, Payroll-OJT and Immersion Allowance are read (site: header row 6; office and OJT: row 9, newest block; immersion: last Week# block). Site rows with Location X and rate 0 show 'Flat weekly pay: type the weekly amount'. Fix flags, Confirm all; the Activity log shows reason 'masterfile import'. | Real sheets and headers from inputs/masterfile-headers.md; tests use made-up people on the same layout (15 tests, all green with the database). A sheet whose header row is not where expected is skipped and reported, not guessed. Files: backend lib/masterfileImport.js, routes/workforceImport.js; frontend MasterfileImportPage; test/masterfileImport.test.js. |
| A1 | DONE | 7a28c4c | Needs the local database: run `npm test` in backend with DATABASE_URL set (attendanceTables.test.js: 12 tests), and `npm run migrate` twice on a fresh database. | Files: infra/db/migrations/079_site_attendance.sql, backend/test/attendanceTables.test.js. Plan: docs/plans/A1.md. Extra checks beyond the prompt: absent lines carry no hours; a review flag needs a reason. Verified on a brand-new database (jjcr_fresh): all 79 migrations apply, second run 'nothing to apply'. |
| A2 | DONE | 696686a | Needs the local database. `npm test` in backend with DATABASE_URL set: test/siteVisit.test.js (5 pure + 16 route tests: assigned SM only, employed that day, photo tags, photo limit, OT next morning, clock and late sync flags, double-pay guard, replay, hours-only responses, PM scoping, review). Full backend suite 1107 green. | Files: infra/db/migrations/080_attendance_notifications.sql, backend lib/siteVisit.js, routes/visits.js, server.js, routes/audit.js, frontend ActivityLogPage + notificationMeta, mobile/lib/notificationMeta.ts, i18n. Plan: docs/plans/A2.md. |
| A3 | DONE | 4ac9248 | Not on a phone yet (the screens are A4). Automated: `npm test` in mobile (site-visits.test.mjs) and in backend with DATABASE_URL (siteVisitSync.test.js). Manual check after A4: airplane mode, record a visit with 2 photos, back online: it appears once on the web. | Files: backend routes/sync.js, routes/workforce.js (GET /crew), mobile lib/sync/{db,sync,site-visit,task-photo,offline-cache,messages}.js, test hooks, i18n (12 keys). Mobile 220 tests green, backend 1111. Plan: docs/plans/A3.md. A visit older than 72 h is reported by the phone and not sent. |
| A4 | | | | |
| A5 | | | | |
| P1 | | | | |
| P2 | | | | |
| R1 | | | | |
| R2 | | | | |
| R3 | | | | |
| R4 | | | | |
| R5 | | | | |
| CA1 | | | | |
| CA2 | | | | |
| CA3 | | | | |
| D1 | | | | |
| D2 | | | | |
| D3 | | | | |
| O1 | | | | |
| O2 | | | | |
| X1 | | | | |
| X2 | | | | |

Status values: DONE, PARTIAL, BLOCKED-INPUT, SKIPPED.

## BLOCKED-INPUT

(Items waiting for a file in `inputs/`.)

- W5: unblocked in session 3 (masterfile-headers.md added; importer rewritten to the real sheets).

## Defaults to confirm

Already chosen in the plan. All session-1 defaults below (including W2 and W4) are CONFIRMED by the owner (session-1 review, 2026-12-04):

- Attendance is merged into the existing progress check-ins (one screen per visit).
- OT entered the next morning without an OT photo is allowed and flagged for the PM.
- OT cap 4 hours a day; regular hours 8 (both settings).
- Office and OJT paydays: the 15th and the last day of the month.
- Office cash advances are approved by the GM.
- No net-pay floor for cash advance deductions.

- W2: a rate change must have a typed reason; a rehire must give the new rate; a rate above 100,000 pesos is refused as a typo; the server cannot know about released pay periods until R2, so `backdated` is always false for now.

- W4: ranges the plan did not give: attendance_clock_gap_minutes 1-240, ca_net_floor_pesos 0-100,000, dispute_age_days 1-30, ca_day Monday-Saturday, pay_run_requires_pm_ack warn|block|off, office_paydays days 1-28 or "last" (up to 4). Defaults live in code; a row is written to system_settings only on the first save. The Project Manager can open the page read only (no sidebar link).

- W5: a name that exactly matches a worker already on the list is refused on commit unless HR ticks "different person" on that row. Up to 500 workers per file. Hidden sheets are ignored. Start date defaults to today on screen.

- A2: OT hours cannot be entered inside an End of day visit (OT is its own visit); hours sent for an absent worker or a Morning/Midday visit are refused (400), not ignored; sheet photos are not copied into the check-in's own photo list; the 'corrected later' line status waits for D1; double-pay limit = payroll_regular_hours + payroll_ot_cap_hours, counted per worker per work date across all sites (only the newest line is flagged, old lines are insert-only).

(Add any default chosen during the build here.)

## Cleanup later

(Things left on purpose, e.g. the unused blockchain tables in the database.)

- B2: blockchain tables left in the database and unused: `BlockchainLogs`, `tamper_alerts`, `Expenses.blockchainStatus`, `Expenses.lastIntegrityCheckAt`, `report_events.anchorStatus`; notification types `TamperAlert` and `BlockchainOverdue` still allowed by the CHECK. A later baseline can drop them.
- B1: Postgres setting name `brickxbrick.allow_audit_edit` (migrations 029, 036) kept because triggers read it.

## Security findings not fixed

(Medium and Low findings from each session's review.)

Session 1 review (access per role, PM scoping, money, uploads, float math). No High findings. Checked: workforce routes are HR write / GM read, Site Manager, PM, Purchaser and Admin get 403 (tests); payroll settings PATCH is GM/HR only, PM read only (tests); rates and money appear only in worker and audit rows that GM/HR read (rate audit rows carry no projectId, so a PM's project audit view does not show them); all SQL is parameterised (list limit/offset are parsed integers); pesos become centavos by splitting text, the OT multiplier is stored as text, no float math; no upload added.
- Low: a PM's project audit view shows hire/transfer/separation rows of workers on their own project (worker name, last day, reason). No money. ACCEPTED by the owner.
- Low: HR cannot call /api/projects, so the Activity log project filter was empty for HR. FIXED: read-only GET /api/audit/projects (GM and HR, id, name, status only, no money); Activity log uses it. Test in auditRead.test.js.
- Low: no rate limit on /api/workforce/workers/similar (name search by HR/GM only). Stays for X2 (owner decision).

Session 2 review (workforce screens, import, attendance tables, visits, sync, crew list). No High findings.
Checked: import preview/commit are HR only (tests: GM, PM, SM, Purchaser, Admin get 403); the upload goes through the extension, size, zip-bomb and macro checks (inspectUpload only handles images and PDF) and is never stored; every confirmed row is re-validated on the server and all-or-nothing; visits: only the project's Site Manager can record or upload (403 otherwise), photo keys must be attendance/<own project>/..., a PM sees and reviews only own projects (tests), no response to a Site Manager has a rate or peso word (tests), crew list has names only, hours are never money (no float math on pay); all SQL parameterised; attendance rows are insert-only by trigger (12 tests); the project filter list for HR returns names only.
- Low: no rate limit on /api/workforce/import/preview (HR only), /api/visits/photo or /api/workforce/crew; X2 can add one.
- Low: a Site Manager can upload photos for their own Active project that no visit ever uses (same as check-in photos today); no cleanup job.
- Low: the web screens (W3, W5) were checked by lint, build, i18n and the impeccable detector (no findings) but not clicked through in a browser here, because sign-in needs Supabase. Owner to run the manual tests.

## Session 3 setup notes (2026-12-04)

- Branch `session-3` made from `session-2`, which already contained session-1 (the HR project-list fix GET /api/audit/projects is in). inputs/ now has masterfile-headers.md, payroll-site-headers.md, payroll-site-fixture.json, payroll-rules-from-excel.md (committed).
- Before A4: W5 finished (8880e64); flat_weekly rate kind added with migration 081 (12799bb) as the owner asked. Session 2 defaults confirmed by the owner.
- A4: the bottom bar has one Visits tab and Crew is a segment inside it (a sixth tab does not fit a 360dp screen). Change in components/sm-bottom-bar.tsx if the client prefers a separate tab.
- P1: push messages carry the notification text to Expo's servers. Texts are the same ones shown in the app; review whether any should avoid amounts or names before turning PUSH_ENABLED on in production.
- P1: the owner must do the Firebase setup (new project, Android app with package com.jjcr.hr, FCM credentials uploaded to EAS) before the done-when check works.

## Session 3 recheck (2026-12-04)
- Tests: backend 1132 pass (three full runs in a row), mobile 239 pass, web lint, build and i18n:check clean, second `npm run migrate` prints "nothing to apply" on jjcr_dev and jjcr_fresh.
- Fixed in the recheck: the W1 "migration runs twice" test re-ran 077 on the live tables and deadlocked with parallel test files (10 workforce route tests failed). It now runs in a throwaway schema.
- UI skills: impeccable detector on Attendance and the Workforce screens: no findings. A4, A5 and P2 were not clicked through in a browser or on a device (sign-in needs Supabase; no emulator here). Owner to look at them.
- Security review (access per role, PM scoping, no money for the Site Manager, uploads, money math):
  - Fixed (Medium): crew search escaped LIKE wildcards into the literal text `${c}`, so `%` and `_` were not neutral. Now escaped properly, with tests for `%`, `_` and a mid-word `%`.
  - Checked OK: /api/visits/grid and project routes limited to PM/GM/HR with PM scoped to own projects; review is PM only; crew search is the project's own Site Manager only, names only; push-token routes only touch the caller's tokens and validate the token format; siteVisit.js reads no rates; visit photos go through fileSafety; no float money anywhere in this session.
  - Left for later (Low): push text goes to Expo's servers (see the P1 note above); the push sender is a single in-process timer (fine for one server, revisit if scaled to several).
- Defaults to confirm: Crew is a segment inside the Visits tab (not a sixth bottom tab); the manager Approvals and Disputes tabs are empty states with extension points in lib/manager-routes.js.
- Owner before session 4: run the A4/A5/P1/P2 manual tests above; Firebase + EAS dev build; set PUSH_ENABLED=true (optional EXPO_ACCESS_TOKEN); `npm install` in mobile (expo-notifications and expo-camera are in package.json but node_modules here is incomplete); review the session-3 branch.

## Defaults to confirm (session 4)
- R2: weekly allowances are typed by HR as manual lines on each run (no standing per-worker allowance exists yet). Office and OJT runs are refused until the office pay session. Submit and approve are refused while attendance changed after the build (return, rebuild). A flat weekly person is paid for the week even with no attendance. Sunday work goes to the next period. A rebuild gives payslips new ids (manual lines keep theirs).
- R4: Week# on the payslip is the ISO week of the period start (the client's example '24 of 2026' for June 29 - July 4 is not ISO, which gives 27); four payslips a page (two columns) instead of three, because three do not fit at a readable size; a person split across sites is printed on the received sheet and counted in the cash of the site with most of their pay.
