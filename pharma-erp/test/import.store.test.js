import test from 'node:test';
import assert from 'node:assert/strict';
import { openStore, ValidationError } from '../store.js';

// Rows as csv.js hands them over: spreadsheet row number plus cell text by column key.
const rows = (...values) => values.map((v, index) => ({ row: index + 2, values: v }));

function seeded() {
  const store = openStore();
  const supplier = store.saveParty({ type: 'supplier', name: 'Acme Pharma', opening_balance: 250 });
  const item = store.saveItem({ name: 'Paracetamol 500', pack: '10x10', hsn: '3004', gst_rate: 5, reorder_level: 30, scheme_qty: 10, scheme_free: 1 });
  return { store, supplier, item };
}

const stockRow = (over = {}) => ({ item: 'Paracetamol 500', batch_no: 'B1', expiry: '2027-06', qty: '100', purchase_rate: '10', mrp: '20', sale_rate: '15', ...over });

test('opening stock adds a batch without a purchase bill or any change to a supplier balance', () => {
  const { store, supplier, item } = seeded();
  const batch = store.addOpeningStock(stockRow());
  assert.deepEqual([batch.item_id, batch.batch_no, batch.expiry, batch.qty, batch.purchase_rate, batch.mrp, batch.sale_rate, batch.existed],
    [item.id, 'B1', '2027-06', 100, 10, 20, 15, false]);
  assert.deepEqual(store.listBatches(item.id).map(b => [b.batch_no, b.qty]), [['B1', 100]]);
  assert.deepEqual(store.listPurchases(), []);
  assert.equal(store.ledger(supplier.id).balance, 250);
  assert.deepEqual(store.outstanding('supplier').map(p => p.balance), [250]);
  assert.equal(store.dashboard().stockValue, 1000);
});

test('opening stock for a batch that exists tops it up but cannot change its expiry or MRP', () => {
  const { store, item } = seeded();
  const first = store.addOpeningStock(stockRow());
  assert.throws(() => store.addOpeningStock(stockRow({ batch_no: 'b1', expiry: '2030-08' })), /already recorded with expiry/);
  assert.throws(() => store.addOpeningStock(stockRow({ batch_no: 'b1', mrp: first.mrp + 2 })), /already recorded with MRP/);
  const again = store.addOpeningStock(stockRow({ batch_no: 'b1', qty: 40, purchase_rate: 11, sale_rate: '' }));
  assert.deepEqual([again.qty, again.expiry, again.purchase_rate, again.mrp, again.sale_rate, again.existed],
    [first.qty + 40, first.expiry, 11, first.mrp, first.sale_rate, true]);
  assert.equal(store.listBatches(item.id).length, 1);
});

test('opening stock finds the item by name whatever its case, and refuses names it does not know', () => {
  const { store, item } = seeded();
  assert.equal(store.addOpeningStock(stockRow({ item: '  paracetamol 500 ' })).item_id, item.id);
  assert.throws(() => store.addOpeningStock(stockRow({ item: 'Mystery 10' })),
    err => err instanceof ValidationError && /No item is named “Mystery 10”/.test(err.message));
  assert.throws(() => store.addOpeningStock(stockRow({ item: '' })), /Item name is required/);
  assert.equal(store.listItems().length, 1);
});

test('opening stock takes the expiry as YYYY-MM and says how to write it when it is anything else', () => {
  const { store } = seeded();
  for (const written of ['', '2027-13', '2027', 'soon', '01/06/2027']) {
    assert.throws(() => store.addOpeningStock(stockRow({ expiry: written })), err => err instanceof ValidationError && /06\/2027/.test(err.message), written);
  }
});

test('opening stock applies the same number rules as a purchase line', () => {
  const { store } = seeded();
  assert.throws(() => store.addOpeningStock(stockRow({ qty: '0' })), /Quantity must be between 1 and/);
  assert.throws(() => store.addOpeningStock(stockRow({ qty: '2.5' })), /Quantity must be a whole number/);
  assert.throws(() => store.addOpeningStock(stockRow({ mrp: '' })), /MRP must be a number/);
  assert.throws(() => store.addOpeningStock(stockRow({ purchase_rate: '-1' })), /Purchase rate must be between/);
  assert.throws(() => store.addOpeningStock(stockRow({ batch_no: '' })), /Batch no\. is required/);
});

test('an item preview counts new and existing names and writes nothing', () => {
  const { store } = seeded();
  const report = store.importRows('items', rows(
    { name: 'Dolo 650', manufacturer: 'Micro Labs', pack: '15s', hsn: '3004', gst_rate: '12', reorder_level: '20' },
    { name: 'PARACETAMOL 500', manufacturer: 'Acme', pack: '', hsn: '', gst_rate: '', reorder_level: '' },
  ));
  assert.deepEqual(report, { rows: 2, valid: 2, added: 1, updated: 1, problems: [], imported: false });
  assert.deepEqual(store.listItems().map(i => [i.name, i.manufacturer]), [['Paracetamol 500', '']]);
});

test('a confirmed item import adds new names and updates existing ones, keeping what the file leaves blank', () => {
  const { store, item } = seeded();
  const report = store.importRows('items', rows(
    { name: 'Dolo 650', manufacturer: 'Micro Labs', pack: '15s', hsn: '3004', gst_rate: '5', reorder_level: '1000' },
    { name: 'paracetamol 500', manufacturer: 'Acme', pack: '', gst_rate: '  ', reorder_level: undefined, hsn: null },
  ), true);
  assert.deepEqual([report.added, report.updated, report.imported], [1, 1, true]);
  const dolo = store.listItems('dolo')[0];
  assert.deepEqual([dolo.manufacturer, dolo.pack, dolo.hsn, dolo.gst_rate, dolo.reorder_level], ['Micro Labs', '15s', '3004', 5, 1000]);
  const para = store.getItem(item.id);
  assert.deepEqual([para.name, para.manufacturer, para.pack, para.hsn, para.gst_rate, para.reorder_level, para.scheme_qty, para.scheme_free],
    ['paracetamol 500', 'Acme', '10x10', '3004', 5, 30, 10, 1]);
});

test('one bad row stops the whole import and every problem is listed by row with a reason', () => {
  const { store } = seeded();
  const file = rows(
    { name: 'Good One', gst_rate: '12' },
    { name: '', gst_rate: '12' },
    { name: 'Bad Tax', gst_rate: '40' },
    { name: 'Bad Level', reorder_level: 'lots' },
    { name: 'good one', gst_rate: '5' },
    { name: 'Good Two', gst_rate: '18,50' },
  );
  const report = store.importRows('items', file, true);
  assert.deepEqual([report.rows, report.valid, report.added, report.updated, report.imported], [6, 1, 1, 0, false]);
  assert.deepEqual(report.problems, [
    { row: 3, message: 'Item name is required.' },
    { row: 4, message: 'GST % must be between 0 and 28.' },
    { row: 5, message: 'Reorder level must be a number.' },
    { row: 6, message: '“good one” is also on row 2. Keep only one row for each name.' },
    { row: 7, message: 'GST % must be a number.' },
  ]);
  assert.deepEqual(store.listItems().map(i => i.name), ['Paracetamol 500']);
});

test('customers and suppliers import by type and name; the same name can be both', () => {
  const { store, supplier } = seeded();
  const file = rows(
    { type: 'Customer', name: 'City Medicals', phone: '+91 98765 43210', address: '12 Main Road,\nHyderabad', state: 'Telangana', gstin: '36abcde1234f1z5', dl_no: 'TS/1', opening_balance: '1500.50', credit_limit: '50000' },
    { type: 'SUPPLIERS', name: 'acme pharma', phone: '040-1234', opening_balance: '' },
    { type: 'customer', name: 'Acme Pharma', opening_balance: '-75' },
  );
  assert.deepEqual(store.importRows('parties', file), { rows: 3, valid: 3, added: 2, updated: 1, problems: [], imported: false });
  assert.equal(store.listParties('customer').length, 0);

  assert.equal(store.importRows('parties', file, true).imported, true);
  const [acme, city] = store.listParties('customer');
  assert.deepEqual([city.phone, city.address, city.gstin, city.opening_balance, city.credit_limit, city.balance],
    ['+91 98765 43210', '12 Main Road,\nHyderabad', '36ABCDE1234F1Z5', 1500.5, 50000, 1500.5]);
  assert.equal(acme.opening_balance, -75);
  const updated = store.getParty(supplier.id);
  assert.deepEqual([updated.name, updated.phone, updated.opening_balance], ['acme pharma', '040-1234', 250]);
  assert.equal(store.listParties('supplier').length, 1);
});

test('party rows with a wrong type, no name or a repeated name are problems', () => {
  const { store } = seeded();
  const report = store.importRows('parties', rows(
    { type: 'vendor', name: 'Who' },
    { type: 'customer', name: '' },
    { type: 'customer', name: 'Twice' },
    { type: 'supplier', name: 'Twice' },
    { type: 'customers', name: 'TWICE', credit_limit: '-5' },
  ), true);
  assert.deepEqual(report.problems, [
    { row: 2, message: 'Type must be customer or supplier.' },
    { row: 3, message: 'Name is required.' },
    { row: 6, message: '“TWICE” is also on row 4. Keep only one row for each name.' },
  ]);
  assert.equal(report.imported, false);
  assert.equal(store.listParties('customer').length, 0);
});

test('an opening stock import adds batches, tops up existing ones and never makes a purchase', () => {
  const { store, supplier, item } = seeded();
  store.addOpeningStock(stockRow({ batch_no: 'OLD', qty: 5 }));
  const file = rows(stockRow({ batch_no: 'old', qty: '10' }), stockRow({ batch_no: 'NEW', qty: '1200', expiry: '2028-06', sale_rate: '' }));
  assert.deepEqual(store.importRows('stock', file), { rows: 2, valid: 2, added: 1, updated: 1, problems: [], imported: false });
  assert.deepEqual(store.listBatches(item.id).map(b => [b.batch_no, b.qty]), [['OLD', 5]]);

  assert.equal(store.importRows('stock', file, true).imported, true);
  assert.deepEqual(store.listBatches(item.id).map(b => [b.batch_no, b.qty, b.expiry, b.sale_rate]),
    [['OLD', 15, '2027-06', 15], ['NEW', 1200, '2028-06', 10]]);
  assert.deepEqual(store.listPurchases(), []);
  assert.equal(store.ledger(supplier.id).balance, 250);
});

test('an opening stock row for an unknown item is a problem and no item is created', () => {
  const { store, item } = seeded();
  const report = store.importRows('stock', rows(stockRow(), stockRow({ item: 'Mystery 10' }), stockRow({ expiry: '31/12/2027' })), true);
  assert.deepEqual([report.valid, report.imported], [1, false]);
  assert.deepEqual(report.problems.map(p => p.row), [3, 4]);
  assert.match(report.problems[0].message, /No item is named “Mystery 10”\. Add it under Stock or import your items file first/);
  assert.match(report.problems[1].message, /Expiry “31\/12\/2027” is not a month and year\. Write it like 06\/2027/);
  assert.deepEqual(store.listBatches(item.id), []);
  assert.equal(store.listItems().length, 1);
});

test('an import of an unknown kind, or with no rows, is refused', () => {
  const { store } = seeded();
  assert.throws(() => store.importRows('users', rows({ name: 'x' }), true), ValidationError);
  assert.throws(() => store.importRows('items', [], true), ValidationError);
});

test('exports list every item and party, and one row for each batch in stock', () => {
  const { store, item } = seeded();
  for (let i = 0; i < 120; i++) store.saveItem({ name: `Item ${String(i).padStart(3, '0')}`, gst_rate: 5 });
  for (let i = 0; i < 120; i++) store.saveParty({ type: 'customer', name: `Shop ${String(i).padStart(3, '0')}`, opening_balance: i });
  store.addOpeningStock(stockRow({ batch_no: 'B2', expiry: '2027-09', qty: 7 }));
  store.addOpeningStock(stockRow({ batch_no: 'B1', expiry: '2027-03', qty: 3 }));
  store.addOpeningStock({ item: 'Item 000', batch_no: 'Z', expiry: '2028-01', qty: 1, purchase_rate: 2, mrp: 4 });
  const customer = store.listParties('customer')[0];
  const [b1] = store.listBatches(item.id);
  store.createSale({ customer_id: customer.id, date: '2026-12-01', lines: [{ batch_id: b1.id, qty: 3 }] }, new Date('2026-12-01T06:00:00Z'));

  const items = store.exportItems();
  assert.equal(items.length, 121);
  assert.deepEqual({ ...items.at(-1) }, { name: 'Paracetamol 500', manufacturer: '', pack: '10x10', hsn: '3004', gst_rate: 5, reorder_level: 30 });

  const customers = store.exportParties('customer');
  assert.equal(customers.length, 120);
  assert.deepEqual({ ...customers[1] }, { type: 'customer', name: 'Shop 001', phone: '', address: '', state: '', gstin: '', dl_no: '', opening_balance: 1, credit_limit: 0 });
  assert.deepEqual(store.exportParties('supplier').map(p => [p.type, p.name, p.opening_balance]), [['supplier', 'Acme Pharma', 250]]);
  assert.throws(() => store.exportParties('everyone'), ValidationError);

  assert.deepEqual(store.exportStock().map(row => ({ ...row })), [
    { item: 'Item 000', batch_no: 'Z', expiry: '2028-01', qty: 1, purchase_rate: 2, mrp: 4, sale_rate: 2 },
    { item: 'Paracetamol 500', batch_no: 'B2', expiry: '2027-09', qty: 7, purchase_rate: 10, mrp: 20, sale_rate: 15 },
  ]);
});
