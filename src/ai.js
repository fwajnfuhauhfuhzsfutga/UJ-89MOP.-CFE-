function parseExtraHeaders(customHeadersJson) {
  if (!customHeadersJson || !customHeadersJson.trim()) return {};
  try {
    const parsed = JSON.parse(customHeadersJson);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed;
    }
  } catch {
    // Ignore malformed optional headers
  }
  return {};
}

function extractJsonObject(text) {
  if (!text) return null;
  const trimmed = text.trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    const match = trimmed.match(/\{[\s\S]*\}/);
    if (!match) return null;
    try {
      return JSON.parse(match[0]);
    } catch {
      return null;
    }
  }
}

async function callChatCompletion(aiSettings, messages) {
  const baseUrl = (aiSettings.baseUrl || 'https://api.openai.com/v1').replace(/\/+$/, '');
  const endpoint = baseUrl.endsWith('/chat/completions')
    ? baseUrl
    : `${baseUrl}/chat/completions`;

  const headers = {
    'Content-Type': 'application/json',
    ...parseExtraHeaders(aiSettings.customHeadersJson),
  };

  if (aiSettings.apiKey) {
    headers.Authorization = `Bearer ${aiSettings.apiKey}`;
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 30000);

  try {
    const resp = await fetch(endpoint, {
      method: 'POST',
      headers,
      signal: controller.signal,
      body: JSON.stringify({
        model: aiSettings.model || 'gpt-4o-mini',
        temperature: 0.2,
        messages,
      }),
    });

    const rawText = await resp.text();
    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status}: ${rawText.slice(0, 300)}`);
    }

    const data = JSON.parse(rawText);
    const content = data?.choices?.[0]?.message?.content;
    if (!content) {
      throw new Error('Пустой ответ от AI-сервера');
    }
    return content;
  } finally {
    clearTimeout(timeout);
  }
}

async function evaluateApplication(aiSettings, application) {
  if (!aiSettings.enabled) return null;
  if (!aiSettings.baseUrl) {
    return {
      decision: 'review',
      confidence: 0,
      reason: 'Не указан URL AI-сервера',
      rawError: 'Missing baseUrl',
    };
  }

  const answersText = application.answers
    .map((a, idx) => `${idx + 1}. ${a.label}\nОтвет: ${a.value || '(пусто)'}`)
    .join('\n\n');

  const userPrompt = [
    `Категория заявки: ${application.categoryTitle}`,
    `Кандидат: ${application.firstName} (@${application.username || 'без username'}, ID: ${application.userId})`,
    '',
    'Ответы на анкету:',
    answersText,
  ].join('\n');

  try {
    const content = await callChatCompletion(aiSettings, [
      { role: 'system', content: aiSettings.systemPrompt },
      { role: 'user', content: userPrompt },
    ]);

    const parsed = extractJsonObject(content);
    if (!parsed) {
      return {
        decision: 'review',
        confidence: 50,
        reason: content.slice(0, 400),
        rawError: null,
      };
    }

    const rawDecision = String(parsed.decision || '').toLowerCase();
    const decision =
      rawDecision === 'accept' ? 'accept' : rawDecision === 'reject' ? 'reject' : 'review';
    const confidence = Math.max(0, Math.min(100, Number(parsed.confidence || 0)));
    const reason = String(parsed.reason || 'Без комментария').slice(0, 500);

    return {
      decision,
      confidence,
      reason,
      rawError: null,
    };
  } catch (err) {
    return {
      decision: 'review',
      confidence: 0,
      reason: `Ошибка AI: ${err.message}`,
      rawError: err.message,
    };
  }
}

async function testAiConnection(aiSettings) {
  const content = await callChatCompletion(aiSettings, [
    { role: 'system', content: 'Ответь одним словом: OK' },
    { role: 'user', content: 'Ping' },
  ]);
  return { ok: true, reply: String(content).slice(0, 120) };
}

module.exports = {
  evaluateApplication,
  testAiConnection,
  extractJsonObject,
};
