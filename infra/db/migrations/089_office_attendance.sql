-- 089_office_attendance.sql
-- O1: attendance for office staff and OJT, from the fingerprint machine's export (standard CSV) or typed by HR.
--
--   office_schedules     the working day per pay group (default 8:00-12:00 and 13:00-17:00) and the grace minutes
--   biometric_imports    one row per uploaded file that was committed
--   biometric_punches    one row per punch. Insert-only: a wrong punch is answered by another punch, never edited.
--                        Unique on (worker, time, device) so uploading an overlapping file adds nothing twice.
--   office_day_marks     HR marks a day Absent or on Leave, with a reason. Insert-only; the latest mark of a day counts.
--   office_days          the computed day per person (hours, late minutes, OT, status). Recomputed from punches and marks.
-- Times are Philippine local time, stored without a time zone. Safe to re-run.

CREATE TABLE IF NOT EXISTS office_schedules (
  payGroup      VARCHAR(20) PRIMARY KEY REFERENCES pay_groups(code),
  amIn          TIME NOT NULL DEFAULT '08:00',
  amOut         TIME NOT NULL DEFAULT '12:00',
  pmIn          TIME NOT NULL DEFAULT '13:00',
  pmOut         TIME NOT NULL DEFAULT '17:00',
  graceMinutes  INTEGER NOT NULL DEFAULT 0 CHECK (graceMinutes BETWEEN 0 AND 120),
  CONSTRAINT office_schedules_order CHECK (amIn < amOut AND amOut <= pmIn AND pmIn < pmOut)
);
INSERT INTO office_schedules (payGroup) VALUES ('office'), ('ojt') ON CONFLICT (payGroup) DO NOTHING;

CREATE TABLE IF NOT EXISTS biometric_imports (
  importId     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  fileName     VARCHAR(200) NOT NULL,
  uploadedBy   UUID NOT NULL REFERENCES users(userId),
  uploadedAt   TIMESTAMP NOT NULL DEFAULT NOW(),
  rowCount     INTEGER NOT NULL DEFAULT 0,
  savedCount   INTEGER NOT NULL DEFAULT 0,
  committedAt  TIMESTAMP NULL
);

CREATE TABLE IF NOT EXISTS biometric_punches (
  punchId       UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  importId      UUID NULL REFERENCES biometric_imports(importId),
  workerId      UUID NOT NULL REFERENCES workers(workerId),
  punchAt       TIMESTAMP NOT NULL,
  punchType     VARCHAR(10) NULL CHECK (punchType IS NULL OR punchType IN ('IN', 'OUT', 'BREAK_OUT', 'BREAK_IN', 'OT_IN', 'OT_OUT')),
  deviceId      VARCHAR(40) NOT NULL DEFAULT 'MANUAL',
  verifyMethod  VARCHAR(12) NULL CHECK (verifyMethod IS NULL OR verifyMethod IN ('FINGERPRINT', 'FACE', 'CARD', 'PASSWORD', 'MANUAL')),
  sourceRef     VARCHAR(200) NULL,
  reason        TEXT NULL,
  createdBy     UUID NOT NULL REFERENCES users(userId),
  createdAt     TIMESTAMP NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT biometric_punches_unique UNIQUE (workerId, punchAt, deviceId),
  CONSTRAINT biometric_punches_manual_reason CHECK (verifyMethod IS DISTINCT FROM 'MANUAL' OR (reason IS NOT NULL AND btrim(reason) <> ''))
);
CREATE INDEX IF NOT EXISTS idx_biometric_punches_day ON biometric_punches (workerId, punchAt);

CREATE TABLE IF NOT EXISTS office_day_marks (
  markId     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workerId   UUID NOT NULL REFERENCES workers(workerId),
  workDate   DATE NOT NULL,
  status     VARCHAR(10) NOT NULL CHECK (status IN ('Absent', 'Leave')),
  reason     TEXT NOT NULL CHECK (btrim(reason) <> ''),
  createdBy  UUID NOT NULL REFERENCES users(userId),
  createdAt  TIMESTAMP NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS idx_office_day_marks_day ON office_day_marks (workerId, workDate, createdAt);

CREATE TABLE IF NOT EXISTS office_days (
  workerId      UUID NOT NULL REFERENCES workers(workerId),
  workDate      DATE NOT NULL,
  regularHours  NUMERIC(5,2) NOT NULL DEFAULT 0 CHECK (regularHours >= 0 AND regularHours <= 24),
  lateMinutes   INTEGER NOT NULL DEFAULT 0 CHECK (lateMinutes >= 0 AND lateMinutes <= 1440),
  otHours       NUMERIC(5,2) NOT NULL DEFAULT 0 CHECK (otHours >= 0 AND otHours <= 24),
  status        VARCHAR(10) NOT NULL CHECK (status IN ('Present', 'Absent', 'Leave', 'Incomplete')),
  flags         TEXT NOT NULL DEFAULT '',
  computedAt    TIMESTAMP NOT NULL DEFAULT NOW(),
  PRIMARY KEY (workerId, workDate)
);

-- Punches and day marks are insert-only (they are what pay is computed from).
CREATE OR REPLACE FUNCTION office_attendance_insert_only() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'Office attendance records are insert-only: % cannot be changed or deleted', TG_TABLE_NAME;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_biometric_punches_guard ON biometric_punches;
CREATE TRIGGER trg_biometric_punches_guard BEFORE UPDATE OR DELETE ON biometric_punches
  FOR EACH ROW EXECUTE FUNCTION office_attendance_insert_only();
DROP TRIGGER IF EXISTS trg_biometric_punches_no_truncate ON biometric_punches;
CREATE TRIGGER trg_biometric_punches_no_truncate BEFORE TRUNCATE ON biometric_punches
  FOR EACH STATEMENT EXECUTE FUNCTION office_attendance_insert_only();
DROP TRIGGER IF EXISTS trg_office_day_marks_guard ON office_day_marks;
CREATE TRIGGER trg_office_day_marks_guard BEFORE UPDATE OR DELETE ON office_day_marks
  FOR EACH ROW EXECUTE FUNCTION office_attendance_insert_only();
DROP TRIGGER IF EXISTS trg_office_day_marks_no_truncate ON office_day_marks;
CREATE TRIGGER trg_office_day_marks_no_truncate BEFORE TRUNCATE ON office_day_marks
  FOR EACH STATEMENT EXECUTE FUNCTION office_attendance_insert_only();
