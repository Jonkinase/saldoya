const { queryOne } = require('../config/db');

async function findTenantIdByPhone(phone) {
  if (!phone) return null;
  const clean = String(phone).replace(/\D/g, '');
  if (!clean) return null;
  const row = await queryOne(
    `SELECT id FROM tenants
     WHERE phone = $1 OR phone LIKE $2
     ORDER BY created_at DESC
     LIMIT 1`,
    [clean, `%${clean.slice(-10)}`]
  );
  return row?.id || null;
}

async function recordEvent({
  tenantId = null,
  direction,
  source = 'bot',
  fromPhone = null,
  toPhone = null,
  status = 'sent',
  errorMessage = null,
}) {
  try {
    const resolvedTenantId = tenantId || await findTenantIdByPhone(direction === 'inbound' ? fromPhone : toPhone);
    await queryOne(
      `INSERT INTO message_events
       (tenant_id, direction, source, from_phone, to_phone, status, error_message)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id`,
      [resolvedTenantId, direction, source, fromPhone, toPhone, status, errorMessage]
    );
  } catch (err) {
    console.error('[MessageEvents] Error registrando evento:', err.message);
  }
}

module.exports = { recordEvent, findTenantIdByPhone };
