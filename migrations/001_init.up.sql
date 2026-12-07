-- zoominfo-enrichment: initial schema
-- Schema: k9o_<proj_id>_ext_zoominfo_enrichment

-- Contact lookups are cached only when made by email (stored lower-cased in `email`); company and intent results carry email NULL.
CREATE TABLE IF NOT EXISTS zoominfo_enrichment_cache (
  cache_key   TEXT        NOT NULL PRIMARY KEY,
  email       TEXT,
  result      JSONB       NOT NULL,
  cached_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at  TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_zi_cache_expires ON zoominfo_enrichment_cache (expires_at);

CREATE TABLE IF NOT EXISTS zoominfo_job_changes (
  event_id     TEXT        NOT NULL PRIMARY KEY,
  event_type   TEXT        NOT NULL DEFAULT 'job_change',
  email        TEXT        NOT NULL,
  contact_id   TEXT,
  company_id   TEXT,
  new_title    TEXT,
  new_company  TEXT,
  prev_title   TEXT,
  prev_company TEXT,
  received_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_zi_job_changes_received ON zoominfo_job_changes (received_at DESC);
CREATE INDEX IF NOT EXISTS idx_zi_job_changes_email ON zoominfo_job_changes (email);
CREATE INDEX IF NOT EXISTS idx_zi_job_changes_contact ON zoominfo_job_changes (contact_id);
CREATE INDEX IF NOT EXISTS idx_zi_job_changes_company ON zoominfo_job_changes (company_id);

CREATE TABLE IF NOT EXISTS zoominfo_credit_usage (
  date           DATE        NOT NULL PRIMARY KEY,
  credits_used   BIGINT      NOT NULL DEFAULT 0,
  last_endpoint  TEXT
);
