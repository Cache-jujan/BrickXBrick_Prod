-- 079_site_attendance.sql
-- A1: site attendance, merged with the daily progress check-ins.
--
-- One VISIT is one thing for the Site Manager: the usual progress check-in (Morning, Midday or
-- EndOfDay, migration 048) plus the crew sheet of who was there. An 'OT' visit has no progress
-- part (checkinId stays NULL): it only records overtime hours, often entered the next morning.
--
--   attendance_sheets        one per visit. Insert-only; only the `flags` column may change later.
--   attendance_sheet_photos  the crew photos (R2 keys). Insert-only.
--   attendance_lines         one per worker per sheet: present, regular hours, OT hours, late minutes.
--                            Insert-only: a fix is a new linked record (attendance_corrections, D1).
--   attendance_photo_tags    which workers appear in which photo. Insert-only.
--   attendance_reviews       the Project Manager's Acknowledged / Flagged, like daily_progress_reviews.
--
-- The insert-only rule is a database trigger, not only app code. attendance_corrections is NOT here (D1).
-- Safe to re-run.

CREATE TABLE IF NOT EXISTS attendance_sheets (
  sheetId            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  clientSubmissionId UUID NOT NULL UNIQUE,
  projectId          UUID NOT NULL REFERENCES projects(projectId),
  recordedBy         UUID NOT NULL REFERENCES users(userId),
  workDate           DATE NOT NULL,
  visit              VARCHAR(10) NOT NULL CHECK (visit IN ('Morning', 'Midday', 'EndOfDay', 'OT')),
  checkinId          UUID NULL UNIQUE REFERENCES daily_progress_checkins(checkinId),
  -- Phone time of the visit, and the last server time the phone had seen (clock check, migration 075).
  capturedAt         TIMESTAMP NOT NULL,
  lastServerSeenAt   TIMESTAMP NULL,
  clockSuspect       BOOLEAN NOT NULL DEFAULT FALSE,
  submittedAt        TIMESTAMP NOT NULL DEFAULT NOW(),
  syncDelayMinutes   INTEGER NULL,
  flags              TEXT[] NOT NULL DEFAULT '{}',
  -- The three day visits carry the progress check-in; an OT visit never does.
  CONSTRAINT attendance_sheets_checkin_check
    CHECK ((visit = 'OT' AND checkinId IS NULL) OR (visit <> 'OT' AND checkinId IS NOT NULL))
);

-- One Morning / Midday / EndOfDay sheet per Site Manager, project and day. OT visits may repeat.
CREATE UNIQUE INDEX IF NOT EXISTS uq_attendance_sheets_one_visit
  ON attendance_sheets (projectId, workDate, visit, recordedBy) WHERE visit <> 'OT';
CREATE INDEX IF NOT EXISTS idx_attendance_sheets_project_date ON attendance_sheets (projectId, workDate DESC);
CREATE INDEX IF NOT EXISTS idx_attendance_sheets_recorder ON attendance_sheets (recordedBy, workDate DESC);

CREATE TABLE IF NOT EXISTS attendance_sheet_photos (
  photoId    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sheetId    UUID NOT NULL REFERENCES attendance_sheets(sheetId),
  photoKey   TEXT NOT NULL CHECK (btrim(photoKey) <> ''),
  capturedAt TIMESTAMP NULL,
  sortOrder  INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS idx_attendance_sheet_photos_sheet ON attendance_sheet_photos (sheetId);

CREATE TABLE IF NOT EXISTS attendance_lines (
  lineId           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sheetId          UUID NOT NULL REFERENCES attendance_sheets(sheetId),
  workerId         UUID NOT NULL REFERENCES workers(workerId),
  present          BOOLEAN NOT NULL,
  regularHours     NUMERIC(4,2) NULL,
  otHours          NUMERIC(4,2) NULL,
  lateMinutes      INTEGER NULL,
  notAssignedHere  BOOLEAN NOT NULL DEFAULT FALSE,
  noOtPhoto        BOOLEAN NOT NULL DEFAULT FALSE,
  needsHrReview    BOOLEAN NOT NULL DEFAULT FALSE,
  reviewReason     TEXT NULL,
  CONSTRAINT attendance_lines_one_per_worker UNIQUE (sheetId, workerId),
  CONSTRAINT attendance_lines_regular_check CHECK (regularHours IS NULL OR (regularHours >= 0 AND regularHours <= 24)),
  CONSTRAINT attendance_lines_ot_check CHECK (otHours IS NULL OR (otHours >= 0 AND otHours <= 24)),
  CONSTRAINT attendance_lines_late_check CHECK (lateMinutes IS NULL OR (lateMinutes >= 0 AND lateMinutes <= 600)),
  -- Someone marked absent has no hours or lateness.
  CONSTRAINT attendance_lines_absent_check
    CHECK (present OR (regularHours IS NULL AND otHours IS NULL AND lateMinutes IS NULL)),
  CONSTRAINT attendance_lines_review_reason_check CHECK (needsHrReview = FALSE OR reviewReason IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_attendance_lines_worker ON attendance_lines (workerId);

CREATE TABLE IF NOT EXISTS attendance_photo_tags (
  photoId  UUID NOT NULL REFERENCES attendance_sheet_photos(photoId),
  workerId UUID NOT NULL REFERENCES workers(workerId),
  PRIMARY KEY (photoId, workerId)
);

-- The Project Manager's response. One per sheet; a later review replaces it (same rules as daily_progress_reviews).
CREATE TABLE IF NOT EXISTS attendance_reviews (
  reviewId   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sheetId    UUID NOT NULL UNIQUE REFERENCES attendance_sheets(sheetId),
  reviewedBy UUID NOT NULL REFERENCES users(userId),
  decision   VARCHAR(12) NOT NULL CHECK (decision IN ('Acknowledged', 'Flagged')),
  comment    TEXT NULL CHECK (comment IS NULL OR char_length(comment) <= 500),
  reviewedAt TIMESTAMP NOT NULL DEFAULT NOW(),
  CONSTRAINT attendance_reviews_flag_comment_check
    CHECK (decision <> 'Flagged' OR (comment IS NOT NULL AND char_length(btrim(comment)) > 0))
);

-- Insert-only. Lines, photos and tags can never change or go; a sheet can only get more flags.
CREATE OR REPLACE FUNCTION attendance_insert_only() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'Attendance records are insert-only: record a correction instead of changing %', TG_TABLE_NAME;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION attendance_sheets_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    -- Only `flags` may change (set by lib/siteVisit.js); every other column must stay as it was.
    IF (NEW.sheetId, NEW.clientSubmissionId, NEW.projectId, NEW.recordedBy, NEW.workDate, NEW.visit, NEW.checkinId,
        NEW.capturedAt, NEW.lastServerSeenAt, NEW.clockSuspect, NEW.submittedAt, NEW.syncDelayMinutes)
       IS NOT DISTINCT FROM
       (OLD.sheetId, OLD.clientSubmissionId, OLD.projectId, OLD.recordedBy, OLD.workDate, OLD.visit, OLD.checkinId,
        OLD.capturedAt, OLD.lastServerSeenAt, OLD.clockSuspect, OLD.submittedAt, OLD.syncDelayMinutes) THEN
      RETURN NEW;
    END IF;
  END IF;
  RAISE EXCEPTION 'Attendance records are insert-only: only the flags of a sheet can be added to';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_attendance_sheets_guard ON attendance_sheets;
CREATE TRIGGER trg_attendance_sheets_guard BEFORE UPDATE OR DELETE ON attendance_sheets
  FOR EACH ROW EXECUTE FUNCTION attendance_sheets_guard();
DROP TRIGGER IF EXISTS trg_attendance_sheets_no_truncate ON attendance_sheets;
CREATE TRIGGER trg_attendance_sheets_no_truncate BEFORE TRUNCATE ON attendance_sheets
  FOR EACH STATEMENT EXECUTE FUNCTION attendance_insert_only();

DROP TRIGGER IF EXISTS trg_attendance_lines_guard ON attendance_lines;
CREATE TRIGGER trg_attendance_lines_guard BEFORE UPDATE OR DELETE ON attendance_lines
  FOR EACH ROW EXECUTE FUNCTION attendance_insert_only();
DROP TRIGGER IF EXISTS trg_attendance_lines_no_truncate ON attendance_lines;
CREATE TRIGGER trg_attendance_lines_no_truncate BEFORE TRUNCATE ON attendance_lines
  FOR EACH STATEMENT EXECUTE FUNCTION attendance_insert_only();

DROP TRIGGER IF EXISTS trg_attendance_sheet_photos_guard ON attendance_sheet_photos;
CREATE TRIGGER trg_attendance_sheet_photos_guard BEFORE UPDATE OR DELETE ON attendance_sheet_photos
  FOR EACH ROW EXECUTE FUNCTION attendance_insert_only();
DROP TRIGGER IF EXISTS trg_attendance_sheet_photos_no_truncate ON attendance_sheet_photos;
CREATE TRIGGER trg_attendance_sheet_photos_no_truncate BEFORE TRUNCATE ON attendance_sheet_photos
  FOR EACH STATEMENT EXECUTE FUNCTION attendance_insert_only();

DROP TRIGGER IF EXISTS trg_attendance_photo_tags_guard ON attendance_photo_tags;
CREATE TRIGGER trg_attendance_photo_tags_guard BEFORE UPDATE OR DELETE ON attendance_photo_tags
  FOR EACH ROW EXECUTE FUNCTION attendance_insert_only();
DROP TRIGGER IF EXISTS trg_attendance_photo_tags_no_truncate ON attendance_photo_tags;
CREATE TRIGGER trg_attendance_photo_tags_no_truncate BEFORE TRUNCATE ON attendance_photo_tags
  FOR EACH STATEMENT EXECUTE FUNCTION attendance_insert_only();
