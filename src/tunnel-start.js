const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
require('dotenv').config();

const PORT = Number(process.env.PORT || 3000);

function findCloudflared() {
  const candidates = [
    'cloudflared',
    'C:\\Program Files (x86)\\cloudflared\\cloudflared.exe',
    'C:\\Program Files\\cloudflared\\cloudflared.exe',
  ];
  for (const c of candidates) {
    if (c === 'cloudflared') continue;
    if (fs.existsSync(c)) return c;
  }
  return 'cloudflared';
}

if (process.env.WEBAPP_URL) {
  console.log(`[Launcher] Используется WEBAPP_URL из .env: ${process.env.WEBAPP_URL}`);
  require('./index');
} else {
  const cfBin = findCloudflared();
  console.log('[Launcher] Запуск Cloudflare Tunnel для Mini App...');

  const cf = spawn(cfBin, ['tunnel', '--url', `http://localhost:${PORT}`, '--no-autoupdate'], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let started = false;
  const urlRegex = /https:\/\/[a-zA-Z0-9-]+\.trycloudflare\.com/;

  function handleOutput(chunk) {
    const text = chunk.toString('utf8');
    const match = text.match(urlRegex);
    if (match && !started) {
      started = true;
      const tunnelUrl = match[0];
      process.env.WEBAPP_URL = tunnelUrl;
      console.log('============================================================');
      console.log(`[Tunnel] Mini App HTTPS URL: ${tunnelUrl}`);
      console.log('[Tunnel] Бот автоматически поставит эту ссылку в кнопку меню!');
      console.log('============================================================');
      require('./index');
    }
  }

  cf.stdout.on('data', handleOutput);
  cf.stderr.on('data', handleOutput);

  cf.on('error', (err) => {
    console.error('[Tunnel] Не удалось запустить cloudflared:', err.message);
    console.log('[Launcher] Запускаю бота без туннеля...');
    if (!started) {
      started = true;
      require('./index');
    }
  });

  cf.on('exit', (code) => {
    if (!started) {
      console.error(`[Tunnel] cloudflared завершился с кодом ${code}`);
      process.exit(code || 1);
    }
  });

  const cleanup = () => {
    try {
      cf.kill();
    } catch {}
    process.exit(0);
  };
  process.on('SIGINT', cleanup);
  process.on('SIGTERM', cleanup);
}
