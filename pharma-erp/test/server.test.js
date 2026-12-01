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
  return { call, forget: () => { cookie = ''; }, swap: next => { const old = cookie; cookie = next; return old; }, stop: () => new Promise(resolve => server.close(resolve)) };
}

test('setup, login, protected routes and a sale over HTTP', async () => {
  const app = await start();
  try {
    assert.deepEqual((await app.call('GET', '/api/session')).json, { setup: false, signedIn: false, user: null });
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
    await app.call('POST', '/api/setup', { password: 'correct horse', company: { name: 'Demo' } });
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
    await app.call('POST', '/api/setup', { password: 'correct horse', username: 'owner', name: 'Owner', company: { name: 'Demo' } });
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
    await app.call('POST', '/api/setup', { password: 'correct horse', company: { name: 'Demo' } });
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
