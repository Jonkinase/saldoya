const axios = require('axios');
const { recordEvent } = require('./message_events');

const BASE_URL = process.env.WASENDER_BASE_URL || 'https://wasenderapi.com/api';
const API_KEY  = process.env.WASENDER_API_KEY;

const client = axios.create({
  baseURL: BASE_URL,
  headers: {
    'Authorization': `Bearer ${API_KEY}`,
    'Content-Type': 'application/json',
  },
  timeout: 15000,
});

/**
 * Envía un mensaje de texto a un número de WhatsApp.
 * @param {string} to   - Número en formato internacional sin + (ej: 5491112345678)
 * @param {string} text - Texto a enviar
 */
async function sendText(to, text, options = {}) {
  const cleanTo = to.toString();
  const eventBase = {
    tenantId: options.tenantId || null,
    direction: 'outbound',
    source: options.source || 'bot',
    fromPhone: process.env.BOT_PHONE || null,
    toPhone: cleanTo,
  };
  try {
    const res = await client.post('/send-message', {
      to: cleanTo,
      type: 'text',
      text,
    });
    await recordEvent({ ...eventBase, status: 'sent' });
    return res.data;
  } catch (err) {
    const msg = err.response?.data?.message || err.message;
    console.error(`[WaSender] Error enviando a ${to}: ${msg}`);
    await recordEvent({ ...eventBase, status: 'failed', errorMessage: msg });
    throw err;
  }
}

/**
 * Envía indicador de "escribiendo..." antes de responder.
 * @param {string} to
 */
async function sendTyping(to) {
  try {
    await client.post('/send-presence-update', {
      to: to.toString(),
      presence: 'composing',
    });
  } catch {
    // No crítico, ignorar errores de presence
  }
}

module.exports = { sendText, sendTyping };
