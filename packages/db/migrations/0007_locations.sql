-- Sprint 3: many locations, each run from the console.
-- US-137 location profile per site, US-138 zones and zone direction, US-139 site set-up, US-011 opening hours.
-- A location is a lot. Property, lot, zone, capacity pool, opening hours and tariff stay separate tables.

-- US-137: a profile is configuration shipped with the code. It decides which pools a site may have,
-- which user types may book there, and which of them pay from a wallet (the rest pay at checkout).
CREATE TABLE location_profile (
  code                text PRIMARY KEY,
  label               text NOT NULL,
  allowed_pools       pool_kind[] NOT NULL,
  accepted_user_types user_type[] NOT NULL,
  wallet_user_types   user_type[] NOT NULL,
  CHECK (wallet_user_types <@ accepted_user_types)
);
INSERT INTO location_profile VALUES
  ('open_field', 'Open-field private property', '{open,accessible}',        '{staff,student,guest}', '{}'),
  ('university', 'University',                  '{campus,open,accessible}', '{staff,student,guest}', '{staff,student}'),
  ('hotel',      'Hotel partner',               '{open,accessible}',        '{staff,student,guest}', '{}');

CREATE TYPE location_status AS ENUM ('draft', 'live', 'paused');
CREATE TYPE property_kind AS ENUM ('private_property', 'university', 'hotel', 'business', 'estate');

ALTER TABLE property ADD COLUMN kind property_kind NOT NULL DEFAULT 'university';
ALTER TABLE property ADD COLUMN contact_name text;
ALTER TABLE property ADD COLUMN contact_mobile text;
ALTER TABLE property ALTER COLUMN kind DROP DEFAULT;

-- Existing lots predate profiles: they are the university pilot lot, already live.
ALTER TABLE lot ADD COLUMN profile text NOT NULL DEFAULT 'university' REFERENCES location_profile(code);
ALTER TABLE lot ADD COLUMN status location_status NOT NULL DEFAULT 'live';
ALTER TABLE lot ADD COLUMN slug text;
ALTER TABLE lot ADD COLUMN area text;
ALTER TABLE lot ADD COLUMN address text;
ALTER TABLE lot ADD COLUMN timezone text NOT NULL DEFAULT 'Africa/Lagos';
ALTER TABLE lot ADD COLUMN partner_share_bps integer CHECK (partner_share_bps BETWEEN 0 AND 10000); -- hotel: recorded for settlement
ALTER TABLE lot ADD COLUMN status_changed_at timestamptz;
UPDATE lot SET slug = lower(regexp_replace(name, '[^A-Za-z0-9]+', '-', 'g')) || '-' || left(id::text, 4);
ALTER TABLE lot ALTER COLUMN slug SET NOT NULL;
ALTER TABLE lot ALTER COLUMN profile DROP DEFAULT;
CREATE UNIQUE INDEX lot_slug_uq ON lot (slug);

-- US-138: a physical area the attendant directs a driver to. The pool it serves decides the direction.
CREATE TABLE zone (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lot_id     uuid NOT NULL REFERENCES lot(id),
  code       text NOT NULL,
  label      text NOT NULL,
  serves     pool_kind NOT NULL,
  bays       integer NOT NULL CHECK (bays >= 0),
  direction  text,
  sort_order integer NOT NULL DEFAULT 0,
  UNIQUE (lot_id, code)
);

-- US-011: opening hours per weekday in the location's time zone, minutes from midnight.
-- 0 = Sunday. closes_min may be 1440 (midnight). No rows for a location means open at all times.
CREATE TABLE opening_hours (
  lot_id    uuid NOT NULL REFERENCES lot(id),
  weekday   smallint NOT NULL CHECK (weekday BETWEEN 0 AND 6),
  opens_min smallint NOT NULL CHECK (opens_min BETWEEN 0 AND 1439),
  closes_min smallint NOT NULL CHECK (closes_min BETWEEN 1 AND 1440),
  PRIMARY KEY (lot_id, weekday),
  CHECK (closes_min > opens_min)
);

-- Who changed what in the console. Append-only, like the ledgers.
CREATE TABLE audit_log (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id    uuid REFERENCES staff_account(id),
  actor_label text NOT NULL,
  action      text NOT NULL,
  lot_id      uuid REFERENCES lot(id),
  entity      text NOT NULL,
  entity_id   text,
  before      jsonb,
  after       jsonb,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_log_lot_idx ON audit_log (lot_id, created_at DESC);
CREATE FUNCTION audit_log_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit_log is append-only';
END $$;
CREATE TRIGGER audit_log_no_update BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION audit_log_immutable();
CREATE TRIGGER audit_log_no_truncate BEFORE TRUNCATE ON audit_log
  FOR EACH STATEMENT EXECUTE FUNCTION audit_log_immutable();
