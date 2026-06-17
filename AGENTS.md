# AGENTS.md — Instrucciones de infraestructura para SaldoYa

Este archivo contiene todas las tareas de infraestructura e instalación que debe
ejecutar el agente (Codex). Seguir el orden exacto. Antes de ejecutar cada bloque,
verificar que el paso anterior haya terminado sin errores.

**Entorno del servidor:**
- OS: Ubuntu (EC2 AWS)
- Web server: Apache2 (activo)
- Node.js: instalado
- PostgreSQL: instalado y corriendo localmente
- Docker: instalado (n8n corre en Docker)
- n8n: corriendo en Docker (no tocar, no modificar)
- El proyecto SaldoYa ya está en `/var/www/html/saldoya/`

**Placeholders — el agente debe usar estos valores literalmente y NO inventar otros:**
- Dominio del bot: `BOT_DOMAIN` → reemplazar con el subdominio real (ej: `bot.tudominio.com`)
- Puerto de la app: `3000` (fijo, no cambiar)
- Puerto de n8n en Docker: verificar con `docker ps` antes de configurar Apache

---

## PASO 1 — Verificar el entorno

Ejecutar los siguientes comandos y reportar la salida antes de continuar:

```bash
node --version          # debe ser >= 18
npm --version
psql --version
apache2 -v
docker ps               # anotar el puerto publicado de n8n (columna PORTS)
pm2 --version || echo "PM2 no instalado"
```

Si PM2 no está instalado, instalarlo:

```bash
npm install -g pm2 --prefix ~/.local
# Si ~/.local/bin no está en PATH, agregarlo:
echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.bashrc
source ~/.bashrc
```

---

## PASO 2 — Crear base de datos PostgreSQL

```bash
sudo -u postgres psql <<'SQL'
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'saldoya_user') THEN
    CREATE USER saldoya_user WITH PASSWORD 'CAMBIAR_PASSWORD_AQUI';
  END IF;
END$$;
SQL

sudo -u postgres psql <<'SQL'
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_database WHERE datname = 'saldoya') THEN
    CREATE DATABASE saldoya OWNER saldoya_user;
  END IF;
END$$;
SQL

sudo -u postgres psql -c "GRANT ALL PRIVILEGES ON DATABASE saldoya TO saldoya_user;"
```

Aplicar el schema:

```bash
psql -h localhost -U saldoya_user -d saldoya -f /var/www/html/saldoya/db/schema.sql
```

Verificar que las tablas existen:

```bash
psql -h localhost -U saldoya_user -d saldoya -c "\dt"
# Debe listar: tenants, customers, transactions, messages
```

---

## PASO 3 — Instalar dependencias de Node.js

```bash
cd /var/www/html/saldoya
npm install
```

Verificar que no hubo errores y que `node_modules/` existe.

---

## PASO 4 — Crear archivo de variables de entorno

Crear el archivo `/var/www/html/saldoya/.env` con el siguiente contenido.
**No inventar valores. Usar exactamente los placeholders indicados** — el dueño
los completará después.

```bash
cat > /var/www/html/saldoya/.env << 'EOF'
# ─── Servidor ───────────────────────────────────────────────
PORT=3000
NODE_ENV=production

# ─── Base de datos ──────────────────────────────────────────
DB_HOST=localhost
DB_PORT=5432
DB_NAME=saldoya
DB_USER=saldoya_user
DB_PASSWORD=CAMBIAR_PASSWORD_AQUI

# ─── WaSender API ───────────────────────────────────────────
# Completar con el API Key de la sesión conectada en WaSender Dashboard
WASENDER_API_KEY=PENDIENTE
WASENDER_BASE_URL=https://wasenderapi.com/api

# ─── OpenAI ─────────────────────────────────────────────────
# Completar con la API Key de OpenAI
OPENAI_API_KEY=PENDIENTE

# ─── MercadoPago ────────────────────────────────────────────
# Completar cuando esté disponible
# MP_ACCESS_TOKEN=PENDIENTE

# ─── App ────────────────────────────────────────────────────
APP_URL=https://BOT_DOMAIN
BOT_PHONE=PENDIENTE

# ─── Precios de planes (ARS) ─────────────────────────────────
PRICE_PRO_ARS=7000
PRICE_BUSINESS_ARS=12000
EOF
```

Asegurar permisos seguros del archivo:

```bash
chmod 600 /var/www/html/saldoya/.env
```

---

## PASO 5 — Configurar PM2 para arrancar la app

```bash
cd /var/www/html/saldoya

# Crear configuración de PM2
cat > ecosystem.config.js << 'EOF'
module.exports = {
  apps: [{
    name: 'saldoya',
    script: 'src/index.js',
    cwd: '/var/www/html/saldoya',
    instances: 1,
    autorestart: true,
    watch: false,
    max_memory_restart: '300M',
    env_file: '/var/www/html/saldoya/.env',
    log_date_format: 'YYYY-MM-DD HH:mm:ss',
    error_file: '/var/www/html/saldoya/logs/error.log',
    out_file: '/var/www/html/saldoya/logs/out.log',
  }]
};
EOF

# Crear directorio de logs
mkdir -p /var/www/html/saldoya/logs

# Arrancar con PM2
pm2 start ecosystem.config.js

# Verificar que está corriendo
pm2 status saldoya
```

La app intentará conectarse a la DB. Verificar los logs:

```bash
pm2 logs saldoya --lines 20
```

Si aparece `[DB] Conexión OK` y `SaldoYa corriendo en puerto 3000`, el paso fue exitoso.
Si aparece error de DB, revisar que el password en `.env` coincida con el creado en el PASO 2.

---

## PASO 6 — Configurar Apache2 como reverse proxy

Primero verificar que los módulos necesarios están habilitados:

```bash
sudo a2enmod proxy proxy_http proxy_wstunnel headers rewrite ssl
sudo systemctl reload apache2
```

Verificar qué puerto usa n8n en Docker (del PASO 1). El VirtualHost de n8n
**no debe tocarse**. Solo agregar un nuevo VirtualHost para SaldoYa.

Crear el VirtualHost para el bot:

```bash
sudo tee /etc/apache2/sites-available/saldoya.conf << 'EOF'
<VirtualHost *:80>
    ServerName BOT_DOMAIN
    RewriteEngine On
    RewriteRule ^(.*)$ https://%{HTTP_HOST}$1 [R=301,L]
</VirtualHost>

<VirtualHost *:443>
    ServerName BOT_DOMAIN

    SSLEngine on
    # Ajustar estas rutas al certificado SSL existente del servidor
    # Si usás Let's Encrypt:
    SSLCertificateFile    /etc/letsencrypt/live/BOT_DOMAIN/fullchain.pem
    SSLCertificateKeyFile /etc/letsencrypt/live/BOT_DOMAIN/privkey.pem

    ProxyPreserveHost On
    ProxyPass        / http://127.0.0.1:3000/
    ProxyPassReverse / http://127.0.0.1:3000/

    RequestHeader set X-Forwarded-Proto "https"
    RequestHeader set X-Forwarded-For "%{REMOTE_ADDR}s"

    ErrorLog  /var/log/apache2/saldoya-error.log
    CustomLog /var/log/apache2/saldoya-access.log combined
</VirtualHost>
EOF
```

Habilitar el sitio y verificar la configuración:

```bash
sudo a2ensite saldoya.conf
sudo apache2ctl configtest
# Debe decir: Syntax OK
```

**IMPORTANTE — SSL:** Antes de recargar Apache, verificar si el certificado SSL para
`BOT_DOMAIN` ya existe:

```bash
sudo ls /etc/letsencrypt/live/
```

Si el subdominio del bot **no tiene certificado propio**, generarlo:

```bash
sudo certbot --apache -d BOT_DOMAIN --non-interactive --agree-tos -m admin@BOT_DOMAIN
```

Si Certbot no está instalado:

```bash
sudo apt-get install -y certbot python3-certbot-apache
sudo certbot --apache -d BOT_DOMAIN --non-interactive --agree-tos -m admin@BOT_DOMAIN
```

Después de resolver el SSL, recargar Apache:

```bash
sudo systemctl reload apache2
```

---

## PASO 7 — Configurar PM2 para arrancar al reiniciar el servidor

```bash
pm2 startup systemd -u ubuntu --hp /home/ubuntu
# Copiar y ejecutar el comando que PM2 imprime en pantalla (empieza con sudo env ...)

pm2 save
```

---

## PASO 8 — Verificaciones finales

```bash
# 1. La app responde localmente
curl http://localhost:3000/health
# Esperado: {"status":"ok","time":"..."}

# 2. La app responde por HTTPS (reemplazar BOT_DOMAIN con el dominio real)
curl https://BOT_DOMAIN/health
# Esperado: {"status":"ok","time":"..."}

# 3. PM2 muestra la app como "online"
pm2 status

# 4. Apache no tiene errores
sudo tail -20 /var/log/apache2/saldoya-error.log

# 5. n8n sigue corriendo (no fue afectado)
docker ps | grep n8n
```

---

## PASO 9 — Configurar el firewall (si UFW está activo)

```bash
sudo ufw status
```

Si UFW está activo, asegurarse de que los puertos necesarios estén abiertos.
**No exponer el puerto 3000 directamente** — el tráfico debe pasar por Apache:

```bash
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
# El puerto 3000 NO debe abrirse al exterior
sudo ufw deny 3000/tcp
sudo ufw reload
```

---

## PASO 10 — Reporte final

Al terminar, reportar:

1. Resultado de `pm2 status`
2. Resultado de `curl http://localhost:3000/health`
3. Si el certificado SSL se generó correctamente o si ya existía
4. Cualquier error que no se haya podido resolver automáticamente
5. Confirmar que `docker ps` sigue mostrando n8n corriendo

---

## Lo que el agente NO debe hacer

- No modificar ningún contenedor Docker existente ni el `docker-compose.yml` de n8n
- No cambiar los VirtualHosts de Apache existentes (solo agregar el nuevo)
- No cambiar el password de `saldoya_user` una vez creado
- No completar los valores `PENDIENTE` del `.env` — esos los carga el dueño
- No abrir el puerto 3000 en el firewall ni en los Security Groups de AWS
- No ejecutar `npm install` con `sudo`

---

## Notas adicionales para el agente

- Si algún comando falla por permisos, intentar con `sudo` solo cuando sea necesario
  (comandos de sistema: apt, apache2, ufw, certbot). Node/npm nunca con sudo.
- Si `pm2` no está en PATH, usar `~/.local/bin/pm2`
- El archivo `.env` tiene variables `PENDIENTE` — la app va a arrancar igual pero
  fallará al intentar conectarse a WaSender o OpenAI hasta que se completen.
  Esto es esperado y correcto para esta etapa.
