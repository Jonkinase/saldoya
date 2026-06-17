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
