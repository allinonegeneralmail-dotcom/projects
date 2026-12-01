import test from 'node:test';
import assert from 'node:assert/strict';
import { openStore, ValidationError } from '../store.js';

const NOW = new Date('2026-12-01T06:00:00Z');

function seeded() {
  const store = openStore();
  store.saveCompany({ name: 'Test Distributors', state: 'Telangana' });
  const supplier = store.saveParty({ type: 'supplier', name: 'Acme Pharma' });
  const local = store.saveParty({ type: 'customer', name: 'City Medicals', state: 'telangana', opening_balance: 100 });
  const far = store.saveParty({ type: 'customer', name: 'Far Medicals', state: 'Karnataka' });
  const item = store.saveItem({ name: 'Paracetamol 500', pack: '10x10', gst_rate: 12 });
  const purchase = store.createPurchase({
    supplier_id: supplier.id, bill_no: 'A-1', date: '2026-11-20',
    lines: [
      { item_id: item.id, batch_no: 'B2', expiry: '2027-06', qty: 100, free: 10, rate: 10, mrp: 20, sale_rate: 15 },
      { item_id: item.id, batch_no: 'B1', expiry: '2027-01', qty: 50, rate: 10, mrp: 20, sale_rate: 15 },
      { item_id: item.id, batch_no: 'OLD', expiry: '2026-10', qty: 5, rate: 10, mrp: 20, sale_rate: 15 },
    ],
  });
  return { store, supplier, local, far, item, purchase };
}

test('purchase adds stock, totals tax, and lists batches earliest expiry first', () => {
  const { store, item, purchase } = seeded();
  assert.deepEqual([purchase.taxable, purchase.tax, purchase.total], [1550, 186, 1736]);
  assert.deepEqual(store.listBatches(item.id).map(b => [b.batch_no, b.qty]), [['OLD', 5], ['B1', 50], ['B2', 110]]);
  assert.equal(store.listItems('para')[0].stock, 165);
});

test('a repeat purchase of the same batch tops it up', () => {
  const { store, supplier, item } = seeded();
  store.createPurchase({
    supplier_id: supplier.id, bill_no: 'A-2', date: '2026-11-21',
    lines: [{ item_id: item.id, batch_no: 'b1', expiry: '2027-01', qty: 25, rate: 11, mrp: 20 }],
  });
  const b1 = store.listBatches(item.id).find(b => b.batch_no === 'B1');
  assert.deepEqual([b1.qty, b1.purchase_rate, b1.sale_rate], [75, 11, 11]);
});

test('sale reduces stock, applies discount and GST, numbers the invoice', () => {
  const { store, local, far, item } = seeded();
  const b1 = store.listBatches(item.id).find(b => b.batch_no === 'B1');
  const sale = store.createSale({
    customer_id: local.id, date: '2026-12-01',
    lines: [{ batch_id: b1.id, qty: 10, free: 1, disc: 10 }],
  }, NOW);
  assert.equal(sale.invoice_no, 'INV-00001');
  assert.deepEqual([sale.taxable, sale.tax, sale.total, sale.interstate], [135, 16.2, 151.2, 0]);
  assert.equal(store.listBatches(item.id).find(b => b.batch_no === 'B1').qty, 39);
  const second = store.createSale({ customer_id: far.id, date: '2026-12-01', lines: [{ batch_id: b1.id, qty: 1 }] }, NOW);
  assert.deepEqual([second.invoice_no, second.interstate], ['INV-00002', 1]);
});

test('sale refuses overselling, expired stock, suppliers and empty bills, and changes nothing', () => {
  const { store, local, supplier, item } = seeded();
  const batches = store.listBatches(item.id);
  const b1 = batches.find(b => b.batch_no === 'B1');
  const old = batches.find(b => b.batch_no === 'OLD');
  const attempt = input => () => store.createSale({ customer_id: local.id, date: '2026-12-01', ...input }, NOW);

  assert.throws(attempt({ lines: [{ batch_id: b1.id, qty: 30 }, { batch_id: b1.id, qty: 20, free: 1 }] }), /Only 50/);
  assert.throws(attempt({ lines: [{ batch_id: old.id, qty: 1 }] }), /expired/);
  assert.throws(attempt({ lines: [] }), ValidationError);
  assert.throws(attempt({ lines: [{ batch_id: b1.id, qty: 1.5 }] }), /whole number/);
  assert.throws(attempt({ customer_id: supplier.id, lines: [{ batch_id: b1.id, qty: 1 }] }), /Choose a customer/);
  assert.throws(attempt({ date: '01/12/2026', lines: [{ batch_id: b1.id, qty: 1 }] }), /valid date/);
  assert.equal(store.listBatches(item.id).find(b => b.batch_no === 'B1').qty, 50);
  assert.equal(store.listSales().length, 0);
});

test('ledger and outstanding follow bills and payments', () => {
  const { store, local, supplier, item } = seeded();
  const b2 = store.listBatches(item.id).find(b => b.batch_no === 'B2');
  store.createSale({ customer_id: local.id, date: '2026-12-01', lines: [{ batch_id: b2.id, qty: 10 }] }, NOW);
  store.createPayment({ party_id: local.id, date: '2026-12-02', amount: 68, mode: 'upi' });
  const ledger = store.ledger(local.id);
  assert.deepEqual(ledger.entries.map(e => e.balance), [268, 200]);
  assert.equal(ledger.balance, 200);
  assert.equal(store.outstanding('customer')[0].balance, 200);
  assert.equal(store.outstanding('supplier')[0].balance, 1736);
  store.createPayment({ party_id: supplier.id, date: '2026-12-02', amount: 1736, mode: 'bank' });
  assert.deepEqual(store.outstanding('supplier'), []);
  assert.throws(() => store.createPayment({ party_id: local.id, date: '2026-12-02', amount: 0 }), ValidationError);
});

test('expiry report and dashboard', () => {
  const { store, local, item } = seeded();
  const report = store.expiryReport(90, NOW);
  assert.deepEqual(report.map(b => [b.batch_no, b.expired]), [['OLD', true], ['B1', false]]);
  const b2 = store.listBatches(item.id).find(b => b.batch_no === 'B2');
  store.createSale({ customer_id: local.id, date: '2026-12-01', lines: [{ batch_id: b2.id, qty: 10 }] }, NOW);
  assert.deepEqual(store.dashboard(NOW), {
    salesToday: 168, salesMonth: 168, receivable: 268, payable: 1736,
    stockValue: 1550, expired: 1, expiringSoon: 1, lowStock: 0,
  });
});

test('duplicate names are rejected with a readable message', () => {
  const { store } = seeded();
  assert.throws(() => store.saveItem({ name: 'paracetamol 500' }), /already exists/);
  assert.throws(() => store.saveParty({ type: 'customer', name: 'City Medicals' }), /already exists/);
  assert.throws(() => store.saveItem({ name: '' }), /required/);
});

test('cancelling a sale restores stock and removes it from balances; only once', () => {
  const { store, local, item } = seeded();
  const b2 = store.listBatches(item.id).find(b => b.batch_no === 'B2');
  const sale = store.createSale({ customer_id: local.id, date: '2026-12-01', lines: [{ batch_id: b2.id, qty: 10, free: 1 }] }, NOW);
  assert.equal(store.cancelSale(sale.id).cancelled, 1);
  assert.equal(store.listBatches(item.id).find(b => b.batch_no === 'B2').qty, 110);
  assert.equal(store.ledger(local.id).balance, 100);
  assert.equal(store.dashboard(NOW).salesToday, 0);
  assert.equal(store.listSales()[0].cancelled, 1);
  assert.throws(() => store.cancelSale(sale.id), /already cancelled/);
});

test('cancelling a purchase is refused once its stock has moved', () => {
  const { store, supplier, local, item, purchase } = seeded();
  const b1 = store.listBatches(item.id).find(b => b.batch_no === 'B1');
  const sale = store.createSale({ customer_id: local.id, date: '2026-12-01', lines: [{ batch_id: b1.id, qty: 1 }] }, NOW);
  assert.throws(() => store.cancelPurchase(purchase.id), /already been sold/);
  assert.equal(store.listBatches(item.id).find(b => b.batch_no === 'B2').qty, 110, 'nothing changed');
  store.cancelSale(sale.id);
  store.cancelPurchase(purchase.id);
  assert.deepEqual(store.listBatches(item.id), []);
  assert.deepEqual(store.outstanding('supplier'), []);
  assert.equal(supplier.id > 0, true);
});

test('sales return credits the customer and restocks unless written off', () => {
  const { store, local, item } = seeded();
  const b2 = store.listBatches(item.id).find(b => b.batch_no === 'B2');
  store.createSale({ customer_id: local.id, date: '2026-12-01', lines: [{ batch_id: b2.id, qty: 10 }] }, NOW);
  const note = store.createReturn({ kind: 'sale', party_id: local.id, date: '2026-12-02', reason: 'Wrong item', lines: [{ batch_id: b2.id, qty: 4 }] });
  assert.deepEqual([note.note_no, note.taxable, note.tax, note.total], ['CN-00001', 60, 7.2, 67.2]);
  assert.equal(store.listBatches(item.id).find(b => b.batch_no === 'B2').qty, 104);
  assert.equal(store.ledger(local.id).balance, 200.8);
  store.createReturn({ kind: 'sale', party_id: local.id, date: '2026-12-02', restock: false, lines: [{ batch_id: b2.id, qty: 1 }] });
  assert.equal(store.listBatches(item.id).find(b => b.batch_no === 'B2').qty, 104, 'written-off goods do not come back');
  assert.throws(() => store.createReturn({ kind: 'sale', party_id: local.id, date: '2026-12-02', lines: [{ batch_id: b2.id, qty: 0 }] }), ValidationError);
});

test('purchase return sends stock back, even expired, and reduces what is owed', () => {
  const { store, supplier, local, item } = seeded();
  const old = store.listBatches(item.id).find(b => b.batch_no === 'OLD');
  assert.throws(() => store.createReturn({ kind: 'purchase', party_id: supplier.id, date: '2026-12-02', lines: [{ batch_id: old.id, qty: 6 }] }), /Only 5/);
  assert.throws(() => store.createReturn({ kind: 'purchase', party_id: local.id, date: '2026-12-02', lines: [{ batch_id: old.id, qty: 1 }] }), /Choose a supplier/);
  const note = store.createReturn({ kind: 'purchase', party_id: supplier.id, date: '2026-12-02', reason: 'Expired', lines: [{ batch_id: old.id, qty: 5 }] });
  assert.deepEqual([note.note_no, note.total], ['DN-00001', 56]);
  assert.equal(store.listBatches(item.id).some(b => b.batch_no === 'OLD'), false);
  assert.equal(store.listBatches(item.id, true).some(b => b.batch_no === 'OLD'), true);
  assert.equal(store.outstanding('supplier')[0].balance, 1680);
});

test('period summary nets returns, skips cancelled bills, and estimates profit', () => {
  const { store, local, item } = seeded();
  const b2 = store.listBatches(item.id).find(b => b.batch_no === 'B2');
  store.createSale({ customer_id: local.id, date: '2026-12-01', lines: [{ batch_id: b2.id, qty: 10, free: 1 }] }, NOW);
  const dead = store.createSale({ customer_id: local.id, date: '2026-12-01', lines: [{ batch_id: b2.id, qty: 50 }] }, NOW);
  store.cancelSale(dead.id);
  store.createReturn({ kind: 'sale', party_id: local.id, date: '2026-12-02', lines: [{ batch_id: b2.id, qty: 2 }] });
  const s = store.summary('2026-12-01', '2026-12-31');
  assert.deepEqual(s.sales, { count: 1, taxable: 150, tax: 18, total: 168 });
  assert.deepEqual(s.salesReturns, { count: 1, taxable: 30, tax: 3.6, total: 33.6 });
  assert.deepEqual(s.gstByRate, [{ rate: 12, salesTaxable: 120, salesTax: 14.4, purchaseTaxable: 0, purchaseTax: 0 }]);
  assert.equal(s.grossProfit, 30); // (150 − 11×10) − (30 − 2×10)
  assert.deepEqual(s.hsn.map(h => [h.qty, h.taxable]), [[11, 150]]);
  assert.equal(store.summary('2026-11-01', '2026-11-30').purchases.total, 1736);
  assert.equal(store.register('sales', '2026-12-01', '2026-12-31').length, 1);
  assert.throws(() => store.summary('2026-12-31', '2026-12-01'), /on or before/);
});

test('low stock lists items at or under their reorder level', () => {
  const { store, item } = seeded();
  assert.deepEqual(store.lowStock(), []);
  store.saveItem({ name: 'Paracetamol 500', reorder_level: 200, scheme_qty: 10, scheme_free: 1 }, item.id);
  store.saveItem({ name: 'Never stocked', reorder_level: 5 });
  assert.deepEqual(store.lowStock().map(i => [i.name, i.stock]), [['Never stocked', 0], ['Paracetamol 500', 165]]);
  assert.equal(store.getItem(item.id).scheme_free, 1);
  assert.equal(store.dashboard(NOW).lowStock, 2);
});
