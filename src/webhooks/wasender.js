const express = require('express');
const { handleMessage } = require('../services/bot');
const { recordEvent, findTenantIdByPhone } = require('../services/message_events');

const router = express.Router();

// Cola simple para evitar race conditions por mensajes simultáneos
const processingQueue = new Map(); // phone -> Promise

router.post('/', async (req, res) => {
  // Responder inmediatamente a WaSender (evitar retries)
  res.status(200).json({ ok: true });

  try {
    const { event, data } = req.body;

    // Solo procesar mensajes recibidos (no los enviados por el bot)
    if (event !== 'messages.received') return;

    const msg = data?.messages;
    if (!msg) return;

    // Ignorar mensajes propios
    if (msg.key?.fromMe === true) return;

    // Ignorar mensajes de grupos
    const jid = msg.key?.remoteJid || '';
    if (jid.endsWith('@g.us')) return;

    const phone   = msg.key?.cleanedSenderPn;
    const text    = msg.messageBody;

    if (!phone || !text?.trim()) return;

    // Normalizar teléfono: quitar caracteres no numéricos
    const cleanPhone = phone.replace(/\D/g, '');
    const tenantId = await findTenantIdByPhone(cleanPhone);
    await recordEvent({
      tenantId,
      direction: 'inbound',
      source: 'wasender',
      fromPhone: cleanPhone,
      toPhone: process.env.BOT_PHONE || null,
      status: 'received',
    });

    // Encolar para no procesar dos mensajes del mismo número en paralelo
    const prev = processingQueue.get(cleanPhone) || Promise.resolve();
    const next = prev.then(() => handleMessage(cleanPhone, text.trim())).catch(err => {
      console.error(`[Webhook] Error en cola para ${cleanPhone}:`, err.message);
    });
    processingQueue.set(cleanPhone, next);

    // Limpiar la cola cuando termina
    next.finally(() => {
      if (processingQueue.get(cleanPhone) === next) {
        processingQueue.delete(cleanPhone);
      }
    });

  } catch (err) {
    console.error('[Webhook/WaSender] Error inesperado:', err.message);
  }
});

module.exports = router;
