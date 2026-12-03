# BrickXBrick JJC-R HR & Payroll — Implementation Plan

Dec 4, 2026 · @Jad

This plan turns the [HR & Payroll System Plan](https://claude.ai/artifact/AgPdZYYVrQ6DiDrxqcpq4e) into 33 build items for the new repo `Cache-jujan/BrickXBrick_Prod`, in 8 phases. Each item says how the code works today, what changes, why, and how to know it's done, and ends with a prompt you can paste straight into Claude Code. Every "today" line and file path was checked against BrickXBrick\_Prod at commit 05d9d5c (Dec 4), right after Prod was synced with CAP2's develop branch.

## How to use this plan

1. Work through the phases in order. Inside a phase, items are in build order. Don't start a phase until the previous phase's gate passes.
2. Start a new Claude Code session in `BrickXBrick_Prod` and paste the Session rules once.
3. Paste the prompt for ONE item. Claude Code replies with a short plan first; read it, say OK, then let it build.
4. Test it yourself with the item's "Done when" list. Then commit (one commit per item, no Claude co-author lines).
5. Start a fresh session (or paste the rules again) for the next item, so one task's context doesn't leak into the next.
6. If something in a prompt doesn't match what Claude Code finds in the code, trust the code and fix the plan. It was written from a snapshot.

**Tiers: Quick fix** = under a day, mostly changing something that exists. **Real work** = new code, 1-3 days. **Write-up / check only** = no code: a checklist, a test run or a document.

**Riskiest items:** B2 (blockchain removal) and B3 (baseline schema) touch the most existing code, so they go first and alone. R1 (the pay calculation) is where a wrong peso hurts people, so it gets the most tests. Nothing replaces the Excel until R6 passes.

## What's different from the system plan

- **Repo.** The repo is `BrickXBrick_Prod` (public by the team's choice, with its own environments). On Dec 4 it was fast-forwarded to CAP2's `develop` (05d9d5c), so it has everything the capstone has, blockchain included. JJC-R is the client and system name.
- **Order.** The audit trail already exists (CAP2 item C6: migration 071, lib/audit.js, routes/audit.js). B5 only opens it to HR, because every later phase writes to it.
- **Defaults for the open questions are built in.** Attendance merges into the existing daily check-ins, OT without a photo is allowed but flagged, OT cap 4 h, office/OJT paydays the 15th and last day, office cash advances approved by the GM, no net-pay floor. Each is a setting or one small change if the client answers differently.
- **The masterfile is sensitive.** It holds real workers' names and pay. It never goes into the repo. Tests use anonymized fixtures made from it (R1).

## Already in the code - reuse, don't rebuild

| Area | What already exists (Prod @ 05d9d5c) |
| --- | --- |
| **Site visits** | Daily check-ins: migration 048 (`daily_progress_checkins`, `daily_checkin_photos`, `daily_checkin_tasks`, `daily_progress_reviews`), `lib/dailyCheckin.js` with slots Morning / Midday / EndOfDay and windows in `system_settings`, `routes/checkins.js` (SM submits, PM/GM read, PM reviews) |
| **Photos** | `lib/fileSafety.js` `inspectUpload()` (real file type, re-encodes JPEG/PNG/WebP, checks PDFs), `lib/r2.js` private bucket, `middleware/r2Urls.js` 1-hour signed links; `expo-camera` already in the app |
| **Offline** | `mobile/lib/sync/*` queue (72 h / 100 items, replay-safe ids), `routes/sync.js` with `expense` and `daily_checkin` item types, `synced_actions` |
| **Notifications** | `lib/notify.js` `notify()` as the single choke point; `routes/notifications.js` deep-link joins; phone polls only while open |
| **Settings** | `system_settings` key/value table (migration 026), read in `dailyCheckin.js`, `roleLimits.js`, `projectRules.js`, `bom.js` |
| **PDFs** | pdfmake in `lib/reportPdf.js` |
| **Schedulers** | `setInterval` timers registered in `server.js` (`timers.push(...)`), stopped by `gracefulShutdown.js` |
| **Input safety** | `lib/inputRules.js`, `httpError`, `withTransaction`, `shared/input-limits.json`, i18n in `shared/i18n/messages.json` with a check script |
| **Roles** | `users.role` CHECK in 001, `requireRole`, `RoleRoute`, `MOBILE_ONLY_ROLES` in `App.jsx`, `lib/roleLimits.js`, `mobile/lib/auth.ts` routing |

Also already in Prod since the Dec 4 sync, and reused by the items below:

| Area | What already exists |
| --- | --- |
| **Audit trail** | Migration 071 `audit_events` (append-only, trigger refuses UPDATE/DELETE/TRUNCATE; one row per changed value: field, oldValue, newValue), `lib/audit.js` `recordAudit(client, event)` / `recordAudits` / `diffFields`, `routes/audit.js` (project activity for GM/PM, full log for GM) |
| **Clock tampering** | Migration 075, `lib/clockCheck.js` (`isClockSuspect` using the phone's `lastServerSeenAt`), `mobile/lib/sync/server-clock.js`; check-ins carry `lastServerSeenAt` and `clockSuspect` |
| **Accounts** | Sign in with email or username; account rules backed by CHECKs (070); emails must be Gmail (`users_email_gmail_check`, 020); accounts archived after inactivity (`lib/accountArchive.js`, 072, a 6-hour timer in `server.js`) |
| **Excel** | `exceljs` in the backend; `lib/bomImport.js` + `lib/zipGuard.js` read .xlsx with zip-bomb and macro checks |

## Before you start: set up on the websites (no code)

Prod already runs on its own environments, separate from the capstone's. Confirm each item once before B1; keys live only in GitHub Secrets and the hosts' settings, never in the repo.

- [ ] **GitHub (BrickXBrick\_Prod):** public (the team's choice); keep the `prod` remote in your CAP2 clone for later syncs (`git push prod develop:main`, never `--force`); branch protection on `main` requiring the CI checks; add only the collaborators who need it.
- [ ] **GitHub Actions secrets:** re-add every secret CI uses (they don't copy). Check `.github/workflows/ci.yaml` for the names.
- [ ] **Neon:** new project and database. Copy its `DATABASE_URL`.
- [ ] **Supabase:** new project. Copy URL, anon key, service role key and the JWKS URL. Turn on email invites.
- [ ] **Cloudflare R2:** new private bucket (for example `jjcr-files`) and a new access key limited to it.
- [ ] **Google Cloud Run:** new service in the `brickxbrick` GCP project (for example `jjcr-api`) with the new env vars.
- [ ] **Vercel:** new project from JJC-R `frontend/`, with the new API URL and Supabase keys.
- [ ] **Expo / EAS:** new project. B1 changes the slug, Android package name and `projectId` so the app installs beside the capstone app.
- [ ] **Firebase (needed by P1):** new project, add the Android app with the new package name, upload its FCM credentials to EAS.

**Done when:** every service above a

## Order, estimates and gates

Site payroll goes live first, because it's weekly and the most manual. Estimates are working days for one developer with Claude Code; phase 3's two tracks (visits, push) can run in parallel with two people.

| Phase | Items | Est. (days) | Gate before the next phase |
| --- | --- | --- | --- |
| **1. Base** | B1 Rename, B2 Remove blockchain, B3 Baseline schema, B4 HR role, B5 Audit trail | 5-7 | All tests pass; web and app work as before minus blockchain; two pilot users recreated |
| **2. Workforce** | W1 Tables, W2 Actions, W3 Screens, W4 Payroll settings, W5 Masterfile import | 8-10 | HR confirms every current site worker, site and rate on screen |
| **3. Visits + push** | A1-A5 Site visits; P1-P2 Push and manager view | 12-15 | One Site Manager uses it for one real week, offline included, beside the sheet; a push arrives with the app closed |
| **4. Pay runs** | R1 Calculation, R2 Runs, R3 Screen, R4 PDFs, R5 Excel export, R6 Parity check | 11-13 + 3 weeks | Three weekly runs in a row equal the Excel net pay for every worker. Then the Excel stops |
| **5. Cash advances** | CA1 Ledger, CA2 Flows, CA3 Balances and final pay | 6-7 | Opening balances equal the tracker tab |
| **6. Disputes** | D1 Records, D2 Screens, D3 Escalation | 6-7 | One test dispute of each type goes from filed to paid |
| **7. Office, OJT, immersion** | O1 Office attendance, O2 Semi-monthly and allowance runs | 5 | One semi-monthly run equals the office sheet |
| **8. Reports + polish** | X1 Labor cost reports, X2 Final test pass | 3-4 | Full pass on web and phone; ready for the client |

## Session rules - paste once at the start of every Claude Code session

These keep Claude Code consistent with how the repo is already written, with the HR design's money rules, and with your commit rules.

```text
You are working in the BrickXBrick_Prod repo (Cache-jujan/BrickXBrick_Prod), an HR, attendance and payroll system for JJC-R Blueprints and Drafting Services. It was copied from the BrickXBrick capstone (BrickXBrick_CAP2); the capstone repo and its services must never be touched. Start from the latest default branch and create a branch named after the task (for example feat/w1-workforce-tables).

Stack: Node/Express backend (backend/src, CommonJS), Postgres on Neon with plain SQL migrations in infra/db/migrations (npm run migrate, tracked by filename in schema_migrations), Supabase Auth, Cloudflare R2 private bucket, pdfmake PDFs, React + Vite web app (frontend/src), Expo React Native Android app (mobile/) with an offline SQLite queue. There is no Prisma, whatever the README says.

The design is in the HR & Payroll System Plan. Key rules:
- Workers are person records, not logins. One permanent record per person; stints, rates and site assignments are dated history. Nothing is deleted.
- Anything that counts toward pay (attendance lines, released payslips and their lines, cash advance ledger entries, corrections, audit events) is insert-only, enforced by database triggers, not just app code. Fixes are new linked records, never edits.
- Money is computed on the server in integer centavos (or NUMERIC), never JavaScript floats; net pay is rounded to the peso.
- The Site Manager sees hours only, never money. A PM sees only projects where projects.projectManagerId is theirs. GM and HR see everything.

Rules for every task:
1. Read every file named in the task before changing anything. Follow the patterns already there: inputRules.js for typed input, httpError for errors, withTransaction for multi-step writes, notify() for notifications, requireRole for access, t()/i18n keys in shared/i18n/messages.json for any text the user sees (English and Bisaya; run the i18n check script).
2. The server is the authority. Web and mobile checks only help the user earlier; never rely on them alone.
3. A new migration takes the next free number in infra/db/migrations (after the baseline: 100, 101, ...) and must be safe to re-run (IF NOT EXISTS, guarded DO $$ blocks, NOT VALID for new CHECKs on old rows) - copy the style of the existing files.
4. Every change that records who did what writes audit_events rows with recordAudit()/recordAudits() from lib/audit.js, on the caller's transaction client (one row per changed value: field, oldValue, newValue; reason when the person gave one). Every upload goes through lib/fileSafety.js inspectUpload(). Offline work checks the phone clock with lib/clockCheck.js (lastServerSeenAt).
5. Add or extend tests in backend/test (node:test) for every backend rule, and in mobile/lib tests when mobile logic changes. Run npm test in backend (and mobile if touched) and show me the result.
6. Where the task says "find", search the code first and tell me which file you found before editing it.
7. Never put real worker names, rates or pay from the client's Excel into the repo, tests or fixtures. Use anonymized data.
8. One commit for this task. Do NOT add Co-Authored-By or Claude-Session lines to the commit message. Do not push and do not open a PR.
9. When done, list every file you changed and give me a short manual test I can do in the browser or on the phone.
```

## Phase 1 - Base

Turn the copied capstone into JJC-R's own system: its own name and services, no blockchain, a clean schema, the HR role and an audit trail. No HR features yet.

| # | Item | Tier | Est. |
| --- | --- | --- | --- |
| **B1** | Rename the app and point it at JJC-R's own services | **Quick fix** | 0.5 d |
| **B2** | Remove the blockchain | **Real work** | 2 d |
| **B3** | Fresh baseline schema (000\_baseline.sql) | **Real work** | 1-2 d |
| **B4** | Add the HR & Payroll Officer role | **Quick fix** | 1 d |
| **B5** | Open the existing audit trail to HR | **Quick fix** | 1 d |

### B1. Rename the app and point it at JJC-R's own services

**Quick fix** • 0.5 d

**How it works today**

- `mobile/app.config.js` hard-codes `bundleId = "com.fourloop.brickxbrick"`, `scheme = "brickxbrick"`, `appSlug: "brickxbrick"` and an EAS `projectId` (9d3496e7-...). Installing a JJC-R build would overwrite the capstone app on the same phone.
- README, `.env.example` files, the web `<title>`, CI and deploy files name BrickXBrick and the capstone's services.

**What changes**

- New app identity: name "JJC-R", package `com.jjcr.hr` (or your pick), scheme `jjcr`, slug `jjcr`, the new EAS `projectId`.
- Every env example and deploy file points at the new Neon, Supabase, R2, Cloud Run and Vercel values (names only; no secrets in the repo).
- README rewritten for JJC-R; the capstone credits move to a short "Origin" note.

**Why** Two apps with one package name can't live on one phone, and one leftover URL would write client payroll data into the capstone's database.

**Done when**

- A search for `brickxbrick`, `fourloop` and the old projectId finds only the README origin note.
- The Supabase redirect URL uses the new scheme and login works on a dev build.

```text
Task B1 - Rename the app and point it at JJC-R's own services

(Use the session rules pasted at the start of this session.)

How it works today:
- mobile/app.config.js hard-codes bundleId "com.fourloop.brickxbrick", scheme "brickxbrick", appSlug "brickxbrick" and the capstone's EAS projectId.
- README, .env.example files, frontend index.html title, .github/workflows/ci.yaml and any deploy files (Dockerfile, cloudbuild, vercel.json) name BrickXBrick and the capstone's services.

What to change:
1. Search the whole repo (not node_modules) for brickxbrick, BrickXBrick, fourloop, FourLoop and 9d3496e7. Show me the list grouped by file before editing.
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

Before writing code, read the files and reply with a short plan. Wait for my OK, then build it.
```

### B2. Remove the blockchain

**Real work** • 2 d

**How it works today**

- Backend: `lib/blockchainService.js`, `blockchainOverdue.js`, `integrityCheck.js`, `tamperAlerts.js`, `reportAnchor.js`, `routes/blockchain.js`, the `web3` dependency and `GETH_RPC_URL`. `server.js` mounts the route and runs two timers (`retryPendingBlockchainWrites` every 60 s, `scanForTampering` every 3 min).
- Expense approval hashes to the chain (`routes/expenses.js`); reports anchor PDFs (`routes/reports.js`, `lib/reportPdf.js`, `reportBreakdown.js`). `receiptFields.js`, `adminOverview.js`, `legalTerms.js`, `gracefulShutdown.js` mention it.
- Web: `pages/Blockchain/TamperAlertsPage`, `api/blockchainApi.js`, sidebar, topbar, icons, dashboards, Expenses, Project detail, Reports, `plainLanguage.js`, `notificationMeta.js`. The `blockchain/` folder holds the contract.
- About 13 backend tests cover it (`blockchainHash`, `integrityCheck`, `reportAnchor`, `expenseApproveChain`, ...).

**What changes** All of it goes. Expense approval and reports keep working exactly as before, minus the hash, anchor and tamper badges. The database part is handled by B3 (the baseline leaves the tables out).

**Why** The client doesn't need it, it needs a Geth node to run, and it's the code most tangled with expenses and reports. Removing it first and alone means the test suite catches anything it breaks.

**Done when**

- `grep -ri "blockchain\|web3\|geth\|tamper\|anchor"` over backend/src, frontend/src and mobile finds nothing (README/plan docs aside).
- Approving an expense and generating a report PDF both work.
- All remaining tests pass.

```text
Task B2 - Remove the blockchain

(Use the session rules pasted at the start of this session.)

How it works today:
- Backend files: lib/blockchainService.js, lib/blockchainOverdue.js, lib/integrityCheck.js, lib/tamperAlerts.js, lib/reportAnchor.js, routes/blockchain.js; the web3 dependency; GETH_RPC_URL.
- server.js mounts /api/blockchain and registers timers retryPendingBlockchainWrites (60 s) and scanForTampering (180 s).
- Callers: routes/expenses.js (approve hashes to the chain), routes/reports.js, lib/reportPdf.js, lib/reportBreakdown.js, lib/receiptFields.js, lib/adminOverview.js, lib/legalTerms.js, lib/gracefulShutdown.js.
- Web: pages/Blockchain (TamperAlertsPage), api/blockchainApi.js, the sidebar/topbar entries, icons, dashboard cards, ExpensesPage, ProjectDetailPage, ReportsPage, plainLanguage.js, notificationMeta.js. Mobile: search for any blockchain/tamper/anchor text.
- The blockchain/ folder at the repo root.

What to change:
1. Search backend, frontend, mobile and shared for blockchain, web3, geth, tamper, anchor, integrity, hash. Show me every hit grouped as: delete file / edit caller / text only.
2. Delete the backend files and route, the server.js mount and both timers, the web3 dependency (npm uninstall), GETH_RPC_URL from env examples and config checks.
3. Edit each caller so the behaviour stays the same without the chain: expense approval still approves and notifies; reports still render the same totals; admin overview drops the blockchain card; legal terms drop the blockchain paragraph.
4. Web and mobile: delete the pages, API module, menu items, badges and translation keys that only they used (keep the i18n check passing).
5. Tests: delete tests that only test the chain; rewrite tests that test expenses or reports so they no longer expect a hash or anchor.
6. Delete the blockchain/ folder. Do NOT write a migration that drops tables; B3 builds the schema without them.

Why: the client doesn't need it, it needs a Geth node, and it's tangled into expenses and reports. Doing it alone lets the tests catch breakage.

Done when:
- The step 1 search finds nothing in code.
- Approve an expense and download a project report PDF locally: both work, no errors in the logs.
- npm test passes in backend and mobile; the web app builds and lints.

Before writing code, read the files and reply with a short plan. Wait for my OK, then build it.
```

### B3. Fresh baseline schema (000\_baseline.sql)

**Real work** • 1-2 d

**How it works today**

- 77 files in `infra/db/migrations`, 001 to 075, with duplicate numbers (019/019a, 049, 054, 063, 065, 068) and gaps at 010, 023, 041 and 045.
- `backend/scripts/migrate.js` applies files in name order and records each filename in `schema_migrations`.
- Blockchain tables come from 011, 029, 049\_blockchain\_72h\_rule and 040 (report anchor status); the TamperAlert notification type sits in the notification CHECK lists.

**What changes**

- One `000_baseline.sql` equal to the final schema of the 77 files minus every blockchain table, column, type and CHECK value. The old files move to `infra/db/migrations-archive/` (kept for reading, not run).
- HR migrations start at 100.
- Seed only what the app needs to start (system\_settings defaults). The two pilot users are recreated by hand through Supabase invite.

**Why** A new system with a fresh database shouldn't carry the capstone's migration history and its fixes. One readable file is easier to review and to extend.

**Done when**

- Running the old 77 files on scratch DB A and the baseline on scratch DB B, then diffing `pg_dump --schema-only`, shows only the blockchain objects missing.
- `npm run migrate` on an empty Neon branch creates the schema; all tests pass against it.

```text
Task B3 - Fresh baseline schema (000_baseline.sql)

(Use the session rules pasted at the start of this session.)

How it works today:
- infra/db/migrations has 77 files (001-075, duplicate numbers 019/019a, 049, 054, 063, 065, 068; gaps at 010, 023, 041, 045). backend/scripts/migrate.js runs them in filename order and records each in schema_migrations.
- Blockchain objects come from 011_blockchain_tables.sql, 029_tamper_alert_integrity.sql, 049_blockchain_72h_rule.sql, report anchor columns in 040_report_events.sql, and the TamperAlert value in the notification type CHECK lists (the latest list is in 072_account_inactivity_archive.sql, which also has BlockchainOverdue). Keep audit_events (071), the account constraints (070) and the clock-suspect columns (075) in the baseline.

What to change:
1. Start a local Postgres (docker run postgres:16) with two empty databases, old and base.
2. Run the current 77 migrations on old with the existing runner. pg_dump --schema-only --no-owner --no-privileges old > /tmp/old.sql.
3. Write infra/db/migrations/000_baseline.sql by hand from that dump: same tables, columns, defaults, CHECKs, indexes, triggers and functions, minus every blockchain/tamper/anchor object and the TamperAlert type. Keep it readable: one section per area (users, projects, tasks, tickets, expenses, BOM, contracts, check-ins, notifications, settings) with short comments. Include the system_settings default rows the code expects (search the code for system_settings keys).
4. Move the 77 old files to infra/db/migrations-archive/ with a README line saying they are history only. Make migrate.js read only infra/db/migrations.
5. Run the baseline on base, dump it, and diff against /tmp/old.sql. Show me the diff; the only differences must be the removed blockchain objects (and ordering).
6. Point the backend tests at a database built from the baseline and run them.
7. Add docs/database.md: how to create a fresh DB, that HR migrations start at 100, and how to recreate the pilot users (Supabase invite + users row).

Why: a fresh database for a new system; one readable baseline is easier to review than 77 files of capstone history.

Done when:
- The schema diff shows only the blockchain objects missing.
- npm run migrate works on an empty database and npm test passes.

Before writing code, read migrate.js and the migrations and reply with a short plan. Wait for my OK, then build it.
```

### B4. Add the HR & Payroll Officer role

**Quick fix** • 1 d

**How it works today**

- `users.role` CHECK in 001 allows General Manager, Project Manager, Site Manager, Purchaser, System Administrator. `lib/roleLimits.js` caps active accounts per role.
- The web blocks mobile-only roles with `MOBILE_ONLY_ROLES = ["Site Manager", "Purchaser"]` in `App.jsx`; `RoleRoute` and the Sidebar decide menus. The System Administrator creates accounts in `routes/adminUsers.js` and `UserManagementPage`.
- The app routes each role after login in `mobile/lib/auth.ts` (`nextRouteAfterLogin`).

**What changes**

- New role "HR & Payroll Officer": web role, account cap 2 (setting), creatable by the System Administrator.
- A placeholder "HR" section in the web sidebar for HR, GM (and PM where later items say so). Pages come in phase 2.
- On the phone, GM, PM and HR log in to a placeholder manager screen instead of being refused (filled by P2).

**Why** HR runs payroll day to day and needs its own account and permissions, separate from the GM who approves.

**Done when**

- The admin can create an HR account; HR logs in on the web and sees only the HR placeholder and Notifications.
- HR is refused on routes for other roles (tests).

```text
Task B4 - Add the HR & Payroll Officer role

(Use the session rules pasted at the start of this session.)

How it works today:
- users.role CHECK (now in 000_baseline.sql) allows General Manager, Project Manager, Site Manager, Purchaser, System Administrator. lib/roleLimits.js caps active accounts per role.
- frontend/src/App.jsx has MOBILE_ONLY_ROLES = ["Site Manager", "Purchaser"]; RoleRoute and the Sidebar choose pages per role.
- routes/adminUsers.js and pages/Admin UserManagementPage create accounts and list allowed roles.
- mobile/lib/auth.ts nextRouteAfterLogin routes Site Manager and Purchaser; other roles are refused on the phone.

What to change:
1. Migration 100_hr_role.sql: replace the users.role CHECK to add 'HR & Payroll Officer' (guarded, re-runnable). Add the role to any other role CHECK lists you find.
2. roleLimits.js: HR limit 2, read from system_settings like the others.
3. adminUsers.js and UserManagementPage: HR can be created, edited, deactivated like the other roles; i18n label in English and Bisaya. Note: users.email must be a Gmail address (users_email_gmail_check, migration 020), and an account that never signs in is archived after 14 days (lib/accountArchive.js). Do not change either rule; tell me if the client's HR officer has no Gmail.
4. Web: HR is a web role. Add an "HR" sidebar group visible to HR and GM, with one placeholder page ("HR & Payroll - coming soon") behind RoleRoute. HR's sidebar shows only HR and Notifications.
5. Mobile: nextRouteAfterLogin sends General Manager, Project Manager and HR & Payroll Officer to a new placeholder screen app/manager/index.tsx ("Manager view") with a logout button. P2 fills it.
6. Tests: role CHECK accepts HR; requireRole refuses HR on GM/PM-only routes; account cap works.

Why: HR runs payroll day to day and needs its own permissions, separate from the GM who approves.

Done when:
- System Administrator creates an HR user; HR logs in on the web and sees the HR placeholder only.
- A GM logging in on the phone lands on the Manager view placeholder.
- npm test passes.

Before writing code, read the files and reply with a short plan. Wait for my OK, then build it.
```

### B5. Open the existing audit trail to HR

**Quick fix** • 0.5 d

**How it works today**

- Prod already has an append-only audit trail (CAP2 item C6): migration 071 `audit_events` (one row per changed value: `field`, `oldValue`, `newValue`, plus `actorId`, `actorRole`, `action`, `entityType`, `entityId` UUID, `projectId`, `reason`, `details`), a trigger that refuses UPDATE, DELETE and TRUNCATE, and `lib/audit.js` (`recordAudit`, `recordAudits`, `diffFields`) called on the caller's transaction.
- `routes/audit.js` serves project activity to GM and PM and the full log to the GM only. Nothing records changes to `system_settings`.

**What changes**

- HR can read the full log (and the GM keeps it). The web Activity log page shows under the HR sidebar group too.
- Writes to `system_settings` (existing settings pages) start recording audit rows, so W4 inherits the pattern.
- No new table and no new helper.

**Why** Payroll needs a record nobody can quietly edit. It exists already; HR just needs to see it, and every later item writes to it.

**Done when** An HR account sees the full log; changing a system setting shows a row with old and new value.

```text
Task B5 - Open the existing audit trail to HR

(Use the session rules pasted at the start of this session.)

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

Before writing code, read the files and reply with a short plan. Wait for my OK, then build it.
```

**Phase 1 gate:** all tests pass; web and app work as before minus blockchain; the two pilot users are recreated on the new services; an HR account exists.

## Phase 2 - Workforce

Give every worker one permanent record with dated history, so transfers, firing and rehire never lose anything, and load today's crew from the masterfile.

| # | Item | Tier | Est. |
| --- | --- | --- | --- |
| **W1** | Workforce tables and rules | **Real work** | 2 d |
| **W2** | Hire, rehire, transfer, separate, change rate | **Real work** | 2 d |
| **W3** | Workforce web screens | **Real work** | 2-3 d |
| **W4** | Payroll settings page | **Quick fix** | 1 d |
| **W5** | One-time masterfile import | **Real work** | 2 d |

### W1. Workforce tables and rules

**Real work** • 2 d

**How it works today** There are no worker records. The Excel links sheets by first name, so one typo pays the wrong person.

**What changes** Tables `pay_groups` (seeded Site, Office, OJT, Immersion), `workers`, `employment_stints`, `worker_rates`, `worker_assignments`, with database rules that stop overlapping stints, overlapping rates and two open assignments for one worker. `lib/workforce.js` answers "rate in force on date X" and "is this worker employed on date X".

**Why** A payslip must use the rate in force on each worked day, and history must survive firing and rehire.

**Done when** Overlapping stints or rates are refused by the database; `rateOn()` and `employedOn()` tests pass, including a rehire gap.

```text
Task W1 - Workforce tables and rules

(Use the session rules pasted at the start of this session.)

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

Before writing code, reply with a short plan (tables, constraints, tests). Wait for my OK, then build it.
```

### W2. Hire, rehire, transfer, separate, change rate

**Real work** • 2 d

**How it works today** Nothing; HR adds and removes names in the Excel.

**What changes** API under `/api/workforce` for HR (GM read-only): hire (warns on similar names), rehire (new stint on the same person), transfer (ends one assignment, starts another, notifies both Site Managers), separate (last day + reason; drops the worker from crew lists from the next day), change rate (effective date; a back-dated change is flagged for an adjustment on the next pay run). Every action writes `audit_events`.

**Why** Workers switch sites and get fired often; each move must keep history and reach the right Site Manager.

**Done when** Each action works through the API and shows in the audit log; a separated worker no longer appears in `crewForProject` the next day.

```text
Task W2 - Hire, rehire, transfer, separate, change rate

(Use the session rules pasted at the start of this session.)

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

Before writing code, reply with a short plan. Wait for my OK, then build it.
```

### W3. Workforce web screens

**Real work** • 2-3 d

**How it works today** Nothing; the HR sidebar group from B4 has a placeholder.

**What changes** "Workforce" page: a list (search, filter by status, pay group, site) and a worker profile with tabs Employment, Rates, Assignments (Attendance, Payslips, Cash advances and Disputes tabs show "coming soon" until their phases). Buttons for hire, rehire, transfer, separate and change rate, each a dialog with the server's messages under its fields. The hire dialog shows the similar-name warning before saving.

**Why** HR does all worker changes here instead of the Excel.

**Done when** HR can hire, transfer, separate, rehire and change a rate entirely in the browser; GM sees the same pages without the buttons.

```text
Task W3 - Workforce web screens

(Use the session rules pasted at the start of this session.)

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

Before writing code, reply with a short plan. Wait for my OK, then build it.
```

### W4. Payroll settings page

**Quick fix** • 1 d

**How it works today** `system_settings` holds key/value settings (check-in windows, role limits); there's no page to edit payroll ones.

**What changes** New keys with defaults: regular hours per day 8, OT cap 4, OT multiplier 1.00, photos per visit 10, phone-server clock gap flag 15 min, cash advance day Wednesday, net-pay floor 0 (none), office/OJT paydays 15 and last day, dispute age limit 3 days, PM acknowledgement required before payroll (warn only). A "Payroll settings" page for GM and HR; every change audited.

**Why** The client said limits must be editable without a developer.

**Done when** Changing the OT cap on the page changes what the server reads, and the audit log shows the old and new value.

```text
Task W4 - Payroll settings page

(Use the session rules pasted at the start of this session.)

How it works today: system_settings is a key/value table. lib/dailyCheckin.js reads check-in windows from it with defaults (SETTING_KEY, DEFAULT_WINDOWS). Copy that pattern.

What to change:
1. backend/src/lib/payrollSettings.js: one definition list (key, type, default, min, max, label key) and getPayrollSettings(client) returning typed values with defaults. Keys: payroll_regular_hours (8, 1-12), payroll_ot_cap_hours (4, 0-8), payroll_ot_multiplier (1.00, 1.00-3.00), attendance_photo_limit (10, 1-30), attendance_clock_gap_minutes (15), ca_day ("Wednesday"), ca_net_floor_pesos (0), office_paydays ("15,last"), dispute_age_days (3), pay_run_requires_pm_ack ("warn").
2. GET /api/payroll-settings (GM, HR, PM read), PATCH /api/payroll-settings (GM, HR): validate each key against its definition; recordAudit() each change with before/after.
3. Web page pages/Payroll/PayrollSettingsPage.jsx under the HR sidebar group: grouped sections (Attendance, Overtime, Cash advances, Pay groups, Disputes), each field with its unit and default shown.
4. Tests: out-of-range values refused; defaults returned when a key is missing; PM cannot PATCH.

Why: the client wants the limits editable without a developer.

Done when: changing the OT cap on the page changes getPayrollSettings() and shows in the Audit log. npm test passes.

Before writing code, reply with a short plan. Wait for my OK, then build it.
```

### W5. One-time masterfile import

**Real work** • 2 d

**How it works today** The crew, positions, sites and rates live only in JJC-PAYROLL-MASTERFILE.xlsx (20 sheets, linked by first name; about 32 site workers, 7 positions).

**What changes** HR uploads the workbook on a "Import from masterfile" page. The server reads it in memory (never stores the file), proposes one row per person with name, position, site, rate and pay group, and flags likely duplicates. HR edits and confirms each row; confirmed rows become hires through the same code as W2. Nothing is saved until HR confirms.

**Why** Typing 40 people by hand invites mistakes, and the sheets only have first names, so a person must check every row.

**Done when** HR imports the real workbook on the new system, confirms every row, and the Workforce list matches the sheet's current crew and rates.

```text
Task W5 - One-time masterfile import

(Use the session rules pasted at the start of this session.)

How it works today: the BOM import already reads .xlsx safely (lib/bomImport.js, lib/zipGuard.js); reuse its reader and zip-bomb guard. The client's workbook is NOT in the repo and must never be committed.

What to change:
1. Ask me to describe the workbook's sheet names and column headers (I will paste them; do not guess). Then write backend/src/lib/masterfileImport.js that reads the site payroll sheet(s), office and OJT sheets and the immersion sheet into proposed rows: { sourceSheet, sourceRow, name, position, payGroup, site, dailyRate or weeklyAllowance }.
2. POST /api/workforce/import/preview (HR, .xlsx only, size limit, zipGuard): returns proposed rows plus flags: same first name twice, name similar to an existing worker, missing rate, unknown site (match sites to projects by name, case-insensitive; unmatched -> HR picks).
3. POST /api/workforce/import/commit: takes the rows HR confirmed (edited on screen) and creates each through the same functions W2 uses, in one transaction, with audit reason "masterfile import". Refuse if any row is invalid; report which.
4. Web page pages/Workforce/MasterfileImportPage.jsx: upload, editable preview table (name, nickname, position, pay group, site, rate, start date default today), row flags, "Confirm all" button.
5. Tests with a small anonymized .xlsx fixture you generate in the test (Worker A, Worker B, ...), never real names.

Why: typing 40 people invites mistakes, and first-name-only sheets need a human check.

Done when: the fixture import works in tests; on a dev database, HR uploads the real file, confirms, and the Workforce list matches the sheet. The file is never written to disk or R2.

Before writing code, reply with a short plan. Wait for my OK, then build it.
```

**Phase 2 gate:** HR has confirmed every current site worker, their site and their rate on screen, and the GM agrees the list matches the Excel.

## Phase 3 - Site visits and push notifications

The Site Manager's morning, lunchtime and afternoon rounds (plus OT check-ups) become one phone screen per visit, with crew photos, present ticks and hours, merged with today's progress check-in. In parallel, push makes every notice reach the phone with the app closed.

| # | Item | Tier | Est. |
| --- | --- | --- | --- |
| **A1** | Attendance tables, merged with daily check-ins | **Real work** | 1-2 d |
| **A2** | Submit a visit: server rules | **Real work** | 2-3 d |
| **A3** | Visits in the offline queue | **Real work** | 1-2 d |
| **A4** | Phone: Visits and Crew tabs | **Real work** | 3 d |
| **A5** | Web: Attendance review grid and PM acknowledgement | **Real work** | 2 d |
| **P1** | Push notifications with the app closed | **Real work** | 2 d |
| **P2** | Manager view on the phone (GM, PM, HR) | **Real work** | 2 d |

### A1. Attendance tables, merged with daily check-ins

**Real work** • 1-2 d

**How it works today**

- `daily_progress_checkins` (migration 048, now in the baseline): one row per project, date, slot (`Morning`, `Midday`, `EndOfDay`) and Site Manager, with `clientSubmissionId` UNIQUE, `capturedAt` (phone) and `submittedAt` (server), `onTime`; photos in `daily_checkin_photos`; one PM review per check-in in `daily_progress_reviews`.
- `checkinDate` is taken from the phone's `capturedAt`.

**What changes**

- `attendance_sheets`: one per visit, linked 1:1 to the check-in for Morning / Midday / EndOfDay, or standalone for `OT` (can repeat). Holds both timestamps, the phone's `lastServerSeenAt` and `clockSuspect` (as check-ins do since migration 075), the sync delay, and flags.
- `attendance_sheet_photos`, `attendance_photo_tags` (worker x photo), `attendance_lines` (worker, present, regular hours, OT hours, late minutes, flags), `attendance_reviews` (PM acknowledge or flag).
- Lines, photos and tags are insert-only (trigger). A worker appears once per sheet.

**Why** One visit should be one thing for the Site Manager, and the PM already reviews check-ins.

**Done when** The constraints refuse a duplicate worker on a sheet, an UPDATE of a line and a second Morning sheet for the same project/day/SM.

```text
Task A1 - Attendance tables, merged with daily check-ins

(Use the session rules pasted at the start of this session.)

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

Before writing code, reply with a short plan. Wait for my OK, then build it.
```

### A2. Submit a visit: server rules

**Real work** • 2-3 d

**How it works today** `POST /api/checkins` (Site Manager) validates the check-in in `lib/dailyCheckin.js` (UUID, capturedAt not in the future, max age, slot window -> `onTime`); `POST /api/checkins/photo` passes the photo through lib/fileSafety.js inspectUpload() (real type, re-encoded). Since migration 075, lib/clockCheck.js marks a check-in clockSuspect (never on time) when capturedAt is earlier than the phone's lastServerSeenAt.

**What changes** One endpoint `POST /api/visits` that saves the progress check-in and the attendance sheet in one transaction, with these rules:

- Only the project's assigned Site Manager. Workers must be employed that day (separated -> refused). A worker not assigned to the project is allowed and flagged `notAssignedHere`.
- Every present worker is tagged to at least one photo of the visit; photo count <= the setting.
- EndOfDay carries regular hours and late minutes (defaults 8 and 0); OT carries OT hours; an OT line entered next morning for yesterday is allowed and flagged `noOtPhoto`.
- Clock check: reuse `lib/clockCheck.js`. A turned-back phone clock marks the sheet `clockSuspect`; a long gap between capture and arrival is flagged as late sync. Both are flagged, never refused.
- Double-pay guard: if a worker's regular + OT across all sheets that day passes the regular limit + OT cap, the new line gets `needsHrReview`, and both Site Managers and HR are notified.
- Site Manager history endpoint returns hours only, never money; PM sees own projects; GM and HR all.

**Why** These are the rules that make the photo non-negotiable and stop double pay without losing honest offline work.

**Done when** Tests cover every rule above, and a replay of the same `clientSubmissionId` returns the first result without duplicating anything.

```text
Task A2 - Submit a visit: server rules

(Use the session rules pasted at the start of this session.)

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

Before writing code, reply with a short plan. Wait for my OK, then build it.
```

### A3. Visits in the offline queue

**Real work** • 1-2 d

**How it works today** `mobile/lib/sync/` queues `expense` and `daily_checkin` items in SQLite (72 h / 100 items), uploads photos first (`checkin.js`, `task-photo.js`), then calls `POST /api/sync`, which dispatches by type in `routes/sync.js` (lines \~393-394) and records `synced_actions`.

**What changes** New item type `site_visit` replacing `daily_checkin` for Site Managers: photos upload first, then the visit. The phone caches each project's crew list (from `crewForProject`) for offline use.

**Why** Sites have weak signal; a visit made offline must arrive later with its original phone time and photos.

**Done when** A visit made in airplane mode syncs once the phone is online, with the photos, and a second sync of the same item creates nothing new.

```text
Task A3 - Visits in the offline queue

(Use the session rules pasted at the start of this session.)

How it works today: mobile/lib/sync/{db.js, sync.js, checkin.js, task-photo.js, offline-cache.js, server-clock.js}; backend routes/sync.js dispatches item types 'expense' and 'daily_checkin' (syncDailyCheckin) and records synced_actions; limits 72 h / 100 items.

What to change:
1. Backend routes/sync.js: add type 'site_visit' -> siteVisit.saveVisit (A2), same replay safety as daily_checkin. Keep 'daily_checkin' working for old queued items.
2. Mobile: mobile/lib/sync/site-visit.js modelled on checkin.js: store the visit with local photo file paths, capturedAt and lastServerSeenAt (server-clock.js, as checkin.js does); on sync upload each photo through POST /api/visits/photo, swap in the returned keys, then send the item. A failed photo upload keeps the item queued.
3. offline-cache.js: cache GET /api/workforce/crew?projectId (new endpoint: crewForProject for today + workers the SM recorded there in the last 14 days; name, nickname, code, no rates) per assigned project.
4. Tests in mobile/lib/sync/test: queued visit with photos survives restart; replay sends the same clientSubmissionId; item older than 72 h is reported, not sent.

Why: sites have weak signal; an offline visit must arrive later with its original phone time and photos.

Done when: the tests pass; manual check: airplane mode -> record a visit with 2 photos -> back online -> it appears on the web once.

Before writing code, reply with a short plan. Wait for my OK, then build it.
```

### A4. Phone: Visits and Crew tabs

**Real work** • 3 d

**How it works today** The Site Manager has a check-in screen (`mobile/app/site-manager/checkin.tsx`, `checkin/[id].tsx`) using `expo-camera`, and tabs in `mobile/app/(tabs)/_layout.tsx`.

**What changes**

- **Visits** tab, Today: one card per project and visit (Morning, Lunchtime, Afternoon, OT check-up). A visit screen = camera (in-app only, no gallery), crew list with present ticks, every present worker auto-tagged to the first photo, untag and "take photo for this worker", progress fields from today's check-in, and on Afternoon the hours and late minutes (defaults 8 and 0). Send is disabled until every present worker is tagged.
- **Visits** tab, History: sent visits read-only, hours only, with each line's status.
- **Crew** tab: crew per site, add a worker from another site for a split day. (Requests for cash advances and disputes come in CA2 and D2.)

**Why** This is the Site Manager's whole daily job in the app.

**Done when** A Site Manager does all three visits for one site in under 2 minutes each, offline included, and the history shows them read-only.

```text
Task A4 - Phone: Visits and Crew tabs

(Use the session rules pasted at the start of this session.)

How it works today: mobile/app/site-manager/checkin.tsx and checkin/[id].tsx (camera, slot, offline submit), mobile/app/(tabs)/_layout.tsx (tabs per role), mobile/lib/i18n-context.tsx, theme-provider.tsx. A2 and A3 provide the API and queue.

What to change:
1. Replace the Site Manager's check-in entry with a Visits tab: Today (cards per assigned project x visit, showing done / due / late against the check-in windows) and History (GET /api/visits/mine, read-only, hours only, line status chips).
2. Visit screen app/site-manager/visit/[projectId]/[visit].tsx:
   - camera via expo-camera only (no image picker); up to the photo limit from settings (cached);
   - crew list from the offline cache with present toggles; "Add worker from another site" search;
   - photo tagging: all present workers start tagged to photo 1; tap a photo to untag/tag; any present worker without a tag shows "Needs a photo" with a button that opens the camera for them;
   - Morning/Midday: present ticks + the progress fields from the existing check-in form; EndOfDay: also regular hours (default 8) and late minutes (default 0) per worker, edit only the exceptions; OT: OT workers + OT hours, and a "Record yesterday's OT" option that marks no photo;
   - Send disabled until every present worker is tagged and required fields are filled; sends through the A3 queue.
3. Crew tab: projects -> crew list (name, nickname, code, "not assigned here" badge), no money anywhere.
4. All text through i18n (English and Bisaya). Keep screens usable one-handed: large tap targets, numeric keypad for hours.
5. Unit tests in mobile/lib for the tagging rule and the hours defaults.

Why: this is the Site Manager's whole daily job in the app.

Done when: on a dev build, a Site Manager records Morning, Lunchtime and Afternoon visits for one site (one offline), each in under 2 minutes, and History shows them read-only. Mobile checks pass.

Before writing code, reply with a short plan and a text sketch of the visit screen. Wait for my OK, then build it.
```

### A5. Web: Attendance review grid and PM acknowledgement

**Real work** • 2 d

**How it works today** PMs review check-ins through `GET /api/checkins/project/:projectId` and `PATCH /api/checkins/:id/review`.

**What changes** An "Attendance" page: a grid of sites x days for a week, each cell showing visits done and flags. Opening a day shows each visit's photos (signed links), both timestamps, the lines, and flags (over limit, clock gap, late sync, not assigned here, no OT photo). PM acknowledges or flags; GM and HR see all sites; PM only their projects. A Crew & Attendance tab on the project page links here.

**Why** The PM's acknowledgement is the check before payroll, and HR needs the flags in one place.

**Done when** A PM sees only their sites, acknowledges a day, and the cell turns acknowledged; HR sees every flag for the week.

```text
Task A5 - Web: Attendance review grid and PM acknowledgement

(Use the session rules pasted at the start of this session.)

How it works today: A2 added GET /api/visits/project/:projectId and PATCH /api/visits/:sheetId/review. Read the existing check-in review UI on the project page (search frontend/src for "checkins") and reuse its photo viewer.

What to change:
1. GET /api/visits/grid?weekStart (PM own projects, GM, HR): per project x day -> visits done, flag counts, review state.
2. pages/Attendance/AttendanceGridPage.jsx: week picker; rows = sites, columns = Mon-Sat; cells show M / L / A / OT dots and a flag badge; filter "only flagged".
3. Day drawer: per visit -> photos (signed URLs), phone time vs server time with the gap, lines (worker, present, hours, OT, late, flags), tags shown on hover; Acknowledge / Flag (comment required) for the project's PM.
4. Project detail page: "Crew & Attendance" tab with the current crew and a link into the grid filtered to that project.
5. Sidebar: Attendance for PM, GM, HR. i18n for everything.
6. Backend tests for grid scoping.

Why: the PM's acknowledgement is the check before payroll, and HR needs the flags in one place.

Done when: a PM sees only their sites and can acknowledge a day; HR sees all sites and every flag. Web build and lint pass.

Before writing code, reply with a short plan. Wait for my OK, then build it.
```

### P1. Push notifications with the app closed

**Real work** • 2 d

**How it works today** `notify(client, { recipientIds, excludeUserId, type, entityType, entityId, message })` inserts notification rows inside the caller's transaction. The phone polls the notifications table only while open (`mobile/lib/sync/new-notifications.js`, `notification-events.ts`). No push library is installed.

**What changes**

- `device_push_tokens` table; `POST /api/me/push-tokens` and `DELETE` on logout.
- `notify()` also marks each row `push_status = 'pending'`.
- A sender timer in `server.js` (every 5 s, like the existing `timers.push(...)`) sends pending rows in batches to Expo's push API after commit, retries failures, removes tokens Expo reports as dead.
- Phone: `expo-notifications`, permission prompt after login, Android channel, tap opens the right screen using the notification's entity.

**Why** The client wants alerts (acknowledged requests, approvals, disputes) even when the app is closed. Plugging into `notify()` makes every existing and new notice push for free.

**Done when** With the app fully closed, approving something on the web makes the phone buzz within \~10 s, and tapping opens the item. Needs an EAS dev build and the Firebase setup from "Before you start" (push doesn't work in Expo Go).

```text
Task P1 - Push notifications with the app closed

(Use the session rules pasted at the start of this session.)

How it works today: backend/src/lib/notify.js notify() inserts rows into notifications inside the caller's transaction (notifySafely uses a savepoint). routes/notifications.js lists them with deep-link joins. server.js registers timers with timers.push(setInterval(...)) and gracefulShutdown.js clears them. Mobile polls via mobile/lib/sync/new-notifications.js and mobile/lib/notification-events.ts.

What to change:
1. Migration 120_push.sql: device_push_tokens (tokenId, userId, expoPushToken UNIQUE, platform, createdAt, lastSeenAt); notifications.push_status VARCHAR(10) DEFAULT 'pending' CHECK in ('pending','sent','failed','none'), push_attempts INT DEFAULT 0, push_sent_at.
2. Routes: POST /api/me/push-tokens { token, platform } (upsert, any logged-in role), DELETE /api/me/push-tokens/:token.
3. backend/src/lib/pushSender.js: sendPendingPushes() selects up to 100 pending rows FOR UPDATE SKIP LOCKED, joins tokens, POSTs to https://exp.host/--/api/v2/push/send in chunks of 100 (title = app name, body = message, data = { notificationId, type, entityType, entityId }), marks sent/failed, increments attempts (give up after 5), deletes tokens with DeviceNotRegistered. Rows for users with no token -> 'none'. Register it in server.js every 5 s; skip if PUSH_ENABLED != 'true'.
4. Mobile: install expo-notifications; mobile/lib/push.ts: after login ask permission, create Android channel "default", get the Expo push token with the EAS projectId, POST it; on logout DELETE it; on notification tap route by entityType using the same map the in-app notifications list uses (mobile/lib/notificationMeta.ts). Add the plugin to app.config.js.
5. Tests: notify() rows start pending; sender marks sent with a mocked fetch; dead token deleted; rollback of the caller's transaction leaves nothing to send.

Why: alerts must arrive with the app closed; plugging into notify() makes every notice push.

Done when: tests pass; on an EAS dev build with the app closed, a PM acknowledging a visit on the web makes the Site Manager's phone buzz within ~10 s, and the tap opens the visit.

Before writing code, reply with a short plan. Wait for my OK, then build it.
```

### P2. Manager view on the phone (GM, PM, HR)

**Real work** • 2 d

**How it works today** After B4, GM, PM and HR land on a placeholder "Manager view" screen.

**What changes** A small tabbed view: **Alerts** (notification inbox, tap opens the item), **Attendance** (today's visits for their sites with photos and flags; PM can acknowledge), **Approvals** and **Disputes** (empty states now; CA2, R3 and D2 fill them). Push token registration from P1 runs for these roles too.

**Why** The client wants GM, PM and HR alerted on their phones, with quick approvals, while heavy work stays on the web.

**Done when** A PM gets a push for a flagged visit, opens it in the manager view and acknowledges it from the phone.

```text
Task P2 - Manager view on the phone (GM, PM, HR)

(Use the session rules pasted at the start of this session.)

How it works today: app/manager/index.tsx is a placeholder (B4); mobile/app/notifications.tsx is the existing inbox; P1 registers push tokens for any role.

What to change:
1. app/manager/_layout.tsx with tabs Alerts, Attendance, Approvals, Disputes, Account. Reuse the notifications screen for Alerts.
2. Attendance: today's visits for the user's scope (GET /api/visits/grid for today), open a visit to see photos and lines; PM can Acknowledge/Flag (PATCH /api/visits/:id/review). Hours only for this screen (no pay amounts on the phone).
3. Approvals and Disputes: empty states with a short explanation; leave a clear extension point (a list fed by one endpoint each) for CA2, R3 and D2.
4. Deep links from push taps land on the right manager screen for these roles.
5. i18n; mobile tests for routing by role.

Why: GM, PM and HR get phone alerts and quick actions; heavy work stays on the web.

Done when: a PM gets a push for a flagged visit, opens it in the manager view and acknowledges it. Mobile checks pass.

Before writing code, reply with a short plan. Wait for my OK, then build it.
```

**Phase 3 gate:** one Site Manager uses the Visits tab for one real week (offline at least once) alongside the paper/Excel; the PM acknowledges every day; a push arrives with the app closed.

## Phase 4 - Pay runs and payslips

The weekly site payroll is built from the visits, reviewed by HR, approved by the GM and released as locked payslips. Nothing replaces the Excel until R6 passes.

| # | Item | Tier | Est. |
| --- | --- | --- | --- |
| **R1** | The pay calculation, tested against the masterfile | **Real work** | 2-3 d |
| **R2** | Pay runs: build, review, approve, release, lock | **Real work** | 3 d |
| **R3** | Pay run screen and GM approval | **Real work** | 2-3 d |
| **R4** | Payslip PDFs, received sheet, cash summary | **Real work** | 2 d |
| **R5** | Excel export in the old column order | **Quick fix** | 1 d |
| **R6** | Excel parity check, three weeks in a row | **Check only** | 3 weeks |

### R1. The pay calculation, tested against the masterfile

**Real work** • 2-3 d

**How it works today** The PAYROLL - SITE NEW sheet computes per worker: regular pay = H × D/8, OT pay = OT × D/8, late deduction = L × D/480, plus allowances and "adjustment from last payroll", minus cash advance, net rounded to the peso. Immersion: weekly allowance ÷ 6 × days rendered, plus OT.

**What changes** `lib/payCalc.js`: a pure function (no database) that takes a worker's lines for the period (date, project, hours, OT, late, rate in force that day) plus allowances, adjustments and deductions, and returns payslip lines, each with the numbers it used, and the net. Money in centavos; OT multiplier and holiday premium from settings (1.00 and off). Tests use rows copied from the masterfile with names replaced.

**Why** This is the one place where a wrong peso hurts a worker. Keeping it pure makes it easy to test against the sheet.

**Done when** Every fixture row (at least 20, including half days, 30-minute lates, split-site days, a mid-week raise, split CA deductions and allowances) gives the same net as the Excel.

```text
Task R1 - The pay calculation, tested against the masterfile

(Use the session rules pasted at the start of this session.)

How it works today: the client's Excel computes site pay per worker as
  regular = H x D / 8, OT = OT x D / 8, late = L x D / 480,
  net = regular + OT + allowances + adjustments - cash advance - late, rounded to the peso.
Immersion: weekly allowance / 6 x days rendered + OT at (allowance / 6 / 8) per hour.
D = daily rate, H = regular hours, OT = overtime hours, L = late minutes.

What to change:
1. backend/src/lib/payCalc.js, pure functions, no database, no Date.now():
   computeSlip({ payGroup, days: [{ date, projectId, regularHours, otHours, lateMinutes, rateCentavos, rateKind }], allowances: [{label, amountCentavos}], adjustments: [{label, amountCentavos, sourceId}], deductions: [{kind:'cash_advance'|'other', label, amountCentavos, sourceId}], settings: { otMultiplier, holidayPremium:false } })
   -> { lines: [{ kind, label, qty, unit, rateCentavos, amountCentavos, projectId?, date?, sourceIds }], grossCentavos, deductionsCentavos, netCentavos, netRoundedCentavos, roundingCentavos }.
   - One earnings line per day and project (so split days and labor cost per project work), plus one per allowance/adjustment.
   - Use integer centavos. Compute each line exactly as a fraction and round each line to the centavo (half up); round net to the whole peso (half up) and return the rounding as its own line.
   - otMultiplier default 1.00; holiday premium off (no line when zero).
2. I will give you rows from the masterfile with names replaced (worker, rate, Mon-Sat hours, OT, late minutes, allowance, CA, expected net). Put them in backend/test/fixtures/payroll-site.json. Ask me for them; do not invent expected values.
3. backend/test/payCalc.test.js: every fixture row matches expected net exactly. If a row is off by a peso or less, show me the line-by-line numbers so we can find the sheet's rounding rule; adjust the rounding to match the sheet, not the other way round.
4. Extra tests: rate change mid-week uses each day's rate; split day across two projects gives two lines; zero hours gives no line; negative net is allowed in the function (R2 and CA1 handle the floor).

Why: this is where a wrong peso hurts a worker; a pure function is easy to test against the sheet.

Done when: every fixture row equals the Excel net and npm test passes.

Before writing code, reply with a short plan. Wait for my OK and the fixture rows, then build it.
```

### R2. Pay runs: build, review, approve, release, lock

**Real work** • 3 d

**How it works today** HR copies hours into the PAYROLL sheet every Saturday; there is no approval step or locking.

**What changes**

- Tables `pay_periods`, `pay_runs` (group, period, status Draft -> Submitted -> Approved -> Released -> Paid, or Returned), `payslips`, `payslip_lines` (with links to the attendance lines, corrections or ledger entries they came from).
- Building a draft reads the period's attendance (EndOfDay regular hours and late, OT sheets), each day's rate, and pending adjustments, then runs `payCalc`. Warnings: unacknowledged days, `needsHrReview` lines, open disputes, workers with no rate.
- HR adds allowances, adjustments and deductions with reasons (until CA1 exists, cash advances are entered as a "Cash advance" deduction line).
- Release locks payslips and lines by trigger. A line that arrives after approval (late sync, late OT) or a back-dated rate change becomes an adjustment on the next run.
- Every step notifies the next person and writes `audit_events`.

**Why** A released payslip must never change, and every peso must trace back to attendance.

**Done when** A released payslip can't be updated in psql; a late Saturday line shows up as next week's adjustment; each payslip line opens its source.

```text
Task R2 - Pay runs: build, review, approve, release, lock

(Use the session rules pasted at the start of this session.)

How it works today: R1 gives lib/payCalc.js; A1/A2 the attendance tables; W1 lib/workforce.js rateOn(); W4 getPayrollSettings(); B5 recordAudit().

What to change:
1. Migration 130_pay_runs.sql:
   - pay_periods (periodId, payGroup, startDate, endDate, payday; UNIQUE payGroup+startDate).
   - pay_runs (runId, periodId UNIQUE, status CHECK Draft/Submitted/Returned/Approved/Released/Paid, builtAt, builtBy, submittedAt, approvedBy, approvedAt, releasedAt, returnComment).
   - payslips (payslipId, runId, workerId, grossCentavos, deductionsCentavos, netCentavos, locked BOOLEAN, paidAt NULL, receivedPhotoKey NULL; UNIQUE runId+workerId).
   - payslip_lines (lineId, payslipId, kind, label, qty, unit, rateCentavos, amountCentavos, projectId NULL, workDate NULL, sourceType ('attendance_line','correction','ca_ledger','manual','late_arrival','rate_backdate'), sourceIds UUID[], reason NULL, createdBy).
   - pay_adjustments_pending (adjId, workerId, amountCentavos or hours fields, reason, sourceType, sourceId, createdAt, consumedByPayslipId NULL) for items that belong to the next run.
   - Trigger: once payslips.locked = true, refuse UPDATE/DELETE on the payslip (except setting paidAt/receivedPhotoKey once) and on its lines.
2. backend/src/lib/payRuns.js: ensurePeriod(group, date) (site = Mon-Sat, payday Saturday); buildDraft(runId) deletes and rebuilds a Draft's slips from: EndOfDay lines (regular, late) + OT lines in the period, rateOn() per day, unconsumed pay_adjustments_pending; warnings list (unacknowledged sheets, needsHrReview lines, workers with lines but no rate, open disputes later).
3. Routes /api/pay-runs (HR build/edit/submit/mark paid; GM approve/return; PM read their projects' share = lines whose projectId is theirs):
   POST /build {payGroup, periodStart}; POST /:id/lines {payslipId, kind, label, amount, reason} (Draft only); POST /:id/submit; POST /:id/approve; POST /:id/return {comment}; POST /:id/release (locks); POST /payslips/:id/paid {receivedPhotoKey?}.
4. Late data: attendance lines saved after the run's approvedAt for a date inside its period -> pay_adjustments_pending (sourceType 'late_arrival'); W2 back-dated rates -> 'rate_backdate' adjustments with the difference per affected released day.
5. notify(): Submitted -> GMs; Approved/Returned -> HR; Released -> the period's Site Managers ("payslips ready", no amounts) and PMs. recordAudit() on every transition.
6. Tests: build from fixture attendance equals payCalc; lock trigger; late arrival becomes next run's adjustment; PM sees only their share; transitions in the wrong order are refused.

Why: a released payslip never changes, and every peso traces back to attendance.

Done when: the tests pass; a released payslip can't be updated in psql; each payslip line lists its source ids.

Before writing code, reply with a short plan. Wait for my OK, then build it.
```

### R3. Pay run screen and GM approval

**Real work** • 2-3 d

**How it works today** Nothing; HR works in the PAYROLL sheet.

**What changes** "Pay runs" page: runs per group and period with status. A run looks like the PAYROLL sheet (a row per worker: days, hours, OT, late, gross, CA, adjustments, net), with warnings on top. Clicking any number shows its source lines (and photos for attendance). HR adds lines with reasons and submits; GM approves or returns with a comment, on the web or in the manager view's Approvals tab. PM sees only their projects' share.

**Why** HR and the GM already think in the sheet's layout, and clicking through to the source is how they answer "why is my pay this?".

**Done when** HR builds, adjusts and submits a run; the GM approves it from the phone; HR releases it.

```text
Task R3 - Pay run screen and GM approval

(Use the session rules pasted at the start of this session.)

How it works today: R2 gives /api/pay-runs. P2 left an Approvals extension point in the manager view.

What to change:
1. pages/Payroll/PayRunsPage.jsx: list by group and period (status chips, totals); "Build this week" for HR.
2. pages/Payroll/PayRunDetailPage.jsx: warnings panel; a grid with one row per worker (code, name, site(s), days, regular hours, OT, late min, gross, CA, adjustments, net) and a totals row; click a cell -> side panel with the payslip lines and their sources (attendance line -> visit with photos; adjustment -> reason). HR: add line dialog (kind, amount, reason) in Draft; Submit. GM: Approve / Return with comment. HR: Release (confirm), then mark paid per worker or all, with an optional photo of the signed received sheet.
3. PM view: same page filtered to their projects' lines, read-only.
4. Manager view (mobile) Approvals tab: pay runs waiting for the GM with totals, worker count, warnings count, Approve / Return. No per-worker amounts on the phone beyond totals.
5. i18n, money formatter, RoleRoute. Backend tests already cover the API; add web lint/build.

Why: HR and GM think in the sheet's layout, and click-through answers "why is my pay this?".

Done when: HR builds, adjusts and submits a run; the GM approves from the phone; HR releases it and payslips are locked.

Before writing code, reply with a short plan. Wait for my OK, then build it.
```

### R4. Payslip PDFs, received sheet, cash summary

**Real work** • 2 d

**How it works today** HR fills payslips by hand, three per page; a signed "payroll received" sheet per site; the OTHERS tab reconciles cash received from JJC. `lib/reportPdf.js` already builds PDFs with pdfmake.

**What changes** From a released run: payslips three per A4 page to cut (today's layout, no "Holiday Pay" line while it's zero), one PDF per worker, a received sheet per site with a signature column, and a cash summary per site with the total and the peso bills and coins to prepare.

**Why** Pay is cash in envelopes; these are the papers HR prints every Saturday.

**Done when** The PDFs for a fixture run print correctly on A4, and the cash summary's denominations add up to the site's total.

```text
Task R4 - Payslip PDFs, received sheet, cash summary

(Use the session rules pasted at the start of this session.)

How it works today: lib/reportPdf.js uses pdfmake (read it for fonts and layout helpers). I will attach a photo or scan of today's payslip layout; match its fields and order.

What to change:
1. backend/src/lib/payslipPdf.js: payslipsSheet(runId) -> A4, three payslips per page with cut lines; workerPayslip(payslipId); receivedSheet(runId, projectId) -> table of workers (name, net, signature column), site total; cashSummary(runId) -> per site: total and denominations (1000, 500, 200, 100, 50, 20 bills; 20, 10, 5, 1 coins) using a greedy split per worker envelope, summed per site.
2. Payslip fields: company name, period, worker name and code, position, site(s), days, rate, regular, OT, allowances, adjustments (each with label), gross, cash advance, late, other deductions, net, CA balance after this slip (once CA1 exists; leave a hook), prepared by / received by lines. Hide any zero line, including Holiday Pay.
3. Routes (HR, GM; PM for their sites' received sheets): GET /api/pay-runs/:id/payslips.pdf, /payslips/:id.pdf, /:id/received/:projectId.pdf, /:id/cash-summary.pdf. Only for Released or Paid runs.
4. Tests: denominations sum to each envelope; PDFs generate for a fixture run without error.

Why: pay is cash in envelopes; these are the papers HR prints every Saturday.

Done when: the fixture run's PDFs print correctly on A4 and the cash summary adds up.

Before writing code, reply with a short plan. Wait for my OK, then build it.
```

### R5. Excel export in the old column order

**Quick fix** • 1 d

**How it works today** Nothing to compare against except the Excel itself.

**What changes** Each run downloads as .xlsx with the same columns, in the same order, as the PAYROLL - SITE NEW sheet, plus a "Difference" column HR can fill when pasting the Excel's net beside it.

**Why** The parity check (R6) is a side-by-side; the same layout makes it a 5-minute job.

**Done when** The export opens in Excel with the old headers in order and the totals match the run.

```text
Task R5 - Excel export in the old column order

(Use the session rules pasted at the start of this session.)

How it works today: the backend can already write .xlsx (search for exceljs or xlsx in backend/package.json and reuse it). I will paste the PAYROLL - SITE NEW sheet's header row; use it exactly.

What to change:
1. GET /api/pay-runs/:id/export.xlsx (HR, GM): one sheet in the old column order, one row per worker, totals row, numbers as numbers (not text), peso format.
2. Add columns at the far right: "Excel net" (blank) and "Difference" (formula = system net - Excel net) so HR can paste and compare.
3. A Download Excel button on the run page.
4. Test: headers equal the given list; totals equal the run's totals.

Why: R6 is a side-by-side; the same layout makes it quick.

Done when: the export opens with the old headers in order and the totals match.

Before writing code, reply with a short plan. Wait for my OK and the header row, then build it.
```

### R6. Excel parity check, three weeks in a row

**Check only** • 3 weeks

**How it works today** The Excel is the payroll.

**What changes** For three consecutive Saturdays, HR runs both: the Excel as usual and the system's run from the visits. After each, paste the Excel net into the R5 export. Every difference is explained and fixed (a code bug, a missed visit, or a sheet mistake) before the next week.

**Why** The client's people get paid from this. Switching only after three clean weeks protects them and you.

**Done when** Three weeks in a row, every worker's net equals the Excel to the peso (or the difference is a proven Excel error the GM signs off). Then the GM decides the Excel stops.

```text
Task R6 - Excel parity week review (run after each parallel week)

(Use the session rules pasted at the start of this session.)

This is a review task, not a feature. I will attach this week's R5 export with the "Excel net" column filled in.

1. List every worker whose Difference is not zero, sorted by size.
2. For each, trace the system's number: payslip lines -> attendance lines -> visits (dates, hours, OT, late) and rates used; compare with what the Excel row shows (I will paste that row).
3. Classify each difference: code bug (point to the file and line), data entry (missing or wrong visit, missing adjustment), or Excel error. Do not change any code in this task.
4. Give me a short report: count by class, the fixes needed, and whether this week passes (all differences zero or proven Excel errors).
```

**Phase 4 gate:** R6 passes three weeks in a row. The GM signs off that the Excel stops for site payroll.

## Phase 5 - Cash advances

Wednesday cash advances become ledger entries with a repayment plan, approved by the PM and deducted automatically on the next pay run. This replaces the manual "Cash advance" lines R2 allowed during the parity weeks.

| # | Item | Tier | Est. |
| --- | --- | --- | --- |
| **CA1** | Cash advance ledger and pay run deductions | **Real work** | 2 d |
| **CA2** | Request, approve, release: phone and web | **Real work** | 3 d |
| **CA3** | Opening balances, final pay, write-off | **Real work** | 1-2 d |

### CA1. Cash advance ledger and pay run deductions

**Real work** • 2 d

**How it works today** Each advance is a dated tab in the Excel (23 of 26 on Wednesdays), usually 1,000, with notes like "1000 but only deduct half". During the parity weeks, R2 takes advances as manual deduction lines.

**What changes** Tables `cash_advances` (requested, approved, released, installment, status) and `cash_advance_ledger` (advance, deduction, correction, write-off; insert-only). Balance is always the sum of the ledger. Building a pay run adds a cash advance deduction line per worker (the installment, or the whole balance by default), never taking net below the floor setting; whatever it can't take rolls forward and shows as "CA balance" on the payslip. Releasing the run writes the deduction ledger entries.

**Why** A typed balance drifts; a ledger that only adds rows can always be explained.

**Done when** A 1,000 advance with a 500 installment is deducted 500 on two runs and the balance reaches 0; the floor test rolls the rest forward.

```text
Task CA1 - Cash advance ledger and pay run deductions

(Use the session rules pasted at the start of this session.)

How it works today: R2's payRuns.js builds drafts and accepts manual deduction lines; payCalc.js accepts deductions of kind 'cash_advance'. W4 has ca_day and ca_net_floor_pesos.

What to change:
1. Migration 140_cash_advances.sql:
   - cash_advances (caId, workerId, projectId NULL, requestedBy, requestedAt, requestedCentavos, requestNote, status CHECK Requested/Approved/Rejected/Released/Cancelled, approvedBy, approvedAt, approvedCentavos, rejectReason, releasedBy, releasedAt, slipPhotoKey, installmentCentavos NULL (NULL = deduct all next run)).
   - cash_advance_ledger (entryId, workerId, caId NULL, kind CHECK advance/deduction/correction/write_off, amountCentavos (advance +, deduction -, correction +/-, write_off -), payslipLineId NULL, reason, createdBy, createdAt). Insert-only trigger. A correction or write_off needs a reason.
   - view cash_advance_balances (workerId, balanceCentavos = SUM(amount)).
2. lib/cashAdvances.js: balance(workerId); plannedDeduction(workerId) = min(balance, sum of open advances' installments or the whole balance) ; applyFloor(netBeforeCa, planned, floor) -> amount actually deducted.
3. payRuns.buildDraft: replace manual CA handling: add one 'cash_advance' deduction per worker with a balance, using plannedDeduction and applyFloor; store the remaining balance on the payslip (caBalanceAfterCentavos column on payslips). Manual CA lines are no longer allowed once this ships.
4. Release: inside the release transaction insert a 'deduction' ledger entry per CA line, linked to the payslip line.
5. Tests: installment over two runs; floor rolls forward; release writes ledger rows exactly once; ledger UPDATE refused; balance equals sum.

Why: a typed balance drifts; an add-only ledger can always be explained.

Done when: the tests pass and a run's payslip shows the CA line and the balance after it.

Before writing code, reply with a short plan. Wait for my OK, then build it.
```

### CA2. Request, approve, release: phone and web

**Real work** • 3 d

**How it works today** Workers ask the Site Manager; the PM says yes by message; HR hands out cash and opens a new tab.

**What changes**

- **Site Manager (phone, Crew tab):** request an advance for a worker (amount, note), any day; on a day other than the CA day the note is required. A Requests tab shows its status.
- **PM (phone manager view and web):** approve (possibly a lower amount, optional installment) or reject with a reason, for workers on their projects. A request the PM files is approved as it's sent. Office staff requests go to the GM.
- **HR (web):** release (cash given), attach a photo of the signed slip; balances list of every worker; each worker's ledger on the profile.
- Push at every step.

**Why** The client confirmed the PM of the worker's project approves, and the PM can file too.

**Done when** A Site Manager requests on Wednesday, the PM approves from the phone, HR releases on the web, and Saturday's run deducts it.

```text
Task CA2 - Request, approve, release: phone and web

(Use the session rules pasted at the start of this session.)

How it works today: CA1 gives the tables and lib/cashAdvances.js. P2 has the Approvals extension point; A4 has the Crew tab.

What to change:
1. Routes /api/cash-advances:
   - POST / (Site Manager for workers on their projects; PM for workers on their projects; HR for office/OJT staff): { workerId, amount, note }. Not the CA day (setting) -> note required. Worker must be employed today. PM filing -> status Approved immediately with approvedBy = the PM. Office/OJT worker -> approver is GM.
   - POST /:id/approve { amount?, installment? } and /:id/reject { reason }: PM of the worker's current project (site) or GM (office); amount <= requested.
   - POST /:id/release { slipPhotoKey? } (HR): writes the 'advance' ledger entry in the same transaction.
   - GET /mine (Site Manager: their own requests with status and the amount they typed; never balances), GET /pending (approvers), GET /balances (HR, GM; PM for their projects' workers), GET /worker/:id/ledger.
   - notify(): request -> approver; approved/rejected -> requester + HR; released -> requester.
2. Mobile: Crew tab -> worker -> "Request cash advance"; a Requests tab for the Site Manager (A4 left room) listing status; manager view Approvals tab lists pending advances with Approve (edit amount/installment) / Reject.
3. Web: pages/Payroll/CashAdvancesPage.jsx: Pending, To release, Balances; worker profile Cash advances tab shows the ledger.
4. recordAudit() on approve/reject/release. i18n.
5. Tests: scoping (other PM 403), PM-filed auto-approval, office goes to GM, note required off CA day, release writes one ledger row.

Why: the client confirmed the PM of the worker's project approves and can file too.

Done when: SM requests Wednesday -> PM approves on the phone -> HR releases on the web -> Saturday's run deducts it.

Before writing code, reply with a short plan. Wait for my OK, then build it.
```

### CA3. Opening balances, final pay, write-off

**Real work** • 1-2 d

**How it works today** Current balances live in the Excel's tracker tab. A fired worker's unpaid advance is handled informally.

**What changes**

- HR enters each worker's opening balance once, as a `correction` entry with reason "Opening balance from Excel"; a report lists them to compare with the tracker tab.
- Final pay on separation: a one-person pay run for the days worked, deducting the remaining balance up to net pay. What's left stays on the person and comes back if they're rehired.
- GM-only write-off with a reason.

**Why** Churn is constant; money owed must survive firing and rehire without anyone keeping notes.

**Done when** Opening balances equal the tracker tab; a separated worker with a 1,500 balance and 1,000 net gets 0 net and keeps 500, visible on rehire.

```text
Task CA3 - Opening balances, final pay, write-off

(Use the session rules pasted at the start of this session.)

How it works today: CA1/CA2 give the ledger and flows; W2's separate action closes the stint; R2 builds runs per pay group and period.

What to change:
1. POST /api/cash-advances/opening-balances (HR, once per worker): [{ workerId, amount }] -> 'correction' entries with reason "Opening balance from Excel"; refuse a second opening balance for the same worker. Web page with a table to type them and a printable list to compare with the tracker tab.
2. Final pay: POST /api/pay-runs/final { workerId } (HR) after separation: a run of kind 'final' for that worker from the last released period's end+1 to the last working day; CA deduction = min(balance, net) ignoring installments (floor still applies); same approve/release steps as R2. The worker profile shows "Final pay pending" until it is released.
3. POST /api/cash-advances/worker/:id/write-off { amount, reason } (GM only): 'write_off' entry; recordAudit().
4. Rehire (W2): show the carried balance in the rehire dialog and on the profile.
5. Tests: final run deducts up to net and leaves the rest; write-off GM-only with reason; second opening balance refused.

Why: churn is constant; money owed must survive firing and rehire without side notes.

Done when: opening balances equal the tracker tab, and the final-pay example (1,500 balance, 1,000 net -> 0 net, 500 kept) works.

Before writing code, reply with a short plan. Wait for my OK, then build it.
```

**Phase 5 gate:** opening balances equal the tracker tab, and two weekly runs with real advances deduct them correctly.

## Phase 6 - Disputes and corrections

Every disagreement about attendance, OT, late minutes, pay or a cash advance becomes a record that moves through the PM and HR. Settling it never edits the original; an upheld dispute adds a correction that the next pay run pays.

| # | Item | Tier | Est. |
| --- | --- | --- | --- |
| **D1** | Dispute records, states and corrections | **Real work** | 2-3 d |
| **D2** | Dispute screens: phone and web | **Real work** | 3 d |
| **D3** | Age limits and escalation alerts | **Quick fix** | 1 d |

### D1. Dispute records, states and corrections

**Real work** • 2-3 d

**How it works today** A worker complains to the Site Manager; if HR agrees, the Excel gets an "Adjustment from last payroll" line. Nothing records why.

**What changes**

- Tables `disputes`, `dispute_events` (every state change, insert-only), `attendance_corrections` (signed hours, OT or late minutes, linked to the original line and the dispute).
- Types: Attendance, Overtime, Late minutes, Pay, Cash advance. States: Filed -> For PM verification (attendance, OT, late from a site) -> With HR -> Upheld (with a correction) or Denied (with a reason) -> Closed when the correction is paid. Pay and cash advance disputes skip the PM. A denied dispute can be escalated once to the GM, whose decision is final.
- Upholding creates the correction: an attendance correction or a pay adjustment goes into `pay_adjustments_pending` (R2); a cash advance one becomes a ledger `correction` (CA1). The next run picks it up and the dispute closes when that run is released.
- The Site Manager's history shows a "corrected" badge and the reason on the original line.

**Why** The client wants disputes settled inside the system, with the payslip, the attendance and the dispute always agreeing.

**Done when** An upheld "+4 hours on Nov 18, Lumbang" appears as an adjustment line on the next payslip, the original line is unchanged, and the dispute closes on release.

```text
Task D1 - Dispute records, states and corrections

(Use the session rules pasted at the start of this session.)

How it works today: R2 has pay_adjustments_pending consumed by the next run; CA1 has ledger 'correction' entries; A1's attendance_lines are insert-only.

What to change:
1. Migration 150_disputes.sql:
   - disputes (disputeId, workerId, type CHECK Attendance/Overtime/Late/Pay/CashAdvance, filedBy, filedAt, attendanceLineId NULL, payslipId NULL, caId NULL, workDate NULL, projectId NULL, claim TEXT (what the worker says is right), claimedHours/claimedOtHours/claimedLateMinutes/claimedAmountCentavos NULL, note, photoKey NULL, state CHECK Filed/PMVerification/WithHR/Upheld/Denied/Escalated/Closed, escalatedOnce BOOLEAN, decidedBy, decisionReason).
   - dispute_events (eventId, disputeId, fromState, toState, actorId, comment, createdAt). Insert-only.
   - attendance_corrections (correctionId, disputeId, attendanceLineId NULL, workerId, workDate, projectId, deltaRegularHours, deltaOtHours, deltaLateMinutes, reason, createdBy). Insert-only.
2. lib/disputes.js state machine with allowed transitions and who may make each:
   Filed -> PMVerification (auto for Attendance/Overtime/Late on a site worker) or WithHR (others, office staff);
   PMVerification -> WithHR (PM of the project, with comment: confirms or disputes the claim);
   WithHR -> Upheld (HR, with correction details) | Denied (HR, reason required);
   Denied -> Escalated (filer or HR, once) -> Upheld | Denied (GM, final);
   Upheld -> Closed automatically when the run paying its correction is released.
3. Upheld: Attendance/Overtime/Late -> attendance_corrections row + pay_adjustments_pending (hours converted at the rate in force on workDate; sourceType 'correction'); Pay -> pay_adjustments_pending with the amount; CashAdvance -> ledger 'correction' (+/-) and, if money is owed back, pay_adjustments_pending.
4. Routes /api/disputes: POST / (Site Manager for their crew; HR for office/OJT; PM or HR on their own), POST /:id/transition { toState, comment, correction? }, GET / (queue filtered by state, type, age; PM own projects; SM own filed, hours only), GET /:id (original record next to the claim). notify() on every transition to the filer and the next actor; recordAudit().
5. Visits history (A2 GET /api/visits/mine): add line status 'corrected' with the reason when a correction exists.
6. Tests: every allowed and refused transition; upheld attendance creates exactly one pending adjustment; release closes the dispute; escalation only once; original line unchanged.

Why: disputes are settled inside the system, and payslip, attendance and dispute always agree.

Done when: the tests pass and the +4 hours example lands on the next payslip with the original untouched.

Before writing code, reply with a short plan. Wait for my OK, then build it.
```

### D2. Dispute screens: phone and web

**Real work** • 3 d

**How it works today** Nothing.

**What changes**

- **Site Manager (phone):** from Crew or from a line in Visits history, "File a dispute": worker, day, type, what's right, note, optional photo. The Requests tab lists their disputes and the replies.
- **PM (phone and web):** disputes waiting for verification, the original visit (photos, hours) beside the claim; confirm or disagree with a comment.
- **HR (web):** queue by state and age; uphold with a correction or deny with a reason. **GM:** escalated disputes.
- Worker profile gets its Disputes tab.

**Why** Workers dispute through their Site Manager, so filing must be quick on the phone; deciding needs the full record on the web.

**Done when** A Site Manager files on the phone, the PM verifies from the manager view, HR upholds on the web, and the next payslip shows it.

```text
Task D2 - Dispute screens: phone and web

(Use the session rules pasted at the start of this session.)

How it works today: D1 gives /api/disputes. A4 has Crew and Visits history; CA2 added the Site Manager's Requests tab; P2 has the Disputes extension point.

What to change:
1. Mobile Site Manager: "File a dispute" from Crew (pick day) and from a Visits history line (prefilled); form: type, what the worker says is right (hours / OT / late minutes; for Pay or CA just text), note, optional photo (in-app camera). Works offline through the queue (new item type 'dispute', replay-safe). Requests tab lists disputes with state and the latest comment.
2. Manager view Disputes tab: for PMs, disputes in PMVerification on their projects, showing the original visit photos and line next to the claim; Confirm / Disagree with comment. For GM, Escalated ones with Uphold / Deny.
3. Web pages/Payroll/DisputesPage.jsx: queue with tabs by state, age badge, filters; detail: original record (visit photos, line, payslip lines) beside the claim, event timeline, actions per role. Uphold dialog shows the correction it will create and the estimated amount.
4. Worker profile Disputes tab.
5. i18n; mobile tests for the offline dispute item.

Why: filing must be quick on the phone; deciding needs the full record on the web.

Done when: SM files on the phone -> PM verifies on the phone -> HR upholds on the web -> the next payslip shows the correction.

Before writing code, reply with a short plan. Wait for my OK, then build it.
```

### D3. Age limits and escalation alerts

**Quick fix** • 1 d

**How it works today** `server.js` runs sweeps with `setInterval` (for example `runScheduleVarianceSweep` every 2 minutes).

**What changes** A sweep every 15 minutes: a dispute that has sat in one state longer than the age setting (default 3 days) notifies the next role up once (PM -> GM, HR -> GM). Overdue disputes show a red age badge.

**Why** Without a clock, disputes stall and workers stop trusting the system.

**Done when** A dispute left 3 days in PM verification notifies the GM exactly once.

```text
Task D3 - Age limits and escalation alerts

(Use the session rules pasted at the start of this session.)

How it works today: server.js registers sweeps with timers.push(setInterval(fn, ms)) (see runScheduleVarianceSweep) and gracefulShutdown clears them. W4 has dispute_age_days.

What to change:
1. lib/disputeSweep.js: find disputes whose current state started more than dispute_age_days ago and have no 'overdue' event for that state; insert a dispute_events row (comment 'overdue', same from/to state) and notify GMs (and HR when the state is PMVerification). Run every 15 minutes; safe with two instances (use an advisory lock or FOR UPDATE SKIP LOCKED).
2. Show an age badge (days in state, red when overdue) in the web queue and manager view.
3. Tests with a fake clock: notifies once, not again on the next sweep; a state change resets it.

Why: without a clock, disputes stall.

Done when: the tests pass.

Before writing code, reply with a short plan. Wait for my OK, then build it.
```

**Phase 6 gate:** one test dispute of each type goes from filed to paid (or denied and escalated) on a staging copy.

## Phase 7 - Office, OJT and immersion

The other three pay groups move in: HR enters office and OJT attendance (by hand or the standard CSV), and the semi-monthly and weekly-allowance runs use the same engine. The biometric importer stays deferred.

| # | Item | Tier | Est. |
| --- | --- | --- | --- |
| **O1** | Office and OJT attendance: manual entry and standard CSV | **Real work** | 3 d |
| **O2** | Semi-monthly and immersion pay runs | **Real work** | 2 d |

### O1. Office and OJT attendance: manual entry and standard CSV

**Real work** • 3 d

**How it works today** The office uses a Deli fingerprint machine with a USB export; HR pivots it in the Excel. OJT has a separate attendance sheet. We have no sample export, so the plan uses a standard CSV (`employee_code, employee_name, punch_datetime, punch_type, device_id, verify_method, source_ref`).

**What changes**

- Tables `office_schedules` (default 8:00-12:00 and 13:00-17:00), `biometric_imports`, `biometric_punches` (unique on code + time + device; never edited), `office_days` (computed hours, late, OT per person per day).
- HR enters time in and out per person per day on the web (saved as MANUAL punches with a reason), or uploads a CSV in the standard format. A preview pairs punches into hours, late minutes and OT, and flags missing time-outs, single punches and unknown codes. HR resolves flags, then commits.
- Re-uploading an overlapping file adds nothing twice. No photo rule here.

**Why** Office and OJT pay needs attendance too, and building on the standard format means the later Deli importer only has to convert into it.

**Done when** A sample CSV with a missing time-out previews with the flag, HR fixes it with a manual punch, and the committed office days show the right hours and late minutes.

```text
Task O1 - Office and OJT attendance: manual entry and standard CSV

(Use the session rules pasted at the start of this session.)

How it works today: no office attendance in the system. The standard punch format (one row per punch) is: employee_code (required, matches workers.biometricCode), employee_name (ignored for matching), punch_datetime (YYYY-MM-DD HH:MM:SS, Philippine time), punch_type (IN, OUT, BREAK_OUT, BREAK_IN, OT_IN, OT_OUT or blank = inferred from order), device_id, verify_method (FINGERPRINT, FACE, CARD, PASSWORD, MANUAL), source_ref. I will attach the sample attendance-import-standard.csv.

What to change:
1. Migration 160_office_attendance.sql: office_schedules (payGroup, amIn, amOut, pmIn, pmOut, graceMinutes), biometric_imports (importId, fileName, uploadedBy, uploadedAt, rowCount, committedAt), biometric_punches (punchId, importId NULL, workerId, punchAt, punchType NULL, deviceId, verifyMethod, sourceRef, reason NULL for MANUAL; UNIQUE (workerId, punchAt, deviceId)); insert-only. office_days (workerId, workDate, regularHours, lateMinutes, otHours, status CHECK Present/Absent/Leave/Incomplete, computedAt; PK workerId+workDate) - recomputed from punches.
2. lib/officeAttendance.js: parseStandardCsv(text) (validate headers, rows, timezone), pairPunches(punches, schedule) -> per day { regularHours, lateMinutes, otHours, flags: missing_out, single_punch, unknown_code, odd_order }. Infer blank punch_type by order (IN, BREAK_OUT, BREAK_IN, OUT).
3. Routes (HR): POST /api/office-attendance/preview (CSV upload, size limit) -> per person per day results + flags, nothing saved; POST /commit -> saves punches (skips exact duplicates, reports how many) and recomputes office_days; POST /manual { workerId, punchAt, punchType, reason }; POST /day-status { workerId, workDate, status: Absent|Leave, reason }. recordAudit().
4. Web pages/Payroll/OfficeAttendancePage.jsx: period picker, grid person x day, upload + preview with flags, inline "add punch" and "mark absent/leave".
5. Tests with the sample CSV: pairing, late against grace, missing out flagged, duplicate upload adds nothing.

Why: office/OJT pay needs attendance, and the later Deli importer only has to convert into this format.

Done when: the sample CSV previews with flags, HR fixes one with a manual punch, and committed office days are right.

Before writing code, reply with a short plan. Wait for my OK, then build it.
```

### O2. Semi-monthly and immersion pay runs

**Real work** • 2 d

**How it works today** Office and OJT are paid semi-monthly (1-15, 16-end) by daily rate; immersion students weekly by allowance ÷ 6 × days rendered.

**What changes** `ensurePeriod` handles semi-monthly periods with paydays from settings (default 15th and last day); `buildDraft` reads `office_days` for office and OJT, and site-style visits or office days for immersion (whichever they use). Cash advances stay off for OJT and immersion; office uses them if switched on (approver GM).

**Why** One engine for every group means one set of rules to test and trust.

**Done when** One semi-monthly office run equals the office sheet to the peso, and one immersion week equals its sheet.

```text
Task O2 - Semi-monthly and immersion pay runs

(Use the session rules pasted at the start of this session.)

How it works today: R2's payRuns.ensurePeriod/buildDraft handle the weekly site group only. pay_groups has cycle and payBasis. O1 gives office_days.

What to change:
1. ensurePeriod: semi_monthly -> 1-15 and 16-last day; payday from office_paydays setting ("15,last"; if the payday falls on a Sunday, pay the Saturday before - confirm with me before coding this rule).
2. buildDraft for office/OJT: days from office_days (Present with hours, Leave = no pay unless a setting says paid, Absent = no line); late from lateMinutes; OT from otHours.
3. Immersion: weekly, payBasis weekly_allowance -> payCalc with rateKind 'weekly_allowance' (allowance / 6 per day rendered; OT at allowance / 6 / 8 per hour). Ask me whether immersion students are recorded by Site Managers (visits) or by HR (office days) before coding; support the answer only.
4. Cash advances: skipped for groups where the setting is off (OJT, immersion by default).
5. Fixtures from the office and immersion sheets (anonymized; I will provide them) in backend/test/fixtures; tests must match the sheets' net.

Why: one engine for every group means one set of rules to test.

Done when: the fixture runs match the sheets and npm test passes.

Before writing code, reply with a short plan and your two questions. Wait for my answers, then build it.
```

**Phase 7 gate:** one semi-monthly office run and one immersion week equal their sheets to the peso.

## Phase 8 - Reports and polish

Labor cost per project comes from real payroll, and the whole system gets one full test and security pass before the client relies on it.

| # | Item | Tier | Est. |
| --- | --- | --- | --- |
| **X1** | Labor cost per project from payroll | **Real work** | 2 d |
| **X2** | Final test and security pass | **Check only** | 1-2 d |

### X1. Labor cost per project from payroll

**Real work** • 2 d

**How it works today** Reports compute contract margin from the BOM's planned labor (`lib/reportSummary.js`, `ContractMargin.jsx`, `lib/reportPdf.js`).

**What changes** Released payslip lines carry `projectId`, so the Reports page gets a "Labor cost" section: payroll cost per project per period, planned vs actual. Contract margin uses actual payroll labor once a project has released runs (planned before). PM sees only their projects.

**Why** Split days already land on the right project; this turns payroll into the labor cost the GM actually wants to see.

**Done when** A project's labor cost equals the sum of its released payslip lines, and a split-day worker's cost is shared correctly between two projects.

```text
Task X1 - Labor cost per project from payroll

(Use the session rules pasted at the start of this session.)

How it works today: lib/reportSummary.js, lib/reportBreakdown.js, lib/reportPdf.js and frontend ContractMargin.jsx compute contract margin from the BOM's planned labor. payslip_lines (R2) have projectId and workDate for earnings lines.

What to change:
1. lib/laborCost.js: laborCost(client, { projectId?, from, to }) = sum of earnings lines (regular, OT, adjustments that carry a projectId) from Released/Paid runs, grouped by project and period; allowances without a project are reported separately as "unallocated".
2. Reports: add a Labor cost section (table per project: planned labor from BOM, actual payroll labor, difference; chart by week) for GM; PM sees own projects. Include it in the report PDF.
3. Contract margin: use actual payroll labor when the project has any released run, else planned; label which one is used.
4. Tests: split-day worker shared across two projects; only released runs count; PM scoping.

Why: payroll becomes the labor cost the GM wants to see.

Done when: the tests pass and a project's labor cost equals the sum of its released payslip lines.

Before writing code, reply with a short plan. Wait for my OK, then build it.
```

### X2. Final test and security pass

**Check only** • 1-2 d

**How it works today** Each item has its own tests; nobody has walked the whole flow end to end.

**What changes** One walkthrough of a full week on a staging copy (visits -> pay run -> payslips -> cash advance -> dispute -> correction paid), a check of who can see money, and a security review of the new routes. Fix what it finds as separate items.

**Why** Payroll data is the most sensitive data the client has; a leak of pay amounts to a Site Manager or another PM is a real failure even if every test passes.

**Done when** The walkthrough passes, no Site Manager response contains money, no PM sees another PM's project, and the review has no open High findings.

```text
Task X2 - Final test and security pass

(Use the session rules pasted at the start of this session.)

This is a review task. Do not change code; list findings with file and line, severity and a fix.

1. Access: for every route added in phases 1-8 (workforce, visits, pay-runs, cash-advances, disputes, office-attendance, payroll-settings, audit), list the roles allowed and check the code enforces it server-side, including PM project scoping. Search every response sent to a Site Manager for peso amounts, rates or balances.
2. Integrity: confirm the insert-only triggers exist on audit_events, attendance lines/photos/tags, worker_rates, payslips once locked and their lines, cash_advance_ledger, dispute_events, attendance_corrections, biometric_punches. Try an UPDATE on each in a test.
3. Money: confirm no float math on money (search for parseFloat, Number( on amounts, toFixed in backend/src); all amounts in centavos or NUMERIC.
4. Uploads: visit photos, slip photos, dispute photos, CSV and xlsx uploads have type checks, size limits, private R2 keys and signed links.
5. Secrets and config: no keys in the repo; capstone URLs/keys absent; PUSH_ENABLED and other new env vars documented.
6. Walkthrough script: write docs/e2e-week.md with the exact steps for one full week (SM visits incl. offline, PM acknowledge, HR build run, GM approve on phone, release, PDFs, CA request/approve/release, dispute upheld, next run pays it) so I can run it by hand on staging.
7. Give me the findings as a table sorted by severity.
```

**Phase 8 gate:** the walkthrough in `docs/e2e-week.md` passes on staging on web and phone, and there are no open High findings.

## Later - not in this plan

| Item | What it would be | Why it waits |
| --- | --- | --- |
| **Deli biometric importer** | Upload the machine's USB export (.xls/.xlsx/.csv/.txt/.dat), map columns once, convert into the standard format O1 already reads | Needs the machine's model number and one real export from the client |
| **iOS build** | The same app for iPhone GM/PM/HR users | Needs a paid Apple Developer account; only if someone uses an iPhone |
| **Government contributions** | SSS, PhilHealth, Pag-IBIG and withholding tax lines | The client pays none today; the settings and line kinds are ready |
| **Holiday premiums and OT multiplier** | Holiday calendar with premium rates; OT above 1.00× | Off by client policy; both are settings, not a rebuild |
| **Worker self-service** | Workers view their own payslips on a phone or by SMS | Workers aren't users today; disputes go through the Site Manager |
| **Bank or e-wallet payout** | Pay by GCash or bank instead of cash envelopes | Pay is cash today |
| **Encrypted offline database** | SQLCipher for the phone's queue | Needs a native rebuild; protects lost phones |

## Open questions

Each has a default already built into the items above, so none blocks phase 1.

- [ ] **Client:** merge attendance into the existing progress check-ins? Built as yes (A1).
- [ ] **Client:** OT entered the next morning without an OT photo: allowed and flagged (built) or refused?
- [ ] **Client:** OT cap per day. Built as 4 hours, editable (W4).
- [ ] **Client:** office and OJT paydays. Built as the 15th and last day; what happens when that's a Sunday (O2)?
- [ ] **Client:** who approves office staff cash advances? Built as the GM (CA2).
- [ ] **Client:** net-pay floor for cash advance deductions. Built as none (W4).
- [ ] **Client:** are immersion students recorded by Site Managers or by HR (O2)?
- [ ] **Client:** does any GM, PM or HR user carry an iPhone? And does the HR officer have a Gmail address? Accounts must be Gmail today (migration 020), see B4.
- [ ] **Client:** biometric machine model and one real USB export (Later).
- [ ] **You:** which Android package name to use (B1 suggests `com.jjcr.hr`).
- [ ] **You:** update the system plan doc's `BrickXBrick_Prod` to `JJC-R` so both docs agree.
