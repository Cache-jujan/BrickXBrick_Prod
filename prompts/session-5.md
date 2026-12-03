# Session 5 of 5: Disputes, office pay, reports and the final pass

Disputes, office/OJT/immersion pay, labor cost reports, then the full review of everything.

## How to run this session

1. Read CLAUDE.md and PROGRESS.md first. Work on branch `session-5` (create it from the previous session's branch, or from `main` for session 1).
2. Do the items below in this order: D1, D2, D3, O1, O2, X1, X2. One commit per item.
3. If an item is blocked by a missing input or an unclear decision, follow its own instructions (mark it BLOCKED-INPUT or add a default to "Defaults to confirm" in PROGRESS.md) and continue with the next item. Never invent client data.
4. When every item is done, run the recheck at the end of this file before you say the session is finished.

---

## D1

```text
Task D1 - Dispute records, states and corrections

(Rules: CLAUDE.md. Background: this item's section in IMPLEMENTATION_PLAN.md.)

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

Write a short plan to docs/plans/D1.md, then build it. Finish with the "Done when" checks and record the result in PROGRESS.md.
```

---

## D2

```text
Task D2 - Dispute screens: phone and web

(Rules: CLAUDE.md. Background: this item's section in IMPLEMENTATION_PLAN.md.)

How it works today: D1 gives /api/disputes. A4 has Crew and Visits history; CA2 added the Site Manager's Requests tab; P2 has the Disputes extension point.

What to change:
1. Mobile Site Manager: "File a dispute" from Crew (pick day) and from a Visits history line (prefilled); form: type, what the worker says is right (hours / OT / late minutes; for Pay or CA just text), note, optional photo (in-app camera). Works offline through the queue (new item type 'dispute', replay-safe). Requests tab lists disputes with state and the latest comment.
2. Manager view Disputes tab: for PMs, disputes in PMVerification on their projects, showing the original visit photos and line next to the claim; Confirm / Disagree with comment. For GM, Escalated ones with Uphold / Deny.
3. Web pages/Payroll/DisputesPage.jsx: queue with tabs by state, age badge, filters; detail: original record (visit photos, line, payslip lines) beside the claim, event timeline, actions per role. Uphold dialog shows the correction it will create and the estimated amount.
4. Worker profile Disputes tab.
5. i18n; mobile tests for the offline dispute item.

Why: filing must be quick on the phone; deciding needs the full record on the web.

Done when: SM files on the phone -> PM verifies on the phone -> HR upholds on the web -> the next payslip shows the correction.

Write a short plan to docs/plans/D2.md, then build it. Finish with the "Done when" checks and record the result in PROGRESS.md.
```

---

## D3

```text
Task D3 - Age limits and escalation alerts

(Rules: CLAUDE.md. Background: this item's section in IMPLEMENTATION_PLAN.md.)

How it works today: server.js registers sweeps with timers.push(setInterval(fn, ms)) (see runScheduleVarianceSweep) and gracefulShutdown clears them. W4 has dispute_age_days.

What to change:
1. lib/disputeSweep.js: find disputes whose current state started more than dispute_age_days ago and have no 'overdue' event for that state; insert a dispute_events row (comment 'overdue', same from/to state) and notify GMs (and HR when the state is PMVerification). Run every 15 minutes; safe with two instances (use an advisory lock or FOR UPDATE SKIP LOCKED).
2. Show an age badge (days in state, red when overdue) in the web queue and manager view.
3. Tests with a fake clock: notifies once, not again on the next sweep; a state change resets it.

Why: without a clock, disputes stall.

Done when: the tests pass.

Write a short plan to docs/plans/D3.md, then build it. Finish with the "Done when" checks and record the result in PROGRESS.md.
```

---

## O1

```text
Task O1 - Office and OJT attendance: manual entry and standard CSV

(Rules: CLAUDE.md. Background: this item's section in IMPLEMENTATION_PLAN.md.)

How it works today: no office attendance in the system. The standard punch format (one row per punch) is: employee_code (required, matches workers.biometricCode), employee_name (ignored for matching), punch_datetime (YYYY-MM-DD HH:MM:SS, Philippine time), punch_type (IN, OUT, BREAK_OUT, BREAK_IN, OT_IN, OT_OUT or blank = inferred from order), device_id, verify_method (FINGERPRINT, FACE, CARD, PASSWORD, MANUAL), source_ref. The sample is inputs/attendance-import-standard.csv.

What to change:
1. Migration 160_office_attendance.sql: office_schedules (payGroup, amIn, amOut, pmIn, pmOut, graceMinutes), biometric_imports (importId, fileName, uploadedBy, uploadedAt, rowCount, committedAt), biometric_punches (punchId, importId NULL, workerId, punchAt, punchType NULL, deviceId, verifyMethod, sourceRef, reason NULL for MANUAL; UNIQUE (workerId, punchAt, deviceId)); insert-only. office_days (workerId, workDate, regularHours, lateMinutes, otHours, status CHECK Present/Absent/Leave/Incomplete, computedAt; PK workerId+workDate) - recomputed from punches.
2. lib/officeAttendance.js: parseStandardCsv(text) (validate headers, rows, timezone), pairPunches(punches, schedule) -> per day { regularHours, lateMinutes, otHours, flags: missing_out, single_punch, unknown_code, odd_order }. Infer blank punch_type by order (IN, BREAK_OUT, BREAK_IN, OUT).
3. Routes (HR): POST /api/office-attendance/preview (CSV upload, size limit) -> per person per day results + flags, nothing saved; POST /commit -> saves punches (skips exact duplicates, reports how many) and recomputes office_days; POST /manual { workerId, punchAt, punchType, reason }; POST /day-status { workerId, workDate, status: Absent|Leave, reason }. recordAudit().
4. Web pages/Payroll/OfficeAttendancePage.jsx: period picker, grid person x day, upload + preview with flags, inline "add punch" and "mark absent/leave".
5. Tests with the sample CSV: pairing, late against grace, missing out flagged, duplicate upload adds nothing.

Why: office/OJT pay needs attendance, and the later Deli importer only has to convert into this format.

Done when: the sample CSV previews with flags, HR fixes one with a manual punch, and committed office days are right.

Write a short plan to docs/plans/O1.md, then build it. Finish with the "Done when" checks and record the result in PROGRESS.md.
```

---

## O2

```text
Task O2 - Semi-monthly and immersion pay runs

(Rules: CLAUDE.md. Background: this item's section in IMPLEMENTATION_PLAN.md.)

How it works today: R2's payRuns.ensurePeriod/buildDraft handle the weekly site group only. pay_groups has cycle and payBasis. O1 gives office_days.

What to change:
1. ensurePeriod: semi_monthly -> 1-15 and 16-last day; payday from office_paydays setting ("15,last"; if the payday falls on a Sunday, pay the Saturday before; this is a default the client hasn't confirmed, so list it in PROGRESS.md under "Defaults to confirm").
2. buildDraft for office/OJT: days from office_days (Present with hours, Leave = no pay unless a setting says paid, Absent = no line); late from lateMinutes; OT from otHours.
3. Immersion: weekly, payBasis weekly_allowance -> payCalc with rateKind 'weekly_allowance' (allowance / 6 per day rendered; OT at allowance / 6 / 8 per hour). Default: immersion students are recorded by Site Managers through visits, like site workers (list it under "Defaults to confirm" in PROGRESS.md).
4. Cash advances: skipped for groups where the setting is off (OJT, immersion by default).
5. Fixtures: if inputs/payroll-office-fixture.json and inputs/payroll-immersion-fixture.json exist, copy them to backend/test/fixtures and make the tests match their net; otherwise write rule tests only and mark O2 BLOCKED-INPUT.

Why: one engine for every group means one set of rules to test.

Done when: the fixture runs match the sheets and npm test passes.

Write a short plan to docs/plans/O2.md, then build it. Finish with the "Done when" checks and record the result in PROGRESS.md.
```

---

## X1

```text
Task X1 - Labor cost per project from payroll

(Rules: CLAUDE.md. Background: this item's section in IMPLEMENTATION_PLAN.md.)

How it works today: lib/reportSummary.js, lib/reportBreakdown.js, lib/reportPdf.js and frontend ContractMargin.jsx compute contract margin from the BOM's planned labor. payslip_lines (R2) have projectId and workDate for earnings lines.

What to change:
1. lib/laborCost.js: laborCost(client, { projectId?, from, to }) = sum of earnings lines (regular, OT, adjustments that carry a projectId) from Released/Paid runs, grouped by project and period; allowances without a project are reported separately as "unallocated".
2. Reports: add a Labor cost section (table per project: planned labor from BOM, actual payroll labor, difference; chart by week) for GM; PM sees own projects. Include it in the report PDF.
3. Contract margin: use actual payroll labor when the project has any released run, else planned; label which one is used.
4. Tests: split-day worker shared across two projects; only released runs count; PM scoping.

Why: payroll becomes the labor cost the GM wants to see.

Done when: the tests pass and a project's labor cost equals the sum of its released payslip lines.

Write a short plan to docs/plans/X1.md, then build it. Finish with the "Done when" checks and record the result in PROGRESS.md.
```

---

## X2

```text
Task X2 - Final test and security pass

(Rules: CLAUDE.md. Background: this item's section in IMPLEMENTATION_PLAN.md.)

This is a review task. First list findings with file and line, severity and a fix; only step 7 changes code.

1. Access: for every route added in phases 1-8 (workforce, visits, pay-runs, cash-advances, disputes, office-attendance, payroll-settings, audit), list the roles allowed and check the code enforces it server-side, including PM project scoping. Search every response sent to a Site Manager for peso amounts, rates or balances.
2. Integrity: confirm the insert-only triggers exist on audit_events, attendance lines/photos/tags, worker_rates, payslips once locked and their lines, cash_advance_ledger, dispute_events, attendance_corrections, biometric_punches. Try an UPDATE on each in a test.
3. Money: confirm no float math on money (search for parseFloat, Number( on amounts, toFixed in backend/src); all amounts in centavos or NUMERIC.
4. Uploads: visit photos, slip photos, dispute photos, CSV and xlsx uploads have type checks, size limits, private R2 keys and signed links.
5. Secrets and config: no keys in the repo; capstone URLs/keys absent; PUSH_ENABLED and other new env vars documented.
6. Walkthrough script: write docs/e2e-week.md with the exact steps for one full week (SM visits incl. offline, PM acknowledge, HR build run, GM approve on phone, release, PDFs, CA request/approve/release, dispute upheld, next run pays it) so I can run it by hand on staging.
7. Write the findings as a table sorted by severity to docs/plans/X2.md and copy unfixed Medium/Low ones into PROGRESS.md. Then fix every High finding (one commit each) and rerun the tests.
```

---

## Recheck before you finish this session

1. Run `npm test` in backend (and in mobile if mobile changed), the web build and lint, and the i18n check (`npm run i18n:check` in frontend). Fix anything red.
2. Go through every item's "Done when" list again and tick it in PROGRESS.md with the evidence (test names or output).
3. Screens touched in this session (D2, O1, X1): use the impeccable skill to find UI mistakes, then the frontend-design skill so the screens look intentional and consistent with the existing app (not generic AI styling). Keep the existing layout, colours and components; fix, don't redesign.
4. Run a security review of this session's changes (your security-audit skill, or securitymaxxing:diff): access per role, PM project scoping, no money in Site Manager responses, uploads through fileSafety, no float math on money. Fix High findings; list the rest in PROGRESS.md.
5. Update PROGRESS.md: items done (with commit hashes), BLOCKED-INPUT items, defaults to confirm, cleanup later. Do not push to or merge `main`.
