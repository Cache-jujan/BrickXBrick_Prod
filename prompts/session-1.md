# Session 1 of 5: Foundation

Rename, remove the blockchain, HR role, audit trail for HR, workforce data and payroll settings (mostly backend).

## How to run this session

1. Read CLAUDE.md and PROGRESS.md first. Work on branch `session-1` (create it from the previous session's branch, or from `main` for session 1).
2. Do the items below in this order: B1, B2, B4, B5, W1, W2, W4. One commit per item.
3. If an item is blocked by a missing input or an unclear decision, follow its own instructions (mark it BLOCKED-INPUT or add a default to "Defaults to confirm" in PROGRESS.md) and continue with the next item. Never invent client data.
4. When every item is done, run the recheck at the end of this file before you say the session is finished.

---

## B1

```text
Task B1 - Rename the app and point it at JJC-R's own services

(Rules: CLAUDE.md. Background: this item's section in IMPLEMENTATION_PLAN.md.)

How it works today:
- mobile/app.config.js hard-codes bundleId "com.fourloop.brickxbrick", scheme "brickxbrick", appSlug "brickxbrick" and the capstone's EAS projectId.
- README, .env.example files, frontend index.html title, .github/workflows/ci.yaml and any deploy files (Dockerfile, cloudbuild, vercel.json) name BrickXBrick and the capstone's services.

What to change:
1. Search the whole repo (not node_modules) for brickxbrick, BrickXBrick, fourloop, FourLoop and 9d3496e7. Write the list grouped by file into docs/plans/B1.md before editing.
2. mobile/app.config.js: appName "JJC-R", appSlug "jjcr", scheme "jjcr", Android package and iOS bundle id "com.jjcr.hr". Read the EAS projectId from process.env.EAS_PROJECT_ID instead of hard-coding it; add it to mobile/.env.example.
3. Update any code that builds the OAuth/deep-link redirect from the scheme (search for "brickxbrick://").
4. Every .env.example: keep the variable names, replace sample values with obvious placeholders. No real keys.
5. Web: title, favicon alt text, login page product name, Terms/Privacy pages' product name (do not change the legal wording beyond the name).
6. README: rewrite for JJC-R (what it is, stack, how to run, how to migrate). Add a short "Origin" section saying it was built from the BrickXBrick capstone by FourLoop().
7. Leave the blockchain code alone; B2 removes it.

Why: two apps with one package name overwrite each other, and one leftover URL would send client payroll data to the capstone's services.

Done when:
- The search in step 1 only finds the README Origin section.
- npm test passes in backend and mobile; the web app builds.

Write a short plan to docs/plans/B1.md, then build it. Finish with the "Done when" checks and record the result in PROGRESS.md.
```

---

## B2

```text
Task B2 - Remove the blockchain

(Rules: CLAUDE.md. Background: this item's section in IMPLEMENTATION_PLAN.md.)

How it works today:
- Backend files: lib/blockchainService.js, lib/blockchainOverdue.js, lib/integrityCheck.js, lib/tamperAlerts.js, lib/reportAnchor.js, routes/blockchain.js; the web3 dependency; GETH_RPC_URL.
- server.js mounts /api/blockchain and registers timers retryPendingBlockchainWrites (60 s) and scanForTampering (180 s).
- Callers: routes/expenses.js (approve hashes to the chain), routes/reports.js, lib/reportPdf.js, lib/reportBreakdown.js, lib/receiptFields.js, lib/adminOverview.js, lib/legalTerms.js, lib/gracefulShutdown.js.
- Web: pages/Blockchain (TamperAlertsPage), api/blockchainApi.js, the sidebar/topbar entries, icons, dashboard cards, ExpensesPage, ProjectDetailPage, ReportsPage, plainLanguage.js, notificationMeta.js. Mobile: search for any blockchain/tamper/anchor text.
- The blockchain/ folder at the repo root.

What to change:
1. Search backend, frontend, mobile and shared for blockchain, web3, geth, tamper, anchor, integrity, hash. Write every hit into docs/plans/B2.md grouped as: delete file / edit caller / text only.
2. Delete the backend files and route, the server.js mount and both timers, the web3 dependency (npm uninstall), GETH_RPC_URL from env examples and config checks.
3. Edit each caller so the behaviour stays the same without the chain: expense approval still approves and notifies; reports still render the same totals; admin overview drops the blockchain card; legal terms drop the blockchain paragraph.
4. Web and mobile: delete the pages, API module, menu items, badges and translation keys that only they used (keep the i18n check passing).
5. Tests: delete tests that only test the chain; rewrite tests that test expenses or reports so they no longer expect a hash or anchor.
6. Delete the blockchain/ folder. Do NOT drop the blockchain tables in the database in this build (B3 is skipped); they stay unused. Note them in PROGRESS.md under "Cleanup later".

Why: the client doesn't need it, it needs a Geth node, and it's tangled into expenses and reports. Doing it alone lets the tests catch breakage.

Done when:
- The step 1 search finds nothing in code.
- Approve an expense and download a project report PDF locally: both work, no errors in the logs.
- npm test passes in backend and mobile; the web app builds and lints.

Write a short plan to docs/plans/B2.md, then build it. Finish with the "Done when" checks and record the result in PROGRESS.md.
```

---

## B4

```text
Task B4 - Add the HR & Payroll Officer role

(Rules: CLAUDE.md. Background: this item's section in IMPLEMENTATION_PLAN.md.)

How it works today:
- users.role CHECK (now in 000_baseline.sql) allows General Manager, Project Manager, Site Manager, Purchaser, System Administrator. lib/roleLimits.js caps active accounts per role.
- frontend/src/App.jsx has MOBILE_ONLY_ROLES = ["Site Manager", "Purchaser"]; RoleRoute and the Sidebar choose pages per role.
- routes/adminUsers.js and pages/Admin UserManagementPage create accounts and list allowed roles.
- mobile/lib/auth.ts nextRouteAfterLogin routes Site Manager and Purchaser; other roles are refused on the phone.

What to change:
1. Migration 100_hr_role.sql: replace the users.role CHECK to add 'HR & Payroll Officer' (guarded, re-runnable). Add the role to any other role CHECK lists you find.
2. roleLimits.js: HR limit 2, read from system_settings like the others.
3. adminUsers.js and UserManagementPage: HR can be created, edited, deactivated like the other roles; i18n label in English and Bisaya. Note: users.email must be a Gmail address (users_email_gmail_check, migration 020), and an account that never signs in is archived after 14 days (lib/accountArchive.js). Do not change either rule.
4. Web: HR is a web role. Add an "HR" sidebar group visible to HR and GM, with one placeholder page ("HR & Payroll - coming soon") behind RoleRoute. HR's sidebar shows only HR and Notifications.
5. Mobile: nextRouteAfterLogin sends General Manager, Project Manager and HR & Payroll Officer to a new placeholder screen app/manager/index.tsx ("Manager view") with a logout button. P2 fills it.
6. Tests: role CHECK accepts HR; requireRole refuses HR on GM/PM-only routes; account cap works.

Why: HR runs payroll day to day and needs its own permissions, separate from the GM who approves.

Done when:
- System Administrator creates an HR user; HR logs in on the web and sees the HR placeholder only.
- A GM logging in on the phone lands on the Manager view placeholder.
- npm test passes.

Write a short plan to docs/plans/B4.md, then build it. Finish with the "Done when" checks and record the result in PROGRESS.md.
```

---

## B5

```text
Task B5 - Open the existing audit trail to HR

(Rules: CLAUDE.md. Background: this item's section in IMPLEMENTATION_PLAN.md.)

How it works today:
- infra/db/migrations/071_audit_events.sql: append-only audit_events (one row per changed value), trigger refuses UPDATE/DELETE/TRUNCATE.
- backend/src/lib/audit.js: recordAudit(client, event), recordAudits(client, events), diffFields(before, after, fields, base), actorOf(user). Must run on the caller's transaction client.
- backend/src/routes/audit.js: project activity (GM, PM) and the full log (GM only). Find the web page that shows the full log.
- B4 added the 'HR & Payroll Officer' role.

What to change:
1. routes/audit.js: allow 'HR & Payroll Officer' on the full-log route, read-only. Keep PM limited to their projects.
2. Web: show the full Activity log page to HR (sidebar under the HR group), same page as the GM's.
3. Find every place that writes system_settings (search for INSERT INTO system_settings / UPDATE system_settings) and record an audit row per changed key (entityType 'Setting', field = settingKey, oldValue, newValue). entityId is a UUID column: leave it NULL for settings and put the key in field.
4. Tests: HR can read the full log; Site Manager and Purchaser cannot; a settings change writes exactly one audit row per changed key; the trigger still refuses UPDATE.

Why: payroll needs a record nobody can quietly edit; it exists, HR needs to see it, and every later item writes to it.

Done when: HR sees the full log; changing a setting shows the old and new value. npm test passes.

Write a short plan to docs/plans/B5.md, then build it. Finish with the "Done when" checks and record the result in PROGRESS.md.
```

---

## W1

```text
Task W1 - Workforce tables and rules

(Rules: CLAUDE.md. Background: this item's section in IMPLEMENTATION_PLAN.md.)

How it works today: no worker records exist. Read 000_baseline.sql for naming style (column casing, UUID ids, timestamps) and lib/projectRules.js for how rules libraries are written.

What to change:
1. Migration 102_workforce.sql (CREATE EXTENSION IF NOT EXISTS btree_gist):
   - pay_groups: code ('site','office','ojt','immersion') PK, name, cycle ('weekly','semi_monthly'), payBasis ('daily_rate','weekly_allowance'), active. Seed the four.
   - workers: id, workerCode UNIQUE (W-0001 format, from a sequence), fullName, nickname, contactNumber, biometricCode UNIQUE NULL, status ('active','separated'), createdAt, createdBy.
   - employment_stints: id, workerId, payGroup, position, startDate, endDate NULL, separationReason NULL CHECK in ('Resigned','Terminated','AWOL','End of contract','Moved to another pay group'), separationNote. EXCLUDE USING gist (workerId WITH =, daterange(startDate, endDate, '[]') WITH &&). endDate >= startDate.
   - worker_rates: id, workerId, dailyRateCentavos INTEGER > 0 (weekly allowance for immersion stored here too, with rateKind 'daily'|'weekly_allowance'), effectiveDate, createdBy, reason. UNIQUE (workerId, effectiveDate). Insert-only trigger (a correction is a new row).
   - worker_assignments: id, workerId, projectId, fromDate, toDate NULL. EXCLUDE overlapping ranges per worker.
2. backend/src/lib/workforce.js: rateOn(client, workerId, date), stintOn(client, workerId, date), assignmentOn(client, workerId, date), crewForProject(client, projectId, date). Pure SQL, no caching.
3. Tests: overlap refusals; rateOn picks the latest effectiveDate <= date; rehire after a gap; no rate on a date before the first rate -> null (callers must handle it).

Why: pay uses the rate in force on each worked day, and history must survive firing and rehire.

Done when: overlapping stints/rates/assignments are refused by the database; the lib tests pass.

Write a short plan to docs/plans/W1.md, then build it. Finish with the "Done when" checks and record the result in PROGRESS.md.
```

---

## W2

```text
Task W2 - Hire, rehire, transfer, separate, change rate

(Rules: CLAUDE.md. Background: this item's section in IMPLEMENTATION_PLAN.md.)

How it works today: W1 added the tables and lib/workforce.js. Read routes/adminUsers.js for how admin CRUD routes, validation and notify() calls are written, and lib/audit.js.

What to change (backend/src/routes/workforce.js, mounted at /api/workforce; HR & Payroll Officer can write, General Manager can read):
1. GET /workers (search by code, name, nickname; filter status, payGroup, project), GET /workers/:id (person + stints + rates + assignments).
2. POST /workers/similar?name= returns existing people whose name or nickname is close (lower-case, trimmed, pg_trgm similarity > 0.4 or same first+last token; pg_trgm is not enabled yet, so add a migration with CREATE EXTENSION IF NOT EXISTS pg_trgm). The UI calls it before hiring.
3. POST /workers (hire): person + first stint + first rate + optional first assignment, one transaction. POST /workers/:id/rehire: refuses if a stint is open; new stint + rate + assignment.
4. POST /workers/:id/transfer { projectId, fromDate }: closes the open assignment the day before, opens the new one; notify both projects' Site Managers (new notification type WorkerTransferred).
5. POST /workers/:id/separate { lastDay, reason, note }: closes stint and assignment on lastDay; status 'separated'; notify the Site Manager. Do NOT compute final pay here (CA3 does).
6. POST /workers/:id/rates { amount, effectiveDate, reason }: inserts a rate; if effectiveDate is before the end of the last released pay period for that worker, mark it backdated=true in the response (R2 will turn it into adjustment lines).
7. Validate with inputRules; amounts in pesos from the UI -> centavos on the server. recordAudit() on every write. Add the new notification types to the notifications CHECK list.
8. Tests per action, including: transfer on the same day as the current assignment's start is refused; separate then rehire keeps both stints; HR-only writes.

Why: workers switch sites and get fired often; every move keeps history and reaches the right Site Manager.

Done when: each action works through the API, writes an audit row, and a separated worker is gone from crewForProject the next day. npm test passes.

Write a short plan to docs/plans/W2.md, then build it. Finish with the "Done when" checks and record the result in PROGRESS.md.
```

---

## W4

```text
Task W4 - Payroll settings page

(Rules: CLAUDE.md. Background: this item's section in IMPLEMENTATION_PLAN.md.)

How it works today: system_settings is a key/value table. lib/dailyCheckin.js reads check-in windows from it with defaults (SETTING_KEY, DEFAULT_WINDOWS). Copy that pattern.

What to change:
1. backend/src/lib/payrollSettings.js: one definition list (key, type, default, min, max, label key) and getPayrollSettings(client) returning typed values with defaults. Keys: payroll_regular_hours (8, 1-12), payroll_ot_cap_hours (4, 0-8), payroll_ot_multiplier (1.00, 1.00-3.00), attendance_photo_limit (10, 1-30), attendance_clock_gap_minutes (15), ca_day ("Wednesday"), ca_net_floor_pesos (0), office_paydays ("15,last"), dispute_age_days (3), pay_run_requires_pm_ack ("warn").
2. GET /api/payroll-settings (GM, HR, PM read), PATCH /api/payroll-settings (GM, HR): validate each key against its definition; recordAudit() each change with before/after.
3. Web page pages/Payroll/PayrollSettingsPage.jsx under the HR sidebar group: grouped sections (Attendance, Overtime, Cash advances, Pay groups, Disputes), each field with its unit and default shown.
4. Tests: out-of-range values refused; defaults returned when a key is missing; PM cannot PATCH.

Why: the client wants the limits editable without a developer.

Done when: changing the OT cap on the page changes getPayrollSettings() and shows in the Audit log. npm test passes.

Write a short plan to docs/plans/W4.md, then build it. Finish with the "Done when" checks and record the result in PROGRESS.md.
```

---

## Recheck before you finish this session

1. Run `npm test` in backend (and in mobile if mobile changed), the web build and lint, and the i18n check (`npm run i18n:check` in frontend). Fix anything red.
2. Go through every item's "Done when" list again and tick it in PROGRESS.md with the evidence (test names or output).
3. Screens touched in this session (W4): use the impeccable skill to find UI mistakes, then the frontend-design skill so the screens look intentional and consistent with the existing app (not generic AI styling). Keep the existing layout, colours and components; fix, don't redesign.
4. Run a security review of this session's changes (your security-audit skill, or securitymaxxing:diff): access per role, PM project scoping, no money in Site Manager responses, uploads through fileSafety, no float math on money. Fix High findings; list the rest in PROGRESS.md.
5. Update PROGRESS.md: items done (with commit hashes), BLOCKED-INPUT items, defaults to confirm, cleanup later. Do not push to or merge `main`.
