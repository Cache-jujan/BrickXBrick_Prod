-- 080_attendance_notifications.sql
-- A2: what the site visit rules need to tell people.
--
--   notifications.type               + AttendanceNeedsReview (a worker's hours that day pass the limit: HR and the
--                                      Site Managers concerned), AttendanceFlagged (the Project Manager flagged a visit)
--   notifications.relatedEntityType  + AttendanceSheet
--
-- The two CHECK lists repeat every value allowed today (078), then add the new ones.
-- Existing rows are untouched. Safe to run again.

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
    'AttendanceNeedsReview', 'AttendanceFlagged'
  ));

ALTER TABLE notifications DROP CONSTRAINT IF EXISTS notifications_relatedentitytype_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_relatedentitytype_check
  CHECK (relatedEntityType IN ('Milestone', 'Task', 'Expense', 'Project', 'Ticket', 'Checkin', 'ReceiptScan', 'User', 'Worker', 'AttendanceSheet'));
