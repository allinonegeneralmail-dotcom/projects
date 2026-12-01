// Accounting over HTTP: expenses and the three accounting reports.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../store.js';
import { createApp } from '../server.js';

async function start() {
  const server = createApp(openStore());
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (method, path, body) => {
    const res = await fetch(base + path, {
      method,
      headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    return { status: res.status, json: await res.json().catch(() => null) };
  };
  return { call, swap: next => { const old = cookie; cookie = next; return old; }, stop: () => new Promise(resolve => server.close(resolve)) };
}

test('anyone signed in can record and list expenses; only an admin can delete one', async () => {
  const app = await start();
  try {
    assert.equal((await app.call('GET', '/api/expenses')).status, 401);
    await app.call('POST', '/api/setup', { password: 'correct horse', username: 'owner', name: 'Owner', company: { name: 'Demo', state: 'Telangana' } });
    await app.call('POST', '/api/users', { username: 'ravi', name: 'Ravi', role: 'staff', password: 'ravi-password' });

    assert.equal((await app.call('GET', '/api/expenses/categories')).json.includes('Rent'), true);
    const rent = await app.call('POST', '/api/expenses', { date: '2026-12-01', category: 'Rent', amount: 5000, mode: 'bank', note: 'December' });
    assert.equal(rent.status, 200);
    assert.deepEqual(rent.json, { id: rent.json.id, date: '2026-12-01', category: 'Rent', amount: 5000, mode: 'bank', note: 'December' });
    const bad = await app.call('POST', '/api/expenses', { date: '2026-12-01', category: 'Bribes', amount: 5 });
    assert.equal(bad.status, 422);
    assert.match(bad.json.error, /Choose an expense category/);

    const admin = app.swap('');
    assert.equal((await app.call('POST', '/api/login', { username: 'ravi', password: 'ravi-password' })).status, 200);
    const tea = await app.call('POST', '/api/expenses', { date: '2026-12-02', category: 'Other', amount: 40 });
    assert.equal(tea.status, 200, 'staff can record an expense');
    assert.deepEqual((await app.call('GET', '/api/expenses')).json.map(e => e.category), ['Other', 'Rent']);
    const refused = await app.call('DELETE', `/api/expenses/${rent.json.id}`);
    assert.equal(refused.status, 403);
    assert.match(refused.json.error, /Only an admin/);
    assert.equal((await app.call('GET', '/api/expenses')).json.length, 2, 'the refused delete removed nothing');

    app.swap(admin);
    assert.deepEqual((await app.call('DELETE', `/api/expenses/${rent.json.id}`)).json, { ok: true });
    assert.deepEqual((await app.call('GET', '/api/expenses')).json.map(e => e.category), ['Other']);
    assert.equal((await app.call('DELETE', `/api/expenses/${rent.json.id}`)).status, 422);
  } finally {
    await app.stop();
  }
});

test('cash book, day book and profit and loss are served and validate their parameters', async () => {
  const app = await start();
  try {
    await app.call('POST', '/api/setup', { password: 'correct horse', company: { name: 'Demo', state: 'Telangana' } });
    const supplier = (await app.call('POST', '/api/parties', { type: 'supplier', name: 'Acme' })).json;
    const customer = (await app.call('POST', '/api/parties', { type: 'customer', name: 'City Medicals' })).json;
    const item = (await app.call('POST', '/api/items', { name: 'Amoxicillin 250', gst_rate: 12 })).json;
    await app.call('POST', '/api/purchases', {
      supplier_id: supplier.id, bill_no: 'P1', date: '2026-11-01',
      lines: [{ item_id: item.id, batch_no: 'X1', expiry: '2099-01', qty: 20, rate: 5, mrp: 12, sale_rate: 8 }],
    });
    const [batch] = (await app.call('GET', `/api/items/${item.id}/batches`)).json;
    // 5 sold at ₹8: taxable 40, total 44.80, cost 25.
    const sale = (await app.call('POST', '/api/sales', { customer_id: customer.id, date: '2026-12-01', lines: [{ batch_id: batch.id, qty: 5 }] })).json;
    await app.call('POST', '/api/payments', { party_id: customer.id, date: '2026-11-30', amount: 10, mode: 'cash' });
    await app.call('POST', '/api/payments', { party_id: customer.id, date: '2026-12-01', amount: 44.8, mode: 'cash' });
    await app.call('POST', '/api/payments', { party_id: supplier.id, date: '2026-12-01', amount: 100, mode: 'bank' });
    await app.call('POST', '/api/expenses', { date: '2026-12-01', category: 'Transport', amount: 4.8, mode: 'cash' });

    const cash = (await app.call('GET', '/api/reports/cash-book?account=cash&from=2026-12-01&to=2026-12-31')).json;
    assert.deepEqual([cash.opening, cash.received, cash.paid, cash.closing], [10, 44.8, 4.8, 50]);
    assert.deepEqual(cash.entries.map(e => e.balance), [54.8, 50]);
    const bank = (await app.call('GET', '/api/reports/cash-book?account=bank&from=2026-12-01&to=2026-12-31')).json;
    assert.deepEqual([bank.opening, bank.closing], [0, -100]);
    assert.equal((await app.call('GET', '/api/reports/cash-book?account=petty&from=2026-12-01&to=2026-12-31')).status, 422);
    assert.equal((await app.call('GET', '/api/reports/cash-book?account=cash&from=2026-12-31&to=2026-12-01')).status, 422);

    const day = (await app.call('GET', '/api/reports/day-book?date=2026-12-01')).json;
    assert.deepEqual(day.entries.map(e => [e.type, e.amount, e.link]), [
      ['sale', 44.8, `sales/${sale.id}`], ['receipt', 44.8, `parties/${customer.id}`],
      ['payment', 100, `parties/${supplier.id}`], ['expense', 4.8, null],
    ]);
    assert.equal((await app.call('GET', '/api/reports/day-book')).status, 422);

    const pl = (await app.call('GET', '/api/reports/profit-loss?from=2026-12-01&to=2026-12-31')).json;
    assert.deepEqual([pl.netSales, pl.costOfGoods, pl.grossProfit, pl.totalExpenses, pl.netProfit], [40, 25, 15, 4.8, 10.2]);
    assert.equal((await app.call('GET', '/api/reports/profit-loss?from=bad&to=2026-12-31')).status, 422);
  } finally {
    await app.stop();
  }
});
