-- 085_cash_advance_notices.sql
-- CA2: notice types and the entity type for cash advance requests. Safe to run again.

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
    'CashAdvanceRequested', 'CashAdvanceApproved', 'CashAdvanceRejected', 'CashAdvanceReleased'
  )) NOT VALID;

ALTER TABLE notifications DROP CONSTRAINT IF EXISTS notifications_relatedentitytype_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_relatedentitytype_check
  CHECK (relatedEntityType IN ('Milestone', 'Task', 'Expense', 'Project', 'Ticket', 'Checkin', 'ReceiptScan', 'User', 'Worker', 'AttendanceSheet', 'PayRun', 'CashAdvance')) NOT VALID;
