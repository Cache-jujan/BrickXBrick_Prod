# JJC-PAYROLL-MASTERFILE: sheets and headers

Taken from the client's workbook (JJC-PAYROLL-MASTERFILE_3.xlsx). No names or amounts here. The workbook itself must never be committed.

## Which sheets W5 imports

| Pay group | Sheet | Header row | Notes |
| --- | --- | --- | --- |
| Site (current crew) | `PAYROLL - SITE NEW` | row 6 | One week (the latest). Rows 7 to 38; the row after the last worker is a totals row with no name. Stop at the first row with an empty Names cell. |
| Office | `Payroll-Office` | row 9 | Several pay periods side by side, 14 columns each. Import the rightmost block (the latest period). |
| OJT | `Payroll-OJT` | row 9 | One period. |
| Immersion | `Immersion Allowance` | row 2 | Weekly blocks stacked down the sheet, each starting with a `Week#N` row. Import the last block. |

Ignore every other sheet for W5: Payroll-Site (history, Jan-Jun, 29 weekly blocks side by side), Attendance -Site, Payslips-SITE, Cash Advance - SITE Tracker, Payroll Received Format-SITE, LUMBANG SITE, PIKOL SITE, STA LUCIA, Attendance- Office, Payslips-Office, Attendance - OJT, Payroll Received Format-OFFICE, OTHERS, otherss, Sheet1, Sheet2.

Rows to skip in every sheet:
- an empty or one-space name cell
- a name that is a totals row
- rows whose Location is `X` and Daily Rate is 0: these are flat-pay people, not daily-rate workers. Import them as flagged rows ("flat weekly pay, set the rate by hand").

## Header rows, exactly as written (cell text, trailing spaces kept)

### PAYROLL - SITE NEW (row 6, columns A-W)

`Names` | `Position` | `Location` | `Daily Rate` | `Hourly Rate` | `Rate per Minute` | `Total No. of HRS` | `OT Hours` | `Holiday OT ` | `Total Pay ` | `Holiday Premium2` | `Payroll Adjustment` | `Addtl Pay` | `Reimbursement` | `Allowances` | `OT` | `Gross Pay` | `CA -Deduction ` | `Hrs/Minutes Deduction` | `Deduction (Tardiness & Undertime & Absent)` | `Total Deductions` | `Net Pay` | `Pay (Round Off)`

Fields W5 uses: Names → name, Position → position, Location → site (match to a project by name, case-insensitive; values seen are site names like LAMAC 1/2/3, PIKOL, LUMBANG), Daily Rate → dailyRate. Pay group = site.

### Payroll-Office (row 9, one 14-column block per period)

`Name` | `Position` | `Daily Rate` | `Hourly Rate` | `Total No. of HRS` | `OT Hours` | `Total Pay` | `OT Pay` | `Holiday OT` | `Reimbursements` | `Gross Pay` | `Total Deductions` | `Net Pay` | `Pay (Round Off)`

Pay group = office. No Location column: leave site empty.

### Payroll-OJT (row 9)

`Name` | `Position` | `Daily Rate` | `Hourly Rate` | `Total No. of HRS` | `OT Hours` | `OT Pay` | `Total Pay` | `Allowance` | `Reimbursements` | `Gross Pay` | `Total Deductions` | `Net Pay` | `Pay (Round Off)`

Pay group = ojt.

### Immersion Allowance (row 2 of each weekly block)

`Name` | `Weekly Allowance` | `Rate per Day` | `Rate per HR` | `Days Rendered` | `PAY` | `OT Pay` | `Balance 11/22` | `Total Pay` | `Remarks`

Pay group = immersion; Weekly Allowance → weeklyAllowance (rateKind weekly_allowance). The "Balance <date>" header changes every week: match it by prefix.

## Things to know

- Names are mostly first names or nicknames; a few are full names. Expect duplicates across sheets for the same person; the preview's similar-name flags matter.
- Header cells have trailing spaces (`Total Pay `, `Holiday OT `, `CA -Deduction `). Trim before matching.
- Numbers can be numbers or text in the same column. Parse both, refuse anything else.
