-- TOTP second factor for console administrators (NFR-SEC-03, go-live handover §4 item 11).
-- The secret is stored encrypted (AES-256-GCM, key derived from PASS_MASTER_KEY); it is set
-- at the first sign-in and confirmed by the first valid code. last_step stops a code being
-- used twice; failures lock the factor for 15 minutes after five wrong codes.
ALTER TABLE staff_account
  ADD COLUMN totp_secret_ciphertext text,
  ADD COLUMN totp_enrolled_at       timestamptz,
  ADD COLUMN totp_last_step         bigint,
  ADD COLUMN totp_failures          integer NOT NULL DEFAULT 0,
  ADD COLUMN totp_locked_until      timestamptz;
