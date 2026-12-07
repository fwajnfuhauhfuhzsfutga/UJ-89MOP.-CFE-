const path = require('path');
const express = require('express');
const config = require('./config');
const { createAuthMiddleware, requireRole } = require('./auth');
const { evaluateApplication, testAiConnection } = require('./ai');

function createServer(store, botService) {
  const app = express();
  app.use(express.json({ limit: '1mb' }));

  const publicDir = path.join(__dirname, '..', 'public');
  app.use(express.static(publicDir));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, time: new Date().toISOString() });
  });

  const auth = createAuthMiddleware(store);
  app.use('/api', auth);

  // --- User endpoints ---
  app.get('/api/me', (req, res) => {
    res.json({
      user: req.tgUser,
      role: req.role,
      categories: store.getCategories(),
    });
  });

  app.get('/api/categories', (_req, res) => {
    res.json({ categories: store.getCategories() });
  });

  app.get('/api/applications/my', (req, res) => {
    const list = store.getApplications({ userId: req.tgUser.id });
    res.json({ applications: list });
  });

  app.post('/api/applications', async (req, res) => {
    try {
      const { categoryId, answers } = req.body || {};
      let application = store.createApplication({
        categoryId,
        user: req.tgUser,
        answers,
      });

      const aiSettings = store.getAiSettings({ maskKey: false });
      if (aiSettings.enabled) {
        const evaluation = await evaluateApplication(aiSettings, application);
        const patch = { aiEvaluation: evaluation };

        if (
          aiSettings.mode === 'auto_decide' &&
          (evaluation.decision === 'accept' || evaluation.decision === 'reject')
        ) {
          patch.status = evaluation.decision === 'accept' ? 'accepted' : 'rejected';
          patch.reviewedBy = 'AI';
          patch.reviewNote = evaluation.reason;
        }
        application = store.updateApplication(application.id, patch);
      }

      // Notify staff (and applicant if AI auto-decided)
      await botService.notifyNewApplication(application);
      if (application.status !== 'pending') {
        await botService.notifyApplicationDecision(application, 'AI');
      }

      res.status(201).json({ application });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  // --- Tickets (user + staff) ---
  app.get('/api/tickets/my', (req, res) => {
    const tickets = store.getTickets({ userId: req.tgUser.id });
    res.json({ tickets });
  });

  app.post('/api/tickets', async (req, res) => {
    try {
      const { subject, message } = req.body || {};
      const ticket = store.createTicket({
        user: req.tgUser,
        subject,
        message,
      });
      await botService.notifyNewTicket(ticket);
      res.status(201).json({ ticket });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/api/tickets/:id/messages', async (req, res) => {
    try {
      const { text } = req.body || {};
      const { ticket, message } = store.addTicketMessage(req.params.id, {
        user: req.tgUser,
        text,
      });
      await botService.notifyTicketReply(ticket, message);
      res.json({ ticket, message });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.patch('/api/tickets/:id/status', (req, res) => {
    try {
      const ticket = store.getTicket(req.params.id);
      if (!ticket) return res.status(404).json({ error: 'Тикет не найден' });

      if (req.role === 'user' && Number(ticket.userId) !== Number(req.tgUser.id)) {
        return res.status(403).json({ error: 'Нет доступа к этому тикету' });
      }
      const nextStatus = req.body?.status === 'closed' ? 'closed' : 'open';
      if (req.role === 'user' && nextStatus !== 'closed') {
        return res.status(403).json({ error: 'Только администратор может переоткрыть тикет' });
      }
      const updated = store.setTicketStatus(ticket.id, nextStatus);
      res.json({ ticket: updated });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  // --- Admin endpoints (Admin + Owner) ---
  app.get('/api/admin/overview', requireRole('admin'), (req, res) => {
    res.json({
      role: req.role,
      categories: store.getCategories(),
      applications: store.getApplications(),
      tickets: store.getTickets(),
      owners: config.OWNER_IDS,
      admins: store.getAdmins(),
      aiSettings: req.role === 'owner' ? store.getAiSettings({ maskKey: true }) : null,
    });
  });

  app.post('/api/admin/applications/:id/decision', requireRole('admin'), async (req, res) => {
    try {
      const { status, note } = req.body || {};
      if (status !== 'accepted' && status !== 'rejected') {
        return res.status(400).json({ error: 'Некорректный статус решения' });
      }
      const actor = req.tgUser.username
        ? `@${req.tgUser.username}`
        : `ID ${req.tgUser.id}`;

      const updated = store.updateApplication(req.params.id, {
        status,
        reviewedBy: actor,
        reviewNote: String(note || '').trim(),
      });
      await botService.notifyApplicationDecision(updated, actor);
      res.json({ application: updated });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  // Categories CRUD
  app.post('/api/admin/categories', requireRole('admin'), (req, res) => {
    try {
      const category = store.addCategory(req.body || {});
      res.status(201).json({ category });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.patch('/api/admin/categories/:id', requireRole('admin'), (req, res) => {
    try {
      const category = store.updateCategory(req.params.id, req.body || {});
      res.json({ category });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.delete('/api/admin/categories/:id', requireRole('admin'), (req, res) => {
    const ok = store.deleteCategory(req.params.id);
    if (!ok) return res.status(404).json({ error: 'Категория не найдена' });
    res.json({ ok: true });
  });

  // Questions CRUD
  app.post('/api/admin/categories/:id/questions', requireRole('admin'), (req, res) => {
    try {
      const question = store.addQuestion(req.params.id, req.body || {});
      res.status(201).json({ question });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.patch('/api/admin/categories/:id/questions/:qid', requireRole('admin'), (req, res) => {
    try {
      const question = store.updateQuestion(req.params.id, req.params.qid, req.body || {});
      res.json({ question });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.delete('/api/admin/categories/:id/questions/:qid', requireRole('admin'), (req, res) => {
    try {
      const ok = store.deleteQuestion(req.params.id, req.params.qid);
      if (!ok) return res.status(404).json({ error: 'Вопрос не найден' });
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  // --- Owner-only endpoints ---
  app.get('/api/owner/admins', requireRole('owner'), (_req, res) => {
    res.json({ owners: config.OWNER_IDS, admins: store.getAdmins() });
  });

  app.post('/api/owner/admins', requireRole('owner'), (req, res) => {
    try {
      const { userId, label } = req.body || {};
      const admin = store.addAdmin(userId, req.tgUser.id, label);
      res.status(201).json({ admin });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.delete('/api/owner/admins/:userId', requireRole('owner'), (req, res) => {
    const ok = store.removeAdmin(req.params.userId);
    if (!ok) return res.status(404).json({ error: 'Админ не найден' });
    res.json({ ok: true });
  });

  app.get('/api/owner/ai', requireRole('owner'), (_req, res) => {
    res.json({ aiSettings: store.getAiSettings({ maskKey: true }) });
  });

  app.put('/api/owner/ai', requireRole('owner'), (req, res) => {
    const aiSettings = store.updateAiSettings(req.body || {});
    res.json({ aiSettings });
  });

  app.post('/api/owner/ai/test', requireRole('owner'), async (req, res) => {
    try {
      const current = store.getAiSettings({ maskKey: false });
      const override = req.body || {};
      const effective = {
        ...current,
        ...override,
        apiKey:
          override.apiKey && !String(override.apiKey).includes('••••')
            ? override.apiKey
            : current.apiKey,
      };
      const result = await testAiConnection(effective);
      res.json(result);
    } catch (err) {
      res.status(400).json({ ok: false, error: err.message });
    }
  });

  // SPA fallback
  app.get('*', (_req, res) => {
    res.sendFile(path.join(publicDir, 'index.html'));
  });

  return app;
}

module.exports = { createServer };
