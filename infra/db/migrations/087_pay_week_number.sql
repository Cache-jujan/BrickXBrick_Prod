-- The Week# printed on a payslip: the number of released pay runs this calendar year for that pay group, plus one.
-- It is worked out when the run is built, stored on the pay period, and HR can change it while the run is a Draft.
-- Safe to re-run.

ALTER TABLE pay_periods ADD COLUMN IF NOT EXISTS weekNumber INTEGER;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'pay_periods_week_number_check') THEN
    ALTER TABLE pay_periods ADD CONSTRAINT pay_periods_week_number_check CHECK (weekNumber IS NULL OR weekNumber BETWEEN 1 AND 60) NOT VALID;
  END IF;
END $$;
