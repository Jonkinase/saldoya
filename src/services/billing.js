const { MercadoPagoConfig, Preference, Payment } = require('mercadopago');

const mp = new MercadoPagoConfig({
  accessToken: process.env.MP_ACCESS_TOKEN,
  options: { timeout: 10000 },
});

const preference = new Preference(mp);
const payment    = new Payment(mp);

function getPlans() {
  return {
    pro: {
      title:      'SaldoYa Pro — 1 mes',
      unit_price: parseFloat(process.env.PRICE_PRO_ARS || '7000'),
    },
    business: {
      title:      'SaldoYa Business — 1 mes',
      unit_price: parseFloat(process.env.PRICE_BUSINESS_ARS || '12000'),
    },
  };
}

/**
 * Crea una preferencia de pago en MP y retorna el link de checkout.
 * En sandbox retorna init_point de prueba.
 */
async function createCheckoutLink(tenant, plan) {
  const PLANS = getPlans();
  const planData = PLANS[plan];
  if (!planData) throw new Error(`Plan desconocido: ${plan}`);

  const isSandbox = (process.env.MP_ACCESS_TOKEN || '').startsWith('TEST-');

  const res = await preference.create({
    body: {
      items: [{
        title:      planData.title,
        quantity:   1,
        unit_price: planData.unit_price,
        currency_id: 'ARS',
      }],
      payer: {
        name: tenant.owner_name || '',
      },
      external_reference: `${tenant.id}|${plan}`,
      notification_url:   `${process.env.APP_URL}/webhook/mercadopago`,
      back_urls: {
        success: `${process.env.APP_URL}/payment/success`,
        failure: `${process.env.APP_URL}/payment/failure`,
        pending: `${process.env.APP_URL}/payment/pending`,
      },
      auto_return:          'approved',
      statement_descriptor: 'SALDOYA',
    },
  });

  const checkoutUrl = isSandbox ? res.sandbox_init_point : res.init_point;
  console.log(
    `[MP] Preferencia creada | tenant=${tenant.id} | plan=${plan} | amount=${planData.unit_price} | ` +
    `pref=${res.id} | mode=${isSandbox ? 'sandbox' : 'production'} | url=${checkoutUrl}`
  );

  return checkoutUrl;
}

/**
 * Verifica un pago por ID y retorna { status, tenantId, plan, paymentId }.
 */
async function verifyPayment(paymentId) {
  const res = await payment.get({ id: paymentId });
  const [tenantId, plan] = (res.external_reference || '|').split('|');
  return {
    status:    res.status,   // 'approved' | 'pending' | 'rejected'
    tenantId,
    plan,
    paymentId: String(res.id),
  };
}

module.exports = { createCheckoutLink, verifyPayment };
