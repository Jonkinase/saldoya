const { query, queryOne } = require('../config/db');

async function list(tenantId, { onlyWithBalance = false } = {}) {
  let sql = `
    SELECT cb.*
    FROM customer_balances cb
    WHERE cb.tenant_id = $1 AND cb.active = TRUE
  `;
  if (onlyWithBalance) sql += ' AND cb.balance > 0';
  sql += ' ORDER BY cb.name';
  return query(sql, [tenantId]);
}

async function count(tenantId) {
  const row = await queryOne(
    'SELECT COUNT(*) AS n FROM customers WHERE tenant_id = $1 AND active = TRUE',
    [tenantId]
  );
  return parseInt(row.n);
}

async function findByName(tenantId, nameQuery) {
  // Búsqueda flexible: primero exacta, luego por ILIKE
  const exact = await queryOne(
    `SELECT * FROM customers
     WHERE tenant_id = $1 AND name_lower = $2 AND active = TRUE`,
    [tenantId, nameQuery.toLowerCase()]
  );
  if (exact) return exact;

  const rows = await query(
    `SELECT * FROM customers
     WHERE tenant_id = $1 AND name_lower ILIKE $2 AND active = TRUE
     ORDER BY name LIMIT 3`,
    [tenantId, `%${nameQuery.toLowerCase()}%`]
  );
  return rows[0] || null;
}

async function findById(customerId) {
  return queryOne('SELECT * FROM customers WHERE id = $1', [customerId]);
}

async function create(tenantId, { name, phone = null, notes = null }) {
  return queryOne(
    `INSERT INTO customers (tenant_id, name, phone, notes)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (tenant_id, name_lower) DO UPDATE SET active = TRUE
     RETURNING *`,
    [tenantId, name.trim(), phone, notes]
  );
}

async function getBalance(tenantId, nameQuery) {
  const customer = await findByName(tenantId, nameQuery);
  if (!customer) return null;

  const row = await queryOne(
    `SELECT * FROM customer_balances WHERE customer_id = $1`,
    [customer.id]
  );
  return { ...customer, ...row };
}

async function listWithAging(tenantId) {
  return query(
    `SELECT
       cb.*,
       CASE
         WHEN cb.oldest_unpaid_charge_date IS NULL THEN 0
         ELSE CURRENT_DATE - cb.oldest_unpaid_charge_date
       END AS days_overdue
     FROM customer_balances cb
     WHERE cb.tenant_id = $1 AND cb.active = TRUE AND cb.balance > 0
     ORDER BY days_overdue DESC, cb.balance DESC`,
    [tenantId]
  );
}

async function updatePhoneByName(tenantId, name, phone) {
  const customer = await findByName(tenantId, name);
  if (!customer) return null;
  return queryOne(
    `UPDATE customers SET phone = $3 WHERE tenant_id = $1 AND id = $2 RETURNING *`,
    [tenantId, customer.id, phone]
  );
}

module.exports = { list, count, findByName, findById, create, getBalance, listWithAging, updatePhoneByName };
