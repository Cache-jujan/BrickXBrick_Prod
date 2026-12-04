-- 088_disputes.sql
-- D1: disputes about attendance, overtime, late minutes, pay or a cash advance, and the corrections they lead to.
--
--   disputes               one per complaint. The claim never changes; only the state and the decision fields move.
--   dispute_events         every state change with who and why. Insert-only.
--   attendance_corrections signed hours / OT / late minutes linked to the original line and the dispute. Insert-only.
--                          The original attendance line is never touched.
--
-- States: Filed -> PMVerification (site hours) or WithHR -> Upheld | Denied; Denied -> Escalated (once) -> Upheld | Denied
-- (GM, final); Upheld -> Closed when the run that pays the correction is released.
-- Safe to re-run.

CREATE TABLE IF NOT EXISTS disputes (
  disputeId          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  clientSubmissionId UUID NULL UNIQUE,
  workerId           UUID NOT NULL REFERENCES workers(workerId),
  type               VARCHAR(12) NOT NULL CHECK (type IN ('Attendance', 'Overtime', 'Late', 'Pay', 'CashAdvance')),
  filedBy            UUID NOT NULL REFERENCES users(userId),
  filedAt            TIMESTAMP NOT NULL DEFAULT NOW(),
  attendanceLineId   UUID NULL REFERENCES attendance_lines(lineId),
  payslipId          UUID NULL REFERENCES payslips(payslipId),
  caId               UUID NULL REFERENCES cash_advances(caId),
  workDate           DATE NULL,
  projectId          UUID NULL REFERENCES projects(projectId),
  claim              TEXT NOT NULL CHECK (btrim(claim) <> '' AND char_length(claim) <= 1000),
  claimedHours       NUMERIC(4,2) NULL CHECK (claimedHours IS NULL OR (claimedHours >= 0 AND claimedHours <= 24)),
  claimedOtHours     NUMERIC(4,2) NULL CHECK (claimedOtHours IS NULL OR (claimedOtHours >= 0 AND claimedOtHours <= 24)),
  claimedLateMinutes INTEGER NULL CHECK (claimedLateMinutes IS NULL OR (claimedLateMinutes >= 0 AND claimedLateMinutes <= 600)),
  claimedAmountCentavos BIGINT NULL CHECK (claimedAmountCentavos IS NULL OR claimedAmountCentavos <> 0),
  note               TEXT NULL CHECK (note IS NULL OR char_length(note) <= 1000),
  photoKey           TEXT NULL,
  state              VARCHAR(14) NOT NULL DEFAULT 'Filed'
                       CHECK (state IN ('Filed', 'PMVerification', 'WithHR', 'Upheld', 'Denied', 'Escalated', 'Closed')),
  stateChangedAt     TIMESTAMP NOT NULL DEFAULT NOW(),
  escalatedOnce      BOOLEAN NOT NULL DEFAULT FALSE,
  pmConfirmed        BOOLEAN NULL,
  decidedBy          UUID NULL REFERENCES users(userId),
  decidedAt          TIMESTAMP NULL,
  decisionReason     TEXT NULL,
  closedByRunId      UUID NULL REFERENCES pay_runs(runId)
);
CREATE INDEX IF NOT EXISTS idx_disputes_state ON disputes (state, stateChangedAt);
CREATE INDEX IF NOT EXISTS idx_disputes_worker ON disputes (workerId);
CREATE INDEX IF NOT EXISTS idx_disputes_project ON disputes (projectId);
CREATE INDEX IF NOT EXISTS idx_disputes_filer ON disputes (filedBy, filedAt DESC);

CREATE TABLE IF NOT EXISTS dispute_events (
  eventId   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  disputeId UUID NOT NULL REFERENCES disputes(disputeId),
  fromState VARCHAR(14) NULL,
  toState   VARCHAR(14) NOT NULL,
  actorId   UUID NULL REFERENCES users(userId),
  comment   TEXT NULL CHECK (comment IS NULL OR char_length(comment) <= 1000),
  createdAt TIMESTAMP NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS idx_dispute_events_dispute ON dispute_events (disputeId, createdAt);

CREATE TABLE IF NOT EXISTS attendance_corrections (
  correctionId      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  disputeId         UUID NOT NULL REFERENCES disputes(disputeId),
  attendanceLineId  UUID NULL REFERENCES attendance_lines(lineId),
  workerId          UUID NOT NULL REFERENCES workers(workerId),
  workDate          DATE NOT NULL,
  projectId         UUID NULL REFERENCES projects(projectId),
  deltaRegularHours NUMERIC(5,2) NOT NULL DEFAULT 0,
  deltaOtHours      NUMERIC(5,2) NOT NULL DEFAULT 0,
  deltaLateMinutes  INTEGER NOT NULL DEFAULT 0,
  reason            TEXT NOT NULL CHECK (btrim(reason) <> ''),
  createdBy         UUID NOT NULL REFERENCES users(userId),
  createdAt         TIMESTAMP NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT attendance_corrections_nonzero CHECK (deltaRegularHours <> 0 OR deltaOtHours <> 0 OR deltaLateMinutes <> 0)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_attendance_corrections_dispute ON attendance_corrections (disputeId);
CREATE INDEX IF NOT EXISTS idx_attendance_corrections_line ON attendance_corrections (attendanceLineId);

-- Insert-only tables, and a dispute that keeps its claim.
CREATE OR REPLACE FUNCTION dispute_insert_only() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'Dispute history is insert-only: % cannot be changed or deleted', TG_TABLE_NAME;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_dispute_events_guard ON dispute_events;
CREATE TRIGGER trg_dispute_events_guard BEFORE UPDATE OR DELETE ON dispute_events
  FOR EACH ROW EXECUTE FUNCTION dispute_insert_only();
DROP TRIGGER IF EXISTS trg_dispute_events_no_truncate ON dispute_events;
CREATE TRIGGER trg_dispute_events_no_truncate BEFORE TRUNCATE ON dispute_events
  FOR EACH STATEMENT EXECUTE FUNCTION dispute_insert_only();
DROP TRIGGER IF EXISTS trg_attendance_corrections_guard ON attendance_corrections;
CREATE TRIGGER trg_attendance_corrections_guard BEFORE UPDATE OR DELETE ON attendance_corrections
  FOR EACH ROW EXECUTE FUNCTION dispute_insert_only();
DROP TRIGGER IF EXISTS trg_attendance_corrections_no_truncate ON attendance_corrections;
CREATE TRIGGER trg_attendance_corrections_no_truncate BEFORE TRUNCATE ON attendance_corrections
  FOR EACH STATEMENT EXECUTE FUNCTION dispute_insert_only();

CREATE OR REPLACE FUNCTION disputes_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'A dispute cannot be deleted';
  END IF;
  -- The claim and where it points never change; only the state and the decision do.
  IF (NEW.disputeId, NEW.workerId, NEW.type, NEW.filedBy, NEW.filedAt, NEW.attendanceLineId, NEW.payslipId, NEW.caId, NEW.workDate,
      NEW.projectId, NEW.claim, NEW.claimedHours, NEW.claimedOtHours, NEW.claimedLateMinutes, NEW.claimedAmountCentavos, NEW.note, NEW.photoKey)
     IS DISTINCT FROM
     (OLD.disputeId, OLD.workerId, OLD.type, OLD.filedBy, OLD.filedAt, OLD.attendanceLineId, OLD.payslipId, OLD.caId, OLD.workDate,
      OLD.projectId, OLD.claim, OLD.claimedHours, OLD.claimedOtHours, OLD.claimedLateMinutes, OLD.claimedAmountCentavos, OLD.note, OLD.photoKey) THEN
    RAISE EXCEPTION 'The claim of a dispute cannot be changed';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS trg_disputes_guard ON disputes;
CREATE TRIGGER trg_disputes_guard BEFORE UPDATE OR DELETE ON disputes
  FOR EACH ROW EXECUTE FUNCTION disputes_guard();

-- Notice types and the entity type.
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
    'PayRunSubmitted', 'PayRunApproved', 'PayRunReturned', 'PayRunReleased',
    'CashAdvanceRequested', 'CashAdvanceApproved', 'CashAdvanceRejected', 'CashAdvanceReleased',
    'DisputeFiled', 'DisputeUpdated', 'DisputeEscalated', 'DisputeOverdue'
  )) NOT VALID;

ALTER TABLE notifications DROP CONSTRAINT IF EXISTS notifications_relatedentitytype_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_relatedentitytype_check
  CHECK (relatedEntityType IN ('Milestone', 'Task', 'Expense', 'Project', 'Ticket', 'Checkin', 'ReceiptScan', 'User', 'Worker', 'AttendanceSheet', 'PayRun', 'CashAdvance', 'Dispute')) NOT VALID;
