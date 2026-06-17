const { query, queryOne } = require('../config/db');

async function addCharge(tenantId, customerId, { amount, description, date = null }) {
  return queryOne(
    `INSERT INTO transactions (tenant_id, customer_id, type, amount, description, tx_date)
     VALUES ($1, $2, 'charge', $3, $4, $5)
     RETURNING *`,
    [tenantId, customerId, amount, description, date || new Date()]
  );
}

async function addPayment(tenantId, customerId, { amount, description = 'Pago', date = null }) {
  return queryOne(
    `INSERT INTO transactions (tenant_id, customer_id, type, amount, description, tx_date)
     VALUES ($1, $2, 'payment', $3, $4, $5)
     RETURNING *`,
    [tenantId, customerId, amount, description, date || new Date()]
  );
}

async function addInterest(tenantId, customerId, { amount, rate }) {
  return queryOne(
    `INSERT INTO transactions (tenant_id, customer_id, type, amount, description)
     VALUES ($1, $2, 'interest', $3, $4)
     RETURNING *`,
    [tenantId, customerId, amount, `Interés por mora ${rate}%`]
  );
}

async function getHistory(tenantId, { customerId = null, days = null, startDate = null, endDate = null, limit = 20 } = {}) {
  const conditions = ['t.tenant_id = $1'];
  const params = [tenantId];
  let i = 2;

  if (customerId) { conditions.push(`t.customer_id = $${i++}`); params.push(customerId); }
  if (days)       { conditions.push(`t.tx_date >= CURRENT_DATE - ($${i++} || ' days')::interval`); params.push(days); }
  if (startDate)  { conditions.push(`t.tx_date >= $${i++}`); params.push(startDate); }
  if (endDate)    { conditions.push(`t.tx_date <= $${i++}`); params.push(endDate); }

  params.push(limit);

  return query(
    `SELECT t.*, c.name AS customer_name
     FROM transactions t
     JOIN customers c ON c.id = t.customer_id
     WHERE ${conditions.join(' AND ')}
     ORDER BY t.tx_date DESC, t.created_at DESC
     LIMIT $${i}`,
    params
  );
}

async function getDailyReport(tenantId, date = null) {
  const d = date || new Date().toISOString().split('T')[0];
  return queryOne(
    `SELECT
       COUNT(*) FILTER (WHERE type IN ('charge','interest')) AS charge_count,
       COALESCE(SUM(amount) FILTER (WHERE type IN ('charge','interest')), 0) AS total_charged,
       COUNT(*) FILTER (WHERE type = 'payment') AS payment_count,
       COALESCE(SUM(amount) FILTER (WHERE type = 'payment'), 0) AS total_paid
     FROM transactions
     WHERE tenant_id = $1 AND tx_date = $2`,
    [tenantId, d]
  );
}

async function getMonthlyReport(tenantId, year = null, month = null) {
  const now = new Date();
  const y = year  || now.getFullYear();
  const m = month || (now.getMonth() + 1);

  return queryOne(
    `SELECT
       COUNT(*) FILTER (WHERE type IN ('charge','interest')) AS charge_count,
       COALESCE(SUM(amount) FILTER (WHERE type IN ('charge','interest')), 0) AS total_charged,
       COUNT(*) FILTER (WHERE type = 'payment') AS payment_count,
       COALESCE(SUM(amount) FILTER (WHERE type = 'payment'), 0) AS total_paid,
       (SELECT name FROM customers c2
        JOIN transactions t2 ON t2.customer_id = c2.id
        WHERE t2.tenant_id = $1
          AND EXTRACT(YEAR FROM t2.tx_date) = $2
          AND EXTRACT(MONTH FROM t2.tx_date) = $3
          AND t2.type = 'payment'
        GROUP BY c2.name ORDER BY SUM(t2.amount) DESC LIMIT 1) AS best_payer
     FROM transactions
     WHERE tenant_id = $1
       AND EXTRACT(YEAR FROM tx_date) = $2
       AND EXTRACT(MONTH FROM tx_date) = $3`,
    [tenantId, y, m]
  );
}

async function getTotalBalance(tenantId) {
  return queryOne(
    `SELECT
       COUNT(DISTINCT customer_id) FILTER (WHERE type IN ('charge','interest')) AS active_customers,
       COALESCE(SUM(CASE WHEN type IN ('charge','interest') THEN amount ELSE -amount END), 0) AS total_balance
     FROM transactions
     WHERE tenant_id = $1`,
    [tenantId]
  );
}

module.exports = {
  addCharge, addPayment, addInterest,
  getHistory, getDailyReport, getMonthlyReport, getTotalBalance,
};
