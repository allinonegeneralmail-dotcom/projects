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
    stockValue: 1550, expired: 1, expiringSoon: 1,
  });
});

test('duplicate names are rejected with a readable message', () => {
  const { store } = seeded();
  assert.throws(() => store.saveItem({ name: 'paracetamol 500' }), /already exists/);
  assert.throws(() => store.saveParty({ type: 'customer', name: 'City Medicals' }), /already exists/);
  assert.throws(() => store.saveItem({ name: '' }), /required/);
});
