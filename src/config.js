const path = require('path');

// ============================================================
// ВПИШИТЕ СЮДА TELEGRAM ID ОВНЕРОВ (уровень Owner)
// Узнать свой ID можно через @userinfobot или команду /myid в боте
// ============================================================
const CODE_OWNER_IDS = [
  8676182979,
];

function parseEnvOwnerIds(raw) {
  if (!raw) return [];
  return String(raw)
    .split(',')
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isSafeInteger(n) && n > 0);
}

const OWNER_IDS = Array.from(
  new Set([
    ...CODE_OWNER_IDS.map(Number).filter((n) => Number.isSafeInteger(n) && n > 0),
    ...parseEnvOwnerIds(process.env.OWNER_IDS),
  ])
);

module.exports = {
  BOT_TOKEN: process.env.BOT_TOKEN || '',
  PORT: Number(process.env.PORT || 3000),
  WEBAPP_URL: (process.env.WEBAPP_URL || '').replace(/\/+$/, ''),
  DATABASE_URL: process.env.DATABASE_URL || '',
  OWNER_IDS,
  ALLOW_DEV_AUTH: process.env.ALLOW_DEV_AUTH === 'true',
  DATA_DIR: path.join(__dirname, '..', 'data'),
  DB_FILE: path.join(__dirname, '..', 'data', 'db.json'),
};
