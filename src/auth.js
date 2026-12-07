const crypto = require('crypto');
const config = require('./config');

/**
 * Verifies Telegram WebApp initData signature using BOT_TOKEN.
 * Spec: https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app
 */
function verifyTelegramInitData(initDataRaw, botToken = config.BOT_TOKEN) {
  if (!initDataRaw || !botToken) {
    return null;
  }

  const params = new URLSearchParams(initDataRaw);
  const hash = params.get('hash');
  if (!hash) return null;

  const entries = [];
  for (const [key, value] of params.entries()) {
    if (key !== 'hash') {
      entries.push([key, value]);
    }
  }
  entries.sort((a, b) => a[0].localeCompare(b[0]));
  const dataCheckString = entries.map(([k, v]) => `${k}=${v}`).join('\n');

  const secretKey = crypto
    .createHmac('sha256', 'WebAppData')
    .update(botToken)
    .digest();

  const computedHash = crypto
    .createHmac('sha256', secretKey)
    .update(dataCheckString)
    .digest('hex');

  const hashBuf = Buffer.from(hash, 'hex');
  const computedBuf = Buffer.from(computedHash, 'hex');
  if (hashBuf.length !== computedBuf.length || !crypto.timingSafeEqual(hashBuf, computedBuf)) {
    return null;
  }

  const userJson = params.get('user');
  if (!userJson) return null;

  try {
    const user = JSON.parse(userJson);
    if (!user || !user.id) return null;
    return {
      user,
      authDate: Number(params.get('auth_date') || 0),
    };
  } catch {
    return null;
  }
}

function createAuthMiddleware(store) {
  return (req, res, next) => {
    const initData = req.headers['x-telegram-init-data'] || '';
    const verified = verifyTelegramInitData(initData);

    if (verified) {
      req.tgUser = verified.user;
      req.role = store.getRole(verified.user.id);
      return next();
    }

    // Optional dev mode for local browser testing without Telegram client
    if (config.ALLOW_DEV_AUTH && req.headers['x-dev-user-id']) {
      const devId = Number(req.headers['x-dev-user-id']);
      if (Number.isSafeInteger(devId) && devId > 0) {
        req.tgUser = {
          id: devId,
          first_name: 'DevUser',
          username: 'dev_user',
        };
        req.role = store.getRole(devId);
        return next();
      }
    }

    return res.status(401).json({
      error: 'Требуется авторизация через Telegram Mini App',
    });
  };
}

function requireRole(minRole) {
  const rank = { user: 0, admin: 1, owner: 2 };
  return (req, res, next) => {
    const userRank = rank[req.role] ?? 0;
    const needRank = rank[minRole] ?? 0;
    if (userRank < needRank) {
      return res.status(403).json({
        error: minRole === 'owner' ? 'Доступно только Owner' : 'Доступно только администраторам',
      });
    }
    return next();
  };
}

module.exports = {
  verifyTelegramInitData,
  createAuthMiddleware,
  requireRole,
};
