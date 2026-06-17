const express = require('express');
const { verifyPayment }  = require('../services/billing');
const { activatePlan }   = require('../services/tenants');
const { sendText }       = require('../services/whatsapp');

const router = express.Router();

router.post('/', async (req, res) => {
  // Responder 200 inmediatamente para que MP no reintente
  res.status(200).json({ ok: true });

  try {
    const { type, data, action } = req.body;

    // MP puede enviar 'payment' o 'payment.created' / 'payment.updated'
    const isPaymentEvent = type === 'payment' || action === 'payment.created' || action === 'payment.updated';
    if (!isPaymentEvent) return;

    const paymentId = data?.id;
    if (!paymentId) return;

    console.log(`[MP] Notificación recibida — payment ID: ${paymentId}`);

    const result = await verifyPayment(paymentId);
    console.log(`[MP] Estado del pago: ${result.status} | tenant: ${result.tenantId} | plan: ${result.plan}`);

    if (result.status !== 'approved') return;
    if (!result.tenantId || !result.plan) {
      console.error('[MP] external_reference inválido:', result);
      return;
    }

    // Activar plan en la DB
    const updated = await activatePlan(result.tenantId, result.plan, result.paymentId);
    if (!updated) {
      console.error('[MP] No se encontró el tenant:', result.tenantId);
      return;
    }

    // Notificar al dueño por WhatsApp
    const hasta = new Date(updated.plan_expires_at).toLocaleDateString('es-AR', {
      timeZone: 'America/Argentina/Buenos_Aires',
    });

    await sendText(updated.phone,
      `🎉 *¡Pago confirmado!*\n\n` +
      `Tu plan *${result.plan.toUpperCase()}* fue activado correctamente.\n` +
      `Válido hasta: ${hasta}\n\n` +
      `Ya tenés acceso a todas las funciones. ¡A cobrar! 💪`
    );

    console.log(`[MP] ✅ Plan ${result.plan} activado para tenant ${result.tenantId}`);

  } catch (err) {
    console.error('[MP] Error procesando webhook:', err.message);
  }
});

// Páginas de retorno después del pago
router.get('/success', (req, res) =>
  res.send(`
    <html><body style="font-family:sans-serif;text-align:center;padding:60px">
    <h2>✅ Pago exitoso</h2>
    <p>Tu plan fue activado. Volvé a WhatsApp para confirmarlo.</p>
    </body></html>
  `)
);

router.get('/failure', (req, res) =>
  res.send(`
    <html><body style="font-family:sans-serif;text-align:center;padding:60px">
    <h2>❌ El pago no pudo procesarse</h2>
    <p>Podés intentarlo nuevamente escribiéndole al bot.</p>
    </body></html>
  `)
);

router.get('/pending', (req, res) =>
  res.send(`
    <html><body style="font-family:sans-serif;text-align:center;padding:60px">
    <h2>⏳ Pago pendiente</h2>
    <p>Te avisaremos por WhatsApp cuando se confirme.</p>
    </body></html>
  `)
);

module.exports = router;
