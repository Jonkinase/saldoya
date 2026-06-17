const tenantsSvc      = require('./tenants');
const customersSvc    = require('./customers');
const transactionsSvc = require('./transactions');
const billingSvc      = require('./billing');
const aiSvc           = require('./ai');
const { sendText, sendTyping } = require('./whatsapp');
const { query, queryOne } = require('../config/db');

// Estado por teléfono — persistido en memoria (se pierde si PM2 reinicia, aceptable para MVP)
// { phone -> { confirmation?, lastCustomer?, lastTxId?, pendingOptions?, expiresAt } }
const sessionState = new Map();
const SESSION_TTL  = 5 * 60 * 1000; // 5 minutos de contexto

function getSession(phone) {
  const s = sessionState.get(phone);
  if (s && Date.now() < s.expiresAt) return s;
  return {};
}

function setSession(phone, data) {
  sessionState.set(phone, {
    ...getSession(phone),
    ...data,
    expiresAt: Date.now() + SESSION_TTL,
  });
}

function clearSession(phone) {
  sessionState.delete(phone);
}

// ─── Formateo ─────────────────────────────────────────────────
function ars(amount) {
  return `$${Number(amount).toLocaleString('es-AR', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`;
}

function fmtDate(d) {
  if (!d) return '—';
  return new Date(d).toLocaleDateString('es-AR', { timeZone: 'UTC' });
}

// ─── Onboarding ───────────────────────────────────────────────
async function completeOnboarding(tenant, sector, phone) {
  await tenantsSvc.updateOnboarding(tenant.id, null, { sector });
  const updated = await tenantsSvc.findByPhone(phone);

  try {
    const demoCustomer = await customersSvc.create(updated.id, {
      name: "Demo de Prueba",
      notes: "Cliente ficticio para pruebas de onboarding"
    });
    await transactionsSvc.addCharge(updated.id, demoCustomer.id, {
      amount: 1500,
      description: "Carga de prueba"
    });
  } catch (err) {
    console.error('[Bot] Error al crear cliente demo en onboarding:', err);
  }

  return sendText(phone,
    `✅ *¡Todo listo, ${updated.owner_name}!* Tu cuenta de SaldoYa está activa.\n\n` +
    `🏪 Negocio: *${updated.business_name}*\n` +
    `💼 Plan: *FREE* (hasta 15 clientes)\n\n` +
    `🚀 *¡Hagamos una prueba rápida!*\n` +
    `Para que veas cómo funciona, creé un cliente de ejemplo llamado *Demo de Prueba* con una deuda inicial de *$1.500*.\n\n` +
    `Probá enviándome ahora mismo alguno de estos mensajes:\n` +
    `1️⃣ _"cuánto me debe Demo de Prueba"_ (para consultar su saldo)\n` +
    `2️⃣ _"Demo de Prueba me pagó 1500"_ (para registrar un cobro)\n` +
    `3️⃣ _"historial de Demo de Prueba"_ (para ver sus movimientos)\n\n` +
    `¡Escribí cualquiera de ellos y mirá la magia! 🌟`
  );
}

async function handleOnboarding(tenant, message, phone) {
  const step = tenant.onboarding_step;
  const text = message.trim();

  if (step === 'waiting_name') {
    const nameMatch = text.match(/(?:me llamo|mi nombre es|soy)\s+(.+)/i);
    const name = (nameMatch ? nameMatch[1].trim() : text).replace(/[\*\_\~]/g, '').trim();
    const hasLetters = /[a-zA-ZáéíóúÁÉÍÓÚñÑ]/.test(name);
    if (name.length < 2 || name.length > 60 || !hasLetters) {
      return sendText(phone, `⚠️ *Nombre no válido.*\nPor favor, ingresá tu nombre real (entre 2 y 60 letras, sin números ni símbolos). ¿Cómo te llamás?`);
    }
    await tenantsSvc.updateOnboarding(tenant.id, 'waiting_business', { owner_name: name });
    return sendText(phone, `¡Hola ${name}! 👋\n¿Cómo se llama tu negocio?`);
  }

  if (step === 'waiting_business') {
    const business = text.replace(/[\*\_\~]/g, '').trim();
    if (business.length < 3 || business.length > 80) {
      return sendText(phone, `⚠️ *Nombre del negocio no válido.*\nPor favor, ingresá un nombre que tenga entre 3 y 80 caracteres. ¿Cómo se llama tu negocio?`);
    }
    await tenantsSvc.updateOnboarding(tenant.id, 'waiting_sector', { business_name: business });
    return sendText(phone,
      `Perfecto. ¿A qué rubro te dedicás? 🏢\n` +
      `Escribí tu rubro o elegí un número de la lista:\n\n` +
      `1️⃣ Almacén / Kiosco\n` +
      `2️⃣ Distribuidora / Mayorista\n` +
      `3️⃣ Indumentaria / Calzado\n` +
      `4️⃣ Verdulería / Carnicería\n` +
      `5️⃣ Ferretería / Bazar\n` +
      `6️⃣ Estética / Peluquería\n` +
      `7️⃣ Otro`
    );
  }

  if (step === 'waiting_sector') {
    const sectors = {
      '1': 'Almacén / Kiosco',
      '2': 'Distribuidora / Mayorista',
      '3': 'Indumentaria / Calzado',
      '4': 'Verdulería / Carnicería',
      '5': 'Ferretería / Bazar',
      '6': 'Estética / Peluquería',
      '7': 'Otro'
    };
    let sector = text.replace(/[\*\_\~]/g, '').trim();
    if (sectors[sector]) {
      if (sector === '7') {
        await tenantsSvc.updateOnboarding(tenant.id, 'waiting_custom_sector');
        return sendText(phone, `Escribí tu rubro personalizado:`);
      }
      sector = sectors[sector];
    } else {
      if (sector.length < 3 || sector.length > 80 || /^\d+$/.test(sector)) {
        return sendText(phone, `⚠️ *Rubro no válido.*\nElegí una opción del 1 al 7 o escribí tu rubro personalizado (entre 3 y 80 caracteres):`);
      }
    }
    return completeOnboarding(tenant, sector, phone);
  }

  if (step === 'waiting_custom_sector') {
    const sector = text.replace(/[\*\_\~]/g, '').trim();
    if (sector.length < 3 || sector.length > 80 || /^\d+$/.test(sector)) {
      return sendText(phone, `⚠️ *Rubro no válido.*\nPor favor, escribí un rubro válido de tu negocio (entre 3 y 80 caracteres):`);
    }
    return completeOnboarding(tenant, sector, phone);
  }
}


// ─── Obtener la última transacción del tenant ─────────────────
async function getLastTransaction(tenantId) {
  return queryOne(
    `SELECT t.*, c.name AS customer_name
     FROM transactions t
     JOIN customers c ON c.id = t.customer_id
     WHERE t.tenant_id = $1
     ORDER BY t.created_at DESC
     LIMIT 1`,
    [tenantId]
  );
}

// ─── Ejecutar acción ──────────────────────────────────────────
async function executeAction(tenant, action, params, responseText, phone, aiConfidence = 1) {
  const limits = tenantsSvc.getLimits(tenant.plan);

  // ── Sin acción ──
  if (action === 'none') {
    return sendText(phone, responseText);
  }

  // ── Acción de Ayuda Dinámica ──
  if (action === 'get_help') {
    const activeCustomersCount = await customersSvc.count(tenant.id);
    const plan = (tenant.plan || 'free').toLowerCase();

    if (plan === 'pro') {
      return sendText(phone,
        `📖 *Guía de Uso de SaldoYa (Plan PRO)* 👋\n\n` +
        `¡Tenés acceso a funciones profesionales ilimitadas!\n\n` +
        `📋 *1. Registrar Deudas (Cargos)*\n` +
        `• _"Anotale 1500 a María por pan"_\n` +
        `• _"Le fié 3000 a Pedro"_\n\n` +
        `💰 *2. Registrar Cobros (Pagos)*\n` +
        `• _"María me pagó 1500"_\n` +
        `• _"Pedro canceló todo"_\n\n` +
        `🔍 *3. Consultar Saldos e Historial*\n` +
        `• _"Cuánto me debe María?"_\n` +
        `• _"Historial de Pedro"_\n\n` +
        `📊 *4. Estado de tu Negocio*\n` +
        `• _"Quiénes me deben?"_ (Lista de deudores)\n` +
        `• _"Antigüedad de deudas"_ (Aging)\n\n` +
        `📈 *5. Dashboard y Reportes Web*\n` +
        `• _"dashboard"_ o _"ver reporte"_ (para tu link privado)\n` +
        `• _"Cuánto cargué hoy?"_ (Reporte del día)\n` +
        `• _"Reporte del mes"_\n\n` +
        `🔔 *6. Recordatorios por WhatsApp*\n` +
        `• _"Recordatorio de pago a María"_ (mensaje directo)\n` +
        `• _"Avisar a todos los deudores"_ (recordatorio masivo)\n\n` +
        `🚀 *¿Querés cobrar interés por mora automático?*\n` +
        `Escribí: *"quiero el plan business"*`
      );
    }

    if (plan === 'business') {
      return sendText(phone,
        `📖 *Guía de Uso de SaldoYa (Plan BUSINESS)* 👋\n\n` +
        `¡Tenés el control absoluto y automatizado de tus cuentas!\n\n` +
        `📋 *1. Registrar Deudas (Cargos)*\n` +
        `• _"Anotale 1500 a María por pan"_\n` +
        `• _"Le fié 3000 a Pedro"_\n\n` +
        `💰 *2. Registrar Cobros (Pagos)*\n` +
        `• _"María me pagó 1500"_\n` +
        `• _"Pedro canceló todo"_\n\n` +
        `🔍 *3. Consultar Saldos e Historial*\n` +
        `• _"Cuánto me debe María?"_\n` +
        `• _"Historial de Pedro"_\n\n` +
        `📊 *4. Estado de tu Negocio*\n` +
        `• _"Quiénes me deben?"_ (Lista de deudores)\n` +
        `• _"Antigüedad de deudas"_ (Aging)\n\n` +
        `📈 *5. Dashboard y Reportes Web*\n` +
        `• _"dashboard"_ o _"ver reporte"_ (para tu link privado)\n` +
        `• _"Cuánto cargué hoy?"_ (Reporte del día)\n` +
        `• _"Reporte del mes"_\n\n` +
        `🔔 *6. Recordatorios por WhatsApp*\n` +
        `• _"Recordatorio de pago a María"_ (mensaje directo)\n` +
        `• _"Avisar a todos los deudores"_ (recordatorio masivo)\n\n` +
        `🕒 *7. Recargo por Mora Automático*\n` +
        `• _"Aplicar recargo de 5% a deudas de más de 30 días"_\n` +
        `• Intereses automáticos aplicados en segundos.`
      );
    }

    // Default / Plan FREE
    return sendText(phone,
      `📖 *Guía de Uso de SaldoYa (Plan FREE)* 👋\n\n` +
      `Gestioná tus cuentas corrientes con mensajes simples de WhatsApp:\n\n` +
      `📋 *1. Registrar Deudas (Cargos)*\n` +
      `• _"Anotale 1500 a María por pan"_\n` +
      `• _"Le fié 3000 a Pedro"_\n\n` +
      `💰 *2. Registrar Cobros (Pagos)*\n` +
      `• _"María me pagó 1500"_\n` +
      `• _"Pedro canceló todo"_\n\n` +
      `🔍 *3. Consultar Saldos e Historial*\n` +
      `• _"Cuánto me debe María?"_\n` +
      `• _"Historial de Pedro"_\n\n` +
      `📊 *4. Estado de tu Negocio*\n` +
      `• _"Quiénes me deben?"_ (Lista de deudores)\n` +
      `• _"Antigüedad de deudas"_ (Aging)\n\n` +
      `⚠️ *Límites de tu Plan:*\n` +
      `• Clientes activos: 15 (usados: ${activeCustomersCount}/15)\n` +
      `• Historial: últimos 30 días\n\n` +
      `🚀 *¿Querés reportes web y recordatorios automáticos?*\n` +
      `Escribí: *"quiero el plan pro"*`
    );
  }

  // ── Dashboard link ──
  if (action === 'get_dashboard_link') {
    if (!limits.reports) {
      return sendText(phone, `El dashboard está disponible en el plan Pro. ¿Querés activarlo?`);
    }
    const { generateToken } = require('./dashboard');
    const { token } = await generateToken(tenant.id);
    const url = `${process.env.APP_URL}/dashboard/${token}`;
    return sendText(phone,
      `📊 *Tu dashboard*\n\n${url}\n\n_Válido por 4 horas. Pedí uno nuevo cuando quieras._`
    );
  }

  // ── Upgrade de plan ──
  if (action === 'upgrade_plan') {
    const plan   = params.plan || 'pro';
    const result = await billingSvc.createCheckoutLink(tenant, plan);
    if (result.startsWith('__MANUAL__')) {
      return sendText(phone, `💳 ${result.replace('__MANUAL__', '').trim()}`);
    }
    return sendText(phone,
      `💳 *Plan ${plan.toUpperCase()}*\n\n` +
      `Completá el pago acá:\n${result}\n\n` +
      `Se activa automáticamente al confirmar.`
    );
  }

  // ── Cancelar acción pendiente ──
  if (action === 'cancel_pending_action') {
    clearSession(phone);
    return sendText(phone, '↩️ Acción cancelada.');
  }

  // ── Revertir última transacción ──
  if (action === 'reverse_last_transaction') {
    const last = await getLastTransaction(tenant.id);
    if (!last) return sendText(phone, 'No encontré ningún movimiento reciente para anular.');

    const sign = last.type === 'payment' ? '-' : '+';
    await queryOne(
      `DELETE FROM transactions WHERE id = $1`,
      [last.id]
    );
    return sendText(phone,
      `↩️ *Movimiento anulado*\n\n` +
      `${sign}${ars(last.amount)} de ${last.customer_name} (${last.description || last.type}) fue eliminado.`
    );
  }

  // ── Actualizar última transacción ──
  if (action === 'update_last_transaction') {
    const last = await getLastTransaction(tenant.id);
    if (!last) return sendText(phone, 'No encontré ningún movimiento reciente para corregir.');

    if (params.field === 'amount') {
      await queryOne(
        `UPDATE transactions SET amount = $1 WHERE id = $2`,
        [params.new_value, last.id]
      );
      return sendText(phone,
        `✓ Corregido: el movimiento de ${last.customer_name} cambió de ${ars(last.amount)} a ${ars(params.new_value)}.`
      );
    }
    if (params.field === 'description') {
      await queryOne(
        `UPDATE transactions SET description = $1 WHERE id = $2`,
        [params.new_value, last.id]
      );
      return sendText(phone, `✓ Descripción actualizada en el último movimiento de ${last.customer_name}.`);
    }
    return sendText(phone, 'No pude identificar qué campo corregir.');
  }

  // ── Agregar cliente ──
  if (action === 'add_customer') {
    const total = await customersSvc.count(tenant.id);
    if (total >= limits.maxCustomers) {
      return sendText(phone,
        `⚠️ Llegaste al límite de ${limits.maxCustomers} clientes del plan FREE.\n` +
        `Escribí _"quiero el plan pro"_ para tener clientes ilimitados.`
      );
    }
    const createParams = { ...params };
    if (createParams.phone) {
      createParams.phone = String(createParams.phone).replace(/\D/g, '');
    }
    const c = await customersSvc.create(tenant.id, createParams);
    return sendText(phone, `✅ Cliente *${c.name}* agregado.`);
  }

  // ── Asociar o actualizar teléfono de un cliente ──
  if (action === 'set_customer_phone') {
    const rawPhone = params.phone;
    if (!rawPhone) {
      return sendText(phone, 'Por favor, ingresá un número de teléfono válido.');
    }
    const cleanPhone = String(rawPhone).replace(/\D/g, '');
    if (!cleanPhone) {
      return sendText(phone, 'Por favor, ingresá un número de teléfono válido.');
    }

    let customer = await customersSvc.findByName(tenant.id, params.customer_name);
    if (!customer) {
      const total = await customersSvc.count(tenant.id);
      if (total >= limits.maxCustomers) {
        return sendText(phone,
          `⚠️ No existe "${params.customer_name}" y llegaste al límite de ${limits.maxCustomers} clientes.\n` +
          `Actualizá el plan o usá un cliente existente.`
        );
      }
      customer = await customersSvc.create(tenant.id, { name: params.customer_name, phone: cleanPhone });
      return sendText(phone, `✅ Cliente *${customer.name}* creado con el número de teléfono *${cleanPhone}*.`);
    }

    await customersSvc.updatePhoneByName(tenant.id, customer.name, cleanPhone);
    return sendText(phone, `✅ Teléfono de *${customer.name}* actualizado a *${cleanPhone}*.`);
  }


  // ── Buscar cliente ──
  if (action === 'find_customer') {
    const all     = await customersSvc.list(tenant.id);
    const matches = all.filter(c => c.name.toLowerCase().includes((params.query || '').toLowerCase()));
    if (!matches.length) return sendText(phone, `No encontré ningún cliente con ese nombre.`);
    const list = matches.slice(0, 5).map(c => `• ${c.name} — ${ars(c.balance)}`).join('\n');
    return sendText(phone, `Clientes encontrados:\n\n${list}`);
  }

  // ── Cargar deuda ──
  if (action === 'add_charge') {
    // Validaciones financieras
    if (!params.amount || params.amount <= 0) {
      return sendText(phone, '¿Cuánto querés cargarle?');
    }

    let customer = await customersSvc.findByName(tenant.id, params.customer_name);

    if (!customer) {
      // Llegamos acá si el backend ejecutó igual (confirm ya fue dado)
      const total = await customersSvc.count(tenant.id);
      if (total >= limits.maxCustomers) {
        return sendText(phone,
          `⚠️ No existe "${params.customer_name}" y llegaste al límite de ${limits.maxCustomers} clientes.\n` +
          `Actualizá el plan o usá un cliente existente.`
        );
      }
      customer = await customersSvc.create(tenant.id, { name: params.customer_to_create || params.customer_name });
    }

    await transactionsSvc.addCharge(tenant.id, customer.id, {
      amount: params.amount,
      description: params.description,
    });

    const updated = await customersSvc.getBalance(tenant.id, customer.name);
    setSession(phone, { lastCustomer: customer.name, lastAction: 'charge' });

    return sendText(phone,
      `✓ *${ars(params.amount)} cargados a ${customer.name}*` +
      (params.description ? ` — ${params.description}` : '') +
      `\nSaldo: ${ars(updated.balance)}`
    );
  }

  // ── Registrar pago ──
  if (action === 'add_payment') {
    if (!params.customer_name) return sendText(phone, '¿A qué cliente querés registrarle el pago?');

    const customer = await customersSvc.findByName(tenant.id, params.customer_name);
    if (!customer) return sendText(phone, `No encontré a "${params.customer_name}".`);

    const balanceData = await customersSvc.getBalance(tenant.id, customer.name);
    const currentBalance = Number(balanceData?.balance || 0);

    // Pago total
    let amount = params.amount;
    if (params.full_balance || !amount) {
      if (currentBalance <= 0) {
        return sendText(phone, `${customer.name} ya tiene saldo en cero, no hay deuda pendiente.`);
      }
      amount = currentBalance;
    }

    await transactionsSvc.addPayment(tenant.id, customer.id, {
      amount,
      description: params.description || 'Pago',
    });

    const updated     = await customersSvc.getBalance(tenant.id, customer.name);
    const nuevoSaldo  = Number(updated.balance);
    const saldoMsg    = nuevoSaldo <= 0 ? `🎉 ¡Quedó en cero!` : `Saldo restante: ${ars(nuevoSaldo)}`;

    setSession(phone, { lastCustomer: customer.name, lastAction: 'payment' });

    return sendText(phone,
      `✓ *Pago de ${ars(amount)} registrado — ${customer.name}*\n${saldoMsg}`
    );
  }

  // ── Consultar saldo ──
  if (action === 'get_balance') {
    const data = await customersSvc.getBalance(tenant.id, params.customer_name);
    if (!data) return sendText(phone, `No encontré a "${params.customer_name}".`);

    const days = data.oldest_unpaid_charge_date
      ? Math.floor((Date.now() - new Date(data.oldest_unpaid_charge_date).getTime()) / 86400000)
      : null;

    setSession(phone, { lastCustomer: data.name });

    return sendText(phone,
      `💰 *${data.name}*\n` +
      `Saldo: ${ars(data.balance)}\n` +
      (days !== null ? `Deuda más antigua: hace ${days} días\n` : '') +
      (data.last_payment_date ? `Último pago: ${fmtDate(data.last_payment_date)}` : 'Sin pagos registrados')
    );
  }

  // ── Historial ──
  if (action === 'get_history') {
    let customerId = null;
    if (params.customer_name) {
      const c = await customersSvc.findByName(tenant.id, params.customer_name);
      if (!c) return sendText(phone, `No encontré a "${params.customer_name}".`);
      customerId = c.id;
    }
    const histDays = tenant.plan === 'free' ? Math.min(params.days || 30, 30) : (params.days || null);
    const txs = await transactionsSvc.getHistory(tenant.id, {
      customerId, days: histDays,
      startDate: params.start_date, endDate: params.end_date, limit: 15,
    });
    if (!txs.length) return sendText(phone, 'No hay movimientos en ese período.');

    const lines = txs.map(t => {
      const icon = t.type === 'payment' ? '💰' : '📋';
      const sign = t.type === 'payment' ? '-' : '+';
      return `${icon} ${fmtDate(t.tx_date)} ${sign}${ars(t.amount)} ${t.customer_name}${t.description ? ` — ${t.description}` : ''}`;
    });
    return sendText(phone, `📄 *Historial*\n\n${lines.join('\n')}`);
  }

  // ── Listado de deudores ──
  if (action === 'list_debtors') {
    let customers = await customersSvc.list(tenant.id, { onlyWithBalance: true });
    if (params.min_amount) customers = customers.filter(c => Number(c.balance) >= params.min_amount);
    if (params.sort === 'days') {
      const aged = await customersSvc.listWithAging(tenant.id);
      customers = aged.filter(c => !params.min_amount || Number(c.balance) >= params.min_amount);
    }
    if (!customers.length) return sendText(phone, '✅ No hay deudas pendientes.');
    const lines = customers.slice(0, 15).map((c, i) => `${i + 1}. ${c.name} — ${ars(c.balance)}`);
    const total = customers.reduce((s, c) => s + Number(c.balance), 0);
    return sendText(phone, `📊 *Clientes con deuda*\n\n${lines.join('\n')}\n\nTotal: ${ars(total)}`);
  }

  // ── Antigüedad ──
  if (action === 'get_aging') {
    const aged = await customersSvc.listWithAging(tenant.id);
    if (!aged.length) return sendText(phone, '✅ No hay deudas pendientes.');
    const red    = aged.filter(c => c.days_overdue >= 60);
    const yellow = aged.filter(c => c.days_overdue >= 30 && c.days_overdue < 60);
    const green  = aged.filter(c => c.days_overdue < 30);
    let msg = `🕒 *Antigüedad de deudas*\n\n`;
    if (red.length)    msg += `🔴 *+60 días*\n${red.map(c => `${c.name} ${ars(c.balance)} (${c.days_overdue}d)`).join('\n')}\n\n`;
    if (yellow.length) msg += `🟡 *30–60 días*\n${yellow.map(c => `${c.name} ${ars(c.balance)} (${c.days_overdue}d)`).join('\n')}\n\n`;
    if (green.length)  msg += `🟢 *0–30 días*\n${green.map(c => `${c.name} ${ars(c.balance)}`).join('\n')}`;
    return sendText(phone, msg.trim());
  }

  // ── Reportes ──
  if (action === 'get_report') {
    if (!limits.reports) {
      return sendText(phone, `Los reportes están en el plan Pro. ¿Querés activarlo?`);
    }
    if (params.period === 'today') {
      const r = await transactionsSvc.getDailyReport(tenant.id);
      return sendText(phone,
        `📊 *Hoy*\n\nCargado: ${ars(r.total_charged)} (${r.charge_count})\nCobrado: ${ars(r.total_paid)} (${r.payment_count})\nNeto: ${ars(r.total_charged - r.total_paid)}`
      );
    }
    if (params.period === 'month') {
      const r = await transactionsSvc.getMonthlyReport(tenant.id, params.year, params.month);
      return sendText(phone,
        `📊 *Mes*\n\nCargado: ${ars(r.total_charged)}\nCobrado: ${ars(r.total_paid)}\nDeuda neta: ${ars(r.total_charged - r.total_paid)}` +
        (r.best_payer ? `\nMejor pagador: ${r.best_payer}` : '')
      );
    }
  }

  // ── Recordatorios ──
  if (action === 'send_reminder') {
    if (!limits.reminders) return sendText(phone, `Los recordatorios están en el plan Pro. ¿Querés activarlo?`);
    let targets = await customersSvc.list(tenant.id, { onlyWithBalance: true });
    if (params.customer_name) {
      const c = await customersSvc.getBalance(tenant.id, params.customer_name);
      if (!c) {
        return sendText(phone, `No encontré a "${params.customer_name}".`);
      }
      if (Number(c.balance) <= 0) {
        return sendText(phone, `*${c.name}* no tiene deudas pendientes (saldo: ${ars(c.balance)}).`);
      }
      if (!c.phone) {
        return sendText(phone, `⚠️ *${c.name}* no tiene un número de teléfono registrado en el sistema. Escribí *'el teléfono de ${c.name} es [Número]'* para guardarlo y poder enviarle recordatorios por WhatsApp.`);
      }
      targets = [c];
    }
    if (params.min_amount) targets = targets.filter(c => Number(c.balance) >= params.min_amount);
    if (!targets.length) return sendText(phone, 'No hay clientes para notificar.');

    const validTargets = targets.filter(c => c.phone);
    const invalidTargets = targets.filter(c => !c.phone);

    if (validTargets.length === 0) {
      const names = invalidTargets.map(c => `• ${c.name}`).join('\n');
      return sendText(phone, `⚠️ *Ninguno de los clientes seleccionados tiene teléfono registrado.*\n\nClientes sin teléfono:\n${names}\n\nEscribí *'el teléfono de [Nombre] es [Número]'* para registrarlos.`);
    }

    let sent = 0;
    for (const c of validTargets) {
      try {
        await sendText(
          c.phone,
          `Hola ${c.name.split(' ')[0]}! 👋 Tenés un saldo pendiente de ${ars(c.balance)} con *${tenant.business_name}*. ¡Gracias!`,
          { tenantId: tenant.id, source: 'reminder' }
        );
        sent++;
        await new Promise(r => setTimeout(r, 500));
      } catch {}
    }

    let resultMsg = `✅ Recordatorios enviados a ${sent} de ${validTargets.length} clientes con teléfono.`;
    if (invalidTargets.length > 0) {
      const names = invalidTargets.map(c => `• ${c.name}`).join('\n');
      resultMsg += `\n\n⚠️ *Los siguientes clientes no tienen teléfono registrado y fueron omitidos:*\n${names}\n\nPodés registrar sus números escribiendo *'el teléfono de [Nombre] es [Número]'*.`;
    }
    return sendText(phone, resultMsg);
  }

  // ── Interés por mora ──
  if (action === 'apply_interest') {
    if (!limits.interest) return sendText(phone, `El interés por mora está en el plan Business.`);
    const aged     = await customersSvc.listWithAging(tenant.id);
    const eligible = aged.filter(c => c.days_overdue >= (params.min_days || 30) && Number(c.balance) > 0);
    if (!eligible.length) return sendText(phone, 'No hay clientes que cumplan los criterios.');
    const rate = params.rate / 100;
    let applied = 0;
    for (const c of eligible) {
      const interest = Math.round(Number(c.balance) * rate);
      if (interest <= 0) continue;
      await transactionsSvc.addInterest(tenant.id, c.customer_id, { amount: interest, rate: params.rate });
      applied++;
    }
    return sendText(phone, `✅ Recargo del ${params.rate}% aplicado a ${applied} clientes.`);
  }

  // Fallback
  return sendText(phone, responseText || '¿Podés reformular la consulta?');
}

// ─── Handler principal ────────────────────────────────────────
async function handleMessage(phone, message) {
  try {
    await sendTyping(phone);

    // Buscar o crear tenant
    let tenant = await tenantsSvc.findByPhone(phone);
    if (!tenant) {
      tenant = await tenantsSvc.create(phone);
      return sendText(phone,
        `¡Hola! 👋 Soy *SaldoYa*, tu asistente para gestionar cuentas corrientes por WhatsApp.\n\n` +
        `Para empezar, ¿cuál es tu nombre?`
      );
    }

    if (tenant.onboarding_step) {
      return handleOnboarding(tenant, message, phone);
    }

    // ── Chequear confirmación pendiente ──
    const session = getSession(phone);
    const trimmed = message.trim().toLowerCase();

    if (session.pendingAction || session.pendingActions) {
      const yesWords = ['si', 'sí', 'yes', 'dale', 'confirmo', 'ok', 'hacelo', 'va'];
      const noWords  = ['no', 'cancelá', 'cancela', 'olvidá', 'olvida', 'nope'];
      const numMatch = trimmed.match(/^(\d+)$|^(primero|segundo|tercero)$/);

      // Selección de opción numérica (para lista de clientes ambiguos)
      if (numMatch && session.pendingOptions) {
        const idx = numMatch[1] ? parseInt(numMatch[1]) - 1
          : ['primero','segundo','tercero'].indexOf(trimmed);
        const chosen = session.pendingOptions[idx];
        if (chosen) {
          const actions = session.pendingActions || (session.pendingAction ? [session.pendingAction] : []);
          setSession(phone, { pendingAction: null, pendingActions: null, pendingOptions: null, lastCustomer: chosen.name });
          
          let lastRes = null;
          for (let i = 0; i < actions.length; i++) {
            const act = actions[i];
            const resolvedParams = { ...act.params };
            if (resolvedParams.customer_name) {
              resolvedParams.customer_name = chosen.name;
            }
            lastRes = await executeAction(tenant, act.action, resolvedParams, act.responseText || '', phone);
            if (i < actions.length - 1) {
              await new Promise(r => setTimeout(r, 600));
            }
          }
          return lastRes;
        }
      }

      if (yesWords.some(w => trimmed.includes(w))) {
        const actions = session.pendingActions || (session.pendingAction ? [session.pendingAction] : []);
        setSession(phone, { pendingAction: null, pendingActions: null, pendingOptions: null });
        
        let lastRes = null;
        for (let i = 0; i < actions.length; i++) {
          const act = actions[i];
          lastRes = await executeAction(tenant, act.action, act.params, act.responseText || '', phone);
          if (i < actions.length - 1) {
            await new Promise(r => setTimeout(r, 600));
          }
        }
        return lastRes;
      }

      if (noWords.some(w => trimmed.includes(w))) {
        setSession(phone, { pendingAction: null, pendingActions: null, pendingOptions: null });
        return sendText(phone, '↩️ Acción cancelada.');
      }
      // Si no es ni sí ni no, continuar procesando como mensaje nuevo
    }

    // ── Procesar con IA ──
    const limits       = tenantsSvc.getLimits(tenant.plan);
    const customers    = await customersSvc.list(tenant.id);
    const totalBalance = await transactionsSvc.getTotalBalance(tenant.id);

    const aiResult = await aiSvc.processMessage({
      tenant, customers, totalBalance, limits,
      userMessage: message,
    });

    const actions = aiResult.actions || [];
    const firstAction = actions[0] || { action: 'none', params: {}, requires_confirmation: false };
    const action = firstAction.action;
    const params = firstAction.params || {};
    const confidence = aiResult.confidence ?? 1;
    const response = aiResult.response;

    const requiresConfirmation = actions.some(a => a.requires_confirmation);

    // ── Si el modelo pide confirmación → guardar en sesión y responder ──
    if (requiresConfirmation) {
      setSession(phone, {
        pendingActions: actions,
      });
      return sendText(phone, response);
    }

    // ── Si hay múltiples coincidencias (action: none + response con lista) → guardar opciones ──
    if (action === 'none' && response.match(/^(Encontré|Hay)\s+\w+\s+\w+:/i)) {
      // El LLM listó opciones — parsear y guardar para resolución por número
      const optionLines = response.split('\n').filter(l => /^\d+\./.test(l));
      if (optionLines.length > 1) {
        const pendingOptions = optionLines.map(l => {
          const nameMatch = l.match(/^\d+\.\s+(.+?)\s+\(saldo/);
          return nameMatch ? { name: nameMatch[1] } : null;
        }).filter(Boolean);
        if (pendingOptions.length) {
          setSession(phone, {
            pendingOptions,
            pendingAction: { action: params._pending_action || 'get_balance', params },
          });
        }
      }
      return sendText(phone, response);
    }

    // ── Confidence bajo → loguear pero continuar ──
    if (confidence < 0.6) {
      console.warn(`[Bot] Confidence bajo (${confidence}) para mensaje de ${phone}: "${message}"`);
    }

    // Guardar último cliente para contexto si hay alguno en las acciones
    for (const act of actions) {
      if (act.params?.customer_name) {
        setSession(phone, { lastCustomer: act.params.customer_name });
      }
    }

    // Ejecutar todas las acciones secuencialmente
    let lastResult = null;
    for (let i = 0; i < actions.length; i++) {
      const act = actions[i];
      const responseText = (i === actions.length - 1) ? response : '';
      lastResult = await executeAction(tenant, act.action, act.params || {}, responseText, phone, confidence);
      if (i < actions.length - 1) {
        await new Promise(r => setTimeout(r, 600));
      }
    }
    return lastResult;

  } catch (err) {
    console.error(`[Bot] Error manejando mensaje de ${phone}:`, err);
    try { await sendText(phone, '⚠️ Ocurrió un error inesperado. Intentá de nuevo.'); } catch {}
  }
}

module.exports = { handleMessage };
