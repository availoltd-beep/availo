-- Health Safety training requests from the public website (availosolutions.com/health/enquire/):
-- a person asking for a place on a course, or an organisation asking for group training.
-- Read only in the console; every status change is written to audit_log.
CREATE TABLE training_enquiry (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference        text NOT NULL UNIQUE,
  audience         text NOT NULL CHECK (audience IN ('individual', 'group')),
  name             text NOT NULL,
  organisation     text,
  organisation_type text CHECK (organisation_type IS NULL OR organisation_type IN ('government', 'company', 'school', 'transport', 'health', 'community', 'other')),
  mobile_e164      text NOT NULL,
  email            text,
  people           integer NOT NULL CHECK (people BETWEEN 1 AND 100000),
  courses          text[] NOT NULL CHECK (cardinality(courses) BETWEEN 1 AND 5),
  location         text,
  preferred_month  text CHECK (preferred_month IS NULL OR preferred_month ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  message          text,
  status           text NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'contacted', 'closed')),
  -- A keyed hash of the sender's address, for rate limiting only; the address itself is not kept.
  source_hash      text NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  status_changed_at timestamptz,
  status_changed_by uuid REFERENCES staff_account(id),
  CONSTRAINT training_enquiry_group_has_org CHECK (audience = 'individual' OR organisation IS NOT NULL)
);
CREATE INDEX training_enquiry_created ON training_enquiry (created_at DESC);
CREATE INDEX training_enquiry_source ON training_enquiry (source_hash, created_at DESC);
