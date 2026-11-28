import http from 'node:http';
import worker from './src/worker.js';

// In-memory stand-in for Workers KV. Lost on restart or when Render puts the free service to sleep.
export function makeKV() {
  const m = new Map();
  const alive = e => e && (!e.exp || e.exp > Date.now());
  return {
    async get(k) { const e = m.get(k); if (alive(e)) return e.v; m.delete(k); return null; },
    async put(k, v, o = {}) {
      m.set(k, { v, exp: o.expirationTtl ? Date.now() + o.expirationTtl * 1000 : 0 });
      if (k.startsWith('rep:')) console.log('REPORT', v); // developer messages: read them in Render > Logs
      if (m.size > 3000) { for (const [kk, e] of m) if (!alive(e)) m.delete(kk); }
    },
    async list({ prefix }) { return { keys: [...m.keys()].filter(k => k.startsWith(prefix) && alive(m.get(k))).map(name => ({ name })) }; },
  };
}

export function makeHandler(env) {
  return async (req, res) => {
    try {
      if (req.url === '/health' || req.url === '/') {
        const o = req.headers.origin || '';
        const allowed = String(env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim());
        res.writeHead(200, { 'Content-Type': 'text/plain', 'Access-Control-Allow-Origin': allowed.includes(o) ? o : (allowed[0] || '*') });
        return res.end('ok');
      }
      const chunks = []; let size = 0;
      for await (const c of req) { size += c.length; if (size > 20000) { res.writeHead(413); return res.end(); } chunks.push(c); }
      const h = { ...req.headers };
      const xff = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
      h['cf-connecting-ip'] = req.headers['true-client-ip'] || req.headers['cf-connecting-ip'] || xff || req.socket.remoteAddress || 'local';
      const r = new Request('http://localhost' + req.url, {
        method: req.method, headers: h,
        body: ['GET', 'HEAD'].includes(req.method) ? undefined : Buffer.concat(chunks),
      });
      const out = await worker.fetch(r, env);
      res.writeHead(out.status, Object.fromEntries(out.headers));
      res.end(Buffer.from(await out.arrayBuffer()));
    } catch (e) {
      console.error('ERR', e && e.message);
      res.writeHead(500); res.end();
    }
  };
}

if (process.argv[1] && process.argv[1].endsWith('server.js')) {
  const env = {
    AI_API_KEY: process.env.AI_API_KEY,
    AI_MODEL: process.env.AI_MODEL || 'gemini-3.5-flash-lite',
    AI_BASE_URL: process.env.AI_BASE_URL,
    ALLOWED_ORIGINS: process.env.ALLOWED_ORIGINS || 'https://final-step1.neocities.org',
    DAILY_CAP: process.env.DAILY_CAP || '1500',
    ADMIN_TOKEN: process.env.ADMIN_TOKEN,
    KV: makeKV(),
  };
  const port = process.env.PORT || 10000;
  http.createServer(makeHandler(env)).listen(port, '0.0.0.0', () => console.log('listening', port));
}
