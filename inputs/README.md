# inputs/

Anonymized client inputs that some items need. Put them here before the session that uses them. If one is missing, that item builds what it can, gets marked BLOCKED-INPUT in PROGRESS.md, and the session goes on to the next item.

Never put the client's workbook (JJC-PAYROLL-MASTERFILE.xlsx) or real names, rates or pay here: this folder is committed, and the repo is public. Replace names with "Worker A", "Worker B" and so on; keep the numbers.

| File | Used by | What to put in it |
| --- | --- | --- |
| `masterfile-headers.md` | W5 (session 2) | The workbook's sheet names, and the column headers of the site payroll, office, OJT and immersion sheets, exactly as written |
| `payroll-site-fixture.json` | R1 (session 4) | 20 or more rows from PAYROLL - SITE NEW, names replaced. Include half days, 30-minute lates, a split cash advance and an allowance. One object per worker-week, e.g. `{ "worker": "Worker A", "dailyRate": 650, "hours": [8,8,8,4,8,8], "otHours": [0,2,0,0,0,1], "lateMinutes": [0,0,30,0,0,0], "allowance": 0, "cashAdvance": 500, "adjustment": 0, "expectedNet": 3289 }` |
| `payslip-layout.jpg` (or .png) | R4 (session 4) | A photo or scan of today's payslip with the names covered |
| `payroll-site-headers.md` | R5 (session 4) | The header row of PAYROLL - SITE NEW, in order |
| `payroll-office-fixture.json`, `payroll-immersion-fixture.json` | O2 (session 5) | A few anonymized rows from the office and immersion sheets with the expected net |
| `attendance-import-standard.csv` | O1 (session 5) | Already here: the sample in the standard punch format |
