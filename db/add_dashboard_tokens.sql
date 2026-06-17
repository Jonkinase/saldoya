-- Ejecutar: psql -h localhost -U saldoya_user -d saldoya -f db/add_dashboard_tokens.sql

CREATE TABLE IF NOT EXISTS dashboard_tokens (
  id         UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  tenant_id  UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  token      VARCHAR(64) UNIQUE NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_dashboard_tokens_token     ON dashboard_tokens(token);
CREATE INDEX IF NOT EXISTS idx_dashboard_tokens_tenant    ON dashboard_tokens(tenant_id);
CREATE INDEX IF NOT EXISTS idx_dashboard_tokens_expires   ON dashboard_tokens(expires_at);
