# PAYROLL - SITE NEW: header row for the R5 Excel export

Row 6, columns A to W, in this order, exactly as written (trailing spaces kept; trim them in the export if you like, but keep the order and words):

1. Names
2. Position
3. Location
4. Daily Rate
5. Hourly Rate
6. Rate per Minute
7. Total No. of HRS
8. OT Hours
9. Holiday OT 
10. Total Pay 
11. Holiday Premium2
12. Payroll Adjustment
13. Addtl Pay
14. Reimbursement
15. Allowances
16. OT
17. Gross Pay
18. CA -Deduction 
19. Hrs/Minutes Deduction
20. Deduction (Tardiness & Undertime & Absent)
21. Total Deductions
22. Net Pay
23. Pay (Round Off)

The sheet's own rows above the header: row 2 `Month:` + month name, row 3 `Period:` + period text (for example "JUNE 22-27, 2026"), row 4 `Department:` + sites. Reproduce those three rows above the header in the export.

How the sheet computes each column today (row 7 as the example):

| Column | Formula in the sheet | Meaning |
| --- | --- | --- |
| Hourly Rate (E) | Daily Rate / 8 | |
| Rate per Minute (F) | Hourly Rate / 60 | = Daily Rate / 480 |
| Total Pay (J) | `=G7*E7` | regular hours × hourly rate |
| OT (P) | typed, or `=H*E` in the older sheet | OT hours × hourly rate (1.00×, no premium) |
| Gross Pay (Q) | `=SUM(J7:P7)` | Total Pay + Holiday Premium + Adjustment + Addtl Pay + Reimbursement + Allowances + OT |
| Deduction (T) | `=S7*F7` | late/undertime minutes × rate per minute |
| Total Deductions (U) | `=SUM(R7+T7)` | cash advance + late deduction |
| Net Pay (V) | `=Q7-U7` | |
| Pay (Round Off) (W) | `=ROUND(V7,0)` | whole peso, half up |
