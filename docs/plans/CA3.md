# CA3 plan: opening balances, final pay, write-off

Read first: routes/payRuns.js (build, release), lib/payRuns.js (planRun), routes/workforce.js (separation sets the stint's last day), WorkerProfilePage/WorkerDialogs (rehire).
Migration 086: pay_periods.finalWorkerId (a final run is a period of one person, so the old unique (payGroup, startDate) became two partial unique indexes: regular and final), one opening balance per worker on the ledger.

Built:
- POST /api/cash-advances/opening-balances (HR) { balances: [{ workerId, amount }] }: 'correction' rows with reason "Opening balance from Excel", all-or-nothing, a second one for a person is refused (409 and a unique index). GET lists everyone with the typed one (read-only) and the current balance. Web: Opening balances tab (type, save, print list for comparing with the tracker tab).
- POST /api/cash-advances/worker/:id/write-off (GM only) { amount, reason }: 'write_off' row, never more than owed, audited. Web: button on the worker's Cash advances tab for the GM.
- POST /api/pay-runs/final { workerId } (HR): after separation only. Period = day after the person's last released period (or the start of the last stint if nothing was ever paid) to the last working day; payday today or later. Same approve/release steps. Rebuilding while Draft/Returned reuses the run; a released one refuses. The weekly run for overlapping days leaves the person out so nobody is paid twice. The cash advance deduction ignores the installment (whole balance) but still stops at the floor, so 1,500 owed and 1,000 net gives net 0 and 500 kept on the ledger. A final run spanning weeks pays flat-weekly people once per Monday-Sunday week.
- Worker profile: "Cash advance owed" fact, "Final pay pending" banner with a link until the run is released, "Build final pay" for HR on a separated person; rehire dialog shows the carried balance (it stays on the ledger and is deducted again).
Tests: backend/test/finalPay.test.js (8).
Choice to confirm: the final run pays attendance from the day after the last released period even if that is many weeks back (nothing is skipped silently).
