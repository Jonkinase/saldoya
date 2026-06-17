const crypto = require('crypto');
const { query, queryOne } = require('../config/db');

const TOKEN_TTL_HOURS = 4;
const ADMIN_PHONE_SUFFIX = process.env.SUPERADMIN_PHONE_SUFFIX || '2645854167';
const FREE_CUSTOMER_LIMIT = 15;

function adminPhoneWhere() {
  return [`phone = $1 OR phone LIKE $2`, [process.env.SUPERADMIN_PHONE || `549${ADMIN_PHONE_SUFFIX}`, `%${ADMIN_PHONE_SUFFIX}`]];
}

function isSecretConfigured() {
  const secret = process.env.SUPERADMIN_BOOTSTRAP_SECRET;
  return !!secret && secret !== 'PENDIENTE';
}

function isPinConfigured() {
  const pin = process.env.SUPERADMIN_PIN;
  return !!pin && pin !== 'PENDIENTE';
}

async function getAdminTenant() {
  const [where, params] = adminPhoneWhere();
  return queryOne(`SELECT * FROM tenants WHERE ${where} ORDER BY created_at DESC LIMIT 1`, params);
}

async function generateToken(secret) {
  if (!isSecretConfigured()) {
    const err = new Error('SUPERADMIN_BOOTSTRAP_SECRET no configurado');
    err.statusCode = 503;
    throw err;
  }
  if (secret !== process.env.SUPERADMIN_BOOTSTRAP_SECRET) {
    const err = new Error('Secret inválido');
    err.statusCode = 403;
    throw err;
  }

  const admin = await getAdminTenant();
  if (!admin) {
    const err = new Error('Tenant administrador no encontrado');
    err.statusCode = 404;
    throw err;
  }

  const token = crypto.randomBytes(32).toString('hex');
  const expiresAt = new Date(Date.now() + TOKEN_TTL_HOURS * 60 * 60 * 1000);
  await query('DELETE FROM superadmin_tokens WHERE tenant_id = $1', [admin.id]);
  await queryOne(
    `INSERT INTO superadmin_tokens (tenant_id, token, expires_at)
     VALUES ($1, $2, $3)
     RETURNING id`,
    [admin.id, token, expiresAt]
  );
  return { token, expiresAt, admin };
}

async function verifyToken(token) {
  const [where, params] = adminPhoneWhere();
  return queryOne(
    `SELECT sat.tenant_id, sat.expires_at, t.phone, t.business_name, t.owner_name
     FROM superadmin_tokens sat
     JOIN tenants t ON t.id = sat.tenant_id
     WHERE sat.token = $${params.length + 1}
       AND sat.expires_at > NOW()
       AND (${where})
     LIMIT 1`,
    [...params, token]
  );
}

async function getOverview() {
  const planRows = await query(
    `SELECT plan, COUNT(*)::int AS count
     FROM tenants
     GROUP BY plan`
  );
  const tenantStats = await queryOne(
    `SELECT
       COUNT(*)::int AS total,
       COUNT(*) FILTER (WHERE onboarding_step IS NULL)::int AS active,
       COUNT(*) FILTER (WHERE onboarding_step IS NOT NULL)::int AS onboarding,
       COUNT(*) FILTER (WHERE plan != 'free' AND plan_expires_at < NOW())::int AS expired_paid,
       COUNT(*) FILTER (WHERE plan != 'free' AND plan_expires_at BETWEEN NOW() AND NOW() + INTERVAL '7 days')::int AS expiring_soon
     FROM tenants`
  );
  const messageStats = await queryOne(
    `SELECT
       COUNT(*) FILTER (WHERE created_at >= NOW() - INTERVAL '1 day')::int AS total_1d,
       COUNT(*) FILTER (WHERE created_at >= NOW() - INTERVAL '7 days')::int AS total_7d,
       COUNT(*) FILTER (WHERE created_at >= NOW() - INTERVAL '30 days')::int AS total_30d,
       COUNT(*) FILTER (WHERE direction = 'inbound' AND created_at >= NOW() - INTERVAL '30 days')::int AS inbound_30d,
       COUNT(*) FILTER (WHERE direction = 'outbound' AND created_at >= NOW() - INTERVAL '30 days')::int AS outbound_30d,
       COUNT(*) FILTER (WHERE source = 'reminder' AND created_at >= NOW() - INTERVAL '30 days')::int AS reminders_30d,
       COUNT(*) FILTER (WHERE status = 'failed' AND created_at >= NOW() - INTERVAL '30 days')::int AS failed_30d
     FROM message_events`
  );
  const freeUsage = await query(
    `SELECT t.id, t.phone, t.business_name, t.owner_name, COUNT(c.id)::int AS customers,
       ROUND((COUNT(c.id)::numeric / $1) * 100, 0)::int AS usage_percent
     FROM tenants t
     LEFT JOIN customers c ON c.tenant_id = t.id AND c.active = TRUE
     WHERE t.plan = 'free'
     GROUP BY t.id
     ORDER BY customers DESC, t.created_at DESC
     LIMIT 12`,
    [FREE_CUSTOMER_LIMIT]
  );
  return {
    plans: planRows.reduce((acc, row) => ({ ...acc, [row.plan]: row.count }), { free: 0, pro: 0, business: 0 }),
    tenants: tenantStats,
    messages: messageStats,
    freeUsage,
    freeCustomerLimit: FREE_CUSTOMER_LIMIT,
  };
}

async function listTenants() {
  return query(
    `WITH customer_counts AS (
       SELECT tenant_id, COUNT(*)::int AS customers
       FROM customers
       WHERE active = TRUE
       GROUP BY tenant_id
     ),
     message_counts AS (
       SELECT tenant_id,
         COUNT(*) FILTER (WHERE created_at >= NOW() - INTERVAL '7 days')::int AS messages_7d,
         COUNT(*) FILTER (WHERE created_at >= NOW() - INTERVAL '30 days')::int AS messages_30d
       FROM message_events
       GROUP BY tenant_id
     )
     SELECT t.id, t.phone, t.business_name, t.owner_name, t.plan, t.plan_expires_at,
       t.onboarding_step, t.created_at, t.updated_at,
       COALESCE(cc.customers, 0) AS customers,
       COALESCE(mc.messages_7d, 0) AS messages_7d,
       COALESCE(mc.messages_30d, 0) AS messages_30d,
       CASE WHEN t.plan = 'free'
         THEN ROUND((COALESCE(cc.customers, 0)::numeric / $1) * 100, 0)::int
         ELSE NULL
       END AS free_usage_percent
     FROM tenants t
     LEFT JOIN customer_counts cc ON cc.tenant_id = t.id
     LEFT JOIN message_counts mc ON mc.tenant_id = t.id
     ORDER BY t.created_at DESC`,
    [FREE_CUSTOMER_LIMIT]
  );
}

async function getTenantDetail(tenantId) {
  const tenant = await queryOne(
    `SELECT t.*,
       (SELECT COUNT(*)::int FROM customers c WHERE c.tenant_id = t.id AND c.active = TRUE) AS customers,
       (SELECT COUNT(*)::int FROM transactions tx WHERE tx.tenant_id = t.id) AS transactions,
       (SELECT COUNT(*)::int FROM messages m WHERE m.tenant_id = t.id) AS ai_messages,
       (SELECT COUNT(*)::int FROM message_events me WHERE me.tenant_id = t.id AND me.created_at >= NOW() - INTERVAL '30 days') AS message_events_30d,
       (SELECT COALESCE(SUM(balance), 0) FROM customer_balances cb WHERE cb.tenant_id = t.id) AS total_balance
     FROM tenants t
     WHERE t.id = $1`,
    [tenantId]
  );
  if (!tenant) return null;

  const events = await query(
    `SELECT direction, source, from_phone, to_phone, status, error_message, created_at
     FROM message_events
     WHERE tenant_id = $1
     ORDER BY created_at DESC
     LIMIT 20`,
    [tenantId]
  );
  const audit = await query(
    `SELECT action, before_data, after_data, reason, ip_address, created_at
     FROM superadmin_audit_logs
     WHERE target_tenant_id = $1
     ORDER BY created_at DESC
     LIMIT 20`,
    [tenantId]
  );
  return { tenant, events, audit };
}

function buildExpiresAt(plan, durationDays, expiresAt) {
  if (plan === 'free') return null;
  if (expiresAt) {
    const parsed = new Date(`${expiresAt}T23:59:59.000Z`);
    if (Number.isNaN(parsed.getTime())) return false;
    return parsed;
  }
  const days = parseInt(durationDays || '30', 10);
  if (!Number.isFinite(days) || days <= 0 || days > 3660) return false;
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000);
}

async function changeTenantPlan({ actorTenantId, targetTenantId, plan, durationDays, expiresAt, reason, pin, ip, userAgent }) {
  if (!isPinConfigured()) {
    const err = new Error('SUPERADMIN_PIN no configurado');
    err.statusCode = 503;
    throw err;
  }
  if (pin !== process.env.SUPERADMIN_PIN) {
    const err = new Error('PIN inválido');
    err.statusCode = 403;
    throw err;
  }
  if (!['free', 'pro', 'business'].includes(plan)) {
    const err = new Error('Plan inválido');
    err.statusCode = 400;
    throw err;
  }
  if (!reason || reason.trim().length < 4) {
    const err = new Error('El motivo es obligatorio');
    err.statusCode = 400;
    throw err;
  }
  const target = await queryOne('SELECT * FROM tenants WHERE id = $1', [targetTenantId]);
  if (!target) {
    const err = new Error('Tenant no encontrado');
    err.statusCode = 404;
    throw err;
  }
  const nextExpiresAt = buildExpiresAt(plan, durationDays, expiresAt);
  if (nextExpiresAt === false) {
    const err = new Error('Vencimiento inválido');
    err.statusCode = 400;
    throw err;
  }

  const updated = await queryOne(
    `UPDATE tenants
     SET plan = $2,
         plan_expires_at = $3,
         mp_payment_id = $4,
         onboarding_step = NULL,
         updated_at = NOW()
     WHERE id = $1
     RETURNING *`,
    [targetTenantId, plan, nextExpiresAt, `manual:${Date.now()}`]
  );
  await queryOne(
    `INSERT INTO superadmin_audit_logs
     (actor_tenant_id, target_tenant_id, action, before_data, after_data, reason, ip_address, user_agent)
     VALUES ($1, $2, 'change_plan', $3, $4, $5, $6, $7)
     RETURNING id`,
    [
      actorTenantId,
      targetTenantId,
      JSON.stringify({ plan: target.plan, plan_expires_at: target.plan_expires_at, mp_payment_id: target.mp_payment_id }),
      JSON.stringify({ plan: updated.plan, plan_expires_at: updated.plan_expires_at, mp_payment_id: updated.mp_payment_id }),
      reason.trim(),
      ip,
      userAgent,
    ]
  );
  return updated;
}

module.exports = {
  generateToken,
  verifyToken,
  getOverview,
  listTenants,
  getTenantDetail,
  changeTenantPlan,
  isSecretConfigured,
  isPinConfigured,
};
