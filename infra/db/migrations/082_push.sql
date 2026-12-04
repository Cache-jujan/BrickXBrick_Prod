-- 082_push.sql
-- P1: push notifications with the app closed.
--
--   device_push_tokens        one row per phone (Expo push token) per person. A phone signing in as someone else moves it.
--   notifications.push_status 'pending' (just written by notify(), not sent yet), 'sent', 'failed' (gave up after 5 tries),
--                             'none' (nobody to send to: no token, or only dead tokens, or older than this feature).
--
-- Notifications that already exist must NOT be pushed when this goes live, so the column is added with the default 'none'
-- first (every old row gets it) and the default for new rows is switched to 'pending' afterwards.
-- Safe to run again.

CREATE TABLE IF NOT EXISTS device_push_tokens (
  tokenId        UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  userId         UUID NOT NULL REFERENCES users(userId),
  expoPushToken  TEXT NOT NULL UNIQUE CHECK (expoPushToken ~ '^(Exponent|Expo)PushToken\[[^\]]+\]$'),
  platform       VARCHAR(10) NOT NULL DEFAULT 'android' CHECK (platform IN ('android', 'ios')),
  createdAt      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  lastSeenAt     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_device_push_tokens_user ON device_push_tokens (userId);

ALTER TABLE notifications ADD COLUMN IF NOT EXISTS push_status   VARCHAR(10) NOT NULL DEFAULT 'none';
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS push_attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS push_sent_at  TIMESTAMPTZ NULL;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'notifications_push_status_check') THEN
    ALTER TABLE notifications ADD CONSTRAINT notifications_push_status_check
      CHECK (push_status IN ('pending', 'sent', 'failed', 'none'));
  END IF;
END $$;

-- From now on a new notification waits to be pushed.
ALTER TABLE notifications ALTER COLUMN push_status SET DEFAULT 'pending';

-- The sender reads only the waiting rows.
CREATE INDEX IF NOT EXISTS idx_notifications_push_pending ON notifications (createdAt) WHERE push_status = 'pending';
