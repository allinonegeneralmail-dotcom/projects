import test from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../store.js';
import { createApp } from '../server.js';

async function start() {
  const server = createApp(openStore());
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (method, path, body, { type = 'application/json' } = {}) => {
    const res = await fetch(base + path, {
      method,
      headers: { ...(body ? { 'Content-Type': type } : {}), ...(cookie ? { Cookie: cookie } : {}) },
      body: body ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined,
    });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    const textBody = await res.text();
    let json = null;
    try { json = JSON.parse(textBody); } catch { /* static file */ }
    return { status: res.status, json, text: textBody, headers: res.headers };
  };
  const raw = async (method, path, headers = {}, payload) => {
    const { request } = await import('node:http');
    return new Promise((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port: server.address().port, path, method, headers: { ...(cookie ? { Cookie: cookie } : {}), ...headers } },
        res => { res.resume(); res.on('end', () => resolve({ status: res.statusCode })); });
      req.on('error', reject);
      req.end(payload);
    });
  };
  return { call, raw, forget: () => { cookie = ''; }, swap: next => { const old = cookie; cookie = next; return old; }, stop: () => new Promise(resolve => server.close(resolve)) };
}

test('setup, login, protected routes and a sale over HTTP', async () => {
  const app = await start();
  try {
    assert.deepEqual((await app.call('GET', '/api/session')).json, { setup: false, signedIn: false, needsSetupCode: false, user: null });
    assert.equal((await app.call('GET', '/api/items')).status, 401);
    assert.equal((await app.call('POST', '/api/setup', { password: 'short' })).status, 422);

    const setup = await app.call('POST', '/api/setup', { password: 'correct horse', company: { name: 'Demo', state: 'Telangana' } });
    assert.equal(setup.status, 200);
    assert.match(setup.headers.get('set-cookie'), /HttpOnly; SameSite=Strict/);
    assert.equal((await app.call('POST', '/api/setup', { password: 'another one' })).status, 409);

    app.forget();
    assert.equal((await app.call('GET', '/api/company')).status, 401);
    assert.equal((await app.call('POST', '/api/login', { username: 'admin', password: 'wrong password' })).status, 401);
    assert.equal((await app.call('POST', '/api/login', { username: 'admin', password: 'correct horse' })).status, 200);
    assert.equal((await app.call('GET', '/api/company')).json.name, 'Demo');

    const supplier = (await app.call('POST', '/api/parties', { type: 'supplier', name: 'Acme' })).json;
    const customer = (await app.call('POST', '/api/parties', { type: 'customer', name: 'City Medicals' })).json;
    const item = (await app.call('POST', '/api/items', { name: 'Amoxicillin 250', gst_rate: 12 })).json;
    const purchase = await app.call('POST', '/api/purchases', {
      supplier_id: supplier.id, bill_no: 'P1', date: '2026-11-01',
      lines: [{ item_id: item.id, batch_no: 'X1', expiry: '2099-01', qty: 20, rate: 5, mrp: 12, sale_rate: 8 }],
    });
    assert.equal(purchase.status, 200);
    const [batch] = (await app.call('GET', `/api/items/${item.id}/batches`)).json;
    const sale = await app.call('POST', '/api/sales', {
      customer_id: customer.id, date: '2026-12-01', lines: [{ batch_id: batch.id, qty: 5 }],
    });
    assert.equal(sale.json.total, 44.8);
    const oversell = await app.call('POST', '/api/sales', {
      customer_id: customer.id, date: '2026-12-01', lines: [{ batch_id: batch.id, qty: 500 }],
    });
    assert.equal(oversell.status, 422);
    assert.match(oversell.json.error, /Only 15/);

    assert.equal((await app.call('GET', '/api/sales/999')).status, 404);
    assert.equal((await app.call('POST', '/api/items', 'name=x', { type: 'text/plain' })).status, 415);
    assert.equal((await app.call('POST', '/api/items', '{bad')).status, 400);

    assert.equal((await app.call('POST', '/api/logout', {})).status, 200);
    assert.equal((await app.call('GET', '/api/items')).status, 401);
  } finally {
    await app.stop();
  }
});

test('static files are served and path traversal is refused', async () => {
  const app = await start();
  try {
    const index = await app.call('GET', '/');
    assert.equal(index.status, 200);
    assert.match(index.headers.get('content-security-policy'), /default-src 'self'/);
    assert.equal((await app.call('GET', '/%2e%2e/store.js')).status, 404);
    assert.equal((await app.call('GET', '/..%2fserver.js')).status, 404);
    assert.equal((await app.call('GET', '/missing.js')).status, 404);
  } finally {
    await app.stop();
  }
});

test('repeated wrong passwords are locked out', async () => {
  const app = await start();
  try {
    await app.call('POST', '/api/setup', { password: 'correct horse', company: { name: 'Demo', state: 'Telangana' } });
    app.forget();
    for (let i = 0; i < 5; i++) assert.equal((await app.call('POST', '/api/login', { username: 'admin', password: 'nope nope' })).status, 401);
    assert.equal((await app.call('POST', '/api/login', { username: 'admin', password: 'correct horse' })).status, 429);
  } finally {
    await app.stop();
  }
});

test('staff are kept out of admin actions; deactivating a user ends their session', async () => {
  const app = await start();
  try {
    await app.call('POST', '/api/setup', { password: 'correct horse', username: 'owner', name: 'Owner', company: { name: 'Demo', state: 'Telangana' } });
    assert.equal((await app.call('GET', '/api/session')).json.user.role, 'admin');
    assert.equal((await app.call('POST', '/api/users', { username: 'ravi', name: 'Ravi', role: 'staff', password: 'short' })).status, 422);
    const ravi = (await app.call('POST', '/api/users', { username: 'ravi', name: 'Ravi', role: 'staff', password: 'ravi-password' })).json;
    assert.equal(ravi.role, 'staff');
    assert.equal(ravi.hash, undefined);
    assert.equal((await app.call('POST', '/api/users', { username: 'RAVI', name: 'Dup', password: 'ravi-password' })).status, 422);
    const owner = (await app.call('GET', '/api/users')).json.find(u => u.username === 'owner');
    assert.match((await app.call('PUT', `/api/users/${owner.id}`, { role: 'staff' })).json.error, /at least one active admin/);

    const admin = app.swap('');
    assert.equal((await app.call('POST', '/api/login', { username: 'ravi', password: 'ravi-password' })).status, 200);
    assert.equal((await app.call('GET', '/api/items')).status, 200);
    assert.equal((await app.call('GET', '/api/users')).status, 403);
    assert.equal((await app.call('PUT', '/api/company', { name: 'Hacked' })).status, 403);
    assert.equal((await app.call('POST', '/api/sales/1/cancel', {})).status, 403);
    assert.equal((await app.call('PUT', '/api/me/password', { current: 'wrong', password: 'new-password-1' })).status, 422);
    assert.equal((await app.call('PUT', '/api/me/password', { current: 'ravi-password', password: 'new-password-1' })).status, 200);

    const staff = app.swap(admin);
    assert.equal((await app.call('PUT', `/api/users/${ravi.id}`, { active: false })).json.active, 0);
    app.swap(staff);
    assert.equal((await app.call('GET', '/api/items')).status, 401);
    assert.equal((await app.call('POST', '/api/login', { username: 'ravi', password: 'new-password-1' })).status, 401);
  } finally {
    await app.stop();
  }
});

test('register CSV downloads and neutralises formula cells', async () => {
  const app = await start();
  try {
    await app.call('POST', '/api/setup', { password: 'correct horse', company: { name: 'Demo', state: 'Telangana' } });
    const supplier = (await app.call('POST', '/api/parties', { type: 'supplier', name: 'Acme' })).json;
    const customer = (await app.call('POST', '/api/parties', { type: 'customer', name: '=HYPERLINK("x"), Evil' })).json;
    const item = (await app.call('POST', '/api/items', { name: 'Item A', gst_rate: 5 })).json;
    await app.call('POST', '/api/purchases', {
      supplier_id: supplier.id, bill_no: 'P1', date: '2026-11-01',
      lines: [{ item_id: item.id, batch_no: 'X1', expiry: '2099-01', qty: 20, rate: 5, mrp: 12, sale_rate: 10 }],
    });
    const [batch] = (await app.call('GET', `/api/items/${item.id}/batches`)).json;
    await app.call('POST', '/api/sales', { customer_id: customer.id, date: '2026-12-01', lines: [{ batch_id: batch.id, qty: 2 }] });
    const res = await app.call('GET', '/api/reports/register.csv?kind=sales&from=2026-12-01&to=2026-12-31');
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-disposition'), /attachment; filename="sales-2026-12-01-to-2026-12-31\.csv"/);
    assert.match(res.text, /2026-12-01,INV-00001,"'=HYPERLINK\(""x""\), Evil",,20,1,21/);
    assert.equal((await app.call('GET', '/api/reports/register.csv?kind=sales&from=bad&to=2026-12-31')).status, 422);
  } finally {
    await app.stop();
  }
});

test('a setup request parked before setup cannot create a second admin afterwards', async () => {
  const server = createApp(openStore());
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    const { request } = await import('node:http');
    const late = JSON.stringify({ password: 'attacker-pass', username: 'backdoor', company: { name: 'Pwned', state: 'Telangana' } });
    const parked = request({ port, host: '127.0.0.1', path: '/api/setup', method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(late) } });
    parked.flushHeaders();
    await new Promise(resolve => setTimeout(resolve, 50));
    const first = await fetch(`http://127.0.0.1:${port}/api/setup`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'correct horse', company: { name: 'Real', state: 'Telangana' } }),
    });
    assert.equal(first.status, 200);
    const status = await new Promise(resolve => { parked.on('response', res => { res.resume(); resolve(res.statusCode); }); parked.end(late); });
    assert.equal(status, 409);
    const users = await (await fetch(`http://127.0.0.1:${port}/api/users`, { headers: { Cookie: first.headers.get('set-cookie').split(';')[0] } })).json();
    assert.deepEqual(users.map(u => u.username), ['admin']);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('setup from another device needs the setup code', async () => {
  const server = createApp(openStore(), { setupCode: '123456' });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (body, headers = {}) => fetch(`${base}/api/setup`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
  try {
    // A forwarded request is treated as coming from another device.
    const remote = { 'X-Forwarded-For': '203.0.113.9' };
    assert.equal((await (await fetch(`${base}/api/session`, { headers: remote })).json()).needsSetupCode, true);
    assert.equal((await post({ password: 'correct horse', company: { name: 'X', state: 'Telangana' } }, remote)).status, 403);
    assert.equal((await post({ password: 'correct horse', company: { name: 'X', state: 'Telangana' }, setup_code: '000000' }, remote)).status, 403);
    assert.equal((await post({ password: 'correct horse', company: { name: 'X', state: 'Telangana' }, setup_code: '123456' }, remote)).status, 200);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('sign-in throttling: bursts are counted, and one user cannot reset another user’s count', async () => {
  const app = await start();
  try {
    await app.call('POST', '/api/setup', { password: 'correct horse', company: { name: 'Demo', state: 'Telangana' } });
    await app.call('POST', '/api/users', { username: 'ravi', name: 'Ravi', role: 'staff', password: 'ravi-password' });
    app.forget();
    // Eight simultaneous wrong guesses: at most five may be judged.
    const burst = await Promise.all(Array.from({ length: 8 }, () => app.call('POST', '/api/login', { username: 'admin', password: 'guess-guess' })));
    // (401 = judged and wrong, 503 = turned away because too many checks were running.)
    assert.equal(burst.filter(r => r.status === 401 || r.status === 503).length, 5);
    assert.equal(burst.filter(r => r.status === 429).length, 3);
    // Ravi signing in does not unlock guesses against admin, and Ravi is not locked out by them.
    assert.equal((await app.call('POST', '/api/login', { username: 'ravi', password: 'ravi-password' })).status, 200);
    assert.equal((await app.call('POST', '/api/login', { username: 'admin', password: 'correct horse' })).status, 429);
  } finally {
    await app.stop();
  }
});

test('changing your password signs out your other devices; admins cannot skip the current-password check', async () => {
  const app = await start();
  try {
    await app.call('POST', '/api/setup', { password: 'correct horse', company: { name: 'Demo', state: 'Telangana' } });
    const tablet = app.swap('');
    await app.call('POST', '/api/login', { username: 'admin', password: 'correct horse' });
    const me = (await app.call('GET', '/api/session')).json.user;
    assert.equal((await app.call('PUT', `/api/users/${me.id}`, { password: 'new-password-1' })).status, 422);
    assert.equal((await app.call('PUT', '/api/me/password', { current: 'correct horse', password: 'new-password-1' })).status, 200);
    assert.equal((await app.call('GET', '/api/items')).status, 200, 'this device stays signed in');
    app.swap(tablet);
    assert.equal((await app.call('GET', '/api/items')).status, 401, 'the other device is signed out');
  } finally {
    await app.stop();
  }
});

test('requests from other sites, unknown host names and malformed addresses are refused', async () => {
  const app = await start();
  try {
    await app.call('POST', '/api/setup', { password: 'correct horse', company: { name: 'Demo', state: 'Telangana' } });
    assert.equal((await app.call('POST', '/api/logout', null)).status, 415, 'a change without a JSON body type');
    assert.equal((await app.raw('POST', '/api/logout', { 'Content-Type': 'application/json', Origin: 'http://evil.example' }, '{}')).status, 403);
    assert.equal((await app.raw('POST', '/api/logout', { 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'cross-site' }, '{}')).status, 403);
    assert.equal((await app.raw('GET', '/api/session', { Host: 'attacker.example' })).status, 421);
    assert.equal((await app.raw('GET', '/api/session', { Host: 'localhost:3000' })).status, 200);
    assert.equal((await app.raw('GET', '/%')).status, 400);
    assert.equal((await app.raw('POST', '/api/login', { 'Content-Type': 'application/json' }, '{"username":{"toString":1},"password":"x"}')).status, 401);
    assert.equal((await app.call('GET', '/api/items')).status, 200, 'still signed in after the refused requests');
  } finally {
    await app.stop();
  }
});
