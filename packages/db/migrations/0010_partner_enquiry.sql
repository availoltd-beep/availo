-- "List your parking" enquiries from the public website (availosolutions.com), with the
-- photos and documents the property owner attaches. Read only in the console; every status
-- change and every attachment download is written to audit_log.
CREATE TABLE partner_enquiry (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference        text NOT NULL UNIQUE,
  name             text NOT NULL,
  organisation     text NOT NULL,
  role             text,
  mobile_e164      text NOT NULL,
  email            text,
  property_type    text NOT NULL CHECK (property_type IN ('hotel', 'office', 'estate', 'open_ground', 'university', 'event_venue', 'other')),
  area             text NOT NULL,
  address          text,
  spaces           integer CHECK (spaces IS NULL OR spaces BETWEEN 1 AND 100000),
  availability     text,
  message          text,
  status           text NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'contacted', 'closed')),
  -- A keyed hash of the sender's address, for rate limiting only; the address itself is not kept.
  source_hash      text NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  status_changed_at timestamptz,
  status_changed_by uuid REFERENCES staff_account(id)
);
CREATE INDEX partner_enquiry_created ON partner_enquiry (created_at DESC);
CREATE INDEX partner_enquiry_source ON partner_enquiry (source_hash, created_at DESC);

CREATE TABLE partner_enquiry_attachment (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enquiry_id    uuid NOT NULL REFERENCES partner_enquiry(id) ON DELETE CASCADE,
  filename      text NOT NULL,
  content_type  text NOT NULL,
  size_bytes    integer NOT NULL CHECK (size_bytes > 0),
  sha256        text NOT NULL,
  data          bytea NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX partner_enquiry_attachment_enquiry ON partner_enquiry_attachment (enquiry_id);
