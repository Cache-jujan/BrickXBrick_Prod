-- 084_cash_advances.sql
-- CA1: cash advances. A request/approval record (cash_advances) and an add-only ledger (cash_advance_ledger).
-- A worker's balance is always the sum of the ledger; nothing keeps a typed balance.
--   advance +, deduction -, correction +/-, write_off -.
-- A pay run's cash advance line stores the balance after it on the payslip (caBalanceAfterCentavos).
-- Safe to run again.

CREATE TABLE IF NOT EXISTS cash_advances (
  caId                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workerId            UUID NOT NULL REFERENCES workers(workerId),
  projectId           UUID NULL REFERENCES projects(projectId),
  requestedBy         UUID NOT NULL REFERENCES users(userId),
  requestedAt         TIMESTAMP NOT NULL DEFAULT NOW(),
  requestedCentavos   BIGINT NOT NULL CHECK (requestedCentavos > 0),
  requestNote         TEXT NULL,
  status              VARCHAR(12) NOT NULL DEFAULT 'Requested'
                        CHECK (status IN ('Requested', 'Approved', 'Rejected', 'Released', 'Cancelled')),
  approvedBy          UUID NULL REFERENCES users(userId),
  approvedAt          TIMESTAMP NULL,
  approvedCentavos    BIGINT NULL CHECK (approvedCentavos IS NULL OR approvedCentavos > 0),
  rejectReason        TEXT NULL,
  releasedBy          UUID NULL REFERENCES users(userId),
  releasedAt          TIMESTAMP NULL,
  slipPhotoKey        TEXT NULL,
  installmentCentavos BIGINT NULL CHECK (installmentCentavos IS NULL OR installmentCentavos > 0)
);
CREATE INDEX IF NOT EXISTS idx_cash_advances_worker ON cash_advances (workerId, status);
CREATE INDEX IF NOT EXISTS idx_cash_advances_status ON cash_advances (status);

CREATE TABLE IF NOT EXISTS cash_advance_ledger (
  entryId        UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workerId       UUID NOT NULL REFERENCES workers(workerId),
  caId           UUID NULL REFERENCES cash_advances(caId),
  kind           VARCHAR(12) NOT NULL CHECK (kind IN ('advance', 'deduction', 'correction', 'write_off')),
  amountCentavos BIGINT NOT NULL CHECK (amountCentavos <> 0),
  payslipLineId  UUID NULL REFERENCES payslip_lines(lineId),
  reason         TEXT NULL,
  createdBy      UUID NULL REFERENCES users(userId),
  createdAt      TIMESTAMP NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT cash_advance_ledger_sign CHECK (
    (kind = 'advance' AND amountCentavos > 0) OR (kind IN ('deduction', 'write_off') AND amountCentavos < 0) OR kind = 'correction'
  ),
  CONSTRAINT cash_advance_ledger_reason CHECK (kind NOT IN ('correction', 'write_off') OR (reason IS NOT NULL AND btrim(reason) <> ''))
);
CREATE INDEX IF NOT EXISTS idx_cash_ledger_worker ON cash_advance_ledger (workerId, createdAt);
CREATE INDEX IF NOT EXISTS idx_cash_ledger_ca ON cash_advance_ledger (caId);
-- A pay run's deduction is written once per payslip line (and advance it pays off).
CREATE UNIQUE INDEX IF NOT EXISTS uq_cash_ledger_deduction_once
  ON cash_advance_ledger (payslipLineId, COALESCE(caId, '00000000-0000-0000-0000-000000000000'::uuid))
  WHERE kind = 'deduction' AND payslipLineId IS NOT NULL;

CREATE OR REPLACE FUNCTION cash_ledger_guard() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'The cash advance ledger is insert-only: add a correction instead';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_cash_ledger_guard ON cash_advance_ledger;
CREATE TRIGGER trg_cash_ledger_guard BEFORE UPDATE OR DELETE ON cash_advance_ledger
  FOR EACH ROW EXECUTE FUNCTION cash_ledger_guard();
DROP TRIGGER IF EXISTS trg_cash_ledger_no_truncate ON cash_advance_ledger;
CREATE TRIGGER trg_cash_ledger_no_truncate BEFORE TRUNCATE ON cash_advance_ledger
  FOR EACH STATEMENT EXECUTE FUNCTION pay_money_no_truncate();

CREATE OR REPLACE VIEW cash_advance_balances AS
  SELECT workerId, SUM(amountCentavos)::BIGINT AS balanceCentavos FROM cash_advance_ledger GROUP BY workerId;

-- The balance after this slip's cash advance line, kept on the slip. It is part of what a release locks.
ALTER TABLE payslips ADD COLUMN IF NOT EXISTS caBalanceAfterCentavos BIGINT NULL;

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
    IF (NEW.payslipId, NEW.runId, NEW.workerId, NEW.grossCentavos, NEW.deductionsCentavos, NEW.netCentavos, NEW.locked, NEW.caBalanceAfterCentavos)
         IS NOT DISTINCT FROM
       (OLD.payslipId, OLD.runId, OLD.workerId, OLD.grossCentavos, OLD.deductionsCentavos, OLD.netCentavos, OLD.locked, OLD.caBalanceAfterCentavos)
       AND (OLD.paidAt IS NULL OR NEW.paidAt IS NOT DISTINCT FROM OLD.paidAt)
       AND (OLD.receivedPhotoKey IS NULL OR NEW.receivedPhotoKey IS NOT DISTINCT FROM OLD.receivedPhotoKey) THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'A released payslip cannot be changed: only paidAt and receivedPhotoKey can be set, once';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
