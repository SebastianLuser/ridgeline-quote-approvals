-- Run by the admin connection (DATABASE_ADMIN_URL). Recreates both schemas from scratch.

DROP SCHEMA IF EXISTS app CASCADE;
DROP SCHEMA IF EXISTS reporting CASCADE;

DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'quote_app') THEN
    CREATE ROLE quote_app LOGIN;
  END IF;
END
$$;

-- Read-only copy of the nightly reporting export. The service never writes here.
CREATE SCHEMA reporting;

CREATE TABLE reporting.products (
  part_number       text PRIMARY KEY,
  description       text NOT NULL,
  category          text,
  unit              text,
  list_price        numeric(12,2) NOT NULL,
  status            text,
  replaced_by       text,
  primary_warehouse text
);

CREATE TABLE reporting.customers (
  customer_id  text PRIMARY KEY,
  name         text NOT NULL,
  region       text NOT NULL,
  pricing_tier text
);

CREATE TABLE reporting.contract_prices (
  customer_id    text NOT NULL,
  part_number    text NOT NULL,
  contract_price numeric(12,2) NOT NULL,
  valid_from     date NOT NULL,
  valid_to       date NOT NULL
);
CREATE INDEX contract_prices_lookup_idx ON reporting.contract_prices (customer_id, part_number);

CREATE TABLE reporting.approvers (
  approver_id        text PRIMARY KEY,
  name               text NOT NULL,
  role               text NOT NULL,
  region             text,
  backup_approver_id text,
  out_of_office_from date,
  out_of_office_to   date
);

CREATE TABLE reporting.export_metadata (
  exported_at timestamptz NOT NULL
);

-- State owned by this service.
CREATE SCHEMA app;

CREATE TABLE app.quotes (
  draft_id               text PRIMARY KEY,
  rfq_id                 text NOT NULL,
  customer_id            text NOT NULL,
  prepared_by            text NOT NULL,
  created_at             timestamptz NOT NULL,
  proposed_discount_pct  numeric(5,2) NOT NULL,
  lines_fingerprint      text NOT NULL,
  routing_status         text NOT NULL CHECK (routing_status IN ('specialist_only', 'approver_required', 'duplicate')),
  status                 text NOT NULL CHECK (status IN ('pending_specialist', 'pending_approver', 'approved', 'rejected', 'sent', 'duplicate')),
  list_total             numeric(12,2),
  net_total              numeric(12,2),
  effective_discount_pct numeric(5,2),
  specialist_id          text,
  approver_id            text,
  original_approver_id   text,
  duplicate_of           text REFERENCES app.quotes (draft_id),
  lines                  jsonb NOT NULL,
  flags                  jsonb NOT NULL DEFAULT '[]',
  approved_snapshot      jsonb,
  raw_draft              jsonb NOT NULL,
  version                int NOT NULL DEFAULT 1,
  processed_at           timestamptz NOT NULL
);
CREATE INDEX quotes_duplicate_idx ON app.quotes (rfq_id, lines_fingerprint, created_at);
CREATE INDEX quotes_queue_idx ON app.quotes (status, approver_id);

CREATE TABLE app.approvals (
  draft_id     text NOT NULL REFERENCES app.quotes (draft_id),
  step         text NOT NULL CHECK (step IN ('specialist', 'approver')),
  user_id      text NOT NULL,
  on_behalf_of text,
  decision     text NOT NULL CHECK (decision IN ('approved', 'rejected')),
  comment      text,
  decided_at   timestamptz NOT NULL,
  UNIQUE (draft_id, step)
);

CREATE TABLE app.audit_log (
  id            bigserial PRIMARY KEY,
  draft_id      text,
  actor_id      text NOT NULL,
  action        text NOT NULL,
  status_before text,
  status_after  text,
  details       jsonb NOT NULL DEFAULT '{}',
  at            timestamptz NOT NULL
);
CREATE INDEX audit_draft_idx ON app.audit_log (draft_id, at);

-- Least privilege: reporting is read-only and the audit log is append-only for the service.
GRANT USAGE ON SCHEMA reporting, app TO quote_app;
GRANT SELECT ON ALL TABLES IN SCHEMA reporting TO quote_app;
GRANT SELECT, INSERT, UPDATE ON app.quotes TO quote_app;
GRANT SELECT, INSERT ON app.approvals TO quote_app;
GRANT SELECT, INSERT ON app.audit_log TO quote_app;
GRANT USAGE ON SEQUENCE app.audit_log_id_seq TO quote_app;
