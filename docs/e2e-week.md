# One full week, by hand (staging)

Run this on staging with a copy of the data, never on Prod. Use test people only. You need: a Site Manager (phone), a Project Manager (phone and web), HR, the General Manager (phone and web), one project with 3 workers assigned (one on a daily rate, one with a flat weekly rate, one immersion student on a weekly allowance), and one office person with a daily rate. Pick a Monday. "Today" below means that week's days.

Before you start: Settings > Payroll settings shows the defaults (OT cap 4, regular 8 hours, CA day Wednesday, PM acknowledge "warn"). Write down the cash advance balance of the daily-rate worker.

## Monday-Tuesday: site visits (Site Manager, phone)
1. Sign in as the Site Manager. Visits > start a visit for the project. Mark each worker present, enter hours (8) and late minutes for one worker (30). Take the sheet photo in the app. Submit. Expected: the visit shows as sent; no pay amount appears anywhere.
2. Tuesday: switch the phone to airplane mode. Record a second visit with 2 OT hours for the daily-rate worker. Submit. Expected: it shows as waiting (queued). Turn airplane mode off. Expected: it syncs on its own, shows as sent, and appears once (not twice) in the web visits grid.
3. Move the phone clock back an hour in settings, submit another visit: expected a clock warning, not a block. Put the clock right again.

## Wednesday: acknowledge and cash advance
4. Project Manager (phone Approvals or web Attendance): open Monday's visit, compare the photo and hours, press Acknowledge. Expected: the visit shows acknowledged by the PM.
5. Site Manager: Cash advance > request 1,000 for the daily-rate worker with a note (Wednesday is the CA day, so the note is optional). Expected: the Site Manager sees only what they typed and its status, no balance.
6. Project Manager: Cash advance > pending > Approve with a 500 installment. Expected: HR is notified. HR: Cash advances > to release > attach the signed slip photo > Release. Expected: the worker's ledger shows +1,000 and the balance is the old balance + 1,000.

## Thursday: a dispute
7. Site Manager: Visits > History > pick Monday's line > File a dispute: "hours" type, claim 8 regular hours (the sheet said 7), add a photo. Expected: state Filed, then PM verification.
8. Project Manager: Disputes > the dispute > Confirm. Expected: it moves to HR. HR (web Disputes): open it, compare the original and the claim, press Uphold with a reason. Expected: a correction is recorded (the original line is unchanged), the dispute is Upheld, the filer is notified.

## Friday-Saturday: build and approve the run
9. HR: Pay runs > pick "Site workers" and a day of the week > Build this week. Expected: a Draft with one slip per worker; daily worker's regular lines at the day rate, late deduction, OT; flat weekly worker one weekly line; cash advance installment 500 on the daily worker's slip; net rounded to the whole peso; Week# = released runs this year + 1. The upheld dispute shows as a pending adjustment line (it pays in this run if it falls in the period, else next run). Fix any warnings it lists (missing rate, unacknowledged visit).
10. HR: build an Immersion run the same way. Expected: the student is paid allowance / 6 per full day, a 4-hour day pays half of that.
11. HR: build an Office run for the first half of the month (pick any day in it). Expected: payday 15th (or the Saturday before if it is a Sunday), office days from the office attendance import or manual punches.
12. HR: Submit the site run. Expected: GM is notified.
13. General Manager (phone, Approvals tab): open the run. Expected: totals and warning count, no per-worker detail needed. Approve. (Also try Return with a comment once on a copy to see HR get it back.)
14. HR: Release. Expected: payslips are locked (an edit attempt through the app is refused), the cash advance deduction is written on the ledger (balance goes down by 500), Upheld disputes in this run become Closed.
15. HR: download the payslips PDF, the cash summary PDF, the Excel export and the Received sheet PDF per project. Check one payslip: Week#, daily rate, hours, deductions, net.
16. HR: print the Received sheet, have the worker sign, then upload the photo of it (Payslip > received photo) and mark Paid.

## Next Monday: the next run pays what is left
17. HR: build the next week's site run. Expected: a late-sent visit from last week (if any) or the dispute adjustment appears as a line on the right worker, only once; the cash advance balance drops by the next installment, never below the net floor.
18. General Manager: Labor cost page for the month. Expected: the released run's earning lines add up per project (split days divided between projects), office pay in "Unallocated"; Reports > contract margin says labor is from payroll. PM: Labor cost shows only own projects.

## Checks at the end
- Site Manager never saw a peso amount, rate or balance (look at visits, history, disputes, cash advance screens).
- The Project Manager of another project cannot open this run, these disputes or these ledgers (try the web links directly: expect a refusal).
- Audit log (GM, Activity log): rows for the hours correction, the cash advance approval and release, the run's approve and release, each with who and when.
- Nothing could be edited after release: try changing a released payslip line through Pay runs (no button) and expect the database to refuse any direct change.
