# SaldoYa

Bot de WhatsApp para gestion de cuentas corrientes con:

- Webhook de WaSender
- Integracion con OpenAI
- Cobros con MercadoPago
- Dashboard por tenant
- Panel de superadmin

## Requisitos

- Node.js 18+
- PostgreSQL
- PM2 para produccion
- Apache o proxy equivalente delante del puerto `3000`

## Instalacion local

1. Copiar `.env.example` a `.env`
2. Completar credenciales reales
3. Crear la base `saldoya`
4. Ejecutar:

```bash
npm install
psql -h localhost -U saldoya_user -d saldoya -f db/schema.sql
psql -h localhost -U saldoya_user -d saldoya -f db/add_dashboard_tokens.sql
npm start
```

## Produccion

PM2 usa [ecosystem.config.js](./ecosystem.config.js) y espera:

- codigo en `/var/www/html/saldoya`
- `.env` en la raiz
- logs en `logs/`

Arranque:

```bash
pm2 start ecosystem.config.js
pm2 save
```

## Estado del repo recuperado

Este directorio fue reconstruido desde un snapshot `tar.gz` del EC2 anterior.
No se recupero el historial Git original. El repo local queda preparado para
subirse a GitHub como una nueva raiz versionada.
