-- 081_flat_weekly_rate.sql
-- A third rate kind for worker_rates: 'flat_weekly', a fixed amount per week with no hours, no overtime and no
-- lateness (about a quarter of the client's site payroll rows are paid this way; see inputs/payroll-rules-from-excel.md).
-- The amount is kept in dailyRateCentavos like the other kinds (the column name stays; for 'flat_weekly' and
-- 'weekly_allowance' it holds the whole week's amount, in centavos). R1 pays it.
--
-- Existing rows are untouched and still pass. Safe to run again.

ALTER TABLE worker_rates DROP CONSTRAINT IF EXISTS worker_rates_ratekind_check;
ALTER TABLE worker_rates ADD CONSTRAINT worker_rates_ratekind_check
  CHECK (rateKind IN ('daily', 'weekly_allowance', 'flat_weekly'));
