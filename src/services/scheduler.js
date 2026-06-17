const cron = require('node-cron');
const { query } = require('../config/db');
const transactionsSvc = require('./transactions');
const { sendText } = require('./whatsapp');

/**
 * Resumen mensual automático — se envía el día 1 de cada mes a las 8:00 AM (AR)
 */
function scheduleMonthlyReports() {
  // '0 8 1 * *' = primer día de cada mes a las 8:00
  cron.schedule('0 8 1 * *', async () => {
    console.log('[Cron] Enviando resúmenes mensuales...');
    try {
      // Obtener el mes anterior
      const now   = new Date();
      const year  = now.getMonth() === 0 ? now.getFullYear() - 1 : now.getFullYear();
      const month = now.getMonth() === 0 ? 12 : now.getMonth();

      const meses = ['enero','febrero','marzo','abril','mayo','junio','julio','agosto','septiembre','octubre','noviembre','diciembre'];

      const tenants = await query(
        `SELECT * FROM tenants WHERE onboarding_step IS NULL`,
        []
      );

      for (const tenant of tenants) {
        try {
          const r    = await transactionsSvc.getMonthlyReport(tenant.id, year, month);
          const total = await transactionsSvc.getTotalBalance(tenant.id);

          const charged = Number(r.total_charged || 0);
          const paid    = Number(r.total_paid    || 0);
          const balance = Number(total.total_balance || 0);

          await sendText(tenant.phone,
            `📊 *Resumen de ${meses[month - 1]} ${year}*\n\n` +
            `Cargado: $${charged.toLocaleString('es-AR')}\n` +
            `Cobrado: $${paid.toLocaleString('es-AR')}\n` +
            `Deuda nueva neta: $${(charged - paid).toLocaleString('es-AR')}\n` +
            `Saldo total pendiente: $${balance.toLocaleString('es-AR')}\n` +
            (r.best_payer ? `\n🏆 Mejor pagador del mes: ${r.best_payer}` : '')
          );

          await new Promise(r => setTimeout(r, 300));
        } catch (err) {
          console.error(`[Cron] Error enviando resumen a ${tenant.phone}:`, err.message);
        }
      }
      console.log(`[Cron] Resúmenes enviados a ${tenants.length} negocios.`);
    } catch (err) {
      console.error('[Cron] Error en resumen mensual:', err.message);
    }
  }, { timezone: 'America/Argentina/Buenos_Aires' });
}

/**
 * Aviso de límite cercano (free) — diariamente a las 10:00 AM
 */
function scheduleUpgradeNudges() {
  cron.schedule('0 10 * * *', async () => {
    try {
      const tenants = await query(
        `SELECT t.*, (SELECT COUNT(*) FROM customers WHERE tenant_id = t.id AND active = TRUE) AS customer_count
         FROM tenants t
         WHERE t.plan = 'free' AND t.onboarding_step IS NULL`,
        []
      );

      for (const tenant of tenants) {
        if (parseInt(tenant.customer_count) >= 13) {
          await sendText(tenant.phone,
            `⚠️ *Aviso:* Te quedan ${15 - tenant.customer_count} clientes disponibles en el plan gratuito.\n\n` +
            `Escribí _"quiero el plan pro"_ para tener clientes ilimitados y funciones extra.`
          );
          await new Promise(r => setTimeout(r, 300));
        }
      }
    } catch (err) {
      console.error('[Cron] Error en nudge de upgrade:', err.message);
    }
  }, { timezone: 'America/Argentina/Buenos_Aires' });
}

/**
 * Verificar planes vencidos — todos los días a medianoche
 */
function schedulePlanExpiration() {
  cron.schedule('0 0 * * *', async () => {
    try {
      const expired = await query(
        `UPDATE tenants
         SET plan = 'free', plan_expires_at = NULL, updated_at = NOW()
         WHERE plan_expires_at < NOW() AND plan != 'free'
         RETURNING *`,
        []
      );

      for (const tenant of expired) {
        await sendText(tenant.phone,
          `⚠️ *Tu plan venció.* Volviste al plan gratuito (15 clientes).\n\n` +
          `Para renovar, escribí _"quiero el plan pro"_.`
        );
        await new Promise(r => setTimeout(r, 300));
      }

      if (expired.length) console.log(`[Cron] ${expired.length} planes vencidos degradados.`);
    } catch (err) {
      console.error('[Cron] Error verificando planes vencidos:', err.message);
    }
  }, { timezone: 'America/Argentina/Buenos_Aires' });
}

function startAllSchedulers() {
  scheduleMonthlyReports();
  scheduleUpgradeNudges();
  schedulePlanExpiration();
  console.log('[Cron] Schedulers activos: resumen mensual, nudge upgrade, vencimiento de planes.');
}

module.exports = { startAllSchedulers };
