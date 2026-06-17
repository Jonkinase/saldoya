-- Ejecutar: psql -h localhost -U saldoya_user -d saldoya -f db/add_superadmin.sql

CREATE TABLE IF NOT EXISTS superadmin_tokens (
  id         UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  tenant_id  UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  token      VARCHAR(64) UNIQUE NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_superadmin_tokens_token   ON superadmin_tokens(token);
CREATE INDEX IF NOT EXISTS idx_superadmin_tokens_tenant  ON superadmin_tokens(tenant_id);
CREATE INDEX IF NOT EXISTS idx_superadmin_tokens_expires ON superadmin_tokens(expires_at);

CREATE TABLE IF NOT EXISTS message_events (
  id            UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  tenant_id     UUID REFERENCES tenants(id) ON DELETE SET NULL,
  direction     VARCHAR(10) NOT NULL CHECK (direction IN ('inbound', 'outbound')),
  source        VARCHAR(40) NOT NULL DEFAULT 'bot',
  from_phone    VARCHAR(30),
  to_phone      VARCHAR(30),
  status        VARCHAR(20) NOT NULL DEFAULT 'sent',
  error_message TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_message_events_tenant  ON message_events(tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_message_events_time    ON message_events(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_message_events_source  ON message_events(source);

CREATE TABLE IF NOT EXISTS superadmin_audit_logs (
  id               UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  actor_tenant_id  UUID REFERENCES tenants(id) ON DELETE SET NULL,
  target_tenant_id UUID REFERENCES tenants(id) ON DELETE SET NULL,
  action           VARCHAR(60) NOT NULL,
  before_data      JSONB,
  after_data       JSONB,
  reason           TEXT,
  ip_address       VARCHAR(80),
  user_agent       TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_superadmin_audit_target ON superadmin_audit_logs(target_tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_superadmin_audit_actor  ON superadmin_audit_logs(actor_tenant_id, created_at DESC);
