const express = require('express');
const { queryOne } = require('../config/db');
const { verifyToken, getDashboardData } = require('../services/dashboard');
const customersSvc = require('../services/customers');
const transactionsSvc = require('../services/transactions');
const { sendText } = require('../services/whatsapp');

const router = express.Router();

function money(n) {
  return '$' + Number(n || 0).toLocaleString('es-AR', { minimumFractionDigits: 0, maximumFractionDigits: 0 });
}

function esc(str) {
  if (str === null || str === undefined) return '';
  return String(str).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function json(data) {
  return JSON.stringify(data).replace(/</g, '\\u003c');
}

function pageError(title, msg) {
  return `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>SaldoYa</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#091014;color:#eef6f7;font-family:Inter,system-ui,sans-serif}.box{max-width:360px;text-align:center;padding:24px}h1{font-size:22px;color:#ff5c7a}p{color:#92a2aa;line-height:1.6}</style></head><body><div class="box"><h1>${esc(title)}</h1><p>${esc(msg)}</p></div></body></html>`;
}

function amount(value) {
  if (typeof value === 'string') value = value.replace(',', '.').trim();
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null;
}

function date(value) {
  if (!value) return null;
  return /^\d{4}-\d{2}-\d{2}$/.test(String(value)) ? value : false;
}

async function requireSession(req, res, next) {
  try {
    const session = await verifyToken(req.params.token);
    if (!session) return res.status(401).json({ ok: false, error: 'Link expirado' });
    req.session = session;
    next();
  } catch (err) {
    next(err);
  }
}

async function tenantCustomer(tenantId, customerId) {
  const customer = await customersSvc.findById(customerId);
  if (!customer || customer.tenant_id !== tenantId || customer.active === false) return null;
  return customer;
}

async function payload(tenantId) {
  const data = await getDashboardData(tenantId);
  const customers = await customersSvc.list(tenantId);
  return {
    ...data,
    customers: customers.map(c => ({
      id: c.customer_id,
      name: c.name,
      phone: c.phone,
      balance: Number(c.balance || 0),
      last_payment_date: c.last_payment_date,
      oldest_unpaid_charge_date: c.oldest_unpaid_charge_date,
    })),
    recentTx: data.recentTx.map(t => ({ ...t, amount: Number(t.amount || 0) })),
    totals: {
      total_balance: Number(data.totals?.total_balance || 0),
      customers_with_debt: Number(data.totals?.customers_with_debt || 0),
    },
    monthly: {
      charged: Number(data.monthly?.charged || 0),
      paid: Number(data.monthly?.paid || 0),
      charge_count: Number(data.monthly?.charge_count || 0),
      payment_count: Number(data.monthly?.payment_count || 0),
    },
    aging: {
      red_count: Number(data.aging?.red_count || 0),
      red_amount: Number(data.aging?.red_amount || 0),
      yellow_count: Number(data.aging?.yellow_count || 0),
      yellow_amount: Number(data.aging?.yellow_amount || 0),
      green_count: Number(data.aging?.green_count || 0),
      green_amount: Number(data.aging?.green_amount || 0),
    },
  };
}

function apiError(res, message) {
  return res.status(400).json({ ok: false, error: message });
}

router.get('/:token/customer/:id/history', requireSession, async (req, res, next) => {
  try {
    const tenantId = req.session.tenant_id;
    const customer = await tenantCustomer(tenantId, req.params.id);
    if (!customer) return res.status(404).json({ ok: false, error: 'Cliente no encontrado' });

    const [history, balance] = await Promise.all([
      transactionsSvc.getHistory(tenantId, { customerId: customer.id, limit: 500 }),
      queryOne('SELECT balance FROM customer_balances WHERE tenant_id = $1 AND customer_id = $2', [tenantId, customer.id]),
    ]);

    res.json({
      ok: true,
      customer: { id: customer.id, name: customer.name, phone: customer.phone, balance: Number(balance?.balance || 0) },
      history: history.map(t => ({
        id: t.id,
        type: t.type,
        amount: Number(t.amount || 0),
        description: t.description,
        tx_date: t.tx_date,
        created_at: t.created_at,
      })),
    });
  } catch (err) {
    next(err);
  }
});

router.post('/:token/action/charge', requireSession, async (req, res, next) => {
  try {
    const tenantId = req.session.tenant_id;
    const customer = await tenantCustomer(tenantId, req.body.customerId);
    const parsedAmount = amount(req.body.amount);
    const parsedDate = date(req.body.date);
    if (!customer) return res.status(404).json({ ok: false, error: 'Cliente no encontrado' });
    if (!parsedAmount) return apiError(res, 'Monto inválido');
    if (parsedDate === false) return apiError(res, 'Fecha inválida');

    await transactionsSvc.addCharge(tenantId, customer.id, {
      amount: parsedAmount,
      description: req.body.description?.trim() || 'Cargo',
      date: parsedDate,
    });
    res.json({ ok: true, dashboard: await payload(tenantId) });
  } catch (err) {
    next(err);
  }
});

router.post('/:token/action/payment', requireSession, async (req, res, next) => {
  try {
    const tenantId = req.session.tenant_id;
    const customer = await tenantCustomer(tenantId, req.body.customerId);
    const parsedAmount = amount(req.body.amount);
    const parsedDate = date(req.body.date);
    if (!customer) return res.status(404).json({ ok: false, error: 'Cliente no encontrado' });
    if (!parsedAmount) return apiError(res, 'Monto inválido');
    if (parsedDate === false) return apiError(res, 'Fecha inválida');

    await transactionsSvc.addPayment(tenantId, customer.id, {
      amount: parsedAmount,
      description: req.body.description?.trim() || 'Pago',
      date: parsedDate,
    });
    res.json({ ok: true, dashboard: await payload(tenantId) });
  } catch (err) {
    next(err);
  }
});

router.post('/:token/action/reminder', requireSession, async (req, res, next) => {
  try {
    const tenantId = req.session.tenant_id;
    const customer = await tenantCustomer(tenantId, req.body.customerId);
    if (!customer) return res.status(404).json({ ok: false, error: 'Cliente no encontrado' });
    if (!customer.phone) return apiError(res, 'El cliente no tiene teléfono cargado');

    const [balance, tenant] = await Promise.all([
      queryOne('SELECT balance FROM customer_balances WHERE tenant_id = $1 AND customer_id = $2', [tenantId, customer.id]),
      queryOne('SELECT business_name FROM tenants WHERE id = $1', [tenantId]),
    ]);
    await sendText(
      customer.phone,
      `Hola ${customer.name}, te recordamos que tu saldo pendiente en ${tenant?.business_name || 'SaldoYa'} es de ${money(balance?.balance)}. Si ya abonaste, por favor desestimá este mensaje.`,
      { tenantId, source: 'reminder' }
    );
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

router.post('/:token/action/create-customer', requireSession, async (req, res, next) => {
  try {
    const tenantId = req.session.tenant_id;
    const name = req.body.name?.trim();
    const phone = req.body.phone?.trim() || null;
    if (!name) return apiError(res, 'Falta el nombre');
    if (name.length > 120) return apiError(res, 'El nombre es demasiado largo');

    let customer = await customersSvc.create(tenantId, { name, phone });
    if (phone && customer.phone !== phone) customer = await customersSvc.updatePhoneByName(tenantId, customer.name, phone);
    res.json({ ok: true, customer, dashboard: await payload(tenantId) });
  } catch (err) {
    next(err);
  }
});

router.post('/:token/action/update-phone', requireSession, async (req, res, next) => {
  try {
    const tenantId = req.session.tenant_id;
    const customer = await tenantCustomer(tenantId, req.body.customerId);
    if (!customer) return res.status(404).json({ ok: false, error: 'Cliente no encontrado' });

    const updated = await customersSvc.updatePhoneByName(tenantId, customer.name, req.body.phone?.trim() || null);
    res.json({ ok: true, customer: updated, dashboard: await payload(tenantId) });
  } catch (err) {
    next(err);
  }
});

router.get('/:token', async (req, res) => {
  try {
    const session = await verifyToken(req.params.token);
    if (!session) return res.status(401).send(pageError('Link expirado', 'Este link ya no es válido. Pedí uno nuevo escribiéndole al bot.'));

    const data = await payload(session.tenant_id);
    if (!data) return res.status(404).send(pageError('No encontrado', 'No se encontró información para este negocio.'));

    const meses = ['Enero','Febrero','Marzo','Abril','Mayo','Junio','Julio','Agosto','Septiembre','Octubre','Noviembre','Diciembre'];
    const monthName = meses[new Date().getMonth()];
    const netMonth = Number(data.monthly.charged || 0) - Number(data.monthly.paid || 0);
    const initial = {
      token: req.params.token,
      tenant: {
        business_name: data.tenant.business_name || 'Mi Negocio',
        owner_name: data.tenant.owner_name || '',
        plan: data.tenant.plan || 'free',
      },
      customers: data.customers,
      recentTx: data.recentTx,
      totals: data.totals,
      monthly: data.monthly,
      aging: data.aging,
      customerCount: data.customerCount,
      generatedAt: data.generatedAt,
      monthName,
    };
    const customerRows = data.customers.map(c => {
      const cls = c.balance > 0 ? 'debt' : c.balance < 0 ? 'credit' : 'settled';
      return `<tr class="customer-row" data-customer-id="${esc(c.id)}"><td><button class="row-button" type="button"><span class="avatar">${esc((c.name || '?').charAt(0).toUpperCase())}</span><span><strong>${esc(c.name)}</strong><small>${esc(c.phone || 'Sin teléfono')}</small></span></button></td><td class="td-amount ${cls}">${money(c.balance)}</td></tr>`;
    }).join('');
    const recentRows = data.recentTx.map(t => {
      const isPay = t.type === 'payment';
      return `<tr><td class="td-date">${esc(new Date(t.tx_date).toLocaleDateString('es-AR', { timeZone: 'UTC' }))}</td><td>${esc(t.customer_name)}</td><td class="td-desc">${esc(t.description || (isPay ? 'Pago' : 'Cargo'))}</td><td class="td-amount ${isPay ? 'credit' : 'debt'}">${isPay ? '-' : '+'}${money(t.amount)}</td></tr>`;
    }).join('');

    res.send(`<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(data.tenant.business_name || 'SaldoYa')} · Dashboard</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Fraunces:opsz,wght@9..144,500;9..144,650&family=Inter:wght@400;500;600;700&display=swap" rel="stylesheet">
<style>
:root{--bg:#091014;--ink:#f3f7f8;--muted:#92a2aa;--line:rgba(255,255,255,.12);--panel:rgba(13,23,29,.72);--panel2:rgba(255,255,255,.07);--green:#37d67a;--green2:#0ea56b;--red:#ff5c7a;--yellow:#ffd166;--cyan:#62d9ff;--shadow:0 24px 90px rgba(0,0,0,.42);--serif:'Fraunces',Georgia,serif;--sans:'Inter',system-ui,sans-serif}*,*::before,*::after{box-sizing:border-box}body{margin:0;min-height:100vh;color:var(--ink);font-family:var(--sans);font-size:14px;background:radial-gradient(circle at top left,rgba(55,214,122,.18),transparent 34rem),radial-gradient(circle at 80% 0,rgba(98,217,255,.16),transparent 30rem),linear-gradient(135deg,#091014 0%,#101820 54%,#0a1116 100%)}button,input{font:inherit}button{cursor:pointer}.app{width:min(1180px,calc(100% - 32px));margin:auto;padding:26px 0 54px}.topbar{display:flex;align-items:center;justify-content:space-between;gap:16px;margin-bottom:18px}.brand h1{font-family:var(--serif);font-size:clamp(30px,6vw,58px);line-height:.95;margin:0}.brand p{margin:8px 0 0;color:var(--muted);font-size:13px}.top-actions{display:flex;align-items:center;gap:10px}.plan{border:1px solid var(--line);background:rgba(255,255,255,.06);border-radius:999px;padding:8px 12px;font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:.08em}.btn{border:1px solid var(--line);border-radius:8px;background:rgba(255,255,255,.08);color:var(--ink);min-height:40px;padding:0 14px;font-weight:700;display:inline-flex;align-items:center;justify-content:center;gap:8px;transition:transform .18s ease,border-color .18s ease,background .18s ease}.btn:hover{transform:translateY(-1px);background:rgba(255,255,255,.13);border-color:rgba(255,255,255,.24)}.btn.primary{background:linear-gradient(135deg,var(--green),var(--green2));border-color:transparent;color:#062012}.btn.icon{width:40px;padding:0}.grid{display:grid;grid-template-columns:1.08fr .92fr;gap:16px}.glass{background:var(--panel);border:1px solid var(--line);box-shadow:var(--shadow);backdrop-filter:blur(22px);border-radius:8px}.kpis{display:grid;grid-template-columns:repeat(4,1fr);gap:12px;margin-bottom:16px}.kpi{padding:16px;min-height:132px;position:relative;overflow:hidden}.kpi::after{content:'';position:absolute;inset:auto 14px 0;height:3px;border-radius:999px;background:var(--line)}.kpi.green::after{background:var(--green)}.kpi.red::after{background:var(--red)}.kpi.cyan::after{background:var(--cyan)}.label,.section-title{font-size:11px;color:var(--muted);font-weight:800;letter-spacing:.08em;text-transform:uppercase}.value{font-family:var(--serif);font-size:clamp(25px,3vw,34px);line-height:1;margin-top:12px}.sub{color:var(--muted);font-size:12px;margin-top:8px}.toolbar{display:flex;gap:10px;align-items:center;justify-content:space-between;padding:12px;border-bottom:1px solid var(--line)}.search{position:relative;flex:1}.search input,.field input{width:100%;height:42px;border:1px solid var(--line);border-radius:8px;background:rgba(255,255,255,.07);color:var(--ink);padding:0 12px;outline:none}.search input{padding-left:38px}.search span{position:absolute;left:13px;top:10px;color:var(--muted)}input:focus{border-color:rgba(98,217,255,.55);background:rgba(255,255,255,.1)}.table-wrap{overflow:auto;max-height:560px}table{width:100%;border-collapse:collapse}td,th{padding:13px 14px;border-bottom:1px solid var(--line);white-space:nowrap;text-align:left}th{font-size:11px;color:var(--muted);letter-spacing:.08em;text-transform:uppercase;position:sticky;top:0;background:rgba(9,16,20,.92);z-index:1}tbody tr:hover{background:rgba(255,255,255,.055)}.row-button{width:100%;border:0;background:transparent;color:inherit;padding:0;display:flex;align-items:center;gap:10px;text-align:left}.avatar{width:34px;height:34px;border-radius:8px;background:linear-gradient(135deg,rgba(98,217,255,.2),rgba(55,214,122,.26));display:grid;place-items:center;font-weight:800}.row-button small{display:block;color:var(--muted);font-size:12px;margin-top:2px}.td-amount{text-align:right;font-weight:800}.debt{color:var(--red)}.credit{color:var(--green)}.settled,.td-date,.td-desc{color:var(--muted)}.side{display:grid;gap:16px}.aging{padding:16px}.aging-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:10px;margin-top:12px}.aging-card{background:var(--panel2);border:1px solid var(--line);border-radius:8px;padding:12px}.dot{font-size:18px}.recent{overflow:hidden}.recent .section-title{padding:14px;border-bottom:1px solid var(--line)}.empty{padding:28px;color:var(--muted);text-align:center}.footer{color:var(--muted);font-size:11px;text-align:center;margin-top:20px}.modal-shell{position:fixed;inset:0;z-index:20;display:none}.modal-shell.open{display:block}.scrim{position:absolute;inset:0;background:rgba(0,0,0,.58);backdrop-filter:blur(10px)}.modal{position:absolute;right:18px;top:18px;bottom:18px;width:min(720px,calc(100% - 36px));overflow:hidden;display:flex;flex-direction:column;animation:modal-in .2s ease}@keyframes modal-in{from{transform:translateX(24px);opacity:0}to{transform:none;opacity:1}}.modal-head{padding:18px;border-bottom:1px solid var(--line);display:flex;justify-content:space-between;gap:12px}.modal-title h2{font-family:var(--serif);font-size:30px;line-height:1;margin:0}.modal-title p{margin:8px 0 0;color:var(--muted)}.modal-body{overflow:auto;padding:16px;display:grid;gap:14px}.account-strip{display:grid;grid-template-columns:1fr auto;gap:12px;align-items:end}.phone-edit{display:flex;gap:8px;margin-top:10px}.phone-edit input{min-width:0}.actions{display:grid;grid-template-columns:repeat(3,1fr);gap:10px}.action-panel{display:none;background:var(--panel2);border:1px solid var(--line);border-radius:8px;padding:14px}.action-panel.open{display:block}.form-grid{display:grid;grid-template-columns:1fr 1fr;gap:10px}.field label{display:block;margin-bottom:6px}.form-actions{display:flex;justify-content:flex-end;gap:8px;margin-top:12px}.ledger{overflow:hidden}.ledger .table-wrap{max-height:320px}.toast-stack{position:fixed;right:18px;bottom:18px;z-index:40;display:grid;gap:10px}.toast{min-width:260px;max-width:360px;background:rgba(12,20,25,.94);border:1px solid var(--line);box-shadow:var(--shadow);border-radius:8px;padding:12px 14px;animation:toast-in .22s ease}.toast.good{border-color:rgba(55,214,122,.38)}.toast.bad{border-color:rgba(255,92,122,.42)}@keyframes toast-in{from{transform:translateY(12px);opacity:0}to{transform:none;opacity:1}}.spinner{width:16px;height:16px;border:2px solid rgba(255,255,255,.25);border-top-color:#fff;border-radius:999px;animation:spin .7s linear infinite;display:inline-block}@keyframes spin{to{transform:rotate(360deg)}}@media(max-width:900px){.grid{grid-template-columns:1fr}.kpis{grid-template-columns:repeat(2,1fr)}.topbar{align-items:flex-start;flex-direction:column}.top-actions{width:100%;justify-content:space-between}.modal{left:10px;right:10px;top:10px;bottom:10px;width:auto}.actions,.account-strip,.form-grid{grid-template-columns:1fr}}@media(max-width:560px){.app{width:min(100% - 20px,1180px);padding-top:16px}.kpis,.aging-grid{grid-template-columns:1fr}.toolbar{flex-direction:column;align-items:stretch}td,th{padding:11px 10px}.td-desc{display:none}.modal-title h2{font-size:24px}.phone-edit{flex-direction:column}.btn{width:100%}.btn.icon{width:40px}.top-actions .btn{width:auto}}
</style></head>
<body>
<div class="app">
<header class="topbar"><div class="brand"><h1>${esc(data.tenant.business_name || 'Mi Negocio')}</h1><p>${esc(data.tenant.owner_name || '')} · Cuentas corrientes · Generado ${esc(data.generatedAt)}</p></div><div class="top-actions"><span class="plan">Plan ${esc(String(data.tenant.plan || 'free').toUpperCase())}</span><button class="btn primary" id="newCustomerBtn" type="button"><span>+</span> Nuevo cliente</button></div></header>
<section class="kpis"><article class="glass kpi green"><div class="label">Total adeudado</div><div class="value" data-kpi="total">${money(data.totals.total_balance)}</div><div class="sub" data-kpi="debtors">${data.totals.customers_with_debt} clientes con deuda</div></article><article class="glass kpi cyan"><div class="label">Clientes activos</div><div class="value" data-kpi="customers">${data.customerCount}</div><div class="sub">registrados</div></article><article class="glass kpi ${netMonth >= 0 ? 'red' : 'green'}"><div class="label">Neto ${monthName}</div><div class="value ${netMonth >= 0 ? 'debt' : 'credit'}" data-kpi="net">${money(Math.abs(netMonth))}</div><div class="sub" data-kpi="netLabel">${netMonth >= 0 ? 'deuda nueva' : 'cobrado neto'}</div></article><article class="glass kpi green"><div class="label">Cobrado ${monthName}</div><div class="value credit" data-kpi="paid">${money(data.monthly.paid)}</div><div class="sub" data-kpi="payments">${data.monthly.payment_count} pagos</div></article></section>
<main class="grid"><section class="glass"><div class="toolbar"><div><div class="section-title">Clientes</div><div class="sub" id="resultCount">${data.customers.length} registros</div></div><label class="search"><span>⌕</span><input id="searchInput" type="search" placeholder="Buscar por nombre o teléfono" autocomplete="off"></label></div><div class="table-wrap"><table><thead><tr><th>Cliente</th><th class="td-amount">Saldo</th></tr></thead><tbody id="customersBody">${customerRows || '<tr><td colspan="2"><div class="empty">Todavía no hay clientes cargados</div></td></tr>'}</tbody></table></div></section><aside class="side"><section class="glass aging"><div class="section-title">Antigüedad de deuda</div><div class="aging-grid"><div class="aging-card"><div class="dot debt">●</div><div class="value debt" data-aging="redAmount">${money(data.aging.red_amount)}</div><div class="sub" data-aging="redCount">+60 días · ${data.aging.red_count}</div></div><div class="aging-card"><div class="dot" style="color:var(--yellow)">●</div><div class="value" style="color:var(--yellow)" data-aging="yellowAmount">${money(data.aging.yellow_amount)}</div><div class="sub" data-aging="yellowCount">30-60 días · ${data.aging.yellow_count}</div></div><div class="aging-card"><div class="dot credit">●</div><div class="value credit" data-aging="greenAmount">${money(data.aging.green_amount)}</div><div class="sub" data-aging="greenCount">0-30 días · ${data.aging.green_count}</div></div></div></section><section class="glass recent"><div class="section-title">Últimos movimientos</div><div class="table-wrap"><table><tbody id="recentBody">${recentRows || '<tr><td><div class="empty">Sin movimientos recientes</div></td></tr>'}</tbody></table></div></section></aside></main><footer class="footer">SALDOYA · Este link expira en 4 horas · Pedí uno nuevo escribiéndole al bot</footer></div>
<div class="modal-shell" id="customerModal" aria-hidden="true"><div class="scrim" data-close-modal></div><section class="glass modal" role="dialog" aria-modal="true" aria-labelledby="modalTitle"><div class="modal-head"><div class="modal-title"><h2 id="modalTitle">Cliente</h2><p id="modalSubtitle">Ficha de cuenta corriente</p></div><button class="btn icon" type="button" data-close-modal aria-label="Cerrar">×</button></div><div class="modal-body"><div class="account-strip"><div><div class="label">Saldo total</div><div class="value" id="modalBalance">$0</div></div><div><div class="label">Teléfono</div><div class="phone-edit"><input id="phoneInput" type="tel" placeholder="Sin teléfono"><button class="btn" id="savePhoneBtn" type="button">Guardar</button></div></div></div><div class="actions"><button class="btn primary" type="button" data-action-panel="payment">Registrar pago</button><button class="btn" type="button" data-action-panel="charge">Registrar cargo</button><button class="btn" type="button" id="reminderBtn">Enviar recordatorio</button></div><form class="action-panel" data-kind="payment"><div class="section-title">Registrar pago</div><div class="form-grid"><div class="field"><label>Monto</label><input name="amount" inputmode="decimal" required placeholder="0"></div><div class="field"><label>Fecha</label><input name="date" type="date"></div><div class="field" style="grid-column:1/-1"><label>Descripción</label><input name="description" placeholder="Pago"></div></div><div class="form-actions"><button class="btn primary" type="submit">Confirmar pago</button></div></form><form class="action-panel" data-kind="charge"><div class="section-title">Registrar cargo</div><div class="form-grid"><div class="field"><label>Monto</label><input name="amount" inputmode="decimal" required placeholder="0"></div><div class="field"><label>Fecha</label><input name="date" type="date"></div><div class="field" style="grid-column:1/-1"><label>Descripción</label><input name="description" placeholder="Venta fiada"></div></div><div class="form-actions"><button class="btn primary" type="submit">Confirmar cargo</button></div></form><section class="glass ledger"><div class="toolbar"><div><div class="section-title">Libro de cuentas</div><div class="sub" id="ledgerCount">0 movimientos</div></div></div><div class="table-wrap"><table><thead><tr><th>Fecha</th><th>Tipo</th><th>Detalle</th><th class="td-amount">Monto</th></tr></thead><tbody id="ledgerBody"><tr><td colspan="4"><div class="empty">Seleccioná un cliente</div></td></tr></tbody></table></div></section></div></section></div>
<div class="modal-shell" id="newCustomerModal" aria-hidden="true"><div class="scrim" data-close-new></div><section class="glass modal" role="dialog" aria-modal="true" aria-labelledby="newCustomerTitle"><div class="modal-head"><div class="modal-title"><h2 id="newCustomerTitle">Nuevo cliente</h2><p>Alta instantánea en la cuenta corriente</p></div><button class="btn icon" type="button" data-close-new aria-label="Cerrar">×</button></div><div class="modal-body"><form id="newCustomerForm" class="action-panel open"><div class="form-grid"><div class="field"><label>Nombre</label><input name="name" required maxlength="120" autocomplete="name"></div><div class="field"><label>Teléfono</label><input name="phone" type="tel" autocomplete="tel"></div></div><div class="form-actions"><button class="btn primary" type="submit">Crear cliente</button></div></form></div></section></div>
<div class="toast-stack" id="toastStack"></div>
<script>
const state=${json(initial)};let activeCustomerId=null;const qs=s=>document.querySelector(s);const qsa=s=>[...document.querySelectorAll(s)];const money=n=>'$'+Number(n||0).toLocaleString('es-AR',{maximumFractionDigits:0});const fmt=d=>d?new Date(d).toLocaleDateString('es-AR',{timeZone:'UTC',day:'2-digit',month:'2-digit',year:'numeric'}):'—';const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function toast(m,k='good'){const e=document.createElement('div');e.className='toast '+k;e.textContent=m;qs('#toastStack').appendChild(e);setTimeout(()=>e.remove(),3600)}
async function api(path,payload){const res=await fetch('/dashboard/'+state.token+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload||{})});const data=await res.json();if(!res.ok||!data.ok)throw new Error(data.error||'No se pudo completar la operación');if(data.dashboard)applyDashboard(data.dashboard);return data}
function applyDashboard(d){state.customers=d.customers||state.customers;state.recentTx=d.recentTx||state.recentTx;state.totals=d.totals||state.totals;state.monthly=d.monthly||state.monthly;state.aging=d.aging||state.aging;state.customerCount=d.customerCount??state.customerCount;renderKpis();renderCustomers();renderRecent()}
function renderKpis(){const net=Number(state.monthly.charged||0)-Number(state.monthly.paid||0);qs('[data-kpi="total"]').textContent=money(state.totals.total_balance);qs('[data-kpi="debtors"]').textContent=Number(state.totals.customers_with_debt||0)+' clientes con deuda';qs('[data-kpi="customers"]').textContent=state.customerCount||state.customers.length;qs('[data-kpi="net"]').textContent=money(Math.abs(net));qs('[data-kpi="net"]').className='value '+(net>=0?'debt':'credit');qs('[data-kpi="netLabel"]').textContent=net>=0?'deuda nueva':'cobrado neto';qs('[data-kpi="paid"]').textContent=money(state.monthly.paid);qs('[data-kpi="payments"]').textContent=Number(state.monthly.payment_count||0)+' pagos';qs('[data-aging="redAmount"]').textContent=money(state.aging.red_amount);qs('[data-aging="redCount"]').textContent='+60 días · '+Number(state.aging.red_count||0);qs('[data-aging="yellowAmount"]').textContent=money(state.aging.yellow_amount);qs('[data-aging="yellowCount"]').textContent='30-60 días · '+Number(state.aging.yellow_count||0);qs('[data-aging="greenAmount"]').textContent=money(state.aging.green_amount);qs('[data-aging="greenCount"]').textContent='0-30 días · '+Number(state.aging.green_count||0)}
function renderCustomers(){const term=qs('#searchInput').value.trim().toLowerCase();const rows=state.customers.filter(c=>(c.name+' '+(c.phone||'')).toLowerCase().includes(term));qs('#resultCount').textContent=rows.length+' registros';qs('#customersBody').innerHTML=rows.length?rows.map(c=>{const cls=c.balance>0?'debt':c.balance<0?'credit':'settled';return '<tr class="customer-row" data-customer-id="'+esc(c.id)+'"><td><button class="row-button" type="button"><span class="avatar">'+esc((c.name||'?').charAt(0).toUpperCase())+'</span><span><strong>'+esc(c.name)+'</strong><small>'+esc(c.phone||'Sin teléfono')+'</small></span></button></td><td class="td-amount '+cls+'">'+money(c.balance)+'</td></tr>'}).join(''):'<tr><td colspan="2"><div class="empty">No hay coincidencias</div></td></tr>'}
function renderRecent(){qs('#recentBody').innerHTML=state.recentTx.length?state.recentTx.map(t=>{const pay=t.type==='payment';return '<tr><td class="td-date">'+fmt(t.tx_date)+'</td><td>'+esc(t.customer_name)+'</td><td class="td-desc">'+esc(t.description||(pay?'Pago':'Cargo'))+'</td><td class="td-amount '+(pay?'credit':'debt')+'">'+(pay?'-':'+')+money(t.amount)+'</td></tr>'}).join(''):'<tr><td><div class="empty">Sin movimientos recientes</div></td></tr>'}
async function openCustomer(id){activeCustomerId=id;qs('#customerModal').classList.add('open');qs('#ledgerBody').innerHTML='<tr><td colspan="4"><div class="empty"><span class="spinner"></span></div></td></tr>';const res=await fetch('/dashboard/'+state.token+'/customer/'+id+'/history');const data=await res.json();if(!res.ok||!data.ok)throw new Error(data.error||'No se pudo cargar la ficha');qs('#modalTitle').textContent=data.customer.name;qs('#modalSubtitle').textContent=data.customer.phone||'Sin teléfono cargado';qs('#modalBalance').textContent=money(data.customer.balance);qs('#modalBalance').className='value '+(data.customer.balance>0?'debt':data.customer.balance<0?'credit':'settled');qs('#phoneInput').value=data.customer.phone||'';qs('#ledgerCount').textContent=data.history.length+' movimientos';qs('#ledgerBody').innerHTML=data.history.length?data.history.map(t=>{const pay=t.type==='payment';const label=t.type==='interest'?'Interés':pay?'Pago':'Cargo';return '<tr><td class="td-date">'+fmt(t.tx_date)+'</td><td>'+label+'</td><td class="td-desc">'+esc(t.description||label)+'</td><td class="td-amount '+(pay?'credit':'debt')+'">'+(pay?'-':'+')+money(t.amount)+'</td></tr>'}).join(''):'<tr><td colspan="4"><div class="empty">Sin movimientos</div></td></tr>'}
function closeCustomer(){qs('#customerModal').classList.remove('open');qsa('.action-panel[data-kind]').forEach(p=>p.classList.remove('open'))}function closeNew(){qs('#newCustomerModal').classList.remove('open')}
document.addEventListener('click',async e=>{const row=e.target.closest('.customer-row');if(row){try{await openCustomer(row.dataset.customerId)}catch(err){toast(err.message,'bad')}}if(e.target.matches('[data-close-modal], [data-close-modal] *'))closeCustomer();if(e.target.matches('[data-close-new], [data-close-new] *'))closeNew();const panel=e.target.closest('[data-action-panel]');if(panel)qsa('.action-panel[data-kind]').forEach(p=>p.classList.toggle('open',p.dataset.kind===panel.dataset.actionPanel))});
qs('#searchInput').addEventListener('input',renderCustomers);qs('#newCustomerBtn').addEventListener('click',()=>{qs('#newCustomerModal').classList.add('open');qs('#newCustomerForm input[name="name"]').focus()});
qsa('form.action-panel[data-kind]').forEach(form=>form.addEventListener('submit',async e=>{e.preventDefault();const payload=Object.fromEntries(new FormData(form).entries());payload.customerId=activeCustomerId;try{await api('/action/'+form.dataset.kind,payload);form.reset();toast(form.dataset.kind==='payment'?'Pago registrado con éxito':'Cargo registrado con éxito');await openCustomer(activeCustomerId)}catch(err){toast(err.message,'bad')}}));
qs('#savePhoneBtn').addEventListener('click',async()=>{try{await api('/action/update-phone',{customerId:activeCustomerId,phone:qs('#phoneInput').value});toast('Teléfono actualizado');await openCustomer(activeCustomerId)}catch(err){toast(err.message,'bad')}});
qs('#reminderBtn').addEventListener('click',async()=>{try{await api('/action/reminder',{customerId:activeCustomerId});toast('Recordatorio enviado por WhatsApp')}catch(err){toast(err.message,'bad')}});
qs('#newCustomerForm').addEventListener('submit',async e=>{e.preventDefault();const form=e.currentTarget;try{const data=await api('/action/create-customer',Object.fromEntries(new FormData(form).entries()));form.reset();closeNew();toast('Cliente creado con éxito');if(data.customer?.id)await openCustomer(data.customer.id)}catch(err){toast(err.message,'bad')}});
document.addEventListener('keydown',e=>{if(e.key==='Escape'){closeCustomer();closeNew()}});
</script></body></html>`);
  } catch (err) {
    console.error('[Dashboard] Error:', err.message);
    res.status(500).send(pageError('Error', 'Ocurrió un error cargando el dashboard.'));
  }
});

router.use((err, req, res, next) => {
  console.error('[Dashboard API] Error:', err.message);
  res.status(500).json({ ok: false, error: 'Ocurrió un error procesando la acción' });
});

module.exports = router;
