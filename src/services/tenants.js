const { query, queryOne } = require('../config/db');

const PLAN_LIMITS = {
  free:     { maxCustomers: 15, historyDays: 30, reminders: false, reports: false, customerAccess: false, interest: false },
  pro:      { maxCustomers: Infinity, historyDays: Infinity, reminders: true, reports: true, customerAccess: true, interest: false },
  business: { maxCustomers: Infinity, historyDays: Infinity, reminders: true, reports: true, customerAccess: true, interest: true },
};

async function findByPhone(phone) {
  return queryOne('SELECT * FROM tenants WHERE phone = $1', [phone]);
}

async function create(phone) {
  return queryOne(
    `INSERT INTO tenants (phone, onboarding_step)
     VALUES ($1, 'waiting_name')
     RETURNING *`,
    [phone]
  );
}

async function updateOnboarding(tenantId, step, data = {}) {
  const sets = ['onboarding_step = $2', 'updated_at = NOW()'];
  const params = [tenantId, step];
  let i = 3;

  if (data.owner_name !== undefined)    { sets.push(`owner_name = $${i++}`);    params.push(data.owner_name); }
  if (data.business_name !== undefined) { sets.push(`business_name = $${i++}`); params.push(data.business_name); }
  if (data.sector !== undefined)        { sets.push(`sector = $${i++}`);         params.push(data.sector); }

  return queryOne(
    `UPDATE tenants SET ${sets.join(', ')} WHERE id = $1 RETURNING *`,
    params
  );
}

async function activatePlan(tenantId, plan, mpPaymentId = null) {
  const expiresAt = new Date();
  expiresAt.setMonth(expiresAt.getMonth() + 1);

  return queryOne(
    `UPDATE tenants
     SET plan = $2, plan_expires_at = $3, mp_payment_id = $4,
         onboarding_step = NULL, updated_at = NOW()
     WHERE id = $1
     RETURNING *`,
    [tenantId, plan, expiresAt, mpPaymentId]
  );
}

async function findByMpPaymentId(mpPaymentId) {
  return queryOne('SELECT * FROM tenants WHERE mp_payment_id = $1', [mpPaymentId]);
}

function getLimits(plan) {
  return PLAN_LIMITS[plan] || PLAN_LIMITS.free;
}

module.exports = { findByPhone, create, updateOnboarding, activatePlan, findByMpPaymentId, getLimits };
