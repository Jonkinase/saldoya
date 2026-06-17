const express = require('express');
const { verifyToken, getDashboardData } = require('../services/dashboard');

const router = express.Router();

function ars(n) {
  return '$' + Number(n || 0).toLocaleString('es-AR', { minimumFractionDigits: 0, maximumFractionDigits: 0 });
}
function fmtDate(d) {
  if (!d) return '—';
  return new Date(d).toLocaleDateString('es-AR', { timeZone: 'UTC', day: '2-digit', month: '2-digit', year: 'numeric' });
}
function escHtml(str) {
  if (!str) return '';
  return String(str).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}
function errorPage(title, msg) {
  return `<!DOCTYPE html><html lang="es"><head><meta charset="UTF-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>SaldoYa</title>
  <style>body{background:#0d0f11;color:#e8eaed;font-family:monospace;display:flex;align-items:center;
  justify-content:center;min-height:100vh;padding:24px}.box{text-align:center;max-width:320px}
  h2{font-size:20px;margin-bottom:12px;color:#ef4444}p{color:#6b7280;font-size:13px;line-height:1.6}
  </style></head><body><div class="box"><h2>${title}</h2><p>${msg}</p></div></body></html>`;
}

router.get('/:token', async (req, res) => {
  try {
    const session = await verifyToken(req.params.token);
    if (!session) {
      return res.status(401).send(errorPage('Link expirado', 'Este link ya no es válido. Pedí uno nuevo escribiéndole al bot.'));
    }

    const data = await getDashboardData(session.tenant_id);
    if (!data) return res.status(404).send(errorPage('No encontrado', 'No se encontró información para este negocio.'));

    const { tenant, totals, monthly, topDebtors, recentTx, aging, customerCount, generatedAt } = data;

    const meses = ['Enero','Febrero','Marzo','Abril','Mayo','Junio','Julio','Agosto','Septiembre','Octubre','Noviembre','Diciembre'];
    const mesActual = meses[new Date().getMonth()];
    const netMes = Number(monthly?.charged || 0) - Number(monthly?.paid || 0);

    const debtorRows = topDebtors.map(c => {
      const cls = c.days_overdue >= 60 ? 'aging-red' : c.days_overdue >= 30 ? 'aging-yellow' : 'aging-green';
      return `<tr>
        <td class="td-name">${escHtml(c.name)}</td>
        <td class="td-amount">${ars(c.balance)}</td>
        <td class="td-aging"><span class="${cls}">●</span> ${c.days_overdue}d</td>
      </tr>`;
    }).join('');

    const txRows = recentTx.map(t => {
      const isPay = t.type === 'payment';
      return `<tr>
        <td class="td-date">${fmtDate(t.tx_date)}</td>
        <td class="td-name">${escHtml(t.customer_name)}</td>
        <td class="td-desc">${escHtml(t.description || (isPay ? 'Pago' : 'Cargo'))}</td>
        <td class="td-amount ${isPay ? 'tx-pay' : 'tx-charge'}">${isPay ? '-' : '+'}${ars(t.amount)}</td>
      </tr>`;
    }).join('');

    res.send(`<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1.0">
<title>${escHtml(tenant.business_name || 'SaldoYa')} — Dashboard</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link href="https://fonts.googleapis.com/css2?family=DM+Mono:wght@400;500&family=Fraunces:ital,opsz,wght@0,9..144,300;0,9..144,600;1,9..144,300&display=swap" rel="stylesheet">
<style>
:root{--bg:#0d0f11;--surface:#14171a;--surface2:#1c2026;--border:#252a31;--text:#e8eaed;
--muted:#6b7280;--accent:#22c55e;--accent2:#16a34a;--red:#ef4444;--yellow:#eab308;
--mono:'DM Mono',monospace;--serif:'Fraunces',Georgia,serif}
*,*::before,*::after{box-sizing:border-box;margin:0;padding:0}
body{background:var(--bg);color:var(--text);font-family:var(--mono);font-size:13px;line-height:1.6;min-height:100vh}
.header{padding:28px 24px 20px;border-bottom:1px solid var(--border);display:flex;align-items:flex-end;
justify-content:space-between;gap:12px;flex-wrap:wrap}
.header h1{font-family:var(--serif);font-weight:300;font-size:clamp(22px,5vw,32px);letter-spacing:-0.02em;line-height:1.1}
.header h1 em{font-style:italic;color:var(--accent)}
.header-sub{color:var(--muted);font-size:11px;margin-top:4px;letter-spacing:.04em;text-transform:uppercase}
.header-right{text-align:right}
.plan-badge{display:inline-block;background:var(--accent2);color:#fff;font-size:10px;font-weight:500;
padding:3px 10px;border-radius:999px;letter-spacing:.08em;text-transform:uppercase}
.gen-time{color:var(--muted);font-size:10px;margin-top:4px}
.main{padding:20px 24px 48px;max-width:900px;margin:0 auto}
.kpi-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:12px;margin-bottom:24px}
.kpi{background:var(--surface);border:1px solid var(--border);border-radius:10px;padding:16px;position:relative;overflow:hidden}
.kpi::before{content:'';position:absolute;top:0;left:0;right:0;height:2px}
.kpi.c-accent::before{background:var(--accent)}.kpi.c-red::before{background:var(--red)}
.kpi.c-yellow::before{background:var(--yellow)}.kpi.c-neutral::before{background:var(--border)}
.kpi-label{font-size:10px;color:var(--muted);text-transform:uppercase;letter-spacing:.06em;margin-bottom:8px}
.kpi-value{font-family:var(--serif);font-weight:600;font-size:clamp(20px,4vw,28px);line-height:1;letter-spacing:-0.02em}
.kpi-value.pos{color:var(--accent)}.kpi-value.neg{color:var(--red)}
.kpi-sub{font-size:10px;color:var(--muted);margin-top:6px}
.section{background:var(--surface);border:1px solid var(--border);border-radius:10px;margin-bottom:16px;overflow:hidden}
.section-header{padding:14px 16px 12px;border-bottom:1px solid var(--border);display:flex;align-items:center;justify-content:space-between}
.section-title{font-size:11px;text-transform:uppercase;letter-spacing:.08em;color:var(--muted)}
.section-count{font-size:11px;color:var(--muted);background:var(--surface2);padding:2px 8px;border-radius:999px}
.aging-row{display:flex;gap:12px;padding:14px 16px;flex-wrap:wrap}
.aging-pill{flex:1;min-width:100px;background:var(--surface2);border:1px solid var(--border);border-radius:8px;padding:12px 14px;text-align:center}
.aging-dot{font-size:18px;line-height:1;margin-bottom:6px}
.aging-amount{font-family:var(--serif);font-weight:600;font-size:16px}
.aging-label{font-size:10px;color:var(--muted);margin-top:2px}
.aging-red{color:var(--red)}.aging-yellow{color:var(--yellow)}.aging-green{color:var(--accent)}
.tbl-wrap{overflow-x:auto}
table{width:100%;border-collapse:collapse}
td{padding:10px 16px;border-bottom:1px solid var(--border);vertical-align:middle;white-space:nowrap}
tr:last-child td{border-bottom:none}
tr:hover td{background:var(--surface2)}
.td-name{color:var(--text);font-weight:500;max-width:180px;overflow:hidden;text-overflow:ellipsis}
.td-amount{text-align:right;font-weight:500}
.td-aging{text-align:right;color:var(--muted);font-size:11px}
.td-date{color:var(--muted);font-size:11px}
.td-desc{color:var(--muted);max-width:140px;overflow:hidden;text-overflow:ellipsis}
.tx-pay{color:var(--accent)}.tx-charge{color:var(--red)}
.empty{padding:24px;text-align:center;color:var(--muted);font-size:12px}
.footer{text-align:center;padding:24px;color:var(--muted);font-size:10px;letter-spacing:.06em}
@media(max-width:500px){.header,.main{padding-left:16px;padding-right:16px}td{padding:9px 12px}.td-desc{display:none}}
</style>
</head>
<body>

<header class="header">
  <div>
    <h1><em>${escHtml(tenant.business_name || 'Mi Negocio')}</em></h1>
    <p class="header-sub">${escHtml(tenant.owner_name || '')} · Cuentas corrientes</p>
  </div>
  <div class="header-right">
    <span class="plan-badge">Plan ${tenant.plan.toUpperCase()}</span>
    <p class="gen-time">Generado ${generatedAt}</p>
  </div>
</header>

<main class="main">

  <div class="kpi-grid">
    <div class="kpi c-accent">
      <div class="kpi-label">Total adeudado</div>
      <div class="kpi-value">${ars(totals?.total_balance)}</div>
      <div class="kpi-sub">${totals?.customers_with_debt || 0} clientes con deuda</div>
    </div>
    <div class="kpi c-neutral">
      <div class="kpi-label">Clientes activos</div>
      <div class="kpi-value">${customerCount}</div>
      <div class="kpi-sub">registrados</div>
    </div>
    <div class="kpi ${netMes >= 0 ? 'c-red' : 'c-accent'}">
      <div class="kpi-label">Neto ${mesActual}</div>
      <div class="kpi-value ${netMes >= 0 ? 'neg' : 'pos'}">${ars(Math.abs(netMes))}</div>
      <div class="kpi-sub">${netMes >= 0 ? 'deuda nueva' : 'cobrado neto'}</div>
    </div>
    <div class="kpi c-neutral">
      <div class="kpi-label">Cobrado ${mesActual}</div>
      <div class="kpi-value pos">${ars(monthly?.paid)}</div>
      <div class="kpi-sub">${monthly?.payment_count || 0} pagos</div>
    </div>
  </div>

  <div class="section">
    <div class="section-header"><span class="section-title">Antigüedad de deuda</span></div>
    <div class="aging-row">
      <div class="aging-pill">
        <div class="aging-dot aging-red">●</div>
        <div class="aging-amount aging-red">${ars(aging.red_amount)}</div>
        <div class="aging-label">+60 días · ${aging.red_count || 0} clientes</div>
      </div>
      <div class="aging-pill">
        <div class="aging-dot aging-yellow">●</div>
        <div class="aging-amount aging-yellow">${ars(aging.yellow_amount)}</div>
        <div class="aging-label">30–60 días · ${aging.yellow_count || 0} clientes</div>
      </div>
      <div class="aging-pill">
        <div class="aging-dot aging-green">●</div>
        <div class="aging-amount aging-green">${ars(aging.green_amount)}</div>
        <div class="aging-label">0–30 días · ${aging.green_count || 0} clientes</div>
      </div>
    </div>
  </div>

  <div class="section">
    <div class="section-header">
      <span class="section-title">Mayores deudas</span>
      <span class="section-count">${topDebtors.length}</span>
    </div>
    <div class="tbl-wrap">
      ${topDebtors.length
        ? `<table>${debtorRows}</table>`
        : '<div class="empty">No hay deudas pendientes</div>'}
    </div>
  </div>

  <div class="section">
    <div class="section-header">
      <span class="section-title">Últimos movimientos</span>
      <span class="section-count">${recentTx.length}</span>
    </div>
    <div class="tbl-wrap">
      ${recentTx.length
        ? `<table>${txRows}</table>`
        : '<div class="empty">Sin movimientos recientes</div>'}
    </div>
  </div>

</main>

<footer class="footer">SALDOYA · Este link expira en 4 horas · Pedí uno nuevo escribiéndole al bot</footer>
</body>
</html>`);

  } catch (err) {
    console.error('[Dashboard] Error:', err.message);
    res.status(500).send(errorPage('Error', 'Ocurrió un error cargando el dashboard.'));
  }
});

module.exports = router;
