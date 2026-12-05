-- Console and gate sign-in by username and password (drivers keep SMS codes).
-- Console accounts can be requested by anyone and wait, pending, for a platform administrator.
-- Attendants' usernames and passwords are set by an administrator in the console.
-- Passwords are stored only as scrypt hashes. Resets are one-time links issued by a platform
-- administrator; only a hash of each link's token is kept.
ALTER TABLE staff_account
  ALTER COLUMN mobile_e164 DROP NOT NULL,
  ADD COLUMN username            text UNIQUE CHECK (username IS NULL OR username ~ '^[a-z0-9][a-z0-9._-]{2,39}$'),
  ADD COLUMN email               text,
  ADD COLUMN password_hash       text,
  ADD COLUMN password_set_at     timestamptz,
  ADD COLUMN failed_logins       integer NOT NULL DEFAULT 0,
  ADD COLUMN login_locked_until  timestamptz,
  ADD COLUMN last_login_at       timestamptz,
  ADD COLUMN pending             boolean NOT NULL DEFAULT false,
  ADD COLUMN requested_role      staff_role,
  ADD COLUMN registration_source text,
  ADD COLUMN decided_at          timestamptz,
  ADD COLUMN decided_by          uuid REFERENCES staff_account(id),
  ADD CONSTRAINT staff_account_has_login CHECK (username IS NOT NULL OR mobile_e164 IS NOT NULL),
  ADD CONSTRAINT staff_account_pending_inactive CHECK (NOT pending OR NOT active);

CREATE TABLE staff_password_reset (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  staff_id    uuid NOT NULL REFERENCES staff_account(id) ON DELETE CASCADE,
  token_hash  text NOT NULL UNIQUE,
  expires_at  timestamptz NOT NULL,
  used_at     timestamptz,
  created_by  uuid REFERENCES staff_account(id),
  created_label text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX staff_password_reset_staff ON staff_password_reset (staff_id, created_at DESC);
