-- 090_semi_monthly_pay.sql
-- O2: semi-monthly pay runs for the office and OJT groups (1st-15th and 16th-last day).
-- When the payday (15th or the last day) falls on a Sunday it is moved to the Saturday before (a default the client has not
-- confirmed), which can be before the period's last day, so a period's payday only has to be on or after its first day.
-- Safe to re-run.

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'pay_periods_dates_check' AND conrelid = 'pay_periods'::regclass
       AND pg_get_constraintdef(oid) ILIKE '%payday >= enddate%'
  ) THEN
    ALTER TABLE pay_periods DROP CONSTRAINT pay_periods_dates_check;
    ALTER TABLE pay_periods ADD CONSTRAINT pay_periods_dates_check CHECK (endDate >= startDate AND payday >= startDate);
  END IF;
END $$;
