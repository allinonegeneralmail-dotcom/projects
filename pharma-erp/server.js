// HTTP layer: password login, JSON API, static files. No dependencies.
import http from 'node:http';
import path from 'node:path';
import { readFile, mkdir, readdir, unlink } from 'node:fs/promises';
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { openStore, ValidationError } from './store.js';
import { CsvError, IMPORT_LIMITS, LAYOUTS, readTable } from './csv.js';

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

function newCredentials(password) {
  if (typeof password !== 'string' || password.length < 8 || password.length > 200) {
    throw new ValidationError('Password must be at least 8 characters.');
  }
  const salt = randomBytes(16).toString('hex');
  return [hashPassword(password, salt), salt];
}

function passwordMatches(password, credentials) {
  return Boolean(credentials) && typeof password === 'string' && password.length <= 200 &&
    timingSafeEqual(Buffer.from(hashPassword(password, credentials.salt), 'hex'), Buffer.from(credentials.hash, 'hex'));
}

// Spreadsheet apps run cells that start with = + - @ as formulas; neutralise them.
function csv(rows) {
  const cell = value => {
    let s = value === null || value === undefined ? '' : String(value);
    if (typeof value !== 'number' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[",\n\r]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
  };
  return rows.map(row => row.map(cell).join(',')).join('\r\n') + '\r\n';
}

export function createApp(store) {
  const sessions = new Map(); // token → { userId, expiry (ms) }
  const failures = new Map(); // ip → { count, until }

  function sessionOf(req) {
    const token = /(?:^|;\s*)sid=([a-f0-9]{64})/.exec(req.headers.cookie ?? '')?.[1];
    const session = token && sessions.get(token);
    if (!session) return null;
    const user = session.expiry > Date.now() ? store.getUser(session.userId) : null;
    if (!user?.active) { sessions.delete(token); return null; }
    return { token, user };
  }

  function endSessionsOf(userId) {
    for (const [token, session] of sessions) if (session.userId === userId) sessions.delete(token);
  }

  function startSession(req, res, userId) {
    const token = randomBytes(32).toString('hex');
    sessions.set(token, { userId, expiry: Date.now() + SESSION_MS });
    const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
    res.setHeader('Set-Cookie', `sid=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_MS / 1000}${secure}`);
  }

  async function body(req, limit = MAX_BODY, tooLarge = 'Request is too large.') {
    if (!(req.headers['content-type'] ?? '').startsWith('application/json')) {
      throw new HttpError(415, 'Send JSON.');
    }
    let size = 0;
    const chunks = [];
    for await (const chunk of req) {
      size += chunk.length;
      // The rest of an oversized upload is read but not kept: cutting it short
      // would reset the connection before the reply below could be delivered.
      if (size <= limit) chunks.push(chunk);
    }
    if (size > limit) throw new HttpError(413, tooLarge);
    try {
      const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error();
      return parsed;
    } catch {
      throw new HttpError(400, 'Request body is not valid JSON.');
    }
  }

  const found = value => { if (!value) throw new HttpError(404, 'Not found.'); return value; };

  const period = c => [c.query.get('from'), c.query.get('to')];

  // [method, pattern, handler(ctx), 'admin'?] — ctx: { params, query, user, body() }
  const routes = [
    ['GET', '/api/company', () => store.getCompany()],
    ['PUT', '/api/company', async c => store.saveCompany(await c.body()), 'admin'],

    ['GET', '/api/users', () => store.listUsers(), 'admin'],
    ['POST', '/api/users', async c => {
      const input = await c.body();
      return store.createUser(input, ...newCredentials(input.password));
    }, 'admin'],
    ['PUT', '/api/users/:id', async c => {
      const input = await c.body();
      const id = Number(c.params.id);
      const user = store.updateUser(id, input, ...(input.password ? newCredentials(input.password) : []));
      if (!user.active || input.password) endSessionsOf(id);
      return user;
    }, 'admin'],
    ['PUT', '/api/me/password', async c => {
      const input = await c.body();
      if (!passwordMatches(input.current, store.getCredentialsById(c.user.id))) {
        throw new ValidationError('Your current password is not right.');
      }
      store.updateUser(c.user.id, {}, ...newCredentials(input.password));
      return { ok: true };
    }],

    ['GET', '/api/items', c => store.listItems(c.query.get('q') ?? '')],
    ['POST', '/api/items', async c => store.saveItem(await c.body())],
    ['GET', '/api/items/:id', c => store.getItem(c.params.id)],
    ['PUT', '/api/items/:id', async c => store.saveItem(await c.body(), Number(c.params.id))],
    ['GET', '/api/items/:id/batches', c => store.listBatches(c.params.id, c.query.get('all') === '1')],

    // ── import / export ── spreadsheets in and out, admins only. csv.js holds the file layouts.
    ...Object.entries(LAYOUTS).flatMap(([kind, { columns, example }]) => {
      const tooLarge = `This file is larger than ${IMPORT_LIMITS.bytes / 1024 / 1024} MB. Split the spreadsheet into smaller files and import them one after another.`;
      return [
        ['GET', `/api/import/${kind}/template.csv`, () => ({
          download: `${kind}-template.csv`, text: csv([columns.map(column => column.header), example]),
        }), 'admin'],
        // Body: { csv: the file's text, confirm }. Unless `confirm` is true this only
        // checks the file and reports what importing it would do.
        ['POST', `/api/import/${kind}`, async c => {
          // JSON escapes quotes and line breaks, so a request can be up to twice the size of its file.
          const input = await c.body(2 * IMPORT_LIMITS.bytes + 1024, tooLarge);
          if (typeof input.csv !== 'string') throw new ValidationError('Choose a CSV file to import.');
          if (Buffer.byteLength(input.csv) > IMPORT_LIMITS.bytes) throw new HttpError(413, tooLarge);
          let table;
          try {
            table = readTable(input.csv, columns);
          } catch (err) {
            throw err instanceof CsvError ? new ValidationError(err.message) : err;
          }
          return { ...store.importRows(kind, table.rows, input.confirm === true), ignored: table.ignored };
        }, 'admin'],
      ];
    }),
    ...[
      ['items', 'items', () => store.exportItems()],
      ['customers', 'parties', () => store.exportParties('customer')],
      ['suppliers', 'parties', () => store.exportParties('supplier')],
      ['stock', 'stock', () => store.exportStock()],
    ].map(([name, kind, rows]) => ['GET', `/api/export/${name}.csv`, () => ({
      download: `${name}.csv`,
      text: csv([LAYOUTS[kind].columns.map(column => column.header), ...rows().map(r => LAYOUTS[kind].columns.map(column => r[column.key]))]),
    }), 'admin']),

    ['GET', '/api/parties', c => store.listParties(c.query.get('type'), c.query.get('q') ?? '')],
    ['POST', '/api/parties', async c => store.saveParty(await c.body())],
    ['GET', '/api/parties/:id', c => store.getParty(c.params.id)],
    ['PUT', '/api/parties/:id', async c => store.saveParty(await c.body(), Number(c.params.id))],
    ['GET', '/api/parties/:id/ledger', c => store.ledger(c.params.id)],

    ['GET', '/api/purchases', () => store.listPurchases()],
    ['POST', '/api/purchases', async c => store.createPurchase(await c.body())],
    ['GET', '/api/purchases/:id', c => found(store.getPurchase(c.params.id))],
    ['POST', '/api/purchases/:id/cancel', c => store.cancelPurchase(c.params.id), 'admin'],

    ['GET', '/api/sales', () => store.listSales()],
    ['POST', '/api/sales', async c => store.createSale(await c.body())],
    ['GET', '/api/sales/:id', c => found(store.getSale(c.params.id))],
    ['POST', '/api/sales/:id/cancel', c => store.cancelSale(c.params.id), 'admin'],

    ['GET', '/api/returns', () => store.listReturns()],
    ['POST', '/api/returns', async c => store.createReturn(await c.body())],
    ['GET', '/api/returns/:id', c => found(store.getReturn(c.params.id))],

    ['POST', '/api/payments', async c => store.createPayment(await c.body())],

    ['GET', '/api/reports/dashboard', () => store.dashboard()],
    ['GET', '/api/reports/stock', c => store.stockReport(c.query.get('q') ?? '')],
    ['GET', '/api/reports/expiry', c => store.expiryReport(c.query.get('days') ?? 90)],
    ['GET', '/api/reports/outstanding', c => store.outstanding(c.query.get('type'))],
    ['GET', '/api/reports/low-stock', () => store.lowStock()],
    ['GET', '/api/reports/summary', c => store.summary(...period(c))],
    ['GET', '/api/reports/register', c => store.register(c.query.get('kind'), ...period(c))],
    ['GET', '/api/reports/register.csv', c => {
      const kind = c.query.get('kind');
      const rows = store.register(kind, ...period(c));
      return {
        download: `${kind}-${rows.length ? `${period(c).join('-to-')}` : 'empty'}.csv`,
        text: csv([
          ['Date', kind === 'sales' ? 'Invoice no.' : 'Bill no.', kind === 'sales' ? 'Customer' : 'Supplier', 'GSTIN', 'Taxable', 'GST', 'Total'],
          ...rows.map(r => [r.date, r.number, r.party, r.gstin, r.taxable, r.tax, r.total]),
        ]),
      };
    }],
  ].map(([method, pattern, handler, role]) => ({
    method, handler, role,
    regex: new RegExp(`^${pattern.replaceAll('.', '\\.').replace(/:(\w+)/g, '(?<$1>\\d{1,12})')}$`),
  }));

  async function api(req, res, url) {
    const ctx = { query: url.searchParams, body: (...limit) => body(req, ...limit) };
    const ip = req.socket.remoteAddress ?? '';

    if (url.pathname === '/api/session' && req.method === 'GET') {
      const user = sessionOf(req)?.user;
      return {
        setup: store.hasUsers(), signedIn: Boolean(user),
        user: user ? { id: user.id, username: user.username, name: user.name, role: user.role } : null,
      };
    }
    if (url.pathname === '/api/setup' && req.method === 'POST') {
      if (store.hasUsers()) throw new HttpError(409, 'This app is already set up.');
      const input = await ctx.body();
      const credentials = newCredentials(input.password);
      store.saveCompany(input.company ?? {});
      const user = store.createUser({ username: input.username || 'admin', name: input.name || 'Owner', role: 'admin' }, ...credentials);
      startSession(req, res, user.id);
      return { ok: true };
    }
    if (url.pathname === '/api/login' && req.method === 'POST') {
      const failure = failures.get(ip);
      if (failure && failure.until > Date.now()) throw new HttpError(429, 'Too many attempts. Try again in a minute.');
      const { username, password } = await ctx.body();
      const credentials = store.getCredentials(username);
      if (!passwordMatches(password, credentials) || !credentials.active) {
        const count = (failure?.count ?? 0) + 1;
        failures.set(ip, { count: count >= 5 ? 0 : count, until: count >= 5 ? Date.now() + 60_000 : 0 });
        throw new HttpError(401, 'That username or password is not right.');
      }
      failures.delete(ip);
      startSession(req, res, credentials.id);
      return { ok: true };
    }

    const session = sessionOf(req);
    if (!session) throw new HttpError(401, 'Sign in to continue.');
    const { token, user } = session;
    if (url.pathname === '/api/logout' && req.method === 'POST') {
      sessions.delete(token);
      res.setHeader('Set-Cookie', 'sid=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0');
      return { ok: true };
    }
    for (const route of routes) {
      const match = route.method === req.method && route.regex.exec(url.pathname);
      if (!match) continue;
      if (route.role === 'admin' && user.role !== 'admin') throw new HttpError(403, 'Only an admin can do this.');
      return route.handler({ ...ctx, user, params: match.groups ?? {} });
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
      if (result?.download) {
        res.writeHead(200, {
          'Content-Type': 'text/csv; charset=utf-8', 'Cache-Control': 'no-store',
          'Content-Disposition': `attachment; filename="${result.download.replace(/[^\w.-]/g, '_')}"`,
        });
        return res.end(`\uFEFF${result.text}`);
      }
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
  const dbFile = process.env.DB_FILE || path.join(process.cwd(), 'data.db');
  const store = openStore(dbFile);

  // One backup per day in ./backups next to the database; the newest 14 are kept.
  const backupDir = process.env.BACKUP_DIR || path.join(path.dirname(path.resolve(dbFile)), 'backups');
  const backup = async () => {
    try {
      await mkdir(backupDir, { recursive: true });
      const existing = (await readdir(backupDir)).filter(f => /^data-\d{4}-\d{2}-\d{2}\.db$/.test(f)).sort();
      const name = `data-${new Date().toISOString().slice(0, 10)}.db`;
      if (!existing.includes(name)) {
        store.backupTo(path.join(backupDir, name));
        existing.push(name);
        console.log(`Backup written: ${path.join(backupDir, name)}`);
      }
      for (const old of existing.slice(0, -14)) await unlink(path.join(backupDir, old));
    } catch (err) {
      console.error('Backup failed:', err.message);
    }
  };
  if (dbFile !== ':memory:') {
    backup();
    setInterval(backup, 60 * 60 * 1000).unref();
  }
  createApp(store).listen(port, host, () => {
    console.log(`Pharma ERP running at http://localhost:${port} (listening on ${host})`);
  });
}
