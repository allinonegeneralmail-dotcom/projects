// HTTP layer: password login, JSON API, static files. No dependencies.
import http from 'node:http';
import path from 'node:path';
import { realpathSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import { promisify } from 'node:util';
import { readFile, mkdir, readdir, unlink, rename, chmod } from 'node:fs/promises';
import { randomBytes, randomInt, scrypt, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { openStore, ValidationError, businessDate } from './store.js';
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

const scryptAsync = promisify(scrypt);
const MAX_HASHING = 4;
let hashing = 0;

// Hashing is deliberately slow. It runs off the main thread, and only a few at
// a time, so a burst of sign-in attempts can't freeze the app for everyone.
async function hashPassword(password, salt) {
  if (hashing >= MAX_HASHING) throw new HttpError(503, 'The server is busy. Try again in a moment.');
  hashing += 1;
  try {
    return (await scryptAsync(password, salt, 64)).toString('hex');
  } finally {
    hashing -= 1;
  }
}

async function newCredentials(password) {
  if (typeof password !== 'string' || password.length < 8 || password.length > 200) {
    throw new ValidationError('Password must be at least 8 characters.');
  }
  const salt = randomBytes(16).toString('hex');
  return [await hashPassword(password, salt), salt];
}

// An unknown username is hashed against a dummy so it takes as long as a real one.
const DUMMY_CREDENTIALS = { salt: randomBytes(16).toString('hex'), hash: '0'.repeat(128) };

async function passwordMatches(password, credentials) {
  if (typeof password !== 'string' || password.length > 200) return false;
  const { salt, hash } = credentials ?? DUMMY_CREDENTIALS;
  const same = timingSafeEqual(Buffer.from(await hashPassword(password, salt), 'hex'), Buffer.from(hash, 'hex'));
  return same && Boolean(credentials);
}

const isLoopback = ip => ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';

// Spreadsheet apps run cells that start with = + - @ as formulas; neutralise them.
function csv(rows) {
  const cell = value => {
    let s = value === null || value === undefined ? '' : String(value);
    if (typeof value !== 'number' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[",\n\r]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
  };
  return rows.map(row => row.map(cell).join(',')).join('\r\n') + '\r\n';
}

// options.setupCode: required for first-time setup from another device.
// options.allowedHosts: extra host names the app may be opened under.
// options.trustProxy: take the client address from X-Forwarded-For.
export function createApp(store, { setupCode = null, allowedHosts = [], trustProxy = false } = {}) {
  const sessions = new Map(); // token → { userId, expiry (ms) }
  const attempts = new Map(); // throttle key → { count, locks, until, last }
  const hostNames = new Set(['localhost', os.hostname().toLowerCase(), `${os.hostname().toLowerCase()}.local`,
    ...allowedHosts.map(h => h.toLowerCase())]);

  // A web page elsewhere can point its own domain name at this PC ("DNS
  // rebinding"). Only answer to an IP address or a name we know is ours.
  function hostAllowed(header) {
    const host = String(header ?? '').replace(/:\d+$/, '').replace(/^\[|\]$/g, '').toLowerCase();
    return net.isIP(host) !== 0 || hostNames.has(host);
  }

  function clientIp(req) {
    const forwarded = trustProxy && String(req.headers['x-forwarded-for'] ?? '').split(',')[0].trim();
    return forwarded || req.socket.remoteAddress || '';
  }

  // Counts a sign-in attempt and locks the key once it reaches `limit`; each
  // further lock lasts twice as long, up to 15 minutes.
  function countAttempt(key, limit) {
    const now = Date.now();
    const entry = attempts.get(key) ?? { count: 0, locks: 0, until: 0, last: 0 };
    entry.count += 1;
    entry.last = now;
    if (entry.count >= limit) {
      entry.count = 0;
      entry.locks += 1;
      entry.until = now + Math.min(15, 2 ** (entry.locks - 1)) * 60_000;
    }
    attempts.set(key, entry);
  }

  const sweep = setInterval(() => {
    const now = Date.now();
    for (const [token, session] of sessions) if (session.expiry < now) sessions.delete(token);
    for (const [key, entry] of attempts) if (entry.until < now && entry.last < now - 30 * 60_000) attempts.delete(key);
  }, 10 * 60_000);
  sweep.unref();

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
      return store.createUser(input, ...(await newCredentials(input.password)));
    }, 'admin'],
    ['PUT', '/api/users/:id', async c => {
      const input = await c.body();
      const id = Number(c.params.id);
      if (id === c.user.id && input.password) {
        throw new ValidationError('To change your own password, use “Change password” so your current one can be checked.');
      }
      const user = store.updateUser(id, input, ...(input.password ? await newCredentials(input.password) : []));
      if (!user.active || input.password) endSessionsOf(id);
      return user;
    }, 'admin'],
    ['PUT', '/api/me/password', async c => {
      const input = await c.body();
      if (!(await passwordMatches(input.current, store.getCredentialsById(c.user.id)))) {
        throw new ValidationError('Your current password is not right.');
      }
      store.updateUser(c.user.id, {}, ...(await newCredentials(input.password)));
      c.renewSession(); // signs out every other device using the old password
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
    ['POST', '/api/parties', async c => store.saveParty(await c.body(), null, { admin: c.user.role === 'admin' })],
    ['GET', '/api/parties/:id', c => store.getParty(c.params.id)],
    ['PUT', '/api/parties/:id', async c => store.saveParty(await c.body(), Number(c.params.id), { admin: c.user.role === 'admin' })],
    ['GET', '/api/parties/:id/ledger', c => store.ledger(c.params.id)],

    ['GET', '/api/purchases', () => store.listPurchases()],
    ['POST', '/api/purchases', async c => store.createPurchase(await c.body(), { userId: c.user.id })],
    ['GET', '/api/purchases/:id', c => found(store.getPurchase(c.params.id))],
    ['POST', '/api/purchases/:id/cancel', c => store.cancelPurchase(c.params.id), 'admin'],

    ['GET', '/api/sales', () => store.listSales()],
    ['POST', '/api/sales', async c => store.createSale(await c.body(), new Date(), { userId: c.user.id })],
    ['GET', '/api/sales/:id', c => found(store.getSale(c.params.id))],
    ['POST', '/api/sales/:id/cancel', c => store.cancelSale(c.params.id), 'admin'],

    ['GET', '/api/orders', c => store.listOrders(c.query.get('status') ?? '')],
    ['POST', '/api/orders', async c => store.createOrder(await c.body(), c.user.id)],
    ['GET', '/api/orders/:id', c => found(store.getOrder(c.params.id))],
    ['POST', '/api/orders/:id/invoice', async c => store.invoiceOrder(c.params.id, await c.body())],
    ['POST', '/api/orders/:id/cancel', c => store.cancelOrder(c.params.id)],

    ['GET', '/api/returns', () => store.listReturns()],
    ['POST', '/api/returns', async c => store.createReturn(await c.body(), { userId: c.user.id })],
    ['GET', '/api/returns/:id', c => found(store.getReturn(c.params.id))],

    ['POST', '/api/payments', async c => store.createPayment(await c.body(), { userId: c.user.id })],
    ['DELETE', '/api/payments/:id', c => store.deletePayment(c.params.id), 'admin'],
    ['PUT', '/api/batches/:id', async c => store.updateBatch(c.params.id, await c.body()), 'admin'],

    // ── accounting ──
    ['GET', '/api/expenses', () => store.listExpenses()],
    ['GET', '/api/expenses/categories', () => store.expenseCategories()],
    ['POST', '/api/expenses', async c => store.createExpense(await c.body())],
    ['DELETE', '/api/expenses/:id', c => store.deleteExpense(c.params.id), 'admin'],
    ['GET', '/api/reports/cash-book', c => store.cashBook(c.query.get('account'), ...period(c))],
    ['GET', '/api/reports/day-book', c => store.dayBook(c.query.get('date'))],
    ['GET', '/api/reports/profit-loss', c => store.profitAndLoss(...period(c))],
    // ── end accounting ──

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
    const ip = clientIp(req);
    const local = isLoopback(ip) && !req.headers['x-forwarded-for'];

    if (url.pathname === '/api/session' && req.method === 'GET') {
      const user = sessionOf(req)?.user;
      return {
        setup: store.hasUsers(), signedIn: Boolean(user), needsSetupCode: !store.hasUsers() && !local,
        user: user ? { id: user.id, username: user.username, name: user.name, role: user.role } : null,
      };
    }
    if (url.pathname === '/api/setup' && req.method === 'POST') {
      if (store.hasUsers()) throw new HttpError(409, 'This app is already set up.');
      const input = await ctx.body();
      const codeOk = typeof input.setup_code === 'string' && setupCode !== null && input.setup_code.trim() === setupCode;
      if (!local && !codeOk) {
        throw new HttpError(403, 'Enter the setup code shown in the app window on the computer running Pharma ERP.');
      }
      const credentials = await newCredentials(input.password);
      // Nothing below awaits, so two setup requests can't both get past this check.
      if (store.hasUsers()) throw new HttpError(409, 'This app is already set up.');
      const company = store.validCompany(input.company ?? {});
      const user = store.createUser({ username: input.username || 'admin', name: input.name || 'Owner', role: 'admin' }, ...credentials);
      store.saveCompany(company);
      startSession(req, res, user.id);
      return { ok: true };
    }
    if (url.pathname === '/api/login' && req.method === 'POST') {
      const input = await ctx.body();
      const username = typeof input.username === 'string' ? input.username.trim().slice(0, 60) : '';
      // Throttle per person-and-device (so one person's typos can't lock out
      // another) and, more loosely, per device.
      const keys = [[`user:${ip}|${username.toLowerCase()}`, 5], [`ip:${ip}`, 30]];
      const lockedUntil = Math.max(...keys.map(([key]) => attempts.get(key)?.until ?? 0));
      if (lockedUntil > Date.now()) {
        const minutes = Math.ceil((lockedUntil - Date.now()) / 60_000);
        throw new HttpError(429, `Too many attempts. Try again in ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}.`);
      }
      // Count the attempt before the slow password check, so a burst of
      // simultaneous guesses can't all be judged against a stale count.
      for (const [key, limit] of keys) countAttempt(key, limit);
      const credentials = store.getCredentials(username);
      if (!(await passwordMatches(input.password, credentials)) || !credentials.active) {
        throw new HttpError(401, 'That username or password is not right.');
      }
      attempts.delete(keys[0][0]);
      const device = attempts.get(keys[1][0]);
      if (device) device.count = Math.max(0, device.count - 1);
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
      return route.handler({
        ...ctx, user, params: match.groups ?? {},
        renewSession: () => { endSessionsOf(user.id); startSession(req, res, user.id); },
      });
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

  const server = http.createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'self'; frame-ancestors 'none'; base-uri 'none'");
    const isApi = (req.url ?? '').startsWith('/api/');
    try {
      if (!hostAllowed(req.headers.host)) {
        throw new HttpError(421, 'Open Pharma ERP using this computer’s IP address, or add this name to ALLOWED_HOSTS.');
      }
      let url;
      let pathname;
      try {
        url = new URL(req.url ?? '/', 'http://localhost');
        pathname = decodeURIComponent(url.pathname);
      } catch {
        throw new HttpError(400, 'That address is not valid.');
      }
      const safe = req.method === 'GET' || req.method === 'HEAD';
      if (!isApi) {
        if (!safe) throw new HttpError(405, 'Method not allowed.');
        return await serveStatic(res, pathname);
      }
      if (!safe) {
        // Changes must come from this app's own pages, as JSON. Another site
        // (or another program on the same PC) can't make a browser send that.
        const origin = req.headers.origin;
        const site = req.headers['sec-fetch-site'];
        let sameOrigin = !site || site === 'same-origin' || site === 'none';
        if (origin) {
          try { sameOrigin &&= new URL(origin).host === req.headers.host; } catch { sameOrigin = false; }
        }
        if (!sameOrigin) throw new HttpError(403, 'This request did not come from the Pharma ERP app.');
        // (DELETE carries no body; browsers never send one cross-site without asking first.)
        if (req.method !== 'DELETE' && !(req.headers['content-type'] ?? '').startsWith('application/json')) {
          throw new HttpError(415, 'Send JSON.');
        }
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
  server.on('close', () => clearInterval(sweep));
  return server;
}

// Started directly (not imported by a test). Compare real paths, so starting
// the app through a shortcut folder (symlink or junction) still works.
const startedDirectly = (() => {
  try { return realpathSync(process.argv[1] ?? '') === fileURLToPath(import.meta.url); } catch { return false; }
})();

if (startedDirectly) {
  const port = Number(process.env.PORT) || 3000;
  const host = process.env.HOST || '0.0.0.0';
  // The data file lives beside the app unless DB_FILE says otherwise, so it
  // doesn't depend on which folder the app happened to be started from.
  const appDir = path.dirname(fileURLToPath(import.meta.url));
  const dbFile = process.env.DB_FILE || path.join(appDir, 'data.db');
  const store = openStore(dbFile);
  const ownerOnly = file => chmod(file, 0o600).catch(() => {});

  // One backup per day in ./backups next to the database; the newest 14 are kept.
  const backupDir = process.env.BACKUP_DIR || path.join(path.dirname(path.resolve(dbFile)), 'backups');
  const backup = async () => {
    try {
      await mkdir(backupDir, { recursive: true, mode: 0o700 });
      const files = await readdir(backupDir);
      for (const stale of files.filter(f => f.endsWith('.tmp'))) await unlink(path.join(backupDir, stale));
      const existing = files.filter(f => /^data-\d{4}-\d{2}-\d{2}\.db$/.test(f)).sort();
      const name = `data-${businessDate()}.db`;
      if (!existing.includes(name)) {
        // Write to a temporary name first: a half-written backup must never look like a good one.
        const partial = path.join(backupDir, `${name}.tmp`);
        store.backupTo(partial);
        await ownerOnly(partial);
        await rename(partial, path.join(backupDir, name));
        existing.push(name);
        console.log(`Backup written: ${path.join(backupDir, name)}`);
      }
      for (const old of existing.slice(0, -14)) await unlink(path.join(backupDir, old));
    } catch (err) {
      console.error('Backup failed:', err.message);
    }
  };
  if (dbFile !== ':memory:') {
    ownerOnly(dbFile);
    backup();
    setInterval(backup, 60 * 60 * 1000).unref();
  }

  const setupCode = store.hasUsers() ? null : String(randomInt(100000, 1000000));
  if (setupCode) {
    console.log(`First-time setup: open the app on THIS computer, or from another device using setup code ${setupCode}`);
  }
  const options = {
    setupCode,
    allowedHosts: (process.env.ALLOWED_HOSTS || '').split(',').map(h => h.trim()).filter(Boolean),
    trustProxy: process.env.TRUST_PROXY === '1',
  };
  createApp(store, options).listen(port, host, () => {
    console.log(`Pharma ERP running at http://localhost:${port} (listening on ${host})`);
  });
}
