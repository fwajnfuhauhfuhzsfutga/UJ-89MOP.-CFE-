const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Pool } = require('pg');
const config = require('./config');

function uid(prefix = 'id') {
  return `${prefix}_${crypto.randomBytes(4).toString('hex')}`;
}

function createDefaultState() {
  return {
    categories: [
      {
        id: 'clan',
        title: 'В клан',
        subtitle: 'Заявка на вступление в Skye clnx',
        notice: 'Никому не сообщайте свои пароли и прочую конфиденциальную информацию.',
        status: 'open',
        closedMessage: 'Набор в клан временно закрыт.',
        questions: [
          {
            id: 'q_clan_1',
            label: 'Ваше имя (IRL) / Ваш ник',
            type: 'short',
            required: true,
            placeholder: 'Имя / Никнейм',
          },
          {
            id: 'q_clan_2',
            label: 'Ваш возраст',
            type: 'short',
            required: true,
            placeholder: 'Например: 16',
          },
          {
            id: 'q_clan_3',
            label: 'Сколько играете в день?',
            type: 'short',
            required: true,
            placeholder: 'Например: 3-4 часа',
          },
          {
            id: 'q_clan_4',
            label: 'Как узнали о нашем клане?',
            type: 'textarea',
            required: true,
            placeholder: 'Расскажите, откуда узнали о Skye clnx',
          },
          {
            id: 'q_clan_5',
            label: 'Какой у вас софт?',
            type: 'textarea',
            required: true,
            placeholder: 'Укажите используемый софт или напишите "Нет"',
          },
        ],
      },
      {
        id: 'media',
        title: 'На Media',
        subtitle: 'Заявка на медиа-партнёрство Skye clnx',
        notice: 'Никому не сообщайте свои пароли и прочую конфиденциальную информацию.',
        status: 'open',
        closedMessage: 'Набор на Media временно закрыт.',
        questions: [
          {
            id: 'q_media_1',
            label: 'Ваш никнейм и возраст',
            type: 'short',
            required: true,
            placeholder: 'Например: SkyeCreator, 17',
          },
          {
            id: 'q_media_2',
            label: 'Ссылка на профиль соц - сети',
            type: 'short',
            required: true,
            placeholder: 'https://...',
          },
          {
            id: 'q_media_3',
            label: 'Готовы ли вы вставлять ссылку на клан?',
            type: 'short',
            required: true,
            placeholder: 'Да / Нет',
          },
          {
            id: 'q_media_4',
            label: 'Готовы ли вы упоминать клан в роликах?',
            type: 'textarea',
            required: true,
            placeholder: 'Опишите формат упоминания',
          },
          {
            id: 'q_media_5',
            label: 'Сколько у вас подписчиков / просмотров',
            type: 'textarea',
            required: true,
            placeholder: 'Подписчики и средние просмотры',
          },
        ],
      },
    ],
    admins: [],
    aiSettings: {
      enabled: false,
      mode: 'notify_only', // 'notify_only' | 'auto_decide'
      baseUrl: 'https://api.openai.com/v1',
      apiKey: '',
      model: 'gpt-4o-mini',
      systemPrompt:
        'Ты — модератор заявок клана Skye clnx. Оцени анкету кандидата по адекватности, полноте ответов и соответствию требованиям. Верни строго JSON: {"decision":"accept"|"reject","confidence":0-100,"reason":"краткая причина на русском"}',
      customHeadersJson: '',
    },
    applications: [],
    tickets: [],
    nextTicketSeq: 1001,
  };
}

class Store {
  constructor(dbFile = config.DB_FILE, databaseUrl = config.DATABASE_URL) {
    this.dbFile = dbFile;
    this.databaseUrl = databaseUrl || '';
    this.pool = null;
    this._pgWriteQueue = Promise.resolve();
    this.state = this.databaseUrl ? createDefaultState() : this._load();
  }

  async init() {
    if (!this.databaseUrl) return;

    const isLocal =
      this.databaseUrl.includes('localhost') ||
      this.databaseUrl.includes('127.0.0.1') ||
      this.databaseUrl.includes('sslmode=disable');

    this.pool = new Pool({
      connectionString: this.databaseUrl,
      ssl: isLocal ? false : { rejectUnauthorized: false },
    });

    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS app_state (
        id TEXT PRIMARY KEY,
        data JSONB NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);

    const res = await this.pool.query('SELECT data FROM app_state WHERE id = $1', ['main']);
    if (res.rows.length > 0 && res.rows[0].data) {
      const def = createDefaultState();
      const parsed = res.rows[0].data;
      this.state = {
        ...def,
        ...parsed,
        aiSettings: { ...def.aiSettings, ...(parsed.aiSettings || {}) },
        categories: Array.isArray(parsed.categories) ? parsed.categories : def.categories,
        admins: Array.isArray(parsed.admins) ? parsed.admins : [],
        applications: Array.isArray(parsed.applications) ? parsed.applications : [],
        tickets: Array.isArray(parsed.tickets) ? parsed.tickets : [],
        nextTicketSeq: Number(parsed.nextTicketSeq || 1001),
      };
    } else {
      await this._writePg(this.state);
    }
    console.log('[Store] Подключено к PostgreSQL');
  }

  async _writePg(data) {
    if (!this.pool) return;
    await this.pool.query(
      `INSERT INTO app_state (id, data, updated_at)
       VALUES ($1, $2::jsonb, NOW())
       ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data, updated_at = NOW()`,
      ['main', JSON.stringify(data)]
    );
  }

  async close() {
    await this._pgWriteQueue;
    if (this.pool) {
      await this.pool.end();
      this.pool = null;
    }
  }

  _load() {
    const dir = path.dirname(this.dbFile);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    if (!fs.existsSync(this.dbFile)) {
      const def = createDefaultState();
      this._write(def);
      return def;
    }
    try {
      const raw = fs.readFileSync(this.dbFile, 'utf8');
      const parsed = JSON.parse(raw);
      const def = createDefaultState();
      return {
        ...def,
        ...parsed,
        aiSettings: { ...def.aiSettings, ...(parsed.aiSettings || {}) },
        categories: Array.isArray(parsed.categories) ? parsed.categories : def.categories,
        admins: Array.isArray(parsed.admins) ? parsed.admins : [],
        applications: Array.isArray(parsed.applications) ? parsed.applications : [],
        tickets: Array.isArray(parsed.tickets) ? parsed.tickets : [],
        nextTicketSeq: Number(parsed.nextTicketSeq || 1001),
      };
    } catch (err) {
      console.error('[Store] Failed to parse db.json, using defaults:', err.message);
      return createDefaultState();
    }
  }

  _write(data = this.state) {
    const dir = path.dirname(this.dbFile);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const tmp = `${this.dbFile}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmp, this.dbFile);
  }

  save() {
    if (this.pool) {
      const snapshot = JSON.parse(JSON.stringify(this.state));
      this._pgWriteQueue = this._pgWriteQueue
        .then(() => this._writePg(snapshot))
        .catch((err) => {
          console.error('[Store] PostgreSQL save error:', err.message);
        });
      return;
    }
    this._write(this.state);
  }

  // --- Roles & Admins ---
  isOwner(userId) {
    return config.OWNER_IDS.includes(Number(userId));
  }

  isAdmin(userId) {
    const numId = Number(userId);
    if (this.isOwner(numId)) return true;
    return this.state.admins.some((a) => Number(a.userId) === numId);
  }

  getRole(userId) {
    if (this.isOwner(userId)) return 'owner';
    if (this.isAdmin(userId)) return 'admin';
    return 'user';
  }

  getAdmins() {
    return this.state.admins;
  }

  getAllStaffIds() {
    const ids = new Set(config.OWNER_IDS.map(Number));
    for (const a of this.state.admins) {
      ids.add(Number(a.userId));
    }
    return Array.from(ids);
  }

  addAdmin(userId, addedBy, label = '') {
    const numId = Number(userId);
    if (!Number.isSafeInteger(numId) || numId <= 0) {
      throw new Error('Некорректный Telegram ID');
    }
    if (this.isOwner(numId)) {
      throw new Error('Этот пользователь уже является Owner');
    }
    const existing = this.state.admins.find((a) => Number(a.userId) === numId);
    if (existing) {
      if (label) existing.label = label;
      this.save();
      return existing;
    }
    const admin = {
      userId: numId,
      label: String(label || '').trim(),
      addedBy: Number(addedBy),
      addedAt: new Date().toISOString(),
    };
    this.state.admins.push(admin);
    this.save();
    return admin;
  }

  removeAdmin(userId) {
    const numId = Number(userId);
    const before = this.state.admins.length;
    this.state.admins = this.state.admins.filter((a) => Number(a.userId) !== numId);
    if (this.state.admins.length === before) {
      return false;
    }
    this.save();
    return true;
  }

  // --- Categories & Questions ---
  getCategories() {
    return this.state.categories;
  }

  getCategory(categoryId) {
    return this.state.categories.find((c) => c.id === categoryId) || null;
  }

  addCategory({ title, subtitle = '', notice = '', status = 'open', closedMessage = '' }) {
    const cleanTitle = String(title || '').trim();
    if (!cleanTitle) throw new Error('Название заявки обязательно');
    const category = {
      id: uid('cat'),
      title: cleanTitle,
      subtitle: String(subtitle || '').trim() || `Заявка: ${cleanTitle}`,
      notice:
        String(notice || '').trim() ||
        'Никому не сообщайте свои пароли и прочую конфиденциальную информацию.',
      status: status === 'closed' ? 'closed' : 'open',
      closedMessage: String(closedMessage || '').trim() || 'Приём заявок временно закрыт.',
      questions: [],
    };
    this.state.categories.push(category);
    this.save();
    return category;
  }

  updateCategory(categoryId, patch) {
    const cat = this.getCategory(categoryId);
    if (!cat) throw new Error('Категория не найдена');
    if (patch.title !== undefined) {
      const t = String(patch.title).trim();
      if (!t) throw new Error('Название не может быть пустым');
      cat.title = t;
    }
    if (patch.subtitle !== undefined) cat.subtitle = String(patch.subtitle).trim();
    if (patch.notice !== undefined) cat.notice = String(patch.notice).trim();
    if (patch.status !== undefined) {
      cat.status = patch.status === 'closed' ? 'closed' : 'open';
    }
    if (patch.closedMessage !== undefined) {
      cat.closedMessage = String(patch.closedMessage).trim();
    }
    this.save();
    return cat;
  }

  deleteCategory(categoryId) {
    const before = this.state.categories.length;
    this.state.categories = this.state.categories.filter((c) => c.id !== categoryId);
    if (this.state.categories.length === before) return false;
    this.save();
    return true;
  }

  addQuestion(categoryId, { label, type = 'short', required = true, placeholder = '' }) {
    const cat = this.getCategory(categoryId);
    if (!cat) throw new Error('Категория не найдена');
    const cleanLabel = String(label || '').trim();
    if (!cleanLabel) throw new Error('Текст вопроса обязателен');
    const q = {
      id: uid('q'),
      label: cleanLabel,
      type: type === 'textarea' ? 'textarea' : 'short',
      required: Boolean(required),
      placeholder: String(placeholder || '').trim(),
    };
    cat.questions.push(q);
    this.save();
    return q;
  }

  updateQuestion(categoryId, questionId, patch) {
    const cat = this.getCategory(categoryId);
    if (!cat) throw new Error('Категория не найдена');
    const q = cat.questions.find((item) => item.id === questionId);
    if (!q) throw new Error('Вопрос не найден');
    if (patch.label !== undefined) {
      const l = String(patch.label).trim();
      if (!l) throw new Error('Текст вопроса не может быть пустым');
      q.label = l;
    }
    if (patch.type !== undefined) q.type = patch.type === 'textarea' ? 'textarea' : 'short';
    if (patch.required !== undefined) q.required = Boolean(patch.required);
    if (patch.placeholder !== undefined) q.placeholder = String(patch.placeholder).trim();
    this.save();
    return q;
  }

  deleteQuestion(categoryId, questionId) {
    const cat = this.getCategory(categoryId);
    if (!cat) throw new Error('Категория не найдена');
    const before = cat.questions.length;
    cat.questions = cat.questions.filter((item) => item.id !== questionId);
    if (cat.questions.length === before) return false;
    this.save();
    return true;
  }

  // --- AI Settings ---
  getAiSettings({ maskKey = false } = {}) {
    const s = { ...this.state.aiSettings };
    if (maskKey) {
      const key = s.apiKey || '';
      s.hasApiKey = Boolean(key);
      s.apiKey = key ? `${key.slice(0, 4)}••••${key.slice(-4)}` : '';
    }
    return s;
  }

  updateAiSettings(patch) {
    const s = this.state.aiSettings;
    if (patch.enabled !== undefined) s.enabled = Boolean(patch.enabled);
    if (patch.mode !== undefined) {
      s.mode = patch.mode === 'auto_decide' ? 'auto_decide' : 'notify_only';
    }
    if (patch.baseUrl !== undefined) {
      s.baseUrl = String(patch.baseUrl || '').trim().replace(/\/+$/, '');
    }
    if (patch.apiKey !== undefined && !String(patch.apiKey).includes('••••')) {
      s.apiKey = String(patch.apiKey).trim();
    }
    if (patch.model !== undefined) s.model = String(patch.model || '').trim();
    if (patch.systemPrompt !== undefined) s.systemPrompt = String(patch.systemPrompt || '').trim();
    if (patch.customHeadersJson !== undefined) {
      s.customHeadersJson = String(patch.customHeadersJson || '').trim();
    }
    this.save();
    return this.getAiSettings({ maskKey: true });
  }

  // --- Applications ---
  createApplication({ categoryId, user, answers }) {
    const cat = this.getCategory(categoryId);
    if (!cat) throw new Error('Категория заявки не найдена');
    if (cat.status !== 'open') {
      throw new Error(cat.closedMessage || 'Приём заявок временно закрыт.');
    }

    const normalizedAnswers = [];
    for (const q of cat.questions) {
      const found = (answers || []).find((a) => a.questionId === q.id);
      const val = String(found?.value || '').trim();
      if (q.required && !val) {
        throw new Error(`Заполните обязательное поле: ${q.label}`);
      }
      normalizedAnswers.push({
        questionId: q.id,
        label: q.label,
        value: val,
      });
    }

    const now = new Date().toISOString();
    const app = {
      id: uid('app'),
      categoryId: cat.id,
      categoryTitle: cat.title,
      userId: Number(user.id),
      username: user.username || '',
      firstName: [user.first_name, user.last_name].filter(Boolean).join(' ') || 'Пользователь',
      answers: normalizedAnswers,
      status: 'pending',
      aiEvaluation: null,
      reviewedBy: null,
      reviewNote: '',
      createdAt: now,
      updatedAt: now,
    };
    this.state.applications.unshift(app);
    this.save();
    return app;
  }

  getApplications({ userId = null, status = null } = {}) {
    return this.state.applications.filter((a) => {
      if (userId !== null && Number(a.userId) !== Number(userId)) return false;
      if (status && a.status !== status) return false;
      return true;
    });
  }

  getApplication(appId) {
    return this.state.applications.find((a) => a.id === appId) || null;
  }

  updateApplication(appId, patch) {
    const app = this.getApplication(appId);
    if (!app) throw new Error('Заявка не найдена');
    if (patch.status !== undefined) app.status = patch.status;
    if (patch.aiEvaluation !== undefined) app.aiEvaluation = patch.aiEvaluation;
    if (patch.reviewedBy !== undefined) app.reviewedBy = patch.reviewedBy;
    if (patch.reviewNote !== undefined) app.reviewNote = patch.reviewNote;
    app.updatedAt = new Date().toISOString();
    this.save();
    return app;
  }

  // --- Tickets ---
  createTicket({ user, subject, message }) {
    const cleanSubject = String(subject || '').trim();
    const cleanMessage = String(message || '').trim();
    if (!cleanSubject) throw new Error('Укажите тему тикета');
    if (!cleanMessage) throw new Error('Опишите ваш вопрос');

    const now = new Date().toISOString();
    const seq = this.state.nextTicketSeq++;
    const senderName =
      [user.first_name, user.last_name].filter(Boolean).join(' ') ||
      (user.username ? `@${user.username}` : `ID ${user.id}`);

    const ticket = {
      id: `T-${seq}`,
      userId: Number(user.id),
      username: user.username || '',
      firstName: senderName,
      subject: cleanSubject,
      status: 'open',
      messages: [
        {
          id: uid('msg'),
          senderId: Number(user.id),
          senderRole: this.getRole(user.id),
          senderName,
          text: cleanMessage,
          createdAt: now,
        },
      ],
      createdAt: now,
      updatedAt: now,
    };
    this.state.tickets.unshift(ticket);
    this.save();
    return ticket;
  }

  getTickets({ userId = null, status = null } = {}) {
    return this.state.tickets.filter((t) => {
      if (userId !== null && Number(t.userId) !== Number(userId)) return false;
      if (status && t.status !== status) return false;
      return true;
    });
  }

  getTicket(ticketId) {
    return this.state.tickets.find((t) => t.id === ticketId) || null;
  }

  addTicketMessage(ticketId, { user, text }) {
    const ticket = this.getTicket(ticketId);
    if (!ticket) throw new Error('Тикет не найден');
    const cleanText = String(text || '').trim();
    if (!cleanText) throw new Error('Сообщение не может быть пустым');

    const role = this.getRole(user.id);
    if (role === 'user' && Number(ticket.userId) !== Number(user.id)) {
      throw new Error('Нет доступа к этому тикету');
    }

    const now = new Date().toISOString();
    const senderName =
      [user.first_name, user.last_name].filter(Boolean).join(' ') ||
      (user.username ? `@${user.username}` : `ID ${user.id}`);

    const msg = {
      id: uid('msg'),
      senderId: Number(user.id),
      senderRole: role,
      senderName,
      text: cleanText,
      createdAt: now,
    };
    ticket.messages.push(msg);
    if (ticket.status === 'closed' && role !== 'user') {
      ticket.status = 'open';
    }
    ticket.updatedAt = now;
    this.save();
    return { ticket, message: msg };
  }

  setTicketStatus(ticketId, status) {
    const ticket = this.getTicket(ticketId);
    if (!ticket) throw new Error('Тикет не найден');
    ticket.status = status === 'closed' ? 'closed' : 'open';
    ticket.updatedAt = new Date().toISOString();
    this.save();
    return ticket;
  }
}

module.exports = { Store, createDefaultState };
