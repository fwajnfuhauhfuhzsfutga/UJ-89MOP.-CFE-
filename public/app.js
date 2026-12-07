(function () {
  const tg = window.Telegram?.WebApp;
  if (tg) {
    tg.ready();
    tg.expand();
  }

  const state = {
    user: null,
    role: 'user',
    categories: [],
    selectedCategoryId: null,
    myApplications: [],
    myTickets: [],
    activeTab: 'apply',
    adminSubTab: 'apps',
    adminData: null,
    appFilter: 'all',
    selectedBuilderCatId: null,
  };

  function esc(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function toast(msg) {
    const el = document.getElementById('toast');
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => el.classList.add('hidden'), 3000);
  }

  async function api(url, options = {}) {
    const headers = {
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    };

    if (tg?.initData) {
      headers['x-telegram-init-data'] = tg.initData;
    } else {
      const devId = new URLSearchParams(location.search).get('devUserId');
      if (devId) headers['x-dev-user-id'] = devId;
    }

    const res = await fetch(url, { ...options, headers });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || `Ошибка ${res.status}`);
    }
    return data;
  }

  function statusPill(status) {
    const map = {
      open: ['Открыта', 'pill-open'],
      closed: ['Закрыта', 'pill-closed'],
      pending: ['На рассмотрении', 'pill-pending'],
      accepted: ['Принята', 'pill-accepted'],
      rejected: ['Отклонена', 'pill-rejected'],
    };
    const [label, cls] = map[status] || [status, 'pill-pending'];
    return `<span class="pill ${cls}">${label}</span>`;
  }

  function updateHeader() {
    const sub = document.getElementById('user-subtitle');
    const badge = document.getElementById('role-badge');
    const adminBtn = document.getElementById('admin-tab-btn');

    if (state.user) {
      const name = [state.user.first_name, state.user.last_name].filter(Boolean).join(' ');
      sub.textContent = `${name || 'Пользователь'} (ID: ${state.user.id})`;
    }

    badge.textContent = state.role.toUpperCase();
    badge.className = `badge badge-${state.role}`;

    if (state.role === 'admin' || state.role === 'owner') {
      adminBtn.classList.remove('hidden');
    } else {
      adminBtn.classList.add('hidden');
    }
  }

  async function loadInitial() {
    try {
      const me = await api('/api/me');
      state.user = me.user;
      state.role = me.role;
      state.categories = me.categories || [];
      if (!state.selectedCategoryId && state.categories.length) {
        state.selectedCategoryId = state.categories[0].id;
      }
      if (!state.selectedBuilderCatId && state.categories.length) {
        state.selectedBuilderCatId = state.categories[0].id;
      }
      updateHeader();
      await loadUserData();
      render();
    } catch (err) {
      document.getElementById('view-root').innerHTML = `
        <div class="card closed-box">
          <b>Не удалось авторизоваться</b><br/>
          ${esc(err.message)}<br/><br/>
          Откройте приложение через кнопку в Telegram-боте.
        </div>`;
    }
  }

  async function loadUserData() {
    const [appsRes, ticketsRes] = await Promise.all([
      api('/api/applications/my'),
      api('/api/tickets/my'),
    ]);
    state.myApplications = appsRes.applications || [];
    state.myTickets = ticketsRes.tickets || [];
  }

  async function loadAdminData() {
    if (state.role !== 'admin' && state.role !== 'owner') return;
    state.adminData = await api('/api/admin/overview');
    state.categories = state.adminData.categories || state.categories;
    if (!state.selectedBuilderCatId && state.categories.length) {
      state.selectedBuilderCatId = state.categories[0].id;
    }
  }

  function render() {
    document.querySelectorAll('#main-tabs .tab').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tab === state.activeTab);
    });

    const root = document.getElementById('view-root');
    if (state.activeTab === 'apply') {
      root.innerHTML = renderApplyTab();
      bindApplyEvents();
    } else if (state.activeTab === 'tickets') {
      root.innerHTML = renderTicketsTab();
      bindTicketEvents();
    } else if (state.activeTab === 'admin') {
      root.innerHTML = renderAdminTab();
      bindAdminEvents();
    }
  }

  // =========================================================
  // TAB 1: APPLY
  // =========================================================
  function renderApplyTab() {
    if (!state.categories.length) {
      return `<div class="card center-muted">Сейчас нет доступных форм заявок.</div>`;
    }

    const activeCat =
      state.categories.find((c) => c.id === state.selectedCategoryId) || state.categories[0];

    const catButtons = state.categories
      .map(
        (c) => `
        <button class="cat-btn ${c.id === activeCat.id ? 'active' : ''}" data-cat-id="${esc(c.id)}">
          <div class="cat-btn-title">
            <span>${esc(c.title)}</span>
            ${c.status === 'closed' ? '<span class="pill pill-closed">Закрыто</span>' : ''}
          </div>
          <div class="cat-btn-sub">${esc(c.subtitle || '')}</div>
        </button>`
      )
      .join('');

    let formHtml = '';
    if (activeCat.status === 'closed') {
      formHtml = `
        <div class="closed-box">
          <b>Приём заявок временно закрыт</b><br/>
          ${esc(activeCat.closedMessage || 'Попробуйте позже.')}
        </div>`;
    } else if (!activeCat.questions.length) {
      formHtml = `<div class="center-muted">В этой анкете пока нет вопросов.</div>`;
    } else {
      const fieldsHtml = activeCat.questions
        .map((q) => {
          const req = q.required ? '<span class="req-star">*</span>' : '';
          const control =
            q.type === 'textarea'
              ? `<textarea data-qid="${esc(q.id)}" placeholder="${esc(q.placeholder)}" ${q.required ? 'required' : ''}></textarea>`
              : `<input type="text" data-qid="${esc(q.id)}" placeholder="${esc(q.placeholder)}" ${q.required ? 'required' : ''} />`;
          return `
            <div class="field">
              <label class="field-label">${esc(q.label)}${req}</label>
              ${control}
            </div>`;
        })
        .join('');

      formHtml = `
        ${activeCat.notice ? `<div class="notice-box">${esc(activeCat.notice)}</div>` : ''}
        <form id="apply-form">
          ${fieldsHtml}
          <button type="submit" class="btn" style="width:100%">Отправить заявку</button>
        </form>`;
    }

    const myAppsHtml = state.myApplications.length
      ? state.myApplications
          .map(
            (a) => `
            <div class="answer-item">
              <div class="between">
                <b>${esc(a.categoryTitle)}</b>
                ${statusPill(a.status)}
              </div>
              <div class="ticket-meta">${new Date(a.createdAt).toLocaleString('ru-RU')}</div>
              ${a.reviewNote ? `<div class="answer-v" style="margin-top:4px">💬 ${esc(a.reviewNote)}</div>` : ''}
            </div>`
          )
          .join('')
      : `<div class="center-muted">Вы ещё не подавали заявок.</div>`;

    return `
      <div class="card">
        <div class="card-title">Подать заявку</div>
        <div class="card-sub">Выберите направление в Skye clnx</div>
        <div class="cat-grid">${catButtons}</div>
        ${formHtml}
      </div>
      <div class="card">
        <div class="card-title">Мои заявки</div>
        ${myAppsHtml}
      </div>`;
  }

  function bindApplyEvents() {
    document.querySelectorAll('.cat-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.selectedCategoryId = btn.dataset.catId;
        render();
      });
    });

    const form = document.getElementById('apply-form');
    if (form) {
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const submitBtn = form.querySelector('button[type="submit"]');
        submitBtn.disabled = true;
        submitBtn.textContent = 'Отправка...';
        try {
          const answers = Array.from(form.querySelectorAll('[data-qid]')).map((el) => ({
            questionId: el.dataset.qid,
            value: el.value,
          }));
          const res = await api('/api/applications', {
            method: 'POST',
            body: JSON.stringify({
              categoryId: state.selectedCategoryId,
              answers,
            }),
          });
          tg?.HapticFeedback?.notificationOccurred('success');
          if (res.application.status === 'accepted') {
            toast('🎉 Заявка автоматически принята!');
          } else if (res.application.status === 'rejected') {
            toast('❌ Заявка отклонена');
          } else {
            toast('✅ Заявка отправлена!');
          }
          await loadUserData();
          render();
        } catch (err) {
          toast(`Ошибка: ${err.message}`);
          submitBtn.disabled = false;
          submitBtn.textContent = 'Отправить заявку';
        }
      });
    }
  }

  // =========================================================
  // TAB 2: TICKETS
  // =========================================================
  function renderTicketCard(t, isStaffView = false) {
    const msgsHtml = t.messages
      .map(
        (m) => `
        <div class="ticket-msg ${m.senderRole !== 'user' ? 'staff' : ''}">
          <div class="ticket-meta">
            <b>${esc(m.senderName)}</b> (${esc(m.senderRole)}) • ${new Date(m.createdAt).toLocaleString('ru-RU')}
          </div>
          <div class="answer-v">${esc(m.text)}</div>
        </div>`
      )
      .join('');

    const toggleLabel = t.status === 'open' ? 'Закрыть тикет' : 'Переоткрыть';
    const nextStatus = t.status === 'open' ? 'closed' : 'open';
    const canToggle = isStaffView || t.status === 'open';

    return `
      <div class="card" data-ticket-id="${esc(t.id)}">
        <div class="between" style="margin-bottom:6px">
          <div>
            <b>${esc(t.id)}</b> — ${esc(t.subject)}
            ${isStaffView ? `<div class="ticket-meta">От: ${esc(t.firstName)} (${t.userId})</div>` : ''}
          </div>
          ${statusPill(t.status)}
        </div>
        <div>${msgsHtml}</div>
        <div class="row" style="margin-top:8px">
          <input type="text" class="ticket-reply-input" placeholder="Написать сообщение..." />
          <button class="btn btn-sm ticket-reply-btn">Отправить</button>
          ${canToggle ? `<button class="btn btn-sm btn-secondary ticket-status-btn" data-next="${nextStatus}">${toggleLabel}</button>` : ''}
        </div>
      </div>`;
  }

  function renderTicketsTab() {
    const listHtml = state.myTickets.length
      ? state.myTickets.map((t) => renderTicketCard(t, false)).join('')
      : `<div class="card center-muted">У вас пока нет тикетов.</div>`;

    return `
      <div class="card">
        <div class="card-title">Создать тикет</div>
        <div class="card-sub">Задайте вопрос администрации Skye clnx</div>
        <form id="create-ticket-form">
          <div class="field">
            <label class="field-label">Тема <span class="req-star">*</span></label>
            <input type="text" id="ticket-subject" placeholder="Например: Вопрос по заявке" required />
          </div>
          <div class="field">
            <label class="field-label">Сообщение <span class="req-star">*</span></label>
            <textarea id="ticket-message" placeholder="Опишите ваш вопрос..." required></textarea>
          </div>
          <button type="submit" class="btn" style="width:100%">Создать тикет</button>
        </form>
      </div>
      ${listHtml}`;
  }

  function bindTicketCardActions(onUpdated) {
    document.querySelectorAll('[data-ticket-id]').forEach((card) => {
      const ticketId = card.dataset.ticketId;
      const input = card.querySelector('.ticket-reply-input');
      const sendBtn = card.querySelector('.ticket-reply-btn');
      const statusBtn = card.querySelector('.ticket-status-btn');

      sendBtn?.addEventListener('click', async () => {
        const text = input.value.trim();
        if (!text) return;
        sendBtn.disabled = true;
        try {
          await api(`/api/tickets/${ticketId}/messages`, {
            method: 'POST',
            body: JSON.stringify({ text }),
          });
          toast('Сообщение отправлено');
          await onUpdated();
        } catch (err) {
          toast(`Ошибка: ${err.message}`);
          sendBtn.disabled = false;
        }
      });

      statusBtn?.addEventListener('click', async () => {
        const next = statusBtn.dataset.next;
        try {
          await api(`/api/tickets/${ticketId}/status`, {
            method: 'PATCH',
            body: JSON.stringify({ status: next }),
          });
          toast(next === 'closed' ? 'Тикет закрыт' : 'Тикет открыт');
          await onUpdated();
        } catch (err) {
          toast(`Ошибка: ${err.message}`);
        }
      });
    });
  }

  function bindTicketEvents() {
    const form = document.getElementById('create-ticket-form');
    form?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const subject = document.getElementById('ticket-subject').value;
      const message = document.getElementById('ticket-message').value;
      try {
        await api('/api/tickets', {
          method: 'POST',
          body: JSON.stringify({ subject, message }),
        });
        toast('✅ Тикет создан!');
        await loadUserData();
        render();
      } catch (err) {
        toast(`Ошибка: ${err.message}`);
      }
    });

    bindTicketCardActions(async () => {
      await loadUserData();
      render();
    });
  }

  // =========================================================
  // TAB 3: ADMIN PANEL
  // =========================================================
  function renderAdminTab() {
    if (!state.adminData) {
      return `<div class="card center-muted">Загрузка админ-панели...</div>`;
    }

    const subTabs = [
      { id: 'apps', label: `Анкеты (${state.adminData.applications.length})` },
      { id: 'builder', label: 'Конструктор заявок' },
      { id: 'tickets', label: `Тикеты (${state.adminData.tickets.length})` },
    ];
    if (state.role === 'owner') {
      subTabs.push({ id: 'ai', label: '🤖 ИИ (AI)' });
      subTabs.push({ id: 'admins', label: '👑 Админы' });
    }

    const navHtml = `
      <div class="subtabs">
        ${subTabs
          .map(
            (t) =>
              `<button class="subtab ${state.adminSubTab === t.id ? 'active' : ''}" data-subtab="${t.id}">${t.label}</button>`
          )
          .join('')}
      </div>`;

    let bodyHtml = '';
    if (state.adminSubTab === 'apps') bodyHtml = renderAdminApps();
    else if (state.adminSubTab === 'builder') bodyHtml = renderAdminBuilder();
    else if (state.adminSubTab === 'tickets') bodyHtml = renderAdminTickets();
    else if (state.adminSubTab === 'ai' && state.role === 'owner') bodyHtml = renderOwnerAi();
    else if (state.adminSubTab === 'admins' && state.role === 'owner') bodyHtml = renderOwnerAdmins();

    return navHtml + bodyHtml;
  }

  function renderAdminApps() {
    const apps = state.adminData.applications.filter((a) =>
      state.appFilter === 'all' ? true : a.status === state.appFilter
    );

    const filterHtml = `
      <div class="row-wrap" style="margin-bottom:10px">
        ${[
          ['all', 'Все'],
          ['pending', 'Ожидают'],
          ['accepted', 'Приняты'],
          ['rejected', 'Отклонены'],
        ]
          .map(
            ([k, label]) =>
              `<button class="btn btn-sm ${state.appFilter === k ? '' : 'btn-secondary'}" data-app-filter="${k}">${label}</button>`
          )
          .join('')}
      </div>`;

    const listHtml = apps.length
      ? apps
          .map((a) => {
            const answers = a.answers
              .map(
                (ans) => `
                <div class="answer-item">
                  <div class="answer-q">${esc(ans.label)}</div>
                  <div class="answer-v">${esc(ans.value || '—')}</div>
                </div>`
              )
              .join('');

            const aiHtml = a.aiEvaluation
              ? `<div class="ai-box">
                   🤖 <b>ИИ:</b> ${esc(a.aiEvaluation.decision)} (${a.aiEvaluation.confidence}%)<br/>
                   ${esc(a.aiEvaluation.reason)}
                 </div>`
              : '';

            const actionsHtml =
              a.status === 'pending'
                ? `<div class="row" style="margin-top:10px">
                     <input type="text" class="app-note-input" placeholder="Комментарий (необязательно)" />
                     <button class="btn btn-sm btn-success app-decide-btn" data-status="accepted">Принять</button>
                     <button class="btn btn-sm btn-danger app-decide-btn" data-status="rejected">Отклонить</button>
                   </div>`
                : `<div class="ticket-meta" style="margin-top:6px">Решение: ${esc(a.reviewedBy || '—')} ${a.reviewNote ? `• ${esc(a.reviewNote)}` : ''}</div>`;

            return `
              <div class="card" data-app-id="${esc(a.id)}">
                <div class="between" style="margin-bottom:8px">
                  <div>
                    <b>${esc(a.categoryTitle)}</b> — ${esc(a.firstName)} ${a.username ? `(@${esc(a.username)})` : ''}
                    <div class="ticket-meta">ID: ${a.userId} • ${new Date(a.createdAt).toLocaleString('ru-RU')}</div>
                  </div>
                  ${statusPill(a.status)}
                </div>
                ${answers}
                ${aiHtml}
                ${actionsHtml}
              </div>`;
          })
          .join('')
      : `<div class="card center-muted">Заявок нет.</div>`;

    return filterHtml + listHtml;
  }

  function renderAdminBuilder() {
    const cats = state.categories;
    const activeCat = cats.find((c) => c.id === state.selectedBuilderCatId) || cats[0];

    const catPills = cats
      .map(
        (c) => `
        <button class="subtab ${activeCat && c.id === activeCat.id ? 'active' : ''}" data-builder-cat="${esc(c.id)}">
          ${esc(c.title)} ${c.status === 'closed' ? '🔒' : ''}
        </button>`
      )
      .join('');

    let catEditorHtml = '';
    if (activeCat) {
      const questionsHtml = activeCat.questions.length
        ? activeCat.questions
            .map(
              (q, idx) => `
              <div class="answer-item between" data-qid="${esc(q.id)}">
                <div style="flex:1">
                  <b>${idx + 1}. ${esc(q.label)}</b>
                  <div class="ticket-meta">Тип: ${q.type === 'textarea' ? 'Длинный текст' : 'Короткий текст'} • ${q.required ? 'Обязательный' : 'Необязательный'}</div>
                </div>
                <button class="btn btn-sm btn-danger del-q-btn">Удалить</button>
              </div>`
            )
            .join('')
        : `<div class="center-muted">Вопросов пока нет.</div>`;

      catEditorHtml = `
        <div class="card">
          <div class="between" style="margin-bottom:10px">
            <div class="card-title" style="margin:0">Настройки: ${esc(activeCat.title)}</div>
            ${statusPill(activeCat.status)}
          </div>
          <div class="field">
            <label class="field-label">Название заявки</label>
            <input type="text" id="edit-cat-title" value="${esc(activeCat.title)}" />
          </div>
          <div class="field">
            <label class="field-label">Подзаголовок</label>
            <input type="text" id="edit-cat-sub" value="${esc(activeCat.subtitle)}" />
          </div>
          <div class="field">
            <label class="field-label">Статус приёма заявок</label>
            <select id="edit-cat-status">
              <option value="open" ${activeCat.status === 'open' ? 'selected' : ''}>Открыта</option>
              <option value="closed" ${activeCat.status === 'closed' ? 'selected' : ''}>Временно закрыта</option>
            </select>
          </div>
          <div class="field">
            <label class="field-label">Сообщение при закрытии</label>
            <input type="text" id="edit-cat-closed-msg" value="${esc(activeCat.closedMessage)}" />
          </div>
          <div class="row-wrap">
            <button class="btn btn-sm" id="save-cat-btn">Сохранить категорию</button>
            <button class="btn btn-sm btn-danger" id="del-cat-btn">Удалить категорию</button>
          </div>
        </div>

        <div class="card">
          <div class="card-title">Вопросы анкеты (${activeCat.questions.length})</div>
          ${questionsHtml}
          <hr style="border:0;border-top:1px solid var(--border);margin:12px 0" />
          <div class="card-title" style="font-size:14px">Добавить вопрос</div>
          <div class="field">
            <input type="text" id="new-q-label" placeholder="Текст вопроса" />
          </div>
          <div class="row-wrap" style="margin-bottom:10px">
            <select id="new-q-type" style="flex:1">
              <option value="short">Короткий ввод</option>
              <option value="textarea">Длинный текст</option>
            </select>
            <label class="checkbox-row">
              <input type="checkbox" id="new-q-req" checked />
              <span>Обязательный</span>
            </label>
          </div>
          <div class="field">
            <input type="text" id="new-q-placeholder" placeholder="Подсказка (placeholder)" />
          </div>
          <button class="btn btn-sm btn-success" id="add-q-btn">+ Добавить вопрос</button>
        </div>`;
    }

    return `
      <div class="card">
        <div class="card-title">Добавить новую категорию заявок</div>
        <div class="row">
          <input type="text" id="new-cat-title" placeholder="Например: В состав / Дизайнер" />
          <button class="btn btn-sm" id="add-cat-btn">+ Добавить</button>
        </div>
      </div>
      <div class="subtabs">${catPills}</div>
      ${catEditorHtml}`;
  }

  function renderAdminTickets() {
    const tickets = state.adminData.tickets;
    if (!tickets.length) {
      return `<div class="card center-muted">Тикетов пока нет.</div>`;
    }
    return tickets.map((t) => renderTicketCard(t, true)).join('');
  }

  function renderOwnerAi() {
    const ai = state.adminData.aiSettings || {};
    return `
      <div class="card">
        <div class="card-title">Настройка ИИ для проверки заявок</div>
        <div class="card-sub">Подключите OpenAI, OpenRouter, Groq или любой кастомный OpenAI-совместимый сервер</div>
        <div class="field">
          <label class="checkbox-row">
            <input type="checkbox" id="ai-enabled" ${ai.enabled ? 'checked' : ''} />
            <span>Включить ИИ-анализ новых заявок</span>
          </label>
        </div>
        <div class="field">
          <label class="field-label">Режим работы ИИ</label>
          <select id="ai-mode">
            <option value="notify_only" ${ai.mode === 'notify_only' ? 'selected' : ''}>Только оценивать и отправлять уведомление админам</option>
            <option value="auto_decide" ${ai.mode === 'auto_decide' ? 'selected' : ''}>Сама думает и автоматически принимает / отклоняет</option>
          </select>
        </div>
        <div class="field">
          <label class="field-label">Custom Server / Base URL</label>
          <input type="url" id="ai-base-url" value="${esc(ai.baseUrl || '')}" placeholder="https://api.openai.com/v1" />
        </div>
        <div class="field">
          <label class="field-label">API Key ${ai.hasApiKey ? '(сохранён)' : ''}</label>
          <input type="password" id="ai-api-key" value="${esc(ai.apiKey || '')}" placeholder="sk-..." />
        </div>
        <div class="field">
          <label class="field-label">Модель</label>
          <input type="text" id="ai-model" value="${esc(ai.model || '')}" placeholder="gpt-4o-mini" />
        </div>
        <div class="field">
          <label class="field-label">Системный промпт (критерии отбора)</label>
          <textarea id="ai-prompt" style="min-height:100px">${esc(ai.systemPrompt || '')}</textarea>
        </div>
        <div class="field">
          <label class="field-label">Доп. HTTP-заголовки (JSON, необязательно)</label>
          <input type="text" id="ai-headers" value="${esc(ai.customHeadersJson || '')}" placeholder='{"X-Custom":"value"}' />
        </div>
        <div class="row-wrap">
          <button class="btn" id="save-ai-btn">Сохранить настройки ИИ</button>
          <button class="btn btn-secondary" id="test-ai-btn">Тест подключения</button>
        </div>
      </div>`;
  }

  function renderOwnerAdmins() {
    const owners = state.adminData.owners || [];
    const admins = state.adminData.admins || [];

    const ownersHtml = owners.length
      ? owners.map((id) => `<div class="answer-item">👑 Owner ID: <code>${id}</code></div>`).join('')
      : `<div class="center-muted">Не заданы в src/config.js</div>`;

    const adminsHtml = admins.length
      ? admins
          .map(
            (a) => `
            <div class="answer-item between">
              <div>
                🛡 <b>${a.userId}</b> ${a.label ? `— ${esc(a.label)}` : ''}
              </div>
              <button class="btn btn-sm btn-danger del-admin-btn" data-uid="${a.userId}">Удалить</button>
            </div>`
          )
          .join('')
      : `<div class="center-muted">Админов пока нет.</div>`;

    return `
      <div class="card">
        <div class="card-title">Owners (задаются в коде / .env)</div>
        ${ownersHtml}
      </div>
      <div class="card">
        <div class="card-title">Admins (управляет Owner)</div>
        <div class="row-wrap" style="margin-bottom:10px">
          <input type="number" id="new-admin-id" placeholder="Telegram ID" style="flex:1;min-width:130px" />
          <input type="text" id="new-admin-label" placeholder="Ник / заметка" style="flex:1;min-width:130px" />
          <button class="btn btn-sm btn-success" id="add-admin-btn">+ Добавить</button>
        </div>
        ${adminsHtml}
      </div>`;
  }

  function bindAdminEvents() {
    document.querySelectorAll('[data-subtab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.adminSubTab = btn.dataset.subtab;
        render();
      });
    });

    // Apps filter & decisions
    document.querySelectorAll('[data-app-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.appFilter = btn.dataset.appFilter;
        render();
      });
    });

    document.querySelectorAll('[data-app-id]').forEach((card) => {
      const appId = card.dataset.appId;
      card.querySelectorAll('.app-decide-btn').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const status = btn.dataset.status;
          const note = card.querySelector('.app-note-input')?.value || '';
          btn.disabled = true;
          try {
            await api(`/api/admin/applications/${appId}/decision`, {
              method: 'POST',
              body: JSON.stringify({ status, note }),
            });
            toast(status === 'accepted' ? '✅ Заявка принята' : '❌ Заявка отклонена');
            await loadAdminData();
            render();
          } catch (err) {
            toast(`Ошибка: ${err.message}`);
            btn.disabled = false;
          }
        });
      });
    });

    // Builder
    document.querySelectorAll('[data-builder-cat]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.selectedBuilderCatId = btn.dataset.builderCat;
        render();
      });
    });

    document.getElementById('add-cat-btn')?.addEventListener('click', async () => {
      const title = document.getElementById('new-cat-title').value;
      try {
        const res = await api('/api/admin/categories', {
          method: 'POST',
          body: JSON.stringify({ title }),
        });
        state.selectedBuilderCatId = res.category.id;
        toast('✅ Категория добавлена');
        await loadAdminData();
        render();
      } catch (err) {
        toast(`Ошибка: ${err.message}`);
      }
    });

    document.getElementById('save-cat-btn')?.addEventListener('click', async () => {
      try {
        await api(`/api/admin/categories/${state.selectedBuilderCatId}`, {
          method: 'PATCH',
          body: JSON.stringify({
            title: document.getElementById('edit-cat-title').value,
            subtitle: document.getElementById('edit-cat-sub').value,
            status: document.getElementById('edit-cat-status').value,
            closedMessage: document.getElementById('edit-cat-closed-msg').value,
          }),
        });
        toast('✅ Категория обновлена');
        await loadAdminData();
        render();
      } catch (err) {
        toast(`Ошибка: ${err.message}`);
      }
    });

    document.getElementById('del-cat-btn')?.addEventListener('click', async () => {
      try {
        await api(`/api/admin/categories/${state.selectedBuilderCatId}`, { method: 'DELETE' });
        state.selectedBuilderCatId = null;
        toast('🗑 Категория удалена');
        await loadAdminData();
        render();
      } catch (err) {
        toast(`Ошибка: ${err.message}`);
      }
    });

    document.getElementById('add-q-btn')?.addEventListener('click', async () => {
      try {
        await api(`/api/admin/categories/${state.selectedBuilderCatId}/questions`, {
          method: 'POST',
          body: JSON.stringify({
            label: document.getElementById('new-q-label').value,
            type: document.getElementById('new-q-type').value,
            required: document.getElementById('new-q-req').checked,
            placeholder: document.getElementById('new-q-placeholder').value,
          }),
        });
        toast('✅ Вопрос добавлен');
        await loadAdminData();
        render();
      } catch (err) {
        toast(`Ошибка: ${err.message}`);
      }
    });

    document.querySelectorAll('[data-qid]').forEach((row) => {
      row.querySelector('.del-q-btn')?.addEventListener('click', async () => {
        try {
          await api(
            `/api/admin/categories/${state.selectedBuilderCatId}/questions/${row.dataset.qid}`,
            { method: 'DELETE' }
          );
          toast('🗑 Вопрос удалён');
          await loadAdminData();
          render();
        } catch (err) {
          toast(`Ошибка: ${err.message}`);
        }
      });
    });

    // Admin tickets
    if (state.adminSubTab === 'tickets') {
      bindTicketCardActions(async () => {
        await loadAdminData();
        render();
      });
    }

    // Owner AI
    document.getElementById('save-ai-btn')?.addEventListener('click', async () => {
      try {
        await api('/api/owner/ai', {
          method: 'PUT',
          body: JSON.stringify({
            enabled: document.getElementById('ai-enabled').checked,
            mode: document.getElementById('ai-mode').value,
            baseUrl: document.getElementById('ai-base-url').value,
            apiKey: document.getElementById('ai-api-key').value,
            model: document.getElementById('ai-model').value,
            systemPrompt: document.getElementById('ai-prompt').value,
            customHeadersJson: document.getElementById('ai-headers').value,
          }),
        });
        toast('✅ Настройки ИИ сохранены');
        await loadAdminData();
        render();
      } catch (err) {
        toast(`Ошибка: ${err.message}`);
      }
    });

    document.getElementById('test-ai-btn')?.addEventListener('click', async () => {
      const btn = document.getElementById('test-ai-btn');
      btn.disabled = true;
      btn.textContent = 'Проверка...';
      try {
        const res = await api('/api/owner/ai/test', {
          method: 'POST',
          body: JSON.stringify({
            baseUrl: document.getElementById('ai-base-url').value,
            apiKey: document.getElementById('ai-api-key').value,
            model: document.getElementById('ai-model').value,
            customHeadersJson: document.getElementById('ai-headers').value,
          }),
        });
        toast(`✅ ИИ ответил: ${res.reply}`);
      } catch (err) {
        toast(`❌ Ошибка ИИ: ${err.message}`);
      } finally {
        btn.disabled = false;
        btn.textContent = 'Тест подключения';
      }
    });

    // Owner Admins
    document.getElementById('add-admin-btn')?.addEventListener('click', async () => {
      try {
        await api('/api/owner/admins', {
          method: 'POST',
          body: JSON.stringify({
            userId: Number(document.getElementById('new-admin-id').value),
            label: document.getElementById('new-admin-label').value,
          }),
        });
        toast('✅ Админ добавлен');
        await loadAdminData();
        render();
      } catch (err) {
        toast(`Ошибка: ${err.message}`);
      }
    });

    document.querySelectorAll('.del-admin-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          await api(`/api/owner/admins/${btn.dataset.uid}`, { method: 'DELETE' });
          toast('🗑 Админ удалён');
          await loadAdminData();
          render();
        } catch (err) {
          toast(`Ошибка: ${err.message}`);
        }
      });
    });
  }

  // Main tab switching
  document.querySelectorAll('#main-tabs .tab').forEach((btn) => {
    btn.addEventListener('click', async () => {
      state.activeTab = btn.dataset.tab;
      if (state.activeTab === 'admin') {
        await loadAdminData();
      } else {
        await loadUserData();
      }
      render();
    });
  });

  loadInitial();
})();
