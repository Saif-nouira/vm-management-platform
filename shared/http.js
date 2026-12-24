'use strict';
const http = require('node:http');
const { AppError } = require('./rules');

const MAX_BODY = 16 * 1024;

function sendJson(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(text),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(text);
}

async function readJson(req) {
  if (!/^application\/json\b/i.test(req.headers['content-type'] || '')) {
    throw new AppError(415, 'JSON_REQUIRED', 'Send the request as application/json.');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw new AppError(413, 'BODY_TOO_LARGE', 'The request is too large.');
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new AppError(400, 'INVALID_JSON', 'The request is not valid JSON.');
  }
}

/**
 * Small router. Routes look like { 'GET /vms/:name': handler }.
 * A handler receives { params, body } and returns [status, body].
 */
function createServer({ routes, guard, label }) {
  const table = Object.entries(routes).map(([key, handler]) => {
    const [method, path] = key.split(' ');
    return { method, parts: path.split('/'), handler };
  });

  function match(method, pathname) {
    const parts = pathname.split('/');
    let pathExists = false;
    for (const route of table) {
      if (route.parts.length !== parts.length) continue;
      const params = {};
      const ok = route.parts.every((part, i) => {
        if (!part.startsWith(':')) return part === parts[i];
        try { params[part.slice(1)] = decodeURIComponent(parts[i]); } catch { return false; }
        return true;
      });
      if (!ok) continue;
      pathExists = true;
      if (route.method === method) return { handler: route.handler, params };
    }
    throw pathExists
      ? new AppError(405, 'METHOD_NOT_ALLOWED', 'This method is not allowed here.')
      : new AppError(404, 'NOT_FOUND', 'This address does not exist.');
  }

  return http.createServer(async (req, res) => {
    const started = Date.now();
    let status = 500;
    try {
      if (guard) guard(req);
      const { handler, params } = match(req.method, req.url.split('?')[0]);
      const body = req.method === 'GET' ? undefined : await readJson(req);
      const [code, result] = await handler({ params, body });
      status = code;
      sendJson(res, code, result);
    } catch (err) {
      const known = err instanceof AppError;
      status = known ? err.status : 500;
      if (!known) console.error(`[${label}]`, err);
      sendJson(res, status, {
        error: {
          code: known ? err.code : 'INTERNAL_ERROR',
          message: known ? err.message : 'Something went wrong on the server. Check its log for details.',
          ...(known && err.fields ? { fields: err.fields } : {}),
        },
      });
    }
    if (req.method !== 'GET' || status >= 500) {
      console.log(`[${label}] ${new Date().toISOString()} ${req.method} ${req.url} ${status} ${Date.now() - started}ms`);
    }
  });
}

module.exports = { createServer };
