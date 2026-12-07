require('dotenv').config();

const config = require('./config');
const { Store } = require('./store');
const { createBot } = require('./bot');
const { createServer } = require('./server');

async function main() {
  const store = new Store();
  await store.init();
  const botService = createBot(store);
  const app = createServer(store, botService);

  app.listen(config.PORT, () => {
    console.log(`[Server] Mini App сервер запущен на http://localhost:${config.PORT}`);
    if (config.WEBAPP_URL) {
      console.log(`[Server] WEBAPP_URL: ${config.WEBAPP_URL}`);
    }
    if (config.OWNER_IDS.length === 0) {
      console.warn('[Config] Внимание: OWNER_IDS пуст! Укажите свой Telegram ID в src/config.js или .env');
    }
  });

  await botService.start();
}

main().catch((err) => {
  console.error('[Fatal]', err);
  process.exit(1);
});
