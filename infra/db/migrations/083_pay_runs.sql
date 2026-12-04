-- 083_pay_runs.sql
-- R2: pay periods, pay runs, payslips and their lines, and the adjustments that wait for the next run.
--
--   pay_periods              one per pay group and start date (site: Monday to Saturday, payday Saturday)
--   pay_runs                 one per period: Draft -> Submitted -> Approved -> Released -> Paid (or Returned to Draft)
--   payslips                 one per worker per run. Once locked (at release) the database refuses any change
--                            except setting paidAt and receivedPhotoKey once each.
--   payslip_lines            every peso of a slip with where it came from (sourceType + sourceIds). Refused
--                            to insert, update or delete once the slip is locked.
--   pay_adjustments_pending  late attendance and back-dated rates found after a run was approved: they
--                            wait here and become a line on the worker's next run.
--
-- Money is whole centavos. Safe to re-run.

CREATE TABLE IF NOT EXISTS pay_periods (
  periodId  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  payGroup  VARCHAR(20) NOT NULL REFERENCES pay_groups(code),
  startDate DATE NOT NULL,
  endDate   DATE NOT NULL,
  payday    DATE NOT NULL,
  CONSTRAINT pay_periods_dates_check CHECK (endDate >= startDate AND payday >= endDate),
  CONSTRAINT pay_periods_group_start_unique UNIQUE (payGroup, startDate)
);

CREATE TABLE IF NOT EXISTS pay_runs (
  runId         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  periodId      UUID NOT NULL UNIQUE REFERENCES pay_periods(periodId),
  status        VARCHAR(12) NOT NULL DEFAULT 'Draft'
                  CHECK (status IN ('Draft', 'Submitted', 'Returned', 'Approved', 'Released', 'Paid')),
  builtAt       TIMESTAMP NOT NULL DEFAULT NOW(),
  builtBy       UUID NOT NULL REFERENCES users(userId),
  submittedAt   TIMESTAMP NULL,
  submittedBy   UUID NULL REFERENCES users(userId),
  approvedBy    UUID NULL REFERENCES users(userId),
  approvedAt    TIMESTAMP NULL,
  releasedBy    UUID NULL REFERENCES users(userId),
  releasedAt    TIMESTAMP NULL,
  paidAt        TIMESTAMP NULL,
  returnComment TEXT NULL CHECK (returnComment IS NULL OR char_length(returnComment) <= 500)
);
CREATE INDEX IF NOT EXISTS idx_pay_runs_status ON pay_runs (status);

CREATE TABLE IF NOT EXISTS payslips (
  payslipId         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  runId             UUID NOT NULL REFERENCES pay_runs(runId),
  workerId          UUID NOT NULL REFERENCES workers(workerId),
  grossCentavos     BIGINT NOT NULL,
  deductionsCentavos BIGINT NOT NULL CHECK (deductionsCentavos >= 0),
  netCentavos       BIGINT NOT NULL,
  locked            BOOLEAN NOT NULL DEFAULT FALSE,
  paidAt            TIMESTAMP NULL,
  receivedPhotoKey  TEXT NULL,
  CONSTRAINT payslips_run_worker_unique UNIQUE (runId, workerId)
);
CREATE INDEX IF NOT EXISTS idx_payslips_worker ON payslips (workerId);

CREATE TABLE IF NOT EXISTS payslip_lines (
  lineId          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  payslipId       UUID NOT NULL REFERENCES payslips(payslipId),
  kind            VARCHAR(20) NOT NULL
                    CHECK (kind IN ('regular', 'ot', 'late', 'weekly', 'allowance', 'adjustment', 'cash_advance', 'deduction', 'rounding')),
  label           VARCHAR(120) NOT NULL CHECK (btrim(label) <> ''),
  qty             NUMERIC(10,2) NOT NULL DEFAULT 1,
  unit            VARCHAR(12) NOT NULL DEFAULT 'amount',
  rateCentavos    BIGINT NOT NULL DEFAULT 0,
  amountCentavos  BIGINT NOT NULL,
  projectId       UUID NULL REFERENCES projects(projectId),
  workDate        DATE NULL,
  sourceType      VARCHAR(20) NOT NULL
                    CHECK (sourceType IN ('attendance_line', 'correction', 'ca_ledger', 'manual', 'late_arrival', 'rate_backdate', 'weekly_rate', 'rounding')),
  sourceIds       UUID[] NOT NULL DEFAULT '{}',
  reason          TEXT NULL,
  createdBy       UUID NULL REFERENCES users(userId),
  CONSTRAINT payslip_lines_manual_reason CHECK (sourceType <> 'manual' OR (reason IS NOT NULL AND btrim(reason) <> ''))
);
CREATE INDEX IF NOT EXISTS idx_payslip_lines_slip ON payslip_lines (payslipId);
CREATE INDEX IF NOT EXISTS idx_payslip_lines_project ON payslip_lines (projectId);

CREATE TABLE IF NOT EXISTS pay_adjustments_pending (
  adjId                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workerId             UUID NOT NULL REFERENCES workers(workerId),
  amountCentavos       BIGINT NOT NULL CHECK (amountCentavos <> 0),
  reason               TEXT NOT NULL CHECK (btrim(reason) <> ''),
  sourceType           VARCHAR(20) NOT NULL CHECK (sourceType IN ('late_arrival', 'rate_backdate', 'correction', 'manual')),
  sourceId             UUID NULL,
  workDate             DATE NULL,
  projectId            UUID NULL REFERENCES projects(projectId),
  createdAt            TIMESTAMP NOT NULL DEFAULT NOW(),
  consumedByPayslipId  UUID NULL REFERENCES payslips(payslipId)
);
CREATE INDEX IF NOT EXISTS idx_pay_adjustments_open ON pay_adjustments_pending (workerId) WHERE consumedByPayslipId IS NULL;
-- A late attendance line is queued once.
CREATE UNIQUE INDEX IF NOT EXISTS uq_pay_adjustments_late_line
  ON pay_adjustments_pending (sourceId) WHERE sourceType = 'late_arrival';

-- ---------- the lock ----------

CREATE OR REPLACE FUNCTION payslips_lock_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.locked THEN
      RAISE EXCEPTION 'A released payslip cannot be deleted';
    END IF;
    RETURN OLD;
  END IF;
  IF OLD.locked THEN
    -- Only paidAt and receivedPhotoKey may be set, once each, and the slip stays locked.
    IF (NEW.payslipId, NEW.runId, NEW.workerId, NEW.grossCentavos, NEW.deductionsCentavos, NEW.netCentavos, NEW.locked)
         IS NOT DISTINCT FROM
       (OLD.payslipId, OLD.runId, OLD.workerId, OLD.grossCentavos, OLD.deductionsCentavos, OLD.netCentavos, OLD.locked)
       AND (OLD.paidAt IS NULL OR NEW.paidAt IS NOT DISTINCT FROM OLD.paidAt)
       AND (OLD.receivedPhotoKey IS NULL OR NEW.receivedPhotoKey IS NOT DISTINCT FROM OLD.receivedPhotoKey) THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'A released payslip cannot be changed: only paidAt and receivedPhotoKey can be set, once';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_payslips_lock_guard ON payslips;
CREATE TRIGGER trg_payslips_lock_guard BEFORE UPDATE OR DELETE ON payslips
  FOR EACH ROW EXECUTE FUNCTION payslips_lock_guard();

CREATE OR REPLACE FUNCTION payslip_lines_lock_guard() RETURNS trigger AS $$
DECLARE
  target UUID := CASE WHEN TG_OP = 'INSERT' THEN NEW.payslipId ELSE OLD.payslipId END;
  is_locked BOOLEAN;
BEGIN
  SELECT locked INTO is_locked FROM payslips WHERE payslipId = target;
  IF is_locked THEN
    RAISE EXCEPTION 'The lines of a released payslip cannot be added, changed or deleted';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_payslip_lines_lock_guard ON payslip_lines;
CREATE TRIGGER trg_payslip_lines_lock_guard BEFORE INSERT OR UPDATE OR DELETE ON payslip_lines
  FOR EACH ROW EXECUTE FUNCTION payslip_lines_lock_guard();

CREATE OR REPLACE FUNCTION pay_money_no_truncate() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'Pay records cannot be truncated';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_payslips_no_truncate ON payslips;
CREATE TRIGGER trg_payslips_no_truncate BEFORE TRUNCATE ON payslips
  FOR EACH STATEMENT EXECUTE FUNCTION pay_money_no_truncate();
DROP TRIGGER IF EXISTS trg_payslip_lines_no_truncate ON payslip_lines;
CREATE TRIGGER trg_payslip_lines_no_truncate BEFORE TRUNCATE ON payslip_lines
  FOR EACH STATEMENT EXECUTE FUNCTION pay_money_no_truncate();

-- A released run only moves on to Paid; a run that was ever submitted is never deleted.
CREATE OR REPLACE FUNCTION pay_runs_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'Draft' OR OLD.submittedAt IS NOT NULL THEN
      RAISE EXCEPTION 'A pay run that was submitted cannot be deleted';
    END IF;
    RETURN OLD;
  END IF;
  IF OLD.status IN ('Released', 'Paid') THEN
    IF NEW.status = OLD.status OR (OLD.status = 'Released' AND NEW.status = 'Paid') THEN
      IF (NEW.runId, NEW.periodId, NEW.builtAt, NEW.builtBy, NEW.submittedAt, NEW.approvedBy, NEW.approvedAt, NEW.releasedBy, NEW.releasedAt)
           IS NOT DISTINCT FROM
         (OLD.runId, OLD.periodId, OLD.builtAt, OLD.builtBy, OLD.submittedAt, OLD.approvedBy, OLD.approvedAt, OLD.releasedBy, OLD.releasedAt) THEN
        RETURN NEW;
      END IF;
    END IF;
    RAISE EXCEPTION 'A released pay run cannot be changed (it can only be marked paid)';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_pay_runs_guard ON pay_runs;
CREATE TRIGGER trg_pay_runs_guard BEFORE UPDATE OR DELETE ON pay_runs
  FOR EACH ROW EXECUTE FUNCTION pay_runs_guard();

-- ---------- notices ----------

ALTER TABLE notifications DROP CONSTRAINT IF EXISTS notifications_type_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_type_check
  CHECK (type IN (
    'ScheduleVarianceAlert', 'ExpenseRejected', 'TamperAlert', 'TaskAssigned',
    'ProjectAssigned', 'ProjectActivated', 'BOMApproved', 'BOMReopened',
    'TicketSubmitted', 'TicketAcknowledged', 'TicketResolved', 'TicketRejected',
    'TaskAcknowledged', 'TaskFlagged',
    'CheckinIssue', 'CheckinFlagged',
    'BlockchainOverdue', 'ExpenseApproved',
    'ReceiptScanReady', 'ReceiptScanFailed',
    'ProjectSuspended', 'ProjectResumed',
    'ProjectTerminated',
    'ExpenseResubmitted', 'TaskSubmitted',
    'ProjectCompleted', 'ProjectUnassigned',
    'TaskReviewEscalated', 'AccountArchived',
    'WorkerTransferred', 'WorkerSeparated',
    'AttendanceNeedsReview', 'AttendanceFlagged',
    'PayRunSubmitted', 'PayRunApproved', 'PayRunReturned', 'PayRunReleased'
  )) NOT VALID;

ALTER TABLE notifications DROP CONSTRAINT IF EXISTS notifications_relatedentitytype_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_relatedentitytype_check
  CHECK (relatedEntityType IN ('Milestone', 'Task', 'Expense', 'Project', 'Ticket', 'Checkin', 'ReceiptScan', 'User', 'Worker', 'AttendanceSheet', 'PayRun')) NOT VALID;
