# Session 4 of 5: Money

The pay calculation, pay runs, the pay run screen, payslip PDFs, the Excel export and cash advances.

## How to run this session

1. Read CLAUDE.md and PROGRESS.md first. Work on branch `session-4` (create it from the previous session's branch, or from `main` for session 1).
2. Do the items below in this order: R1, R2, R3, R4, R5, CA1, CA2, CA3. One commit per item.
3. If an item is blocked by a missing input or an unclear decision, follow its own instructions (mark it BLOCKED-INPUT or add a default to "Defaults to confirm" in PROGRESS.md) and continue with the next item. Never invent client data.
4. When every item is done, run the recheck at the end of this file before you say the session is finished.

---

## R1

```text
Task R1 - The pay calculation, tested against the masterfile

(Rules: CLAUDE.md. Background: this item's section in IMPLEMENTATION_PLAN.md.)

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
2. Read anonymized masterfile rows from inputs/payroll-site-fixture.json (worker, rate, Mon-Sat hours, OT, late minutes, allowance, CA, expected net) and copy them to backend/test/fixtures/payroll-site.json. If the input file is missing: build the function and the extra tests in step 4 only, mark R1 BLOCKED-INPUT in PROGRESS.md, and never invent expected values.
3. backend/test/payCalc.test.js: every fixture row matches expected net exactly. If a row is off by a peso or less, write the line-by-line numbers to docs/plans/R1-rounding.md, try the sheet's likely rounding rule, and adjust the rounding to match the sheet, not the other way round. If it still doesn't match, mark the row in PROGRESS.md.
4. Extra tests: rate change mid-week uses each day's rate; split day across two projects gives two lines; zero hours gives no line; negative net is allowed in the function (R2 and CA1 handle the floor).

Why: this is where a wrong peso hurts a worker; a pure function is easy to test against the sheet.

Done when: every fixture row equals the Excel net and npm test passes.

Write a short plan to docs/plans/R1.md, then build it. Finish with the "Done when" checks and record the result in PROGRESS.md.
```

---

## R2

```text
Task R2 - Pay runs: build, review, approve, release, lock

(Rules: CLAUDE.md. Background: this item's section in IMPLEMENTATION_PLAN.md.)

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

Write a short plan to docs/plans/R2.md, then build it. Finish with the "Done when" checks and record the result in PROGRESS.md.
```

---

## R3

```text
Task R3 - Pay run screen and GM approval

(Rules: CLAUDE.md. Background: this item's section in IMPLEMENTATION_PLAN.md.)

How it works today: R2 gives /api/pay-runs. P2 left an Approvals extension point in the manager view.

What to change:
1. pages/Payroll/PayRunsPage.jsx: list by group and period (status chips, totals); "Build this week" for HR.
2. pages/Payroll/PayRunDetailPage.jsx: warnings panel; a grid with one row per worker (code, name, site(s), days, regular hours, OT, late min, gross, CA, adjustments, net) and a totals row; click a cell -> side panel with the payslip lines and their sources (attendance line -> visit with photos; adjustment -> reason). HR: add line dialog (kind, amount, reason) in Draft; Submit. GM: Approve / Return with comment. HR: Release (confirm), then mark paid per worker or all, with an optional photo of the signed received sheet.
3. PM view: same page filtered to their projects' lines, read-only.
4. Manager view (mobile) Approvals tab: pay runs waiting for the GM with totals, worker count, warnings count, Approve / Return. No per-worker amounts on the phone beyond totals.
5. i18n, money formatter, RoleRoute. Backend tests already cover the API; add web lint/build.

Why: HR and GM think in the sheet's layout, and click-through answers "why is my pay this?".

Done when: HR builds, adjusts and submits a run; the GM approves from the phone; HR releases it and payslips are locked.

Write a short plan to docs/plans/R3.md, then build it. Finish with the "Done when" checks and record the result in PROGRESS.md.
```

---

## R4

```text
Task R4 - Payslip PDFs, received sheet, cash summary

(Rules: CLAUDE.md. Background: this item's section in IMPLEMENTATION_PLAN.md.)

How it works today: lib/reportPdf.js uses pdfmake (read it for fonts and layout helpers). If inputs/payslip-layout.* exists (photo or scan of today's payslip), match its fields and order; otherwise use the field list in step 2 and note it in PROGRESS.md.

What to change:
1. backend/src/lib/payslipPdf.js: payslipsSheet(runId) -> A4, three payslips per page with cut lines; workerPayslip(payslipId); receivedSheet(runId, projectId) -> table of workers (name, net, signature column), site total; cashSummary(runId) -> per site: total and denominations (1000, 500, 200, 100, 50, 20 bills; 20, 10, 5, 1 coins) using a greedy split per worker envelope, summed per site.
2. Payslip fields: company name, period, worker name and code, position, site(s), days, rate, regular, OT, allowances, adjustments (each with label), gross, cash advance, late, other deductions, net, CA balance after this slip (once CA1 exists; leave a hook), prepared by / received by lines. Hide any zero line, including Holiday Pay.
3. Routes (HR, GM; PM for their sites' received sheets): GET /api/pay-runs/:id/payslips.pdf, /payslips/:id.pdf, /:id/received/:projectId.pdf, /:id/cash-summary.pdf. Only for Released or Paid runs.
4. Tests: denominations sum to each envelope; PDFs generate for a fixture run without error.

Why: pay is cash in envelopes; these are the papers HR prints every Saturday.

Done when: the fixture run's PDFs print correctly on A4 and the cash summary adds up.

Write a short plan to docs/plans/R4.md, then build it. Finish with the "Done when" checks and record the result in PROGRESS.md.
```

---

## R5

```text
Task R5 - Excel export in the old column order

(Rules: CLAUDE.md. Background: this item's section in IMPLEMENTATION_PLAN.md.)

How it works today: the backend can already write .xlsx (search for exceljs or xlsx in backend/package.json and reuse it). Read the PAYROLL - SITE NEW header row from inputs/payroll-site-headers.md and use it exactly. If that file is missing, use the payslip field order, mark R5 BLOCKED-INPUT in PROGRESS.md.

What to change:
1. GET /api/pay-runs/:id/export.xlsx (HR, GM): one sheet in the old column order, one row per worker, totals row, numbers as numbers (not text), peso format.
2. Add columns at the far right: "Excel net" (blank) and "Difference" (formula = system net - Excel net) so HR can paste and compare.
3. A Download Excel button on the run page.
4. Test: headers equal the given list; totals equal the run's totals.

Why: R6 is a side-by-side; the same layout makes it quick.

Done when: the export opens with the old headers in order and the totals match.

Write a short plan to docs/plans/R5.md, then build it. Finish with the "Done when" checks and record the result in PROGRESS.md.
```

---

## CA1

```text
Task CA1 - Cash advance ledger and pay run deductions

(Rules: CLAUDE.md. Background: this item's section in IMPLEMENTATION_PLAN.md.)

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

Write a short plan to docs/plans/CA1.md, then build it. Finish with the "Done when" checks and record the result in PROGRESS.md.
```

---

## CA2

```text
Task CA2 - Request, approve, release: phone and web

(Rules: CLAUDE.md. Background: this item's section in IMPLEMENTATION_PLAN.md.)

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

Write a short plan to docs/plans/CA2.md, then build it. Finish with the "Done when" checks and record the result in PROGRESS.md.
```

---

## CA3

```text
Task CA3 - Opening balances, final pay, write-off

(Rules: CLAUDE.md. Background: this item's section in IMPLEMENTATION_PLAN.md.)

How it works today: CA1/CA2 give the ledger and flows; W2's separate action closes the stint; R2 builds runs per pay group and period.

What to change:
1. POST /api/cash-advances/opening-balances (HR, once per worker): [{ workerId, amount }] -> 'correction' entries with reason "Opening balance from Excel"; refuse a second opening balance for the same worker. Web page with a table to type them and a printable list to compare with the tracker tab.
2. Final pay: POST /api/pay-runs/final { workerId } (HR) after separation: a run of kind 'final' for that worker from the last released period's end+1 to the last working day; CA deduction = min(balance, net) ignoring installments (floor still applies); same approve/release steps as R2. The worker profile shows "Final pay pending" until it is released.
3. POST /api/cash-advances/worker/:id/write-off { amount, reason } (GM only): 'write_off' entry; recordAudit().
4. Rehire (W2): show the carried balance in the rehire dialog and on the profile.
5. Tests: final run deducts up to net and leaves the rest; write-off GM-only with reason; second opening balance refused.

Why: churn is constant; money owed must survive firing and rehire without side notes.

Done when: opening balances equal the tracker tab, and the final-pay example (1,500 balance, 1,000 net -> 0 net, 500 kept) works.

Write a short plan to docs/plans/CA3.md, then build it. Finish with the "Done when" checks and record the result in PROGRESS.md.
```

---

## Recheck before you finish this session

1. Run `npm test` in backend (and in mobile if mobile changed), the web build and lint, and the i18n check (`npm run i18n:check` in frontend). Fix anything red.
2. Go through every item's "Done when" list again and tick it in PROGRESS.md with the evidence (test names or output).
3. Screens touched in this session (R3, CA2, CA3): use the impeccable skill to find UI mistakes, then the frontend-design skill so the screens look intentional and consistent with the existing app (not generic AI styling). Keep the existing layout, colours and components; fix, don't redesign.
4. Run a security review of this session's changes (your security-audit skill, or securitymaxxing:diff): access per role, PM project scoping, no money in Site Manager responses, uploads through fileSafety, no float math on money. Fix High findings; list the rest in PROGRESS.md.
5. Update PROGRESS.md: items done (with commit hashes), BLOCKED-INPUT items, defaults to confirm, cleanup later. Do not push to or merge `main`.
