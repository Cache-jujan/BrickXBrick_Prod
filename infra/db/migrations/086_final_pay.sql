-- 086_final_pay.sql
-- CA3: a final pay run is one person's own period (from the day after their last released period to their last working
-- day), so pay_periods may now hold a second period with the same start as a normal weekly one, tied to that person.
-- Also: one opening balance per worker on the cash advance ledger. Safe to run again.

ALTER TABLE pay_periods ADD COLUMN IF NOT EXISTS finalWorkerId UUID NULL REFERENCES workers(workerId);

ALTER TABLE pay_periods DROP CONSTRAINT IF EXISTS pay_periods_group_start_unique;
CREATE UNIQUE INDEX IF NOT EXISTS uq_pay_periods_regular ON pay_periods (payGroup, startDate) WHERE finalWorkerId IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_pay_periods_final ON pay_periods (payGroup, startDate, finalWorkerId) WHERE finalWorkerId IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_pay_periods_final_worker ON pay_periods (finalWorkerId) WHERE finalWorkerId IS NOT NULL;

-- The opening balance from the old tracker is typed once per person.
CREATE UNIQUE INDEX IF NOT EXISTS uq_cash_ledger_opening
  ON cash_advance_ledger (workerId) WHERE kind = 'correction' AND reason = 'Opening balance from Excel';
