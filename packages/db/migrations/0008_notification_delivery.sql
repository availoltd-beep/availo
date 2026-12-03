-- US-059, NFR-AVL-05, non-negotiable 7: every message the platform sends is recorded with
-- its delivery status per channel, because a delivered warning is the defence for any charge.
-- The message text is never stored: OTP and PIN messages carry secrets (NFR-SEC-06).
CREATE TABLE notification_delivery (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  channel        text NOT NULL CHECK (channel IN ('sms', 'email', 'push')),
  purpose        text NOT NULL CHECK (purpose IN ('otp', 'pass', 'warning', 'notice')),
  recipient      text NOT NULL,
  provider       text NOT NULL,
  provider_ref   text,
  status         text NOT NULL CHECK (status IN ('sent', 'delivered', 'failed', 'rejected', 'expired')),
  status_detail  text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  status_at      timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX notification_delivery_provider_ref ON notification_delivery (provider, provider_ref)
  WHERE provider_ref IS NOT NULL;
CREATE INDEX notification_delivery_recipient ON notification_delivery (recipient, created_at DESC);
