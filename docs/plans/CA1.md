# CA1 plan: cash advance ledger and pay run deductions

Read first: lib/payRuns.js (planRun/buildDraft), routes/payRuns.js (lines, release), lib/payCalc.js (cash_advance deductions), lib/payrollSettings.js (ca_net_floor_pesos).
Migration number: 084 (the prompt's 140 is a placeholder).

Built:
- 084_cash_advances.sql: cash_advances (request/approve/release record), cash_advance_ledger (insert-only trigger + truncate guard, sign and reason checks, one deduction row per payslip line and advance), view cash_advance_balances, payslips.caBalanceAfterCentavos (part of what the payslip lock freezes: guard function replaced).
- lib/cashAdvances.js: balances (balance + open advances with remaining and installment), plannedDeduction (installments of open advances, whole remainder without one, plus any balance no advance covers, capped at the balance), applyFloor (never under the floor setting), allocate (oldest advance first), writeDeductions (once per line; refused with 409 if the balance is now lower, i.e. another run took it).
- planRun adds one "Cash advance" line per worker with a balance, stores the balance after it on the payslip, warns `ca_carried_forward` when the floor cut it. Typed cash_advance lines are refused (400) and old ones ignored.
- Release writes the deduction ledger rows in the same transaction.
- Web: the slip panel shows "Cash advance balance after this slip"; PDF already prints it from caBalanceAfterCentavos.

Not in CA1: requesting/approving/releasing an advance (CA2), opening balances, write-off (CA3). Tests insert released advances directly.
Floor is checked in centavos on gross minus other deductions; a worker with no attendance has no slip, so nothing is deducted and the balance waits.
