-- ============================================================
-- SaldoYa - Schema completo
-- Ejecutar: psql -U saldoya_user -d saldoya -f schema.sql
-- ============================================================

CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- ─── Tenants (negocios) ──────────────────────────────────────
CREATE TABLE IF NOT EXISTS tenants (
  id            UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  phone         VARCHAR(30) UNIQUE NOT NULL,       -- número del dueño (identificador)
  business_name VARCHAR(120),
  owner_name    VARCHAR(120),
  sector        VARCHAR(80),
  plan          VARCHAR(20) NOT NULL DEFAULT 'free', -- free | pro | business
  plan_expires_at TIMESTAMPTZ,
  mp_payment_id VARCHAR(120),                      -- último pago MP
  onboarding_step VARCHAR(30) DEFAULT 'waiting_name', -- null = completo
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ─── Clientes de cada tenant ─────────────────────────────────
CREATE TABLE IF NOT EXISTS customers (
  id            UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  tenant_id     UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name          VARCHAR(120) NOT NULL,
  name_lower    VARCHAR(120) GENERATED ALWAYS AS (lower(name)) STORED,
  phone         VARCHAR(30),
  notes         TEXT,
  can_query_bot BOOLEAN NOT NULL DEFAULT FALSE,     -- acceso al bot (plan pro+)
  active        BOOLEAN NOT NULL DEFAULT TRUE,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, name_lower)
);

-- ─── Transacciones (cargos y pagos) ──────────────────────────
CREATE TABLE IF NOT EXISTS transactions (
  id            UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  tenant_id     UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  customer_id   UUID NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  type          VARCHAR(10) NOT NULL CHECK (type IN ('charge', 'payment', 'interest')),
  amount        NUMERIC(12,2) NOT NULL,             -- siempre positivo
  description   TEXT,
  tx_date       DATE NOT NULL DEFAULT CURRENT_DATE, -- fecha del movimiento
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ─── Historial de conversación (para contexto del LLM) ───────
CREATE TABLE IF NOT EXISTS messages (
  id            UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  tenant_id     UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  role          VARCHAR(10) NOT NULL CHECK (role IN ('user', 'assistant')),
  content       TEXT NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ─── Índices ─────────────────────────────────────────────────
CREATE INDEX IF NOT EXISTS idx_customers_tenant     ON customers(tenant_id);
CREATE INDEX IF NOT EXISTS idx_customers_phone      ON customers(tenant_id, phone);
CREATE INDEX IF NOT EXISTS idx_transactions_tenant  ON transactions(tenant_id);
CREATE INDEX IF NOT EXISTS idx_transactions_customer ON transactions(customer_id);
CREATE INDEX IF NOT EXISTS idx_transactions_date    ON transactions(tenant_id, tx_date DESC);
CREATE INDEX IF NOT EXISTS idx_messages_tenant      ON messages(tenant_id, created_at DESC);

-- ─── Vistas útiles ───────────────────────────────────────────

-- Saldo actual por cliente
CREATE OR REPLACE VIEW customer_balances AS
SELECT
  c.id            AS customer_id,
  c.tenant_id,
  c.name,
  c.phone,
  c.active,
  COALESCE(SUM(
    CASE t.type
      WHEN 'charge'   THEN  t.amount
      WHEN 'interest' THEN  t.amount
      WHEN 'payment'  THEN -t.amount
    END
  ), 0)           AS balance,
  MAX(CASE WHEN t.type = 'payment' THEN t.tx_date END) AS last_payment_date,
  MIN(CASE WHEN t.type IN ('charge','interest')
       AND (t.tx_date > COALESCE(
             (SELECT MAX(tx_date) FROM transactions t2
              WHERE t2.customer_id = c.id AND t2.type = 'payment'), '2000-01-01'::date
           ))
       THEN t.tx_date END) AS oldest_unpaid_charge_date
FROM customers c
LEFT JOIN transactions t ON t.customer_id = c.id
GROUP BY c.id, c.tenant_id, c.name, c.phone, c.active;

-- ─── Trigger: updated_at en tenants ─────────────────────────
CREATE OR REPLACE FUNCTION set_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS tenants_updated_at ON tenants;
CREATE TRIGGER tenants_updated_at
  BEFORE UPDATE ON tenants
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ─── Superadmin: tokens temporales ───────────────────────────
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

-- ─── Eventos reales de mensajes para métricas operativas ─────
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

-- ─── Auditoría de acciones superadmin ────────────────────────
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
