const express = require('express');
const superadminSvc = require('../services/superadmin');
const { generateToken: generateDashboardToken } = require('../services/dashboard');

const router = express.Router();

function esc(str) {
  if (str === null || str === undefined) return '';
  return String(str).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function safeJson(data) {
  return JSON.stringify(data).replace(/</g, '\\u003c');
}

function pageError(title, msg, status = 400) {
  return {
    status,
    html: `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>SaldoYa Superadmin</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#081114;color:#eef6f7;font-family:Inter,system-ui,sans-serif}.box{max-width:390px;text-align:center;padding:24px}h1{font-size:22px;color:#ff5c7a}p{color:#92a2aa;line-height:1.6}</style></head><body><div class="box"><h1>${esc(title)}</h1><p>${esc(msg)}</p></div></body></html>`,
  };
}

function money(n) {
  return '$' + Number(n || 0).toLocaleString('es-AR', { maximumFractionDigits: 0 });
}

function fmtDate(d) {
  if (!d) return 'Sin vencimiento';
  return new Date(d).toLocaleDateString('es-AR', { timeZone: 'America/Argentina/Buenos_Aires' });
}

async function requireAdmin(req, res, next) {
  try {
    const session = await superadminSvc.verifyToken(req.params.token);
    if (!session) return res.status(401).json({ ok: false, error: 'Link expirado o inválido' });
    req.superadmin = session;
    next();
  } catch (err) {
    next(err);
  }
}

router.get('/link', async (req, res) => {
  try {
    const { token, expiresAt } = await superadminSvc.generateToken(req.query.secret || '');
    const url = `${process.env.APP_URL || `${req.protocol}://${req.get('host')}`}/superadmin/${token}`;
    res.type('text/plain').send(`Superadmin SaldoYa\n\n${url}\n\nVálido hasta: ${expiresAt.toISOString()}`);
  } catch (err) {
    res.status(err.statusCode || 500).type('text/plain').send(err.message);
  }
});

router.get('/:token/api/overview', requireAdmin, async (req, res, next) => {
  try {
    res.json({ ok: true, overview: await superadminSvc.getOverview() });
  } catch (err) {
    next(err);
  }
});

router.get('/:token/api/tenants', requireAdmin, async (req, res, next) => {
  try {
    res.json({ ok: true, tenants: await superadminSvc.listTenants() });
  } catch (err) {
    next(err);
  }
});

router.get('/:token/api/tenants/:id', requireAdmin, async (req, res, next) => {
  try {
    const detail = await superadminSvc.getTenantDetail(req.params.id);
    if (!detail) return res.status(404).json({ ok: false, error: 'Tenant no encontrado' });
    res.json({ ok: true, detail });
  } catch (err) {
    next(err);
  }
});

router.post('/:token/api/tenants/:id/plan', requireAdmin, async (req, res, next) => {
  try {
    const updated = await superadminSvc.changeTenantPlan({
      actorTenantId: req.superadmin.tenant_id,
      targetTenantId: req.params.id,
      plan: req.body.plan,
      durationDays: req.body.durationDays,
      expiresAt: req.body.expiresAt,
      reason: req.body.reason,
      pin: req.body.pin,
      ip: req.ip,
      userAgent: req.get('user-agent') || '',
    });
    res.json({ ok: true, tenant: updated, overview: await superadminSvc.getOverview(), tenants: await superadminSvc.listTenants() });
  } catch (err) {
    res.status(err.statusCode || 500).json({ ok: false, error: err.message || 'No se pudo cambiar el plan' });
  }
});

router.post('/:token/api/tenants/:id/dashboard-link', requireAdmin, async (req, res, next) => {
  try {
    const { token } = await generateDashboardToken(req.params.id);
    res.json({ ok: true, url: `${process.env.APP_URL}/dashboard/${token}` });
  } catch (err) {
    next(err);
  }
});

router.get('/:token', async (req, res) => {
  try {
    const session = await superadminSvc.verifyToken(req.params.token);
    if (!session) {
      const err = pageError('Link expirado', 'Este link de superadmin ya no es válido. Generá uno nuevo desde la URL interna.', 401);
      return res.status(err.status).send(err.html);
    }

    const [overview, tenants] = await Promise.all([
      superadminSvc.getOverview(),
      superadminSvc.listTenants(),
    ]);
    const initial = {
      token: req.params.token,
      admin: {
        phone: session.phone,
        business_name: session.business_name,
        owner_name: session.owner_name,
      },
      overview,
      tenants,
      pinConfigured: superadminSvc.isPinConfigured(),
    };
    const tenantRows = tenants.map(t => {
      const usage = t.plan === 'free' ? `${t.customers}/15 · ${t.free_usage_percent || 0}%` : 'Ilimitado';
      return `<tr data-tenant-id="${esc(t.id)}" data-search="${esc(`${t.phone} ${t.business_name || ''} ${t.owner_name || ''}`.toLowerCase())}" data-plan="${esc(t.plan)}">
        <td><button class="row-button" type="button"><span class="avatar">${esc((t.business_name || t.owner_name || '?').charAt(0).toUpperCase())}</span><span><strong>${esc(t.business_name || 'Sin negocio')}</strong><small>${esc(t.owner_name || 'Sin dueño')} · ${esc(t.phone)}</small></span></button></td>
        <td><span class="badge ${esc(t.plan)}">${esc(t.plan.toUpperCase())}</span></td>
        <td>${esc(usage)}</td>
        <td>${esc(String(t.messages_30d || 0))}</td>
        <td>${esc(fmtDate(t.plan_expires_at))}</td>
      </tr>`;
    }).join('');

    res.send(`<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>SaldoYa · Superadmin</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Fraunces:opsz,wght@9..144,500;9..144,650&family=Inter:wght@400;500;600;700&display=swap" rel="stylesheet">
<style>
:root{--bg:#081114;--ink:#f3f7f8;--muted:#91a4ad;--line:rgba(255,255,255,.12);--panel:rgba(13,24,30,.74);--panel2:rgba(255,255,255,.07);--green:#37d67a;--blue:#62d9ff;--red:#ff5c7a;--yellow:#ffd166;--shadow:0 24px 90px rgba(0,0,0,.42);--serif:'Fraunces',Georgia,serif;--sans:'Inter',system-ui,sans-serif}*{box-sizing:border-box}body{margin:0;min-height:100vh;background:radial-gradient(circle at 15% 0,rgba(98,217,255,.18),transparent 34rem),radial-gradient(circle at 85% 10%,rgba(55,214,122,.13),transparent 30rem),linear-gradient(135deg,#081114,#111a20 58%,#091014);color:var(--ink);font-family:var(--sans);font-size:14px}.app{width:min(1220px,calc(100% - 32px));margin:auto;padding:26px 0 54px}.topbar{display:flex;justify-content:space-between;gap:16px;align-items:flex-end;margin-bottom:18px}h1{font-family:var(--serif);font-size:clamp(34px,6vw,62px);line-height:.95;margin:0}.sub{color:var(--muted);font-size:12px;margin-top:8px}.glass{background:var(--panel);border:1px solid var(--line);box-shadow:var(--shadow);backdrop-filter:blur(22px);border-radius:8px}.kpis{display:grid;grid-template-columns:repeat(4,1fr);gap:12px;margin-bottom:16px}.kpi{padding:16px;min-height:128px}.label,.section-title{font-size:11px;color:var(--muted);font-weight:800;letter-spacing:.08em;text-transform:uppercase}.value{font-family:var(--serif);font-size:clamp(26px,3vw,36px);line-height:1;margin-top:12px}.grid{display:grid;grid-template-columns:1.15fr .85fr;gap:16px}.toolbar{display:flex;gap:10px;align-items:center;justify-content:space-between;padding:12px;border-bottom:1px solid var(--line)}input,select,textarea{width:100%;border:1px solid var(--line);border-radius:8px;background:rgba(255,255,255,.07);color:var(--ink);min-height:40px;padding:8px 10px;outline:none}textarea{resize:vertical;min-height:78px}.filters{display:grid;grid-template-columns:1fr 150px;gap:10px;flex:1}.table-wrap{overflow:auto;max-height:620px}table{width:100%;border-collapse:collapse}td,th{padding:12px 14px;border-bottom:1px solid var(--line);white-space:nowrap;text-align:left}th{position:sticky;top:0;background:rgba(8,17,20,.94);font-size:11px;color:var(--muted);letter-spacing:.08em;text-transform:uppercase;z-index:1}tbody tr:hover{background:rgba(255,255,255,.055)}button{font:inherit;cursor:pointer}.btn{border:1px solid var(--line);border-radius:8px;background:rgba(255,255,255,.08);color:var(--ink);min-height:40px;padding:0 14px;font-weight:800;display:inline-flex;align-items:center;justify-content:center;gap:8px}.btn:hover{background:rgba(255,255,255,.13)}.btn.primary{background:linear-gradient(135deg,var(--green),#0ea56b);border-color:transparent;color:#062012}.btn.warn{background:rgba(255,209,102,.12);border-color:rgba(255,209,102,.34);color:#ffe1a0}.row-button{border:0;background:transparent;color:inherit;padding:0;display:flex;align-items:center;gap:10px;text-align:left}.avatar{width:34px;height:34px;border-radius:8px;background:linear-gradient(135deg,rgba(98,217,255,.2),rgba(55,214,122,.24));display:grid;place-items:center;font-weight:900}.row-button small{display:block;color:var(--muted);font-size:12px;margin-top:2px}.badge{display:inline-flex;border-radius:999px;padding:4px 9px;font-size:11px;font-weight:900;letter-spacing:.06em}.badge.free{background:rgba(145,164,173,.16);color:#dce8ec}.badge.pro{background:rgba(98,217,255,.16);color:#a8ecff}.badge.business{background:rgba(55,214,122,.16);color:#b7ffd3}.side{display:grid;gap:16px}.panel{padding:16px}.free-list{display:grid;gap:10px;margin-top:12px}.meter{height:8px;background:rgba(255,255,255,.09);border-radius:999px;overflow:hidden}.meter span{display:block;height:100%;background:linear-gradient(90deg,var(--green),var(--yellow),var(--red));width:0}.detail{display:none}.detail.open{display:block}.detail-grid{display:grid;grid-template-columns:repeat(2,1fr);gap:10px;margin-top:12px}.mini{background:var(--panel2);border:1px solid var(--line);border-radius:8px;padding:12px}.form-grid{display:grid;grid-template-columns:1fr 1fr;gap:10px}.field label{display:block;margin:10px 0 6px}.toast-stack{position:fixed;right:18px;bottom:18px;display:grid;gap:10px;z-index:10}.toast{background:rgba(12,20,25,.96);border:1px solid var(--line);box-shadow:var(--shadow);border-radius:8px;padding:12px 14px;max-width:360px}.bad{border-color:rgba(255,92,122,.42)}.events{max-height:240px;overflow:auto;margin-top:12px}@media(max-width:960px){.grid,.kpis{grid-template-columns:1fr 1fr}.topbar{align-items:flex-start;flex-direction:column}}@media(max-width:640px){.app{width:min(100% - 20px,1220px)}.grid,.kpis,.filters,.form-grid,.detail-grid{grid-template-columns:1fr}td,th{padding:10px}.hide-sm{display:none}}
</style>
</head>
<body>
<div class="app">
  <header class="topbar"><div><h1>Superadmin</h1><p class="sub">SaldoYa · ${esc(session.owner_name || session.business_name || session.phone)} · link temporal</p></div><button class="btn" id="refreshBtn" type="button">Actualizar</button></header>
  <section class="kpis">
    <article class="glass kpi"><div class="label">Tenants</div><div class="value" data-kpi="tenants">${overview.tenants.total}</div><div class="sub" data-kpi="tenantSub">${overview.tenants.active} activos · ${overview.tenants.onboarding} onboarding</div></article>
    <article class="glass kpi"><div class="label">Planes</div><div class="value" data-kpi="plans">${overview.plans.pro + overview.plans.business}</div><div class="sub" data-kpi="planSub">Free ${overview.plans.free} · Pro ${overview.plans.pro} · Business ${overview.plans.business}</div></article>
    <article class="glass kpi"><div class="label">Mensajes 30d</div><div class="value" data-kpi="messages">${overview.messages.total_30d}</div><div class="sub" data-kpi="messageSub">${overview.messages.inbound_30d} in · ${overview.messages.outbound_30d} out</div></article>
    <article class="glass kpi"><div class="label">Alertas</div><div class="value" data-kpi="alerts">${overview.tenants.expired_paid + overview.tenants.expiring_soon}</div><div class="sub" data-kpi="alertSub">${overview.tenants.expired_paid} vencidos · ${overview.tenants.expiring_soon} por vencer</div></article>
  </section>
  <main class="grid">
    <section class="glass">
      <div class="toolbar"><div><div class="section-title">Tenants</div><div class="sub" id="tenantCount">${tenants.length} registros</div></div><div class="filters"><input id="searchInput" type="search" placeholder="Buscar tenant"><select id="planFilter"><option value="">Todos</option><option value="free">Free</option><option value="pro">Pro</option><option value="business">Business</option></select></div></div>
      <div class="table-wrap"><table><thead><tr><th>Tenant</th><th>Plan</th><th>Uso</th><th class="hide-sm">Mensajes 30d</th><th class="hide-sm">Vence</th></tr></thead><tbody id="tenantRows">${tenantRows || '<tr><td colspan="5"><div class="sub">Sin tenants</div></td></tr>'}</tbody></table></div>
    </section>
    <aside class="side">
      <section class="glass panel"><div class="section-title">Free cerca del límite</div><div class="free-list" id="freeList"></div></section>
      <section class="glass panel detail" id="detailPanel"><div class="section-title">Detalle</div><h2 id="detailTitle">Tenant</h2><p class="sub" id="detailSub"></p><div class="detail-grid" id="detailStats"></div><button class="btn" id="tenantDashboardBtn" type="button">Generar dashboard tenant</button><form id="planForm"><div class="form-grid"><div class="field"><label>Plan</label><select name="plan"><option value="free">Free</option><option value="pro">Pro</option><option value="business">Business</option></select></div><div class="field"><label>Días</label><input name="durationDays" type="number" min="1" max="3660" value="30"></div><div class="field"><label>Fecha exacta</label><input name="expiresAt" type="date"></div><div class="field"><label>PIN</label><input name="pin" type="password" autocomplete="off"></div></div><div class="field"><label>Motivo</label><textarea name="reason" required placeholder="Ej: cortesía comercial, corrección de pago, downgrade solicitado"></textarea></div><button class="btn primary" type="submit">Aplicar cambio de plan</button></form><div class="events" id="detailEvents"></div></section>
    </aside>
  </main>
</div>
<div class="toast-stack" id="toastStack"></div>
<script>
const state=${safeJson(initial)};let activeTenantId=null;const qs=s=>document.querySelector(s);const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));const money=n=>'$'+Number(n||0).toLocaleString('es-AR',{maximumFractionDigits:0});const date=d=>d?new Date(d).toLocaleDateString('es-AR',{timeZone:'America/Argentina/Buenos_Aires'}):'Sin vencimiento';
function toast(m,bad=false){const e=document.createElement('div');e.className='toast '+(bad?'bad':'');e.textContent=m;qs('#toastStack').appendChild(e);setTimeout(()=>e.remove(),3600)}
async function get(path){const r=await fetch('/superadmin/'+state.token+path);const d=await r.json();if(!r.ok||!d.ok)throw new Error(d.error||'Error');return d}
async function post(path,payload){const r=await fetch('/superadmin/'+state.token+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload||{})});const d=await r.json();if(!r.ok||!d.ok)throw new Error(d.error||'Error');return d}
function renderOverview(){const o=state.overview;qs('[data-kpi="tenants"]').textContent=o.tenants.total;qs('[data-kpi="tenantSub"]').textContent=o.tenants.active+' activos · '+o.tenants.onboarding+' onboarding';qs('[data-kpi="plans"]').textContent=(o.plans.pro||0)+(o.plans.business||0);qs('[data-kpi="planSub"]').textContent='Free '+(o.plans.free||0)+' · Pro '+(o.plans.pro||0)+' · Business '+(o.plans.business||0);qs('[data-kpi="messages"]').textContent=o.messages.total_30d||0;qs('[data-kpi="messageSub"]').textContent=(o.messages.inbound_30d||0)+' in · '+(o.messages.outbound_30d||0)+' out';qs('[data-kpi="alerts"]').textContent=(o.tenants.expired_paid||0)+(o.tenants.expiring_soon||0);qs('[data-kpi="alertSub"]').textContent=(o.tenants.expired_paid||0)+' vencidos · '+(o.tenants.expiring_soon||0)+' por vencer';renderFreeList()}
function renderTenants(){const term=qs('#searchInput').value.trim().toLowerCase();const plan=qs('#planFilter').value;const rows=state.tenants.filter(t=>(!plan||t.plan===plan)&&((t.phone+' '+(t.business_name||'')+' '+(t.owner_name||'')).toLowerCase().includes(term)));qs('#tenantCount').textContent=rows.length+' registros';qs('#tenantRows').innerHTML=rows.map(t=>{const usage=t.plan==='free'?(t.customers+'/15 · '+(t.free_usage_percent||0)+'%'):'Ilimitado';return '<tr data-tenant-id="'+esc(t.id)+'"><td><button class="row-button" type="button"><span class="avatar">'+esc((t.business_name||t.owner_name||'?').charAt(0).toUpperCase())+'</span><span><strong>'+esc(t.business_name||'Sin negocio')+'</strong><small>'+esc(t.owner_name||'Sin dueño')+' · '+esc(t.phone)+'</small></span></button></td><td><span class="badge '+esc(t.plan)+'">'+esc(t.plan.toUpperCase())+'</span></td><td>'+esc(usage)+'</td><td class="hide-sm">'+(t.messages_30d||0)+'</td><td class="hide-sm">'+date(t.plan_expires_at)+'</td></tr>'}).join('')||'<tr><td colspan="5"><div class="sub">Sin resultados</div></td></tr>'}
function renderFreeList(){qs('#freeList').innerHTML=(state.overview.freeUsage||[]).map(t=>'<div><strong>'+esc(t.business_name||t.phone)+'</strong><div class="sub">'+t.customers+'/'+state.overview.freeCustomerLimit+' clientes · '+t.usage_percent+'%</div><div class="meter"><span style="width:'+Math.min(t.usage_percent,100)+'%"></span></div></div>').join('')||'<p class="sub">No hay tenants free.</p>'}
async function loadAll(){const [o,t]=await Promise.all([get('/api/overview'),get('/api/tenants')]);state.overview=o.overview;state.tenants=t.tenants;renderOverview();renderTenants()}
async function openTenant(id){activeTenantId=id;const {detail}=await get('/api/tenants/'+id);const t=detail.tenant;qs('#detailPanel').classList.add('open');qs('#detailTitle').textContent=t.business_name||'Sin negocio';qs('#detailSub').textContent=(t.owner_name||'Sin dueño')+' · '+t.phone+' · '+t.plan.toUpperCase();qs('#detailStats').innerHTML='<div class="mini"><div class="label">Clientes</div><div class="value">'+t.customers+'</div></div><div class="mini"><div class="label">Deuda total</div><div class="value">'+money(t.total_balance)+'</div></div><div class="mini"><div class="label">Transacciones</div><div class="value">'+t.transactions+'</div></div><div class="mini"><div class="label">Mensajes 30d</div><div class="value">'+t.message_events_30d+'</div></div>';qs('#planForm select[name="plan"]').value=t.plan;qs('#detailEvents').innerHTML='<h3>Eventos recientes</h3>'+(detail.events.map(e=>'<p class="sub">'+date(e.created_at)+' · '+esc(e.direction)+' · '+esc(e.source)+' · '+esc(e.status)+(e.error_message?' · '+esc(e.error_message):'')+'</p>').join('')||'<p class="sub">Sin eventos recientes.</p>')+'<h3>Auditoría</h3>'+(detail.audit.map(a=>'<p class="sub">'+date(a.created_at)+' · '+esc(a.action)+' · '+esc(a.reason||'')+'</p>').join('')||'<p class="sub">Sin auditoría.</p>')}
document.addEventListener('click',async e=>{const row=e.target.closest('tr[data-tenant-id]');if(row){try{await openTenant(row.dataset.tenantId)}catch(err){toast(err.message,true)}}});
qs('#searchInput').addEventListener('input',renderTenants);qs('#planFilter').addEventListener('change',renderTenants);qs('#refreshBtn').addEventListener('click',async()=>{try{await loadAll();toast('Panel actualizado')}catch(err){toast(err.message,true)}});
qs('#tenantDashboardBtn').addEventListener('click',async()=>{if(!activeTenantId)return;try{const d=await post('/api/tenants/'+activeTenantId+'/dashboard-link',{});await navigator.clipboard.writeText(d.url);toast('Link del dashboard copiado')}catch(err){toast(err.message,true)}});
qs('#planForm').addEventListener('submit',async e=>{e.preventDefault();if(!activeTenantId)return;const data=Object.fromEntries(new FormData(e.currentTarget).entries());try{const res=await post('/api/tenants/'+activeTenantId+'/plan',data);state.overview=res.overview;state.tenants=res.tenants;renderOverview();renderTenants();await openTenant(activeTenantId);toast('Plan actualizado y auditado')}catch(err){toast(err.message,true)}});
renderOverview();renderFreeList();
</script>
</body>
</html>`);
  } catch (err) {
    console.error('[Superadmin] Error:', err.message);
    const page = pageError('Error', 'No se pudo cargar el panel superadmin.', 500);
    res.status(page.status).send(page.html);
  }
});

router.use((err, req, res, next) => {
  console.error('[Superadmin API] Error:', err.message);
  res.status(500).json({ ok: false, error: 'Ocurrió un error procesando la acción' });
});

module.exports = router;
