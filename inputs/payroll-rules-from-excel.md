# Pay rules found in the client's Excel (for R1, R2, CA1, R5)

Checked on 463 site payroll rows, Jan-Jun 2026 (sheets Payroll-Site and PAYROLL - SITE NEW). 120 are flat weekly pay (below); of the other 343, 318 follow the rules to the centavo and the fixture uses 121 of them. The exceptions are listed at the end.

## Site worker, daily rate D

- Regular pay = regular hours × D / 8.
- OT pay = OT hours × D / 8 (1.00×).
- Holiday OT: the sheet has a "Holiday OT" hours column and pays it in the "Holiday Premium2" column as holiday OT hours × D / 8 (also 1.00×, counted once). It happened in one week (Feb 16-21, 14 rows, 2 hours each). Those rows aren't in the fixture; treat holiday OT as ordinary OT hours on that day.
- Late or undertime deduction = minutes × D / 480.
- Gross = regular + OT + holiday OT pay + allowances + reimbursement + payroll adjustment + additional pay.
- Net = gross − cash advance deduction − late deduction.
- Rounding: since June 2026 the sheet pays `ROUND(net, 0)` (whole peso, half up). Before June it paid the net to the centavo. Build the current rule; the fixture's `expectedNet` uses it, and `expectedNetExact` is the unrounded figure.
- Allowances are a typed weekly amount per worker, not computed (₱200 in most rows; ₱100, ₱400 or ₱500 in a few).

## Things the plan didn't cover: tell the builder

1. **Flat weekly pay.** About 120 rows are people paid a fixed weekly amount with no hours (for example ₱1,500/week, and one ₱3,000 "liaison" row with Daily Rate 0). R1's `computeSlip` needs a third rate kind, `flat_weekly` (amount per week, no hours, no OT, no late), and W1's `worker_rates.rateKind` must allow it. They are in `flatWeeklyRows` in the fixture.
2. **Negative net pay happens.** 4 rows in the fixture have a negative net (cash advance larger than the week's pay); the sheet pays nothing that week and the negative carries. The plan's default net-pay floor of 0 for cash-advance deductions (CA1) would instead cut the deduction to what the week can pay and roll the rest forward. Keep the plan's behaviour, but the parity check (R6) will show these weeks as differences: expected.
3. **The sheet matches people by first name** (VLOOKUP into the attendance and cash-advance sheets). That is the source of mistakes the system removes; the system matches by worker id.

## Rows left out of the fixture

- The 14 holiday OT rows (Feb 16-21), see above.

- One week (April 27 - May 1, 2026) has 9 rows whose Total Pay doesn't equal hours × rate: typed values, probably a holiday week or edits. Not used.
- 2 rows in that week have a deduction with no cash advance column filled. Not used.
