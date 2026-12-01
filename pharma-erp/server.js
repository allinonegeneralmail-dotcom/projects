// HTTP layer: password login, JSON API, static files. No dependencies.
import http from 'node:http';
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { openStore, ValidationError } from './store.js';

const PUBLIC_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'public');
const SESSION_MS = 12 * 60 * 60 * 1000;
const MAX_BODY = 512 * 1024;
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json',
};

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const hashPassword = (password, salt) => scryptSync(password, salt, 64).toString('hex');

export function createApp(store) {
  const sessions = new Map(); // token → expiry (ms)
  const failures = new Map(); // ip → { count, until }

  function sessionOf(req) {
    const token = /(?:^|;\s*)sid=([a-f0-9]{64})/.exec(req.headers.cookie ?? '')?.[1];
    const expiry = token && sessions.get(token);
    if (!expiry) return null;
    if (expiry < Date.now()) { sessions.delete(token); return null; }
    return token;
  }

  function startSession(req, res) {
    const token = randomBytes(32).toString('hex');
    sessions.set(token, Date.now() + SESSION_MS);
    const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
    res.setHeader('Set-Cookie', `sid=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_MS / 1000}${secure}`);
  }

  function checkPassword(password) {
    if (typeof password !== 'string' || password.length < 8 || password.length > 200) {
      throw new ValidationError('Password must be at least 8 characters.');
    }
    return password;
  }

  async function body(req) {
    if (!(req.headers['content-type'] ?? '').startsWith('application/json')) {
      throw new HttpError(415, 'Send JSON.');
    }
    let size = 0;
    const chunks = [];
    for await (const chunk of req) {
      size += chunk.length;
      if (size > MAX_BODY) throw new HttpError(413, 'Request is too large.');
      chunks.push(chunk);
    }
    try {
      const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error();
      return parsed;
    } catch {
      throw new HttpError(400, 'Request body is not valid JSON.');
    }
  }

  const found = value => { if (!value) throw new HttpError(404, 'Not found.'); return value; };

  // [method, pattern, handler(ctx)] — ctx: { params, query, body() }
  const routes = [
    ['GET', '/api/company', () => store.getCompany()],
    ['PUT', '/api/company', async c => store.saveCompany(await c.body())],

    ['GET', '/api/items', c => store.listItems(c.query.get('q') ?? '')],
    ['POST', '/api/items', async c => store.saveItem(await c.body())],
    ['GET', '/api/items/:id', c => store.getItem(c.params.id)],
    ['PUT', '/api/items/:id', async c => store.saveItem(await c.body(), Number(c.params.id))],
    ['GET', '/api/items/:id/batches', c => store.listBatches(c.params.id)],

    ['GET', '/api/parties', c => store.listParties(c.query.get('type'), c.query.get('q') ?? '')],
    ['POST', '/api/parties', async c => store.saveParty(await c.body())],
    ['GET', '/api/parties/:id', c => store.getParty(c.params.id)],
    ['PUT', '/api/parties/:id', async c => store.saveParty(await c.body(), Number(c.params.id))],
    ['GET', '/api/parties/:id/ledger', c => store.ledger(c.params.id)],

    ['GET', '/api/purchases', () => store.listPurchases()],
    ['POST', '/api/purchases', async c => store.createPurchase(await c.body())],
    ['GET', '/api/purchases/:id', c => found(store.getPurchase(c.params.id))],

    ['GET', '/api/sales', () => store.listSales()],
    ['POST', '/api/sales', async c => store.createSale(await c.body())],
    ['GET', '/api/sales/:id', c => found(store.getSale(c.params.id))],

    ['POST', '/api/payments', async c => store.createPayment(await c.body())],

    ['GET', '/api/reports/dashboard', () => store.dashboard()],
    ['GET', '/api/reports/stock', c => store.stockReport(c.query.get('q') ?? '')],
    ['GET', '/api/reports/expiry', c => store.expiryReport(c.query.get('days') ?? 90)],
    ['GET', '/api/reports/outstanding', c => store.outstanding(c.query.get('type'))],
  ].map(([method, pattern, handler]) => ({
    method, handler,
    regex: new RegExp(`^${pattern.replace(/:(\w+)/g, '(?<$1>\\d{1,12})')}$`),
  }));

  async function api(req, res, url) {
    const ctx = { query: url.searchParams, body: () => body(req) };
    const ip = req.socket.remoteAddress ?? '';

    if (url.pathname === '/api/session' && req.method === 'GET') {
      return { setup: Boolean(store.getAuth()), signedIn: Boolean(sessionOf(req)) };
    }
    if (url.pathname === '/api/setup' && req.method === 'POST') {
      if (store.getAuth()) throw new HttpError(409, 'This app is already set up.');
      const input = await ctx.body();
      const password = checkPassword(input.password);
      store.saveCompany(input.company ?? {});
      const salt = randomBytes(16).toString('hex');
      store.setAuth(hashPassword(password, salt), salt);
      startSession(req, res);
      return { ok: true };
    }
    if (url.pathname === '/api/login' && req.method === 'POST') {
      const failure = failures.get(ip);
      if (failure && failure.until > Date.now()) throw new HttpError(429, 'Too many attempts. Try again in a minute.');
      const { password } = await ctx.body();
      const auth = store.getAuth();
      const ok = auth && typeof password === 'string' && password.length <= 200 &&
        timingSafeEqual(Buffer.from(hashPassword(password, auth.salt), 'hex'), Buffer.from(auth.hash, 'hex'));
      if (!ok) {
        const count = (failure?.count ?? 0) + 1;
        failures.set(ip, { count: count >= 5 ? 0 : count, until: count >= 5 ? Date.now() + 60_000 : 0 });
        throw new HttpError(401, 'That password is not right.');
      }
      failures.delete(ip);
      startSession(req, res);
      return { ok: true };
    }

    const token = sessionOf(req);
    if (!token) throw new HttpError(401, 'Sign in to continue.');
    if (url.pathname === '/api/logout' && req.method === 'POST') {
      sessions.delete(token);
      res.setHeader('Set-Cookie', 'sid=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0');
      return { ok: true };
    }
    for (const route of routes) {
      const match = route.method === req.method && route.regex.exec(url.pathname);
      if (match) return route.handler({ ...ctx, params: match.groups ?? {} });
    }
    throw new HttpError(404, 'Not found.');
  }

  async function serveStatic(res, pathname) {
    const relative = pathname === '/' ? 'index.html' : pathname.slice(1);
    const file = path.join(PUBLIC_DIR, relative);
    if (!file.startsWith(PUBLIC_DIR + path.sep) || !TYPES[path.extname(file)]) throw new HttpError(404, 'Not found.');
    let data;
    try {
      data = await readFile(file);
    } catch {
      throw new HttpError(404, 'Not found.');
    }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)], 'Cache-Control': 'no-cache' });
    res.end(data);
  }

  return http.createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'self'; frame-ancestors 'none'; base-uri 'none'");
    const isApi = (req.url ?? '').startsWith('/api/');
    try {
      const url = new URL(req.url ?? '/', 'http://localhost');
      if (!isApi) {
        if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Method not allowed.');
        return await serveStatic(res, decodeURIComponent(url.pathname));
      }
      const result = await api(req, res, url);
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(result));
    } catch (err) {
      const status = err instanceof ValidationError ? 422 : err instanceof HttpError ? err.status : 500;
      if (status === 500) console.error(err);
      const message = status === 500 ? 'Something went wrong on the server.' : err.message;
      res.writeHead(status, { 'Content-Type': isApi ? 'application/json' : 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(isApi ? JSON.stringify({ error: message }) : message);
    }
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT) || 3000;
  const host = process.env.HOST || '0.0.0.0';
  const store = openStore(process.env.DB_FILE || path.join(process.cwd(), 'data.db'));
  createApp(store).listen(port, host, () => {
    console.log(`Pharma ERP running at http://localhost:${port} (listening on ${host})`);
  });
}
