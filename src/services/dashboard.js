const crypto = require('crypto');
const { query, queryOne } = require('../config/db');

const TOKEN_TTL_HOURS = 4;

/**
 * Genera un token de acceso al dashboard para un tenant.
 * Invalida tokens anteriores del mismo tenant.
 */
async function generateToken(tenantId) {
  const token     = crypto.randomBytes(32).toString('hex');
  const expiresAt = new Date(Date.now() + TOKEN_TTL_HOURS * 60 * 60 * 1000);

  // Limpiar tokens viejos del mismo tenant
  await query('DELETE FROM dashboard_tokens WHERE tenant_id = $1', [tenantId]);

  await queryOne(
    `INSERT INTO dashboard_tokens (tenant_id, token, expires_at)
     VALUES ($1, $2, $3)`,
    [tenantId, token, expiresAt]
  );

  return { token, expiresAt };
}

/**
 * Verifica el token y retorna el tenant_id si es válido.
 */
async function verifyToken(token) {
  const row = await queryOne(
    `SELECT tenant_id, expires_at FROM dashboard_tokens
     WHERE token = $1 AND expires_at > NOW()`,
    [token]
  );
  return row || null;
}

/**
 * Carga todos los datos necesarios para el dashboard de un tenant.
 */
async function getDashboardData(tenantId) {
  const [tenant] = await query('SELECT * FROM tenants WHERE id = $1', [tenantId]);
  if (!tenant) return null;

  // Totales generales
  const totals = await queryOne(
    `SELECT
       COALESCE(SUM(CASE WHEN type IN ('charge','interest') THEN amount ELSE -amount END), 0) AS total_balance,
       COUNT(DISTINCT customer_id) FILTER (WHERE type IN ('charge','interest')) AS customers_with_debt
     FROM transactions WHERE tenant_id = $1`,
    [tenantId]
  );

  // Reporte del mes actual
  const now = new Date();
  const monthly = await queryOne(
    `SELECT
       COALESCE(SUM(amount) FILTER (WHERE type IN ('charge','interest')), 0) AS charged,
       COALESCE(SUM(amount) FILTER (WHERE type = 'payment'), 0) AS paid,
       COUNT(*) FILTER (WHERE type IN ('charge','interest')) AS charge_count,
       COUNT(*) FILTER (WHERE type = 'payment') AS payment_count
     FROM transactions
     WHERE tenant_id = $1
       AND EXTRACT(YEAR  FROM tx_date) = $2
       AND EXTRACT(MONTH FROM tx_date) = $3`,
    [tenantId, now.getFullYear(), now.getMonth() + 1]
  );

  // Top 8 deudores
  const topDebtors = await query(
    `SELECT name, balance,
       CASE WHEN oldest_unpaid_charge_date IS NULL THEN 0
            ELSE CURRENT_DATE - oldest_unpaid_charge_date END AS days_overdue
     FROM customer_balances
     WHERE tenant_id = $1 AND balance > 0 AND active = TRUE
     ORDER BY balance DESC
     LIMIT 8`,
    [tenantId]
  );

  // Últimos 15 movimientos
  const recentTx = await query(
    `SELECT t.type, t.amount, t.description, t.tx_date, c.name AS customer_name
     FROM transactions t
     JOIN customers c ON c.id = t.customer_id
     WHERE t.tenant_id = $1
     ORDER BY t.created_at DESC
     LIMIT 15`,
    [tenantId]
  );

  // Aging
  const aging = await query(
    `SELECT
       SUM(CASE WHEN days_overdue >= 60 THEN 1 ELSE 0 END) AS red_count,
       SUM(CASE WHEN days_overdue >= 60 THEN balance ELSE 0 END) AS red_amount,
       SUM(CASE WHEN days_overdue >= 30 AND days_overdue < 60 THEN 1 ELSE 0 END) AS yellow_count,
       SUM(CASE WHEN days_overdue >= 30 AND days_overdue < 60 THEN balance ELSE 0 END) AS yellow_amount,
       SUM(CASE WHEN days_overdue < 30 THEN 1 ELSE 0 END) AS green_count,
       SUM(CASE WHEN days_overdue < 30 THEN balance ELSE 0 END) AS green_amount
     FROM (
       SELECT balance,
         CASE WHEN oldest_unpaid_charge_date IS NULL THEN 0
              ELSE CURRENT_DATE - oldest_unpaid_charge_date END AS days_overdue
       FROM customer_balances
       WHERE tenant_id = $1 AND balance > 0 AND active = TRUE
     ) sub`,
    [tenantId]
  );

  // Total de clientes
  const customerCount = await queryOne(
    `SELECT COUNT(*) AS n FROM customers WHERE tenant_id = $1 AND active = TRUE`,
    [tenantId]
  );

  return {
    tenant,
    totals,
    monthly,
    topDebtors,
    recentTx,
    aging: aging[0] || {},
    customerCount: parseInt(customerCount?.n || 0),
    generatedAt: new Date().toLocaleString('es-AR', { timeZone: 'America/Argentina/Buenos_Aires' }),
  };
}

module.exports = { generateToken, verifyToken, getDashboardData };
