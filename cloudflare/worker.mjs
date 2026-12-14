const kinds = new Set(['Ямы и провалы', 'Разбитая плитка', 'Разрушенный асфальт', 'Другое']);
const maxBytes = 8192;

function validate(value) {
  const { lat, lon, kind, description } = value ?? {};
  if (!Number.isFinite(lat) || !Number.isFinite(lon) ||
      lat < 44.9488 || lat > 45.1201 || lon < 41.6957 || lon > 42.1467) {
    throw new Error('Укажите место в районе Ставрополя.');
  }
  const text = typeof description === 'string' ? description.trim() : '';
  if (!kinds.has(kind) || text.length < 10 || text.length > 500) {
    throw new Error('Выберите тип дефекта и добавьте описание от 10 до 500 символов.');
  }
  return [Number(lat.toFixed(6)), Number(lon.toFixed(6)), kind, text];
}

async function readReport(request) {
  const type = request.headers.get('Content-Type')?.split(';')[0].trim();
  if (type !== 'application/json' || !request.body) {
    throw new Error('Ожидается сообщение в формате JSON.');
  }
  const reader = request.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let bytes = 0;
  let text = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes) {
        await reader.cancel();
        throw new Error('Сообщение слишком большое.');
      }
      text += decoder.decode(value, { stream: true });
    }
    return JSON.parse(text + decoder.decode());
  } finally {
    reader.releaseLock();
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = request.headers.get('Origin');
    const allowed = !!origin && (origin === url.origin || origin === env.ALLOWED_ORIGIN);
    const headers = { 'Cache-Control': 'no-store', Vary: 'Origin' };
    if (allowed) headers['Access-Control-Allow-Origin'] = origin;
    const json = (body, status = 200) => Response.json(body, { status, headers });

    if (url.pathname !== '/api/reports') {
      return json({ error: 'Страница не найдена.' }, 404);
    }
    if (origin && !allowed) return json({ error: 'Откройте форму на сайте карты.' }, 403);
    if (request.method === 'OPTIONS' && allowed) {
      return new Response(null, {
        status: 204,
        headers: { ...headers, 'Access-Control-Allow-Methods': 'GET, POST', 'Access-Control-Allow-Headers': 'Content-Type' },
      });
    }
    try {
      if (request.method === 'GET') {
        const { results } = await env.DB.prepare(
          "SELECT id, lat, lon, kind, description, created FROM reports WHERE status = 'approved' ORDER BY created DESC"
        ).all();
        return json(results);
      }
      if (request.method !== 'POST') return json({ error: 'Метод не поддерживается.' }, 405);
      if (!allowed) return json({ error: 'Откройте форму на сайте карты.' }, 403);
      const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
      const { success } = await env.REPORT_LIMIT.limit({ key: ip });
      if (!success) return json({ error: 'Слишком много сообщений. Попробуйте через минуту.' }, 429);

      let payload;
      try {
        payload = await readReport(request);
      } catch (error) {
        const message = error instanceof SyntaxError || error instanceof TypeError
          ? 'Некорректный формат сообщения.' : error.message;
        return json({ error: message }, 400);
      }
      let report;
      try {
        report = validate(payload);
      } catch (error) {
        return json({ error: error.message }, 400);
      }
      const id = crypto.randomUUID().replaceAll('-', '').slice(0, 12);
      await env.DB.prepare(
        'INSERT INTO reports (id, lat, lon, kind, description, created) VALUES (?, ?, ?, ?, ?, ?)'
      ).bind(id, ...report, new Date().toISOString()).run();
      return json({ id }, 201);
    } catch (error) {
      console.error(error);
      return json({ error: 'Сервер сообщений недоступен. Попробуйте позже.' }, 503);
    }
  },
};
