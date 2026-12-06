-- Free blood pressure checks at Availo car parks. The attendant records the reading in the
-- gate app (so it travels in the gate's offline queue); the person keeps it in the driver
-- app only if they say yes there. Until then it is an offer that lapses after 7 days, and
-- a reading nobody keeps is only an anonymous count for reporting.
CREATE TABLE bp_check (
  id               uuid PRIMARY KEY,              -- generated on the gate phone; makes sync idempotent
  lot_id           uuid NOT NULL REFERENCES lot(id),
  device_id        uuid NOT NULL REFERENCES gate_device(id),
  attendant_id     uuid NOT NULL REFERENCES staff_account(id),
  measured_at      timestamptz NOT NULL,
  systolic         smallint NOT NULL CHECK (systolic BETWEEN 60 AND 260),
  diastolic        smallint NOT NULL CHECK (diastolic BETWEEN 30 AND 160 AND diastolic < systolic),
  pulse            smallint CHECK (pulse IS NULL OR pulse BETWEEN 30 AND 220),
  band             text NOT NULL CHECK (band IN ('healthy', 'raised', 'above', 'high', 'very_high')),
  recorded_offline boolean NOT NULL DEFAULT false,
  received_at      timestamptz NOT NULL DEFAULT now(),
  -- The person it was offered to, and whether they kept it. Cleared when they delete it or the offer lapses.
  user_id          uuid REFERENCES app_user(id) ON DELETE SET NULL,
  offer_expires_at timestamptz,
  kept_at          timestamptz,
  CONSTRAINT bp_check_offer CHECK (user_id IS NOT NULL OR (offer_expires_at IS NULL AND kept_at IS NULL))
);
CREATE INDEX bp_check_user ON bp_check (user_id, measured_at DESC) WHERE user_id IS NOT NULL;
CREATE INDEX bp_check_lot ON bp_check (lot_id, measured_at DESC);
