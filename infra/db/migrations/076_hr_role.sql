-- 076_hr_role.sql
-- B4: add the 'HR & Payroll Officer' role to users.role.
--
-- The old CHECK was written inline in 001_initial_schema.sql, so Postgres named
-- it users_role_check. This finds every CHECK on users that lists
-- 'System Administrator' (whatever it is called), drops it, and adds one
-- users_role_check with the new list. Safe to run again: it does nothing once the
-- constraint already lists the HR role.

DO $$
DECLARE
  c RECORD;
  has_new BOOLEAN := FALSE;
BEGIN
  SELECT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'users'::regclass AND contype = 'c' AND conname = 'users_role_check'
       AND pg_get_constraintdef(oid) LIKE '%HR & Payroll Officer%'
  ) INTO has_new;

  IF NOT has_new THEN
    FOR c IN
      SELECT conname FROM pg_constraint
       WHERE conrelid = 'users'::regclass AND contype = 'c'
         AND pg_get_constraintdef(oid) LIKE '%System Administrator%'
    LOOP
      EXECUTE format('ALTER TABLE users DROP CONSTRAINT %I', c.conname);
    END LOOP;

    ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN (
      'General Manager', 'Project Manager', 'Site Manager', 'Purchaser',
      'System Administrator', 'HR & Payroll Officer'
    ));
  END IF;
END $$;
