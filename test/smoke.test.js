const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');

const config = require('../src/config');
const { Store } = require('../src/store');
const { verifyTelegramInitData } = require('../src/auth');
const { evaluateApplication } = require('../src/ai');
const { createServer } = require('../src/server');

function makeTempDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skye-test-'));
  return path.join(dir, 'db.json');
}

function buildSignedInitData(userObj, botToken) {
  const params = new URLSearchParams();
  params.set('auth_date', String(Math.floor(Date.now() / 1000)));
  params.set('user', JSON.stringify(userObj));

  const entries = Array.from(params.entries()).sort((a, b) => a[0].localeCompare(b[0]));
  const checkStr = entries.map(([k, v]) => `${k}=${v}`).join('\n');
  const secretKey = crypto.createHmac('sha256', 'WebAppData').update(botToken).digest();
  const hash = crypto.createHmac('sha256', secretKey).update(checkStr).digest('hex');
  params.set('hash', hash);
  return params.toString();
}

test('Store initializes default Clan and Media categories matching screenshots', () => {
  const store = new Store(makeTempDb());
  const cats = store.getCategories();
  assert.equal(cats.length, 2);
  assert.equal(cats[0].id, 'clan');
  assert.equal(cats[0].questions.length, 5);
  assert.equal(cats[1].id, 'media');
  assert.equal(cats[1].questions.length, 5);
  assert.equal(cats[1].questions[0].label, 'Ваш никнейм и возраст');
});

test('Store supports adding/closing/deleting categories and questions', () => {
  const store = new Store(makeTempDb());
  const newCat = store.addCategory({ title: 'Дизайнер' });
  assert.equal(newCat.status, 'open');

  const q = store.addQuestion(newCat.id, { label: 'Портфолио', type: 'short', required: true });
  assert.equal(store.getCategory(newCat.id).questions.length, 1);

  store.updateCategory(newCat.id, { status: 'closed', closedMessage: 'Пауза' });
  assert.throws(
    () =>
      store.createApplication({
        categoryId: newCat.id,
        user: { id: 100, first_name: 'Test' },
        answers: [{ questionId: q.id, value: 'https://behance.net/test' }],
      }),
    /Пауза/
  );

  assert.equal(store.deleteQuestion(newCat.id, q.id), true);
  assert.equal(store.deleteCategory(newCat.id), true);
});

test('Telegram WebApp initData signature verification works and rejects tampering', () => {
  const token = '12345:TEST_TOKEN';
  const initData = buildSignedInitData({ id: 777, first_name: 'Skye' }, token);
  const ok = verifyTelegramInitData(initData, token);
  assert.equal(ok.user.id, 777);

  const tampered = initData.replace('777', '888');
  assert.equal(verifyTelegramInitData(tampered, token), null);
});

test('AI evaluator works with custom OpenAI-compatible server', async () => {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        choices: [
          {
            message: {
              content: JSON.stringify({
                decision: 'accept',
                confidence: 92,
                reason: 'Адекватная анкета и хороший онлайн.',
              }),
            },
          },
        ],
      })
    );
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;

  try {
    const result = await evaluateApplication(
      {
        enabled: true,
        baseUrl: `http://127.0.0.1:${port}/v1`,
        apiKey: 'test-key',
        model: 'custom-model',
        systemPrompt: 'Evaluate',
      },
      {
        categoryTitle: 'В клан',
        firstName: 'Player',
        username: 'player1',
        userId: 555,
        answers: [{ label: 'Возраст', value: '17' }],
      }
    );
    assert.equal(result.decision, 'accept');
    assert.equal(result.confidence, 92);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('Server API enforces roles, processes AI auto_decide, and handles tickets', async () => {
  const prevOwners = [...config.OWNER_IDS];
  const prevToken = config.BOT_TOKEN;
  config.OWNER_IDS.splice(0, config.OWNER_IDS.length, 9001);
  config.BOT_TOKEN = '99999:UNIT_TEST_TOKEN';

  const store = new Store(makeTempDb());
  const notifications = [];
  const mockBot = {
    notifyNewApplication: async (a) => notifications.push(['new_app', a.id, a.status]),
    notifyApplicationDecision: async (a, actor) => notifications.push(['decision', a.id, actor]),
    notifyNewTicket: async (t) => notifications.push(['new_ticket', t.id]),
    notifyTicketReply: async (t, m) => notifications.push(['ticket_reply', t.id, m.senderRole]),
  };

  // Mock AI server
  const aiServer = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        choices: [
          {
            message: {
              content: '{"decision":"accept","confidence":95,"reason":"Отличный кандидат"}',
            },
          },
        ],
      })
    );
  });
  await new Promise((r) => aiServer.listen(0, '127.0.0.1', r));
  const aiPort = aiServer.address().port;

  const app = createServer(store, mockBot);
  const apiServer = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const apiPort = apiServer.address().port;

  const ownerHeader = buildSignedInitData({ id: 9001, first_name: 'Owner' }, config.BOT_TOKEN);
  const userHeader = buildSignedInitData({ id: 1002, first_name: 'Applicant' }, config.BOT_TOKEN);

  async function call(p, method, header, body) {
    const r = await fetch(`http://127.0.0.1:${apiPort}${p}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        'x-telegram-init-data': header,
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: r.status, data: await r.json() };
  }

  try {
    // Non-owner cannot access owner AI settings
    const denied = await call('/api/owner/ai', 'GET', userHeader);
    assert.equal(denied.status, 403);

    // Owner configures AI auto_decide
    const aiSave = await call('/api/owner/ai', 'PUT', ownerHeader, {
      enabled: true,
      mode: 'auto_decide',
      baseUrl: `http://127.0.0.1:${aiPort}/v1`,
      apiKey: 'secret',
      model: 'test-model',
    });
    assert.equal(aiSave.status, 200);
    assert.equal(aiSave.data.aiSettings.mode, 'auto_decide');

    // User submits clan application -> AI auto-accepts
    const appRes = await call('/api/applications', 'POST', userHeader, {
      categoryId: 'clan',
      answers: [
        { questionId: 'q_clan_1', value: 'Alex / SkyeAlex' },
        { questionId: 'q_clan_2', value: '17' },
        { questionId: 'q_clan_3', value: '4 часа' },
        { questionId: 'q_clan_4', value: 'Из TikTok' },
        { questionId: 'q_clan_5', value: 'Нет' },
      ],
    });
    assert.equal(appRes.status, 201);
    assert.equal(appRes.data.application.status, 'accepted');
    assert.equal(appRes.data.application.reviewedBy, 'AI');

    // User creates ticket and owner replies
    const tRes = await call('/api/tickets', 'POST', userHeader, {
      subject: 'Вопрос',
      message: 'Когда обзвон?',
    });
    assert.equal(tRes.status, 201);
    const tid = tRes.data.ticket.id;

    const replyRes = await call(`/api/tickets/${tid}/messages`, 'POST', ownerHeader, {
      text: 'Сегодня в 18:00',
    });
    assert.equal(replyRes.status, 200);
    assert.equal(replyRes.data.ticket.messages.length, 2);
    assert.ok(notifications.some((n) => n[0] === 'decision' && n[2] === 'AI'));
    assert.ok(notifications.some((n) => n[0] === 'ticket_reply' && n[2] === 'owner'));
  } finally {
    config.OWNER_IDS.splice(0, config.OWNER_IDS.length, ...prevOwners);
    config.BOT_TOKEN = prevToken;
    await new Promise((r) => apiServer.close(r));
    await new Promise((r) => aiServer.close(r));
  }
});
