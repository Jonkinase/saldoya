require('dotenv').config();
const express  = require('express');
const { pool } = require('./config/db');
const wasenderWebhook   = require('./webhooks/wasender');
const mercadopagoWebhook = require('./webhooks/mercadopago');
const dashboardRoute     = require('./routes/dashboard_interactive');
const superadminRoute    = require('./routes/superadmin');
const { startAllSchedulers } = require('./services/scheduler');

const app  = express();
const PORT = process.env.PORT || 3000;

// ─── Middlewares ──────────────────────────────────────────────
app.use(express.json({ limit: '5mb' }));
app.use(express.urlencoded({ extended: true }));

// Log básico de requests entrantes
app.use((req, res, next) => {
  if (req.path.startsWith('/webhook') || req.path.startsWith('/payment')) {
    console.log(`[HTTP] ${req.method} ${req.path} — ${new Date().toISOString()}`);
  }
  next();
});

// ─── Rutas ────────────────────────────────────────────────────
app.use('/webhook/wasender',    wasenderWebhook);
app.use('/webhook/mercadopago', mercadopagoWebhook);
app.use('/payment',             mercadopagoWebhook);
app.use('/dashboard',           dashboardRoute); // back_urls de MP
app.use('/superadmin',          superadminRoute);

// Health check
app.get('/health', async (req, res) => {
  try {
    await pool.query('SELECT 1');
    res.json({ status: 'ok', time: new Date().toISOString() });
  } catch {
    res.status(503).json({ status: 'db_error' });
  }
});

// 404 catch-all
app.use((req, res) => res.status(404).json({ error: 'Not found' }));

// ─── Arranque ─────────────────────────────────────────────────
async function start() {
  // Verificar conexión a la DB antes de arrancar
  try {
    await pool.query('SELECT 1');
    console.log('[DB] Conexión OK');
  } catch (err) {
    console.error('[DB] No se pudo conectar:', err.message);
    process.exit(1);
  }

  // Iniciar schedulers
  startAllSchedulers();

  app.listen(PORT, () => {
    console.log(`\n🚀 SaldoYa corriendo en puerto ${PORT}`);
    console.log(`   Webhook WaSender:    POST /webhook/wasender`);
    console.log(`   Webhook MercadoPago: POST /webhook/mercadopago`);
    console.log(`   Health check:        GET  /health\n`);
  });
}

start();

// Manejo de errores no capturados
process.on('uncaughtException',  err => console.error('[uncaughtException]',  err));
process.on('unhandledRejection', err => console.error('[unhandledRejection]', err));
