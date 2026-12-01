// Sales orders: taken without batches, then turned into an invoice by FEFO.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openStore, ValidationError } from '../store.js';
import { createApp } from '../server.js';

const NOW = new Date('2026-12-01T06:00:00Z');

// Paracetamol: OLD (expired, 5), B1 (exp 2027-01, 50 @ ₹15), B2 (exp 2027-06, 110 @ ₹16).
// Amoxicillin: A1 (exp 2027-03, 8 @ ₹30). Cough Syrup is never stocked.
function seeded() {
  const store = openStore();
  store.saveCompany({ name: 'Test Distributors', state: 'Telangana' });
  const supplier = store.saveParty({ type: 'supplier', name: 'Acme Pharma' });
  const customer = store.saveParty({ type: 'customer', name: 'City Medicals', state: 'Telangana' });
  const ravi = store.createUser({ username: 'ravi', name: 'Ravi', role: 'staff' }, 'hash', 'salt');
  const para = store.saveItem({ name: 'Paracetamol 500', pack: '10x10', gst_rate: 12 });
  const amox = store.saveItem({ name: 'Amoxicillin 250', gst_rate: 12 });
  const syrup = store.saveItem({ name: 'Cough Syrup', gst_rate: 12 });
  store.createPurchase({
    supplier_id: supplier.id, bill_no: 'A-1', date: '2026-11-20',
    lines: [
      { item_id: para.id, batch_no: 'B2', expiry: '2027-06', qty: 100, free: 10, rate: 10, mrp: 20, sale_rate: 16 },
      { item_id: para.id, batch_no: 'B1', expiry: '2027-01', qty: 50, rate: 10, mrp: 20, sale_rate: 15 },
      { item_id: para.id, batch_no: 'OLD', expiry: '2026-10', qty: 5, rate: 10, mrp: 20, sale_rate: 15 },
      { item_id: amox.id, batch_no: 'A1', expiry: '2027-03', qty: 8, rate: 20, mrp: 40, sale_rate: 30 },
    ],
  });
  const order = (lines, extra = {}) => store.createOrder({ customer_id: customer.id, date: '2026-11-30', lines, ...extra }, ravi.id);
  const stockOf = item => Object.fromEntries(store.listBatches(item.id, true).map(b => [b.batch_no, b.qty]));
  return { store, supplier, customer, ravi, para, amox, syrup, order, stockOf };
}

test('an order records the customer, lines, note and who took it, and moves no stock', () => {
  const { store, customer, para, amox, order, stockOf } = seeded();
  const saved = order([{ item_id: para.id, qty: 20 }, { item_id: amox.id, qty: 3 }], { note: '  Deliver before noon ' });
  assert.deepEqual([saved.order_no, saved.status, saved.date, saved.note, saved.taken_by_name, saved.sale_id],
    ['SO-00001', 'pending', '2026-11-30', 'Deliver before noon', 'Ravi', null]);
  assert.equal(saved.party.id, customer.id);
  assert.deepEqual(saved.lines.map(l => [l.item, l.qty]), [['Paracetamol 500', 20], ['Amoxicillin 250', 3]]);
  assert.deepEqual(stockOf(para), { OLD: 5, B1: 50, B2: 110 });
  assert.equal(store.listSales().length, 0);
  assert.equal(order([{ item_id: amox.id, qty: 1 }]).order_no, 'SO-00002');
});

test('an order needs a customer, a valid date, a known user and whole-number lines', () => {
  const { store, supplier, customer, ravi, para, order } = seeded();
  assert.throws(() => order([]), /at least one line/);
  assert.throws(() => order([{ item_id: para.id, qty: 0 }]), ValidationError);
  assert.throws(() => order([{ item_id: para.id, qty: 1.5 }]), /whole number/);
  assert.throws(() => order([{ item_id: 999, qty: 1 }]), /Item not found/);
  assert.throws(() => order([{ item_id: para.id, qty: 1 }], { customer_id: supplier.id }), /Choose a customer/);
  assert.throws(() => order([{ item_id: para.id, qty: 1 }], { date: '30/11/2026' }), /valid date/);
  assert.throws(() => store.createOrder({ customer_id: customer.id, date: '2026-11-30', lines: [{ item_id: para.id, qty: 1 }] }, 999), /User not found/);
  assert.equal(store.listOrders().length, 0);
  assert.equal(ravi.id > 0, true);
});

test('the same item added twice becomes one line', () => {
  const { para, amox, order } = seeded();
  const saved = order([{ item_id: para.id, qty: 20 }, { item_id: amox.id, qty: 1 }, { item_id: para.id, qty: 5 }]);
  assert.deepEqual(saved.lines.map(l => [l.item, l.qty]), [['Paracetamol 500', 25], ['Amoxicillin 250', 1]]);
});

test('an order shows sellable stock for each line and what would be short', () => {
  const { store, para, amox, syrup, order } = seeded();
  const saved = order([{ item_id: para.id, qty: 20 }, { item_id: amox.id, qty: 12 }, { item_id: syrup.id, qty: 2 }]);
  const view = store.getOrder(saved.id, NOW);
  // Expired stock (OLD, 5) is not counted: it can't be invoiced.
  assert.deepEqual(view.lines.map(l => [l.item, l.qty, l.stock, l.supply, l.free, l.short]), [
    ['Paracetamol 500', 20, 160, 20, 0, 0],
    ['Amoxicillin 250', 12, 8, 8, 0, 4],
    ['Cough Syrup', 2, 0, 0, 0, 2],
  ]);
  assert.equal(store.getOrder(999, NOW), null);
});

test('orders list puts pending first, newest first, and filters by status', () => {
  const { store, para, order } = seeded();
  const first = order([{ item_id: para.id, qty: 1 }], { date: '2026-11-28' });
  const second = order([{ item_id: para.id, qty: 1 }, { item_id: para.id, qty: 2 }], { date: '2026-11-29' });
  const third = order([{ item_id: para.id, qty: 1 }], { date: '2026-11-30' });
  store.cancelOrder(third.id);
  assert.deepEqual(store.listOrders().map(o => [o.order_no, o.status]),
    [['SO-00002', 'pending'], ['SO-00001', 'pending'], ['SO-00003', 'cancelled']]);
  const [row] = store.listOrders('pending');
  assert.deepEqual([row.id, row.party, row.date, row.taken_by_name, row.lines], [second.id, 'City Medicals', '2026-11-29', 'Ravi', 1]);
  assert.deepEqual(store.listOrders('cancelled').map(o => o.id), [third.id]);
  assert.deepEqual(store.listOrders('invoiced'), []);
  assert.throws(() => store.listOrders('lost'), ValidationError);
  assert.equal(first.id > 0, true);
});

const saleLines = sale => sale.lines.map(l => [l.batch_no, l.qty, l.free, l.rate]);

test('invoicing an order takes the earliest-expiring batches first and splits a line across them', () => {
  const { store, customer, para, order, stockOf } = seeded();
  const saved = order([{ item_id: para.id, qty: 60 }]);
  const { sale, order: after, shortages } = store.invoiceOrder(saved.id, { date: '2026-12-01' }, NOW);
  assert.deepEqual(saleLines(sale), [['B1', 50, 0, 15], ['B2', 10, 0, 16]]);
  assert.deepEqual([sale.invoice_no, sale.date, sale.customer_id, sale.taxable, sale.tax, sale.total],
    ['INV-00001', '2026-12-01', customer.id, 910, 109.2, 1019.2]);
  assert.deepEqual(stockOf(para), { OLD: 5, B1: 0, B2: 100 });
  assert.deepEqual(shortages, []);
  assert.deepEqual([after.status, after.sale_id, after.invoice_no], ['invoiced', sale.id, 'INV-00001']);
  assert.deepEqual(after.lines.map(l => [l.qty, l.supply, l.free, l.short]), [[60, 60, 0, 0]]);
  assert.deepEqual(store.listOrders('invoiced').map(o => [o.id, o.sale_id]), [[saved.id, sale.id]]);
});

test('the invoice is dated today when no date is given', () => {
  const { store, para, order } = seeded();
  const { sale } = store.invoiceOrder(order([{ item_id: para.id, qty: 1 }]).id, {}, NOW);
  assert.equal(sale.date, '2026-12-01');
});

test('expired stock is never put on the invoice', () => {
  const { store, para, order, stockOf } = seeded();
  const { sale, shortages } = store.invoiceOrder(order([{ item_id: para.id, qty: 165 }]).id, {}, NOW);
  assert.deepEqual(saleLines(sale), [['B1', 50, 0, 15], ['B2', 110, 0, 16]]);
  assert.deepEqual(stockOf(para), { OLD: 5, B1: 0, B2: 0 });
  assert.deepEqual(shortages.map(s => [s.item, s.ordered, s.supplied, s.short]), [['Paracetamol 500', 165, 160, 5]]);
});

test('scheme free goods are added to the invoice and come out of stock', () => {
  const { store, para, order, stockOf } = seeded();
  store.saveItem({ name: 'Paracetamol 500', pack: '10x10', gst_rate: 12, scheme_qty: 10, scheme_free: 1 }, para.id);
  const first = store.invoiceOrder(order([{ item_id: para.id, qty: 20 }]).id, {}, NOW);
  assert.deepEqual(saleLines(first.sale), [['B1', 20, 2, 15]]);
  assert.deepEqual(stockOf(para), { OLD: 5, B1: 28, B2: 110 });
  // 55 billed + 5 free: billed goods fill what is left of B1, the rest and the free goods come from B2.
  const second = store.invoiceOrder(order([{ item_id: para.id, qty: 55 }]).id, {}, NOW);
  assert.deepEqual(saleLines(second.sale), [['B1', 28, 0, 15], ['B2', 27, 5, 16]]);
  assert.deepEqual(stockOf(para), { OLD: 5, B1: 0, B2: 78 });
  assert.equal(second.sale.taxable, 852); // free goods are not charged
  assert.deepEqual(second.order.lines.map(l => [l.qty, l.supply, l.free, l.short]), [[55, 55, 5, 0]]);
  assert.deepEqual(second.shortages, []);
});

test('short stock is invoiced as far as it goes and the shortfall is reported per item', () => {
  const { store, supplier, para, amox, syrup, order, stockOf } = seeded();
  const saved = order([{ item_id: para.id, qty: 20 }, { item_id: amox.id, qty: 12 }, { item_id: syrup.id, qty: 2 }]);
  const { sale, order: after, shortages } = store.invoiceOrder(saved.id, {}, NOW);
  assert.deepEqual(saleLines(sale), [['B1', 20, 0, 15], ['A1', 8, 0, 30]]);
  assert.deepEqual(shortages, [
    { item_id: amox.id, item: 'Amoxicillin 250', ordered: 12, supplied: 8, free: 0, short: 4 },
    { item_id: syrup.id, item: 'Cough Syrup', ordered: 2, supplied: 0, free: 0, short: 2 },
  ]);
  assert.deepEqual(stockOf(amox), { A1: 0 });
  assert.equal(after.status, 'invoiced');
  // What was supplied is kept on the order, whatever happens to stock afterwards.
  store.createPurchase({
    supplier_id: supplier.id, bill_no: 'A-2', date: '2026-12-01',
    lines: [{ item_id: amox.id, batch_no: 'A2', expiry: '2027-09', qty: 50, rate: 20, mrp: 40, sale_rate: 30 }],
  });
  assert.deepEqual(store.getOrder(saved.id, NOW).lines.map(l => [l.item, l.qty, l.supply, l.short, l.stock]),
    [['Paracetamol 500', 20, 20, 0, 140], ['Amoxicillin 250', 12, 8, 4, 50], ['Cough Syrup', 2, 0, 2, 0]]);
});

test('when stock is short the scheme is still honoured on what is billed', () => {
  const { store, para, order, stockOf } = seeded();
  store.saveItem({ name: 'Paracetamol 500', pack: '10x10', gst_rate: 12, scheme_qty: 10, scheme_free: 1 }, para.id);
  // 160 sellable: 146 billed + 14 free uses all of it; 147 would need 161.
  const { sale, shortages } = store.invoiceOrder(order([{ item_id: para.id, qty: 200 }]).id, {}, NOW);
  assert.deepEqual(saleLines(sale), [['B1', 50, 0, 15], ['B2', 96, 14, 16]]);
  assert.deepEqual(stockOf(para), { OLD: 5, B1: 0, B2: 0 });
  assert.deepEqual(shortages, [{ item_id: para.id, item: 'Paracetamol 500', ordered: 200, supplied: 146, free: 14, short: 54 }]);
});

test('an order with nothing in stock is refused and stays pending', () => {
  const { store, supplier, syrup, order, stockOf } = seeded();
  const tonic = store.saveItem({ name: 'Old Tonic' });
  store.createPurchase({
    supplier_id: supplier.id, bill_no: 'A-3', date: '2026-11-20',
    lines: [{ item_id: tonic.id, batch_no: 'T1', expiry: '2026-09', qty: 9, rate: 5, mrp: 10 }],
  });
  const saved = order([{ item_id: syrup.id, qty: 2 }, { item_id: tonic.id, qty: 1 }]);
  assert.throws(() => store.invoiceOrder(saved.id, {}, NOW),
    err => err instanceof ValidationError && /in stock/.test(err.message) && /still pending/.test(err.message));
  assert.equal(store.getOrder(saved.id, NOW).status, 'pending');
  assert.equal(store.listSales().length, 0);
  assert.deepEqual(stockOf(tonic), { T1: 9 });
});

test('an order can be invoiced only once', () => {
  const { store, para, order, stockOf } = seeded();
  const saved = order([{ item_id: para.id, qty: 10 }]);
  store.invoiceOrder(saved.id, {}, NOW);
  assert.throws(() => store.invoiceOrder(saved.id, {}, NOW), /already invoiced as INV-00001/);
  assert.equal(store.listSales().length, 1);
  assert.deepEqual(stockOf(para), { OLD: 5, B1: 40, B2: 110 });
  assert.throws(() => store.invoiceOrder(999, {}, NOW), /Order not found/);
});

test('a failed conversion changes nothing', () => {
  const { store, para, order, stockOf } = seeded();
  const saved = order([{ item_id: para.id, qty: 10 }]);
  assert.throws(() => store.invoiceOrder(saved.id, { date: '01/12/2026' }, NOW), /valid date/);
  assert.equal(store.getOrder(saved.id, NOW).status, 'pending');
  assert.equal(store.listSales().length, 0);
  assert.deepEqual(stockOf(para), { OLD: 5, B1: 50, B2: 110 });
});

test('a pending order can be cancelled once; cancelled and invoiced orders are closed', () => {
  const { store, para, order, stockOf } = seeded();
  const dropped = order([{ item_id: para.id, qty: 10 }]);
  const after = store.cancelOrder(dropped.id);
  assert.deepEqual([after.status, after.sale_id], ['cancelled', null]);
  assert.deepEqual(after.lines.map(l => [l.qty, l.supply, l.free, l.short]), [[10, 0, 0, 0]]);
  assert.throws(() => store.cancelOrder(dropped.id), /already cancelled/);
  assert.throws(() => store.invoiceOrder(dropped.id, {}, NOW), /was cancelled/);
  const billed = order([{ item_id: para.id, qty: 10 }]);
  store.invoiceOrder(billed.id, {}, NOW);
  assert.throws(() => store.cancelOrder(billed.id), /already invoiced as INV-00001/);
  assert.throws(() => store.cancelOrder(999), /Order not found/);
  assert.equal(store.listSales().length, 1);
  assert.deepEqual(stockOf(para), { OLD: 5, B1: 40, B2: 110 });
});

// ── over HTTP ──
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
    return { status: res.status, json: await res.json() };
  };
  return { call, forget: () => { cookie = ''; }, stop: () => new Promise(resolve => server.close(resolve)) };
}

test('staff take an order over HTTP and turn it into an invoice once', async () => {
  const app = await start();
  try {
    await app.call('POST', '/api/setup', { password: 'correct horse', company: { name: 'Demo', state: 'Telangana' } });
    const supplier = (await app.call('POST', '/api/parties', { type: 'supplier', name: 'Acme' })).json;
    const customer = (await app.call('POST', '/api/parties', { type: 'customer', name: 'City Medicals' })).json;
    const item = (await app.call('POST', '/api/items', { name: 'Amoxicillin 250', gst_rate: 12, scheme_qty: 10, scheme_free: 1 })).json;
    const empty = (await app.call('POST', '/api/items', { name: 'Cough Syrup' })).json;
    await app.call('POST', '/api/purchases', {
      supplier_id: supplier.id, bill_no: 'P1', date: '2026-11-01',
      lines: [
        { item_id: item.id, batch_no: 'LATE', expiry: '2099-06', qty: 20, rate: 5, mrp: 12, sale_rate: 8 },
        { item_id: item.id, batch_no: 'SOON', expiry: '2099-01', qty: 4, rate: 5, mrp: 12, sale_rate: 8 },
      ],
    });
    await app.call('POST', '/api/users', { username: 'ravi', name: 'Ravi', role: 'staff', password: 'ravi-password' });

    app.forget();
    assert.equal((await app.call('GET', '/api/orders')).status, 401);
    assert.equal((await app.call('POST', '/api/login', { username: 'ravi', password: 'ravi-password' })).status, 200);

    const refused = await app.call('POST', '/api/orders', { customer_id: customer.id, date: '2026-12-01', lines: [] });
    assert.equal(refused.status, 422);
    const taken = await app.call('POST', '/api/orders', {
      customer_id: customer.id, date: '2026-12-01', note: 'Call first',
      lines: [{ item_id: item.id, qty: 10 }, { item_id: empty.id, qty: 3 }],
    });
    assert.equal(taken.status, 200);
    assert.deepEqual([taken.json.order_no, taken.json.status, taken.json.taken_by_name, taken.json.note], ['SO-00001', 'pending', 'Ravi', 'Call first']);
    assert.deepEqual(taken.json.lines.map(l => [l.item, l.qty, l.stock, l.supply, l.free, l.short]),
      [['Amoxicillin 250', 10, 24, 10, 1, 0], ['Cough Syrup', 3, 0, 0, 0, 3]]);

    const listed = (await app.call('GET', '/api/orders?status=pending')).json;
    assert.deepEqual(listed.map(o => [o.order_no, o.party, o.taken_by_name, o.lines]), [['SO-00001', 'City Medicals', 'Ravi', 2]]);
    assert.equal((await app.call('GET', '/api/orders?status=lost')).status, 422);
    assert.equal((await app.call('GET', '/api/orders/999')).status, 404);

    const invoiced = await app.call('POST', `/api/orders/${taken.json.id}/invoice`, { date: '2026-12-02' });
    assert.equal(invoiced.status, 200);
    assert.deepEqual(invoiced.json.sale.lines.map(l => [l.batch_no, l.qty, l.free]), [['SOON', 4, 0], ['LATE', 6, 1]]);
    assert.deepEqual([invoiced.json.sale.date, invoiced.json.sale.total], ['2026-12-02', 89.6]);
    assert.deepEqual(invoiced.json.shortages.map(s => [s.item, s.short]), [['Cough Syrup', 3]]);
    const after = (await app.call('GET', `/api/orders/${taken.json.id}`)).json;
    assert.deepEqual([after.status, after.sale_id, after.invoice_no], ['invoiced', invoiced.json.sale.id, 'INV-00001']);
    assert.deepEqual((await app.call('GET', `/api/items/${item.id}/batches`)).json.map(b => [b.batch_no, b.qty]), [['LATE', 13]]);

    const again = await app.call('POST', `/api/orders/${taken.json.id}/invoice`, {});
    assert.equal(again.status, 422);
    assert.match(again.json.error, /already invoiced as INV-00001/);
    assert.equal((await app.call('GET', '/api/sales')).json.length, 1);

    const second = (await app.call('POST', '/api/orders', { customer_id: customer.id, date: '2026-12-01', lines: [{ item_id: empty.id, qty: 1 }] })).json;
    const nothing = await app.call('POST', `/api/orders/${second.id}/invoice`, {});
    assert.equal(nothing.status, 422);
    assert.match(nothing.json.error, /still pending/);
    assert.equal((await app.call('POST', `/api/orders/${second.id}/cancel`, {})).json.status, 'cancelled');
    assert.equal((await app.call('POST', `/api/orders/${second.id}/cancel`, {})).status, 422);
    assert.deepEqual((await app.call('GET', '/api/orders')).json.map(o => [o.order_no, o.status]), [['SO-00002', 'cancelled'], ['SO-00001', 'invoiced']]);
  } finally {
    await app.stop();
  }
});
