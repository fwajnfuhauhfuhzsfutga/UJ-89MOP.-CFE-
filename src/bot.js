const { Bot, InlineKeyboard } = require('grammy');
const config = require('./config');

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function formatUserRef(user) {
  const name = escapeHtml(user.firstName || 'Пользователь');
  const handle = user.username ? ` (@${escapeHtml(user.username)})` : '';
  return `${name}${handle} [<code>${user.userId}</code>]`;
}

function formatApplicationMessage(app) {
  const lines = [
    `📋 <b>Новая заявка: ${escapeHtml(app.categoryTitle)}</b>`,
    `👤 Кандидат: ${formatUserRef(app)}`,
    `🆔 ID: <code>${escapeHtml(app.id)}</code>`,
    '',
  ];

  for (const ans of app.answers) {
    lines.push(`<b>${escapeHtml(ans.label)}</b>`);
    lines.push(`${escapeHtml(ans.value || '—')}`);
    lines.push('');
  }

  if (app.aiEvaluation) {
    const ai = app.aiEvaluation;
    const verdictMap = {
      accept: '✅ Рекомендует принять',
      reject: '❌ Рекомендует отклонить',
      review: '⚠️ Требует ручной проверки',
    };
    lines.push(`🤖 <b>Оценка ИИ:</b> ${verdictMap[ai.decision] || ai.decision} (${ai.confidence}%)`);
    lines.push(`💬 <i>${escapeHtml(ai.reason)}</i>`);
    lines.push('');
  }

  if (app.status === 'accepted') {
    lines.push(`🟢 <b>Статус: Принята</b> (${escapeHtml(app.reviewedBy || 'Staff')})`);
  } else if (app.status === 'rejected') {
    lines.push(`🔴 <b>Статус: Отклонена</b> (${escapeHtml(app.reviewedBy || 'Staff')})`);
  } else {
    lines.push('🟡 <b>Статус: Ожидает решения</b>');
  }

  return lines.join('\n');
}

function createBot(store) {
  if (!config.BOT_TOKEN) {
    console.warn('[Bot] BOT_TOKEN не задан. Telegram-бот отключён (работает только веб-сервер).');
    return {
      bot: null,
      start: async () => {},
      notifyNewApplication: async () => {},
      notifyApplicationDecision: async () => {},
      notifyNewTicket: async () => {},
      notifyTicketReply: async () => {},
    };
  }

  const bot = new Bot(config.BOT_TOKEN);

  async function safeSend(chatId, text, extra = {}) {
    try {
      return await bot.api.sendMessage(chatId, text, {
        parse_mode: 'HTML',
        ...extra,
      });
    } catch (err) {
      console.warn(`[Bot] Не удалось отправить сообщение ${chatId}:`, err.message);
      return null;
    }
  }

  function buildMainKeyboard() {
    const kb = new InlineKeyboard();
    if (config.WEBAPP_URL) {
      kb.webApp('🚀 Открыть Skye clnx Mini App', config.WEBAPP_URL);
    }
    return kb;
  }

  // /start
  bot.command('start', async (ctx) => {
    const userId = ctx.from?.id;
    const role = store.getRole(userId);
    const roleBadge =
      role === 'owner'
        ? '👑 Ваша роль: <b>Owner</b>'
        : role === 'admin'
          ? '🛡 Ваша роль: <b>Admin</b>'
          : '👋 Добро пожаловать!';

    const lines = [
      `<b>Skye clnx — Центр заявок и тикетов</b>`,
      roleBadge,
      '',
      'Через Mini App вы можете:',
      '• Подать заявку в клан или на Media',
      '• Отслеживать статус своих заявок',
      '• Открыть тикет в поддержку',
    ];

    if (role === 'owner' || role === 'admin') {
      lines.push('• Управлять заявками, вопросами, ИИ и тикетами в админке');
    }

    if (!config.WEBAPP_URL) {
      lines.push('');
      lines.push('⚠️ <i>WEBAPP_URL не задан в .env — укажите HTTPS-ссылку для кнопки Mini App.</i>');
    }

    lines.push('');
    lines.push('Полезные команды: /myid, /ticket');
    if (role === 'owner' || role === 'admin') {
      lines.push('Админ-панель в боте: /admin');
    }
    if (role === 'owner') {
      lines.push('Команды Owner: /addadmin, /deladmin, /admins');
    }

    await ctx.reply(lines.join('\n'), {
      parse_mode: 'HTML',
      reply_markup: config.WEBAPP_URL ? buildMainKeyboard() : undefined,
    });
  });

  function buildAdminMenuText(role) {
    const apps = store.getApplications();
    const pendingApps = apps.filter((a) => a.status === 'pending').length;
    const openTickets = store.getTickets({ status: 'open' }).length;
    const cats = store.getCategories();
    const ai = store.getAiSettings({ maskKey: true });

    return [
      `🛡 <b>Админ-панель Skye clnx</b> (${role === 'owner' ? '👑 Owner' : '🛡 Admin'})`,
      '',
      `📋 Заявок ожидает: <b>${pendingApps}</b> (всего: ${apps.length})`,
      `📁 Категорий заявок: <b>${cats.length}</b>`,
      `🎫 Открытых тикетов: <b>${openTickets}</b>`,
      `🤖 ИИ-модерация: <b>${ai.enabled ? `Вкл (${ai.mode})` : 'Выкл'}</b>`,
      '',
      'Выберите раздел ниже:',
    ].join('\n');
  }

  function buildAdminMenuKeyboard(role) {
    const kb = new InlineKeyboard()
      .text('📋 Ожидающие заявки', 'adm:apps')
      .text('📁 Категории (Откр/Закр)', 'adm:cats')
      .row()
      .text('🎫 Открытые тикеты', 'adm:tickets');

    if (role === 'owner') {
      kb.text('👥 Персонал', 'adm:staff');
    }
    if (config.WEBAPP_URL) {
      kb.row().webApp('🚀 Открыть полную админку (Mini App)', config.WEBAPP_URL);
    }
    return kb;
  }

  bot.command('admin', async (ctx) => {
    const userId = ctx.from?.id;
    if (!store.isAdmin(userId)) {
      return ctx.reply('⛔ Доступно только администраторам.');
    }
    const role = store.getRole(userId);
    await ctx.reply(buildAdminMenuText(role), {
      parse_mode: 'HTML',
      reply_markup: buildAdminMenuKeyboard(role),
    });
  });

  bot.callbackQuery('adm:home', async (ctx) => {
    const userId = ctx.from?.id;
    if (!store.isAdmin(userId)) return ctx.answerCallbackQuery({ text: '⛔ Нет прав', show_alert: true });
    const role = store.getRole(userId);
    await ctx.answerCallbackQuery();
    await ctx.editMessageText(buildAdminMenuText(role), {
      parse_mode: 'HTML',
      reply_markup: buildAdminMenuKeyboard(role),
    });
  });

  bot.callbackQuery('adm:apps', async (ctx) => {
    if (!store.isAdmin(ctx.from?.id)) return ctx.answerCallbackQuery({ text: '⛔ Нет прав', show_alert: true });
    await ctx.answerCallbackQuery();
    const pending = store.getApplications({ status: 'pending' });
    if (!pending.length) {
      return ctx.editMessageText('📋 <b>Ожидающих заявок нет.</b>', {
        parse_mode: 'HTML',
        reply_markup: new InlineKeyboard().text('⬅️ Назад', 'adm:home'),
      });
    }
    const first = pending[0];
    const kb = new InlineKeyboard()
      .text('✅ Принять', `app:accept:${first.id}`)
      .text('❌ Отклонить', `app:reject:${first.id}`)
      .row()
      .text('⬅️ Назад в меню', 'adm:home');

    await ctx.editMessageText(
      `📌 Показана 1 из ${pending.length} ожидающих:\n\n${formatApplicationMessage(first)}`,
      { parse_mode: 'HTML', reply_markup: kb }
    );
  });

  bot.callbackQuery('adm:cats', async (ctx) => {
    if (!store.isAdmin(ctx.from?.id)) return ctx.answerCallbackQuery({ text: '⛔ Нет прав', show_alert: true });
    await ctx.answerCallbackQuery();
    const cats = store.getCategories();
    const kb = new InlineKeyboard();
    const lines = ['📁 <b>Категории заявок</b> (нажмите, чтобы открыть/закрыть):', ''];
    for (const c of cats) {
      const icon = c.status === 'open' ? '🟢 Открыта' : '🔴 Закрыта';
      lines.push(`• <b>${escapeHtml(c.title)}</b> — ${icon} (вопросов: ${c.questions.length})`);
      kb.text(`${c.status === 'open' ? '🔒 Закрыть' : '🔓 Открыть'} ${c.title}`, `adm:togglecat:${c.id}`).row();
    }
    kb.text('⬅️ Назад', 'adm:home');
    await ctx.editMessageText(lines.join('\n'), { parse_mode: 'HTML', reply_markup: kb });
  });

  bot.callbackQuery(/^adm:togglecat:(.+)$/, async (ctx) => {
    if (!store.isAdmin(ctx.from?.id)) return ctx.answerCallbackQuery({ text: '⛔ Нет прав', show_alert: true });
    const cat = store.getCategory(ctx.match[1]);
    if (!cat) return ctx.answerCallbackQuery({ text: 'Категория не найдена', show_alert: true });
    const nextStatus = cat.status === 'open' ? 'closed' : 'open';
    store.updateCategory(cat.id, { status: nextStatus });
    await ctx.answerCallbackQuery({ text: `${cat.title}: ${nextStatus === 'open' ? 'открыта' : 'закрыта'}` });

    const cats = store.getCategories();
    const kb = new InlineKeyboard();
    const lines = ['📁 <b>Категории заявок</b> (нажмите, чтобы открыть/закрыть):', ''];
    for (const c of cats) {
      const icon = c.status === 'open' ? '🟢 Открыта' : '🔴 Закрыта';
      lines.push(`• <b>${escapeHtml(c.title)}</b> — ${icon} (вопросов: ${c.questions.length})`);
      kb.text(`${c.status === 'open' ? '🔒 Закрыть' : '🔓 Открыть'} ${c.title}`, `adm:togglecat:${c.id}`).row();
    }
    kb.text('⬅️ Назад', 'adm:home');
    await ctx.editMessageText(lines.join('\n'), { parse_mode: 'HTML', reply_markup: kb });
  });

  bot.callbackQuery('adm:tickets', async (ctx) => {
    if (!store.isAdmin(ctx.from?.id)) return ctx.answerCallbackQuery({ text: '⛔ Нет прав', show_alert: true });
    await ctx.answerCallbackQuery();
    const open = store.getTickets({ status: 'open' });
    const lines = ['🎫 <b>Открытые тикеты:</b>', ''];
    const kb = new InlineKeyboard();
    if (!open.length) {
      lines.push('<i>Открытых тикетов нет.</i>');
    } else {
      for (const t of open.slice(0, 8)) {
        lines.push(`• <b>${escapeHtml(t.id)}</b> — ${escapeHtml(t.subject)} (${formatUserRef(t)})`);
        kb.text(`🔒 Закрыть ${t.id}`, `ticket:close:${t.id}`).row();
      }
    }
    kb.text('⬅️ Назад', 'adm:home');
    await ctx.editMessageText(lines.join('\n'), { parse_mode: 'HTML', reply_markup: kb });
  });

  bot.callbackQuery('adm:staff', async (ctx) => {
    if (!store.isOwner(ctx.from?.id)) return ctx.answerCallbackQuery({ text: '⛔ Только Owner', show_alert: true });
    await ctx.answerCallbackQuery();
    const admins = store.getAdmins();
    const lines = [
      '👥 <b>Персонал Skye clnx</b>',
      '',
      `<b>👑 Owners:</b> ${config.OWNER_IDS.map((id) => `<code>${id}</code>`).join(', ')}`,
      '',
      '<b>🛡 Admins:</b>',
      admins.length
        ? admins.map((a) => `• <code>${a.userId}</code>${a.label ? ` — ${escapeHtml(a.label)}` : ''}`).join('\n')
        : '<i>Список пуст</i>',
      '',
      'Добавить: <code>/addadmin ID заметка</code>',
      'Удалить: <code>/deladmin ID</code>',
    ];
    await ctx.editMessageText(lines.join('\n'), {
      parse_mode: 'HTML',
      reply_markup: new InlineKeyboard().text('⬅️ Назад', 'adm:home'),
    });
  });

  // /myid
  bot.command('myid', async (ctx) => {
    const userId = ctx.from?.id;
    const role = store.getRole(userId);
    await ctx.reply(
      `🆔 Ваш Telegram ID: <code>${userId}</code>\n🔑 Ваша роль: <b>${role.toUpperCase()}</b>`,
      { parse_mode: 'HTML' }
    );
  });

  // Owner commands: /addadmin, /deladmin, /admins
  bot.command('addadmin', async (ctx) => {
    if (!store.isOwner(ctx.from?.id)) {
      return ctx.reply('⛔ Эта команда доступна только Owner.');
    }
    const parts = (ctx.match || '').trim().split(/\s+/).filter(Boolean);
    const targetId = Number(parts[0]);
    const label = parts.slice(1).join(' ');
    if (!Number.isSafeInteger(targetId) || targetId <= 0) {
      return ctx.reply('Использование: <code>/addadmin 123456789 [заметка]</code>', {
        parse_mode: 'HTML',
      });
    }
    try {
      const admin = store.addAdmin(targetId, ctx.from.id, label);
      await ctx.reply(
        `✅ Пользователь <code>${admin.userId}</code> добавлен в <b>Admin</b>.`,
        { parse_mode: 'HTML' }
      );
      await safeSend(
        admin.userId,
        '🛡 Вам выданы права <b>Admin</b> в боте <b>Skye clnx</b>. Откройте Mini App для доступа к админке.'
      );
    } catch (err) {
      await ctx.reply(`❌ Ошибка: ${err.message}`);
    }
  });

  bot.command('deladmin', async (ctx) => {
    if (!store.isOwner(ctx.from?.id)) {
      return ctx.reply('⛔ Эта команда доступна только Owner.');
    }
    const targetId = Number((ctx.match || '').trim());
    if (!Number.isSafeInteger(targetId) || targetId <= 0) {
      return ctx.reply('Использование: <code>/deladmin 123456789</code>', {
        parse_mode: 'HTML',
      });
    }
    const removed = store.removeAdmin(targetId);
    if (!removed) {
      return ctx.reply(`Админ с ID <code>${targetId}</code> не найден.`, { parse_mode: 'HTML' });
    }
    await ctx.reply(`🗑 Админ <code>${targetId}</code> удалён.`, { parse_mode: 'HTML' });
  });

  bot.command('admins', async (ctx) => {
    if (!store.isAdmin(ctx.from?.id)) {
      return ctx.reply('⛔ Доступно только администраторам.');
    }
    const owners = config.OWNER_IDS;
    const admins = store.getAdmins();
    const lines = ['<b>👥 Персонал Skye clnx</b>', ''];
    lines.push('<b>👑 Owners (в коде / .env):</b>');
    if (owners.length === 0) {
      lines.push('• <i>Не заданы</i>');
    } else {
      for (const id of owners) lines.push(`• <code>${id}</code>`);
    }
    lines.push('');
    lines.push('<b>🛡 Admins (назначены в боте):</b>');
    if (admins.length === 0) {
      lines.push('• <i>Список пуст</i>');
    } else {
      for (const a of admins) {
        const note = a.label ? ` — ${escapeHtml(a.label)}` : '';
        lines.push(`• <code>${a.userId}</code>${note}`);
      }
    }
    await ctx.reply(lines.join('\n'), { parse_mode: 'HTML' });
  });

  // /ticket <subject> | <message>
  bot.command('ticket', async (ctx) => {
    const raw = (ctx.match || '').trim();
    if (!raw || !raw.includes('|')) {
      return ctx.reply(
        '🎫 <b>Создать тикет:</b>\n' +
          'Напишите: <code>/ticket Тема | Ваш вопрос</code>\n' +
          'Или откройте вкладку «Тикеты» в Mini App.',
        {
          parse_mode: 'HTML',
          reply_markup: config.WEBAPP_URL ? buildMainKeyboard() : undefined,
        }
      );
    }
    const [subject, ...rest] = raw.split('|');
    const message = rest.join('|').trim();
    try {
      const ticket = store.createTicket({
        user: {
          id: ctx.from.id,
          username: ctx.from.username,
          first_name: ctx.from.first_name,
          last_name: ctx.from.last_name,
        },
        subject,
        message,
      });
      await ctx.reply(`✅ Тикет <b>${escapeHtml(ticket.id)}</b> создан! Ожидайте ответа.`, {
        parse_mode: 'HTML',
      });
      await notifyNewTicket(ticket);
    } catch (err) {
      await ctx.reply(`❌ ${err.message}`);
    }
  });

  // Inline callbacks for applications and tickets
  bot.callbackQuery(/^app:(accept|reject):(.+)$/, async (ctx) => {
    const userId = ctx.from?.id;
    if (!store.isAdmin(userId)) {
      return ctx.answerCallbackQuery({ text: '⛔ Нет прав', show_alert: true });
    }
    const action = ctx.match[1];
    const appId = ctx.match[2];
    const app = store.getApplication(appId);
    if (!app) {
      return ctx.answerCallbackQuery({ text: 'Заявка не найдена', show_alert: true });
    }
    if (app.status !== 'pending') {
      return ctx.answerCallbackQuery({
        text: `Уже обработана (${app.status})`,
        show_alert: true,
      });
    }

    const status = action === 'accept' ? 'accepted' : 'rejected';
    const actor = ctx.from.username ? `@${ctx.from.username}` : `ID ${userId}`;
    const updated = store.updateApplication(appId, {
      status,
      reviewedBy: actor,
    });

    await ctx.answerCallbackQuery({
      text: status === 'accepted' ? '✅ Заявка принята' : '❌ Заявка отклонена',
    });

    try {
      await ctx.editMessageText(formatApplicationMessage(updated), { parse_mode: 'HTML' });
    } catch {
      // Ignore if message unchanged
    }

    await notifyApplicationDecision(updated, actor);
  });

  bot.callbackQuery(/^ticket:close:(.+)$/, async (ctx) => {
    const userId = ctx.from?.id;
    if (!store.isAdmin(userId)) {
      return ctx.answerCallbackQuery({ text: '⛔ Нет прав', show_alert: true });
    }
    const ticketId = ctx.match[1];
    const ticket = store.getTicket(ticketId);
    if (!ticket) {
      return ctx.answerCallbackQuery({ text: 'Тикет не найден', show_alert: true });
    }
    store.setTicketStatus(ticketId, 'closed');
    await ctx.answerCallbackQuery({ text: `🔒 Тикет ${ticketId} закрыт` });
    await safeSend(ticket.userId, `🔒 Ваш тикет <b>${escapeHtml(ticket.id)}</b> закрыт администрацией.`);
  });

  // Reply to a ticket notification in Telegram to respond directly
  bot.on('message:text', async (ctx) => {
    const replyText = ctx.message?.reply_to_message?.text || '';
    const match = replyText.match(/🎫\s*Тикет\s*(T-\d+)/);
    if (!match) return;

    const ticketId = match[1];
    const ticket = store.getTicket(ticketId);
    if (!ticket) return;

    const userId = ctx.from.id;
    const role = store.getRole(userId);
    if (role === 'user' && Number(ticket.userId) !== Number(userId)) {
      return;
    }

    try {
      const { message } = store.addTicketMessage(ticketId, {
        user: ctx.from,
        text: ctx.message.text,
      });
      await ctx.reply(`💬 Ответ добавлен в тикет <b>${escapeHtml(ticketId)}</b>.`, {
        parse_mode: 'HTML',
      });
      await notifyTicketReply(ticket, message);
    } catch (err) {
      await ctx.reply(`❌ ${err.message}`);
    }
  });

  bot.catch((err) => {
    console.error('[Bot] Error:', err.message);
  });

  async function notifyNewApplication(app) {
    const staffIds = store.getAllStaffIds();
    const text = formatApplicationMessage(app);
    const kb =
      app.status === 'pending'
        ? new InlineKeyboard()
            .text('✅ Принять', `app:accept:${app.id}`)
            .text('❌ Отклонить', `app:reject:${app.id}`)
        : undefined;

    for (const staffId of staffIds) {
      await safeSend(staffId, text, kb ? { reply_markup: kb } : {});
    }
  }

  async function notifyApplicationDecision(app, actorLabel) {
    const statusText =
      app.status === 'accepted'
        ? `🎉 Поздравляем! Ваша заявка <b>«${escapeHtml(app.categoryTitle)}»</b> была <b>принята</b>.`
        : `😔 Ваша заявка <b>«${escapeHtml(app.categoryTitle)}»</b> была <b>отклонена</b>.`;

    const lines = [statusText];
    if (app.reviewNote) {
      lines.push(`💬 Комментарий: <i>${escapeHtml(app.reviewNote)}</i>`);
    } else if (app.aiEvaluation?.reason && actorLabel === 'AI') {
      lines.push(`🤖 Комментарий ИИ: <i>${escapeHtml(app.aiEvaluation.reason)}</i>`);
    }

    await safeSend(app.userId, lines.join('\n'));
  }

  async function notifyNewTicket(ticket) {
    const staffIds = store.getAllStaffIds();
    const firstMsg = ticket.messages[0]?.text || '';
    const text = [
      `🎫 Тикет ${escapeHtml(ticket.id)} — <b>${escapeHtml(ticket.subject)}</b>`,
      `👤 От: ${formatUserRef(ticket)}`,
      '',
      escapeHtml(firstMsg),
      '',
      '<i>Ответьте на это сообщение (Reply) или откройте Mini App.</i>',
    ].join('\n');

    const kb = new InlineKeyboard().text('🔒 Закрыть тикет', `ticket:close:${ticket.id}`);
    for (const staffId of staffIds) {
      await safeSend(staffId, text, { reply_markup: kb });
    }
  }

  async function notifyTicketReply(ticket, message) {
    if (message.senderRole === 'user') {
      const staffIds = store.getAllStaffIds();
      const text = [
        `🎫 Тикет ${escapeHtml(ticket.id)} — новое сообщение от пользователя`,
        `👤 ${escapeHtml(message.senderName)}:`,
        escapeHtml(message.text),
      ].join('\n');
      for (const staffId of staffIds) {
        await safeSend(staffId, text);
      }
    } else {
      const text = [
        `🎫 Тикет ${escapeHtml(ticket.id)} (${escapeHtml(ticket.subject)})`,
        `🛡 <b>Ответ поддержки (${escapeHtml(message.senderName)}):</b>`,
        escapeHtml(message.text),
      ].join('\n');
      await safeSend(ticket.userId, text);
    }
  }

  async function start() {
    if (config.WEBAPP_URL) {
      try {
        await bot.api.setChatMenuButton({
          menu_button: {
            type: 'web_app',
            text: 'Skye clnx',
            web_app: { url: config.WEBAPP_URL },
          },
        });
      } catch (err) {
        console.warn('[Bot] setChatMenuButton warning:', err.message);
      }
    }

    bot.start({
      onStart: (botInfo) => {
        console.log(`[Bot] Запущен как @${botInfo.username}`);
      },
    });
  }

  return {
    bot,
    start,
    notifyNewApplication,
    notifyApplicationDecision,
    notifyNewTicket,
    notifyTicketReply,
  };
}

module.exports = { createBot, formatApplicationMessage };
