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
  assert.deepEqual([b1.qty, b1.purchase_rate, b1.sale_rate], [75, 11, 15], 'the selling price is kept when the bill gives none');
  assert.equal(Math.round(b1.cost * 100) / 100, 10.33, 'cost is the average actually paid');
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
    stockValue: 1459.09, expired: 1, expiringSoon: 1, lowStock: 0, // free goods spread the cost: 110 strips for ₹1,000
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

test('sales return is made against its invoice, credits the customer and restocks unless written off', () => {
  const { store, local, item } = seeded();
  const b2 = store.listBatches(item.id).find(b => b.batch_no === 'B2');
  const sale = store.createSale({ customer_id: local.id, date: '2026-12-01', lines: [{ batch_id: b2.id, qty: 10 }] }, NOW);
  const line_id = sale.lines[0].id;
  const back = (qty, extra = {}) => store.createReturn({ kind: 'sale', source_id: sale.id, date: '2026-12-02', lines: [{ line_id, qty }], ...extra });
  const note = back(4, { reason: 'Wrong item' });
  assert.deepEqual([note.note_no, note.taxable, note.tax, note.total, note.source.number], ['CN-00001', 60, 7.2, 67.2, 'INV-00001']);
  assert.equal(store.listBatches(item.id).find(b => b.batch_no === 'B2').qty, 104);
  assert.equal(store.ledger(local.id).balance, 200.8);
  back(1, { restock: false });
  assert.equal(store.listBatches(item.id).find(b => b.batch_no === 'B2').qty, 104, 'written-off goods do not come back');
  assert.throws(() => back(0), ValidationError);
  assert.throws(() => back(6), /Only 5 of Paracetamol 500 batch B2 can still be returned/);
  assert.throws(() => store.createReturn({ kind: 'sale', source_id: sale.id, date: '2026-12-02', lines: [{ line_id, qty: 3 }, { line_id, qty: 3 }] }), /Only 2/);
  assert.throws(() => store.createReturn({ kind: 'sale', source_id: sale.id, date: '2026-11-30', lines: [{ line_id, qty: 1 }] }), /before the invoice date/);
  assert.throws(() => store.createReturn({ kind: 'sale', source_id: sale.id, date: '2026-12-02', lines: [{ line_id: 999, qty: 1 }] }), /not on this invoice/);
  back(5);
  assert.throws(() => back(1), /already been returned/);
  assert.equal(store.getSale(sale.id).lines[0].returned, 10);
});

test('a return uses the price and GST rate on the bill, even if the item changed since', () => {
  const { store, local, item } = seeded();
  const b2 = store.listBatches(item.id).find(b => b.batch_no === 'B2');
  const sale = store.createSale({ customer_id: local.id, date: '2026-12-01', lines: [{ batch_id: b2.id, qty: 10, disc: 10 }] }, NOW);
  store.saveItem({ name: 'Paracetamol 500', gst_rate: 5 }, item.id);
  const note = store.createReturn({ kind: 'sale', source_id: sale.id, date: '2026-12-02', lines: [{ line_id: sale.lines[0].id, qty: 10 }] });
  assert.deepEqual([note.taxable, note.tax, note.total], [sale.taxable, sale.tax, sale.total]);
  assert.equal(store.ledger(local.id).balance, 100, 'a full return leaves only the opening balance');
});

test('a bill with returns against it cannot be cancelled', () => {
  const { store, local, item, purchase } = seeded();
  const b2 = store.listBatches(item.id).find(b => b.batch_no === 'B2');
  const sale = store.createSale({ customer_id: local.id, date: '2026-12-01', lines: [{ batch_id: b2.id, qty: 10 }] }, NOW);
  store.createReturn({ kind: 'sale', source_id: sale.id, date: '2026-12-02', lines: [{ line_id: sale.lines[0].id, qty: 10 }] });
  assert.throws(() => store.cancelSale(sale.id), /returned against this invoice/);
  assert.equal(store.listBatches(item.id).find(b => b.batch_no === 'B2').qty, 110, 'no phantom stock');
  assert.equal(store.ledger(local.id).balance, 100);
  const old = purchase.lines.find(l => l.batch_no === 'OLD');
  store.createReturn({ kind: 'purchase', source_id: purchase.id, date: '2026-12-02', lines: [{ line_id: old.id, qty: 1 }] });
  assert.throws(() => store.cancelPurchase(purchase.id), /returned against this purchase/);
  const dead = store.createSale({ customer_id: local.id, date: '2026-12-01', lines: [{ batch_id: b2.id, qty: 1 }] }, NOW);
  store.cancelSale(dead.id);
  assert.throws(() => store.createReturn({ kind: 'sale', source_id: dead.id, date: '2026-12-02', lines: [{ line_id: dead.lines[0].id, qty: 1 }] }), /was cancelled/);
});

test('purchase return sends stock back, even expired, and reduces what is owed', () => {
  const { store, item, purchase } = seeded();
  const old = purchase.lines.find(l => l.batch_no === 'OLD');
  const back = qty => store.createReturn({ kind: 'purchase', source_id: purchase.id, date: '2026-12-02', reason: 'Expired', lines: [{ line_id: old.id, qty }] });
  assert.throws(() => back(6), /Only 5/);
  const note = back(5);
  assert.deepEqual([note.note_no, note.total, note.source.number], ['DN-00001', 56, 'A-1']);
  assert.equal(store.listBatches(item.id).some(b => b.batch_no === 'OLD'), false);
  assert.equal(store.listBatches(item.id, true).some(b => b.batch_no === 'OLD'), true);
  assert.equal(store.outstanding('supplier')[0].balance, 1680);
});

test('a purchase return cannot send back stock that has already been sold', () => {
  const { store, local, item, purchase } = seeded();
  const b1 = store.listBatches(item.id).find(b => b.batch_no === 'B1');
  store.createSale({ customer_id: local.id, date: '2026-12-01', lines: [{ batch_id: b1.id, qty: 48 }] }, NOW);
  const line = purchase.lines.find(l => l.batch_no === 'B1');
  assert.throws(() => store.createReturn({ kind: 'purchase', source_id: purchase.id, date: '2026-12-02', lines: [{ line_id: line.id, qty: 3 }] }),
    /Only 2 of Paracetamol 500 batch B1 is in stock/);
});

test('period summary nets returns, skips cancelled bills, and estimates profit', () => {
  const { store, local, item } = seeded();
  const b2 = store.listBatches(item.id).find(b => b.batch_no === 'B2');
  const sale = store.createSale({ customer_id: local.id, date: '2026-12-01', lines: [{ batch_id: b2.id, qty: 10, free: 1 }] }, NOW);
  const dead = store.createSale({ customer_id: local.id, date: '2026-12-01', lines: [{ batch_id: b2.id, qty: 50 }] }, NOW);
  store.cancelSale(dead.id);
  store.createReturn({ kind: 'sale', source_id: sale.id, date: '2026-12-02', lines: [{ line_id: sale.lines[0].id, qty: 2 }] });
  const s = store.summary('2026-12-01', '2026-12-31');
  assert.deepEqual(s.sales, { count: 1, taxable: 150, tax: 18, total: 168 });
  assert.deepEqual(s.salesReturns, { count: 1, taxable: 30, tax: 3.6, total: 33.6 });
  assert.deepEqual(s.gstByRate, [{ rate: 12, salesTaxable: 120, salesTax: 14.4, purchaseTaxable: 0, purchaseTax: 0 }]);
  // B2 cost ₹1,000 for 110 strips (10 free), so ₹9.0909 each: (150 − 11 × 9.0909) − (30 − 2 × 9.0909)
  assert.equal(s.grossProfit, 38.18);
  assert.deepEqual(s.hsn.map(h => [h.qty, h.taxable]), [[11, 150]]);
  assert.equal(store.summary('2026-11-01', '2026-11-30').purchases.total, 1736);
  assert.equal(store.register('sales', '2026-12-01', '2026-12-31').length, 1);
  assert.throws(() => store.summary('2026-12-31', '2026-12-01'), /on or before/);
});

test('a later purchase cannot rewrite a batch, and never changes profit already made', () => {
  const { store, supplier, local, item } = seeded();
  const again = line => () => store.createPurchase({ supplier_id: supplier.id, bill_no: `X-${Math.random()}`, date: '2026-12-01',
    lines: [{ item_id: item.id, qty: 0, free: 1, rate: 0, mrp: 20, ...line }] });
  assert.throws(again({ batch_no: 'old', expiry: '2030-12' }), /already recorded with expiry 10\/2026/);
  assert.throws(again({ batch_no: 'B1', expiry: '2027-01', mrp: 25 }), /already recorded with MRP 20/);
  assert.equal(store.listBatches(item.id).find(b => b.batch_no === 'OLD').expiry, '2026-10', 'expired stock stays expired');
  assert.equal(store.listPurchases().length, 1, 'the refused bills were not saved');

  const b1 = store.listBatches(item.id).find(b => b.batch_no === 'B1');
  store.createSale({ customer_id: local.id, date: '2026-12-01', lines: [{ batch_id: b1.id, qty: 10 }] }, NOW);
  const before = store.summary('2026-12-01', '2026-12-31').grossProfit;
  store.createPurchase({ supplier_id: supplier.id, bill_no: 'CHEAP', date: '2026-12-01',
    lines: [{ item_id: item.id, batch_no: 'B1', expiry: '2027-01', qty: 1, rate: 2, mrp: 20 }] });
  assert.equal(store.summary('2026-12-01', '2026-12-31').grossProfit, before);
  assert.equal(store.listBatches(item.id).find(b => b.batch_no === 'B1').sale_rate, 15);
});

test('the same supplier bill, or a retried save, is not entered twice', () => {
  const { store, supplier, local, item } = seeded();
  const bill = { supplier_id: supplier.id, bill_no: 'a-1', date: '2026-12-01', lines: [{ item_id: item.id, batch_no: 'NEW', expiry: '2028-01', qty: 1, rate: 1, mrp: 2 }] };
  assert.throws(() => store.createPurchase(bill), /Bill a-1 from Acme Pharma is already entered/);
  const b2 = store.listBatches(item.id).find(b => b.batch_no === 'B2');
  const input = { customer_id: local.id, date: '2026-12-01', client_ref: 'abc123', lines: [{ batch_id: b2.id, qty: 10 }] };
  const first = store.createSale(input, NOW, { userId: 7 });
  const retry = store.createSale(input, NOW);
  assert.equal(retry.id, first.id);
  assert.equal(first.created_by, 7);
  assert.equal(store.listSales().length, 1);
  assert.equal(store.listBatches(item.id).find(b => b.batch_no === 'B2').qty, 100);
  const pay = { party_id: local.id, date: '2026-12-01', amount: 10, client_ref: 'pay-1' };
  assert.equal(store.createPayment(pay).id, store.createPayment(pay).id);
  const note = { kind: 'sale', source_id: first.id, date: '2026-12-01', client_ref: 'ret-1', lines: [{ line_id: first.lines[0].id, qty: 1 }] };
  assert.equal(store.createReturn(note).id, store.createReturn(note).id);
  assert.equal(store.listReturns().length, 1);
});

test('tax rounds half a paisa up, like a calculator', () => {
  const { store, supplier, local } = seeded();
  const five = store.saveItem({ name: 'Five percent', gst_rate: 5 });
  const eighteen = store.saveItem({ name: 'Eighteen percent', gst_rate: 18 });
  store.createPurchase({ supplier_id: supplier.id, bill_no: 'R-1', date: '2026-11-20', lines: [
    { item_id: five.id, batch_no: 'F', expiry: '2028-01', qty: 5, rate: 1, mrp: 50, sale_rate: 42.7 },
    { item_id: eighteen.id, batch_no: 'E', expiry: '2028-01', qty: 5, rate: 1, mrp: 50, sale_rate: 13.25 },
  ] });
  const sale = store.createSale({ customer_id: local.id, date: '2026-12-01', lines: [
    { batch_id: store.listBatches(five.id)[0].id, qty: 1 }, { batch_id: store.listBatches(eighteen.id)[0].id, qty: 1 },
  ] }, NOW);
  assert.deepEqual(sale.lines.map(l => l.tax), [2.14, 2.39]);
});

test('only an admin can set a party’s opening balance or credit limit', () => {
  const { store, local } = seeded();
  const made = store.saveParty({ type: 'customer', name: 'New Shop', opening_balance: -999999, credit_limit: 5 }, null, { admin: false });
  assert.deepEqual([made.opening_balance, made.credit_limit], [0, 0]);
  const edited = store.saveParty({ name: 'City Medicals', phone: '98480', opening_balance: -999999 }, local.id, { admin: false });
  assert.deepEqual([edited.opening_balance, edited.phone], [100, '98480']);
  assert.equal(store.saveParty({ name: 'City Medicals', opening_balance: 250 }, local.id).opening_balance, 250);
});

test('dates follow India time, not UTC', () => {
  const { store, local, item } = seeded();
  const b2 = store.listBatches(item.id).find(b => b.batch_no === 'B2');
  const twoAmIst = new Date('2026-12-01T20:30:00Z'); // 02:00 on 2 December in India
  store.createSale({ customer_id: local.id, date: '2026-12-02', lines: [{ batch_id: b2.id, qty: 1 }] }, twoAmIst);
  assert.equal(store.dashboard(twoAmIst).salesToday, 16.8);
  // 02:00 on 1 November in India is still October in UTC; the batch that expired in 10/2026 was sellable all of October only.
  const old = store.listBatches(item.id).find(b => b.batch_no === 'OLD');
  const firstOfNov = new Date('2026-10-31T20:30:00Z');
  assert.throws(() => store.createSale({ customer_id: local.id, date: '2026-11-01', lines: [{ batch_id: old.id, qty: 1 }] }, firstOfNov), /expired/);
});

test('bad dates and odd number formats are refused', () => {
  const { store, local, item } = seeded();
  const b2 = store.listBatches(item.id).find(b => b.batch_no === 'B2');
  const sale = (date, qty = 1) => () => store.createSale({ customer_id: local.id, date, lines: [{ batch_id: b2.id, qty }] }, NOW);
  assert.throws(sale('2026-02-30'), /valid date/);
  assert.throws(sale('9999-12-31'), /valid date/);
  assert.throws(sale('2026-12-01', true), /must be a number/);
  assert.throws(sale('2026-12-01', '0x10'), /must be a number/);
  assert.throws(sale('2026-12-01', [5]), /must be a number/);
  assert.throws(() => store.saveItem({ name: { toString: 1 } }), /must be text/);
  assert.equal(store.listItems('%').length, 0, 'a % typed into search is just a character');
});

test('an admin can correct a batch and remove a mistaken receipt', () => {
  const { store, local, item } = seeded();
  const b1 = store.listBatches(item.id).find(b => b.batch_no === 'B1');
  const fixed = store.updateBatch(b1.id, { sale_rate: 16.5, expiry: '2027-02' });
  assert.deepEqual([fixed.sale_rate, fixed.expiry, fixed.mrp, fixed.qty], [16.5, '2027-02', 20, 50]);
  assert.throws(() => store.updateBatch(b1.id, { expiry: 'soon' }), ValidationError);
  const receipt = store.createPayment({ party_id: local.id, date: '2026-12-01', amount: 40 });
  assert.equal(store.ledger(local.id).balance, 60);
  store.deletePayment(receipt.id);
  assert.equal(store.ledger(local.id).balance, 100);
  assert.throws(() => store.deletePayment(receipt.id), /no longer exists/);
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

test('the business must have a state, because it decides the kind of GST', () => {
  const store = openStore();
  assert.throws(() => store.saveCompany({ name: 'No State Traders' }), /Choose your state/);
  assert.equal(store.saveCompany({ name: 'Ok Traders', state: 'Kerala' }).state, 'Kerala');
});
