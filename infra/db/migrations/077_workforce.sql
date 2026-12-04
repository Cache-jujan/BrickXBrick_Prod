-- 077_workforce.sql
-- W1: workforce tables. Workers are PEOPLE, not logins: one permanent record per person,
-- with dated history for stints (employment), rates and site assignments.
--
--   pay_groups            site, office, ojt, immersion (seeded)
--   workers               the person. workerCode W-0001... from a sequence. Never deleted.
--   employment_stints     hired -> separated. Two stints of one person can never overlap
--                         (rehire after a gap is a second stint).
--   worker_rates          the rate in force from effectiveDate. INSERT-ONLY: a correction
--                         is a new row with a later effectiveDate (database trigger).
--   worker_assignments    which project the person works on, from/to dates, never overlapping.
--
-- Money is whole centavos (INTEGER). Safe to re-run.

CREATE EXTENSION IF NOT EXISTS btree_gist;

CREATE TABLE IF NOT EXISTS pay_groups (
  code      VARCHAR(20) PRIMARY KEY CHECK (code IN ('site', 'office', 'ojt', 'immersion')),
  name      VARCHAR(60) NOT NULL,
  cycle     VARCHAR(20) NOT NULL CHECK (cycle IN ('weekly', 'semi_monthly')),
  payBasis  VARCHAR(20) NOT NULL CHECK (payBasis IN ('daily_rate', 'weekly_allowance')),
  active    BOOLEAN NOT NULL DEFAULT TRUE
);

INSERT INTO pay_groups (code, name, cycle, payBasis) VALUES
  ('site',      'Site workers',        'weekly',       'daily_rate'),
  ('office',    'Office staff',        'semi_monthly', 'daily_rate'),
  ('ojt',       'OJT',                 'semi_monthly', 'daily_rate'),
  ('immersion', 'Immersion students',  'weekly',       'weekly_allowance')
ON CONFLICT (code) DO NOTHING;

CREATE SEQUENCE IF NOT EXISTS worker_code_seq;

CREATE TABLE IF NOT EXISTS workers (
  workerId       UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workerCode     VARCHAR(12) NOT NULL UNIQUE
                   DEFAULT ('W-' || lpad(nextval('worker_code_seq')::text, 4, '0')),
  fullName       VARCHAR(150) NOT NULL CHECK (btrim(fullName) <> ''),
  nickname       VARCHAR(60) NULL,
  contactNumber  VARCHAR(40) NULL,
  biometricCode  VARCHAR(40) NULL UNIQUE,
  status         VARCHAR(12) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'separated')),
  createdAt      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  createdBy      UUID NULL REFERENCES users(userId)
);

CREATE TABLE IF NOT EXISTS employment_stints (
  stintId           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workerId          UUID NOT NULL REFERENCES workers(workerId),
  payGroup          VARCHAR(20) NOT NULL REFERENCES pay_groups(code),
  position          VARCHAR(80) NULL,
  startDate         DATE NOT NULL,
  endDate           DATE NULL,
  separationReason  VARCHAR(40) NULL
                      CHECK (separationReason IN ('Resigned', 'Terminated', 'AWOL', 'End of contract', 'Moved to another pay group')),
  separationNote    TEXT NULL,
  createdAt         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  createdBy         UUID NULL REFERENCES users(userId),
  CONSTRAINT employment_stints_dates_check CHECK (endDate IS NULL OR endDate >= startDate),
  CONSTRAINT employment_stints_no_overlap
    EXCLUDE USING gist (workerId WITH =, daterange(startDate, endDate, '[]') WITH &&)
);
CREATE INDEX IF NOT EXISTS idx_employment_stints_worker ON employment_stints (workerId, startDate);

CREATE TABLE IF NOT EXISTS worker_rates (
  rateId             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workerId           UUID NOT NULL REFERENCES workers(workerId),
  rateKind           VARCHAR(20) NOT NULL DEFAULT 'daily' CHECK (rateKind IN ('daily', 'weekly_allowance')),
  dailyRateCentavos  INTEGER NOT NULL CHECK (dailyRateCentavos > 0),
  effectiveDate      DATE NOT NULL,
  reason             TEXT NULL,
  createdAt          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  createdBy          UUID NULL REFERENCES users(userId),
  CONSTRAINT worker_rates_one_per_day UNIQUE (workerId, effectiveDate)
);
CREATE INDEX IF NOT EXISTS idx_worker_rates_worker ON worker_rates (workerId, effectiveDate DESC);

CREATE TABLE IF NOT EXISTS worker_assignments (
  assignmentId  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workerId      UUID NOT NULL REFERENCES workers(workerId),
  projectId     UUID NOT NULL REFERENCES projects(projectId),
  fromDate      DATE NOT NULL,
  toDate        DATE NULL,
  createdAt     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  createdBy     UUID NULL REFERENCES users(userId),
  CONSTRAINT worker_assignments_dates_check CHECK (toDate IS NULL OR toDate >= fromDate),
  CONSTRAINT worker_assignments_no_overlap
    EXCLUDE USING gist (workerId WITH =, daterange(fromDate, toDate, '[]') WITH &&)
);
CREATE INDEX IF NOT EXISTS idx_worker_assignments_project ON worker_assignments (projectId, fromDate);

-- Rates are insert-only (a correction is a new row). The trigger is the rule, not the app.
CREATE OR REPLACE FUNCTION worker_rates_guard() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'Worker rates are insert-only: add a new rate with a later effective date instead';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_worker_rates_guard ON worker_rates;
CREATE TRIGGER trg_worker_rates_guard
  BEFORE UPDATE OR DELETE ON worker_rates
  FOR EACH ROW EXECUTE FUNCTION worker_rates_guard();

DROP TRIGGER IF EXISTS trg_worker_rates_no_truncate ON worker_rates;
CREATE TRIGGER trg_worker_rates_no_truncate
  BEFORE TRUNCATE ON worker_rates
  FOR EACH STATEMENT EXECUTE FUNCTION worker_rates_guard();

-- Nothing about a person is deleted: workers, stints and assignments can be closed, never removed.
CREATE OR REPLACE FUNCTION workforce_no_delete() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'Workforce records are never deleted: close the stint or assignment instead';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_workers_no_delete ON workers;
CREATE TRIGGER trg_workers_no_delete BEFORE DELETE ON workers
  FOR EACH ROW EXECUTE FUNCTION workforce_no_delete();
DROP TRIGGER IF EXISTS trg_employment_stints_no_delete ON employment_stints;
CREATE TRIGGER trg_employment_stints_no_delete BEFORE DELETE ON employment_stints
  FOR EACH ROW EXECUTE FUNCTION workforce_no_delete();
DROP TRIGGER IF EXISTS trg_worker_assignments_no_delete ON worker_assignments;
CREATE TRIGGER trg_worker_assignments_no_delete BEFORE DELETE ON worker_assignments
  FOR EACH ROW EXECUTE FUNCTION workforce_no_delete();
