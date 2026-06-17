const OpenAI = require('openai');
const { query, queryOne } = require('../config/db');
const { buildSystemPrompt } = require('../prompts/system');

const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });

const HISTORY_LIMIT = 10;

async function saveMessage(tenantId, role, content) {
  await queryOne(
    `INSERT INTO messages (tenant_id, role, content) VALUES ($1, $2, $3)`,
    [tenantId, role, content]
  );
}

async function getHistory(tenantId) {
  const rows = await query(
    `SELECT role, content FROM messages
     WHERE tenant_id = $1
     ORDER BY created_at DESC
     LIMIT $2`,
    [tenantId, HISTORY_LIMIT]
  );
  return rows.reverse();
}

/**
 * Llama a GPT-4o-mini con el contexto completo y retorna la acción parseada.
 * @returns {{ action: string, params: object, response: string }}
 */
async function processMessage({ tenant, customers, totalBalance, limits, userMessage }) {
  const systemPrompt = buildSystemPrompt({ tenant, customers, totalBalance, limits });
  const history      = await getHistory(tenant.id);

  const messages = [
    { role: 'system', content: systemPrompt },
    ...history.map(h => ({ role: h.role, content: h.content })),
    { role: 'user', content: userMessage },
  ];

  await saveMessage(tenant.id, 'user', userMessage);

  let rawResponse = '';
  try {
    const res = await openai.chat.completions.create({
      model: 'gpt-4o-mini',
      max_tokens: 600,
      temperature: 0.2,
      response_format: { type: 'json_object' },
      messages,
    });
    rawResponse = res.choices[0]?.message?.content || '{}';
  } catch (err) {
    console.error('[AI] Error llamando a OpenAI:', err.message);
    return {
      actions: [{ action: 'none', params: {}, requires_confirmation: false }],
      response: 'Hubo un error procesando tu mensaje. Intentá de nuevo en un momento.',
    };
  }

  let parsed;
  try {
    parsed = JSON.parse(rawResponse);
  } catch {
    console.error('[AI] Respuesta no es JSON válido:', rawResponse);
    parsed = {
      actions: [{ action: 'none', params: {}, requires_confirmation: false }],
      response: rawResponse.slice(0, 500)
    };
  }

  // Fallback de retrocompatibilidad por si retorna formato anterior
  if (parsed.action && !parsed.actions) {
    parsed.actions = [{
      action: parsed.action,
      params: parsed.params || {},
      requires_confirmation: !!parsed.requires_confirmation
    }];
    delete parsed.action;
    delete parsed.params;
    delete parsed.requires_confirmation;
  } else if (!parsed.actions || !Array.isArray(parsed.actions)) {
    parsed.actions = [{ action: 'none', params: {}, requires_confirmation: false }];
  }

  // Log para debugging — visible en pm2 logs
  console.log(`[AI] actionsCount=${parsed.actions.length} confidence=${parsed.confidence ?? '?'} actions=${JSON.stringify(parsed.actions)}`);

  await saveMessage(tenant.id, 'assistant', parsed.response || rawResponse);

  return parsed;
}

module.exports = { processMessage };
