// Accounting: expenses, cash and bank book, day book, profit and loss.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openStore, ValidationError } from '../store.js';

const NOW = new Date('2026-12-01T06:00:00Z');

// One purchase of 100 strips at ₹10 (sale rate ₹15, GST 12%) on 20 Nov 2026.
function seeded() {
  const store = openStore();
  store.saveCompany({ name: 'Test Distributors', state: 'Telangana' });
  const supplier = store.saveParty({ type: 'supplier', name: 'Acme Pharma' });
  const customer = store.saveParty({ type: 'customer', name: 'City Medicals', state: 'Telangana' });
  const item = store.saveItem({ name: 'Paracetamol 500', gst_rate: 12 });
  const purchase = store.createPurchase({
    supplier_id: supplier.id, bill_no: 'A-1', date: '2026-11-20',
    lines: [{ item_id: item.id, batch_no: 'B1', expiry: '2027-06', qty: 100, rate: 10, mrp: 20, sale_rate: 15 }],
  });
  const [batch] = store.listBatches(item.id);
  return { store, supplier, customer, item, purchase, batch };
}

test('an expense is saved with its category, amount and mode, and listed newest first', () => {
  const { store } = seeded();
  const rent = store.createExpense({ date: '2026-12-01', category: 'Rent', amount: '5000', mode: 'bank', note: ' December ' });
  assert.deepEqual({ ...rent }, { id: rent.id, date: '2026-12-01', category: 'Rent', amount: 5000, mode: 'bank', note: 'December' });
  const tea = store.createExpense({ date: '2026-12-03', category: 'Other', amount: 40.5 });
  assert.equal(tea.mode, 'cash', 'cash unless told otherwise');
  store.createExpense({ date: '2026-12-03', category: 'Transport', amount: 120, mode: 'upi' });
  assert.deepEqual(store.listExpenses().map(e => [e.date, e.category, e.amount]),
    [['2026-12-03', 'Transport', 120], ['2026-12-03', 'Other', 40.5], ['2026-12-01', 'Rent', 5000]]);
});

test('an expense with a bad category, amount, mode or date is refused and nothing is saved', () => {
  const { store } = seeded();
  const attempt = input => () => store.createExpense({ date: '2026-12-01', category: 'Rent', amount: 100, mode: 'cash', ...input });
  assert.throws(attempt({ category: 'Bribes' }), /Choose an expense category/);
  assert.throws(attempt({ category: '' }), ValidationError);
  assert.throws(attempt({ amount: 0 }), ValidationError);
  assert.throws(attempt({ amount: -5 }), ValidationError);
  assert.throws(attempt({ amount: 'lots' }), /must be a number/);
  assert.throws(attempt({ mode: 'barter' }), /Choose a payment mode/);
  assert.throws(attempt({ date: '01/12/2026' }), /valid date/);
  assert.deepEqual(store.listExpenses(), []);
  assert.equal(store.expenseCategories().includes('Rent'), true);
  for (const category of store.expenseCategories()) store.createExpense({ date: '2026-12-01', category, amount: 1 });
  assert.equal(store.listExpenses().length, store.expenseCategories().length, 'every offered category can be saved');
});

test('deleting an expense removes only that expense, and only once', () => {
  const { store } = seeded();
  const rent = store.createExpense({ date: '2026-12-01', category: 'Rent', amount: 5000 });
  const power = store.createExpense({ date: '2026-12-02', category: 'Electricity', amount: 900 });
  assert.deepEqual(store.deleteExpense(rent.id), { ok: true });
  assert.deepEqual(store.listExpenses().map(e => e.id), [power.id]);
  assert.throws(() => store.deleteExpense(rent.id), /Expense not found/);
  assert.throws(() => store.deleteExpense('abc'), ValidationError);
  assert.equal(store.listExpenses().length, 1);
});

test('cash book: opening from earlier movements, cash only, receipts in and payments and expenses out, running balance', () => {
  const { store, supplier, customer } = seeded();
  // Before the period: 300 in, 50 out → opening 250.
  store.createPayment({ party_id: customer.id, date: '2026-11-25', amount: 300, mode: 'cash' });
  store.createExpense({ date: '2026-11-26', category: 'Transport', amount: 50, mode: 'cash' });
  // Not cash, so never in the cash book.
  store.createPayment({ party_id: customer.id, date: '2026-11-27', amount: 999, mode: 'upi' });
  store.createExpense({ date: '2026-12-03', category: 'Rent', amount: 5000, mode: 'bank' });
  // In the period. The supplier payment is entered first but a day's receipts are shown first.
  store.createPayment({ party_id: supplier.id, date: '2026-12-01', amount: 120, mode: 'cash' });
  store.createPayment({ party_id: customer.id, date: '2026-12-01', amount: 200, mode: 'cash', note: 'part payment' });
  store.createExpense({ date: '2026-12-02', category: 'Electricity', amount: 80.5, mode: 'cash', note: 'Nov bill' });
  // After the period.
  store.createPayment({ party_id: customer.id, date: '2027-01-01', amount: 10, mode: 'cash' });

  const book = store.cashBook('cash', '2026-12-01', '2026-12-31');
  assert.deepEqual([book.account, book.from, book.to], ['cash', '2026-12-01', '2026-12-31']);
  assert.equal(book.opening, 250);
  assert.deepEqual(book.entries.map(e => [e.date, e.type, e.detail, e.received, e.paid, e.balance]), [
    ['2026-12-01', 'receipt', 'Receipt from City Medicals', 200, 0, 450],
    ['2026-12-01', 'payment', 'Payment to Acme Pharma', 0, 120, 330],
    ['2026-12-02', 'expense', 'Expense: Electricity', 0, 80.5, 249.5],
  ]);
  assert.deepEqual(book.entries.map(e => [e.mode, e.note, e.link]), [
    ['cash', 'part payment', `parties/${customer.id}`], ['cash', '', `parties/${supplier.id}`], ['cash', 'Nov bill', null],
  ]);
  assert.deepEqual([book.received, book.paid, book.closing], [200, 200.5, 249.5]);

  const january = store.cashBook('cash', '2027-01-01', '2027-01-31');
  assert.deepEqual([january.opening, january.closing], [249.5, 259.5], 'one period’s closing is the next one’s opening');
  const empty = store.cashBook('cash', '2026-01-01', '2026-01-31');
  assert.deepEqual([empty.opening, empty.entries, empty.received, empty.paid, empty.closing], [0, [], 0, 0, 0]);
});

test('bank book takes UPI, bank transfer and cheque together and can go overdrawn', () => {
  const { store, supplier, customer } = seeded();
  store.createPayment({ party_id: customer.id, date: '2026-11-27', amount: 0.1, mode: 'upi' });
  store.createPayment({ party_id: customer.id, date: '2026-11-28', amount: 0.2, mode: 'cheque' });
  store.createPayment({ party_id: customer.id, date: '2026-11-29', amount: 777, mode: 'cash' });
  store.createExpense({ date: '2026-12-03', category: 'Rent', amount: 5000, mode: 'bank' });
  store.createPayment({ party_id: supplier.id, date: '2026-12-04', amount: 100, mode: 'cheque', note: 'chq 0042' });
  store.createPayment({ party_id: customer.id, date: '2026-12-05', amount: 2000, mode: 'bank' });
  store.createExpense({ date: '2026-12-05', category: 'Bank charges', amount: 11.8, mode: 'upi' });

  const book = store.cashBook('bank', '2026-12-01', '2026-12-31');
  assert.equal(book.opening, 0.3, 'paise are rounded, not left as 0.30000000000000004');
  assert.deepEqual(book.entries.map(e => [e.date, e.detail, e.mode, e.received, e.paid, e.balance]), [
    ['2026-12-03', 'Expense: Rent', 'bank', 0, 5000, -4999.7],
    ['2026-12-04', 'Payment to Acme Pharma', 'cheque', 0, 100, -5099.7],
    ['2026-12-05', 'Receipt from City Medicals', 'bank', 2000, 0, -3099.7],
    ['2026-12-05', 'Expense: Bank charges', 'upi', 0, 11.8, -3111.5],
  ]);
  assert.deepEqual([book.received, book.paid, book.closing], [2000, 5111.8, -3111.5]);
});

test('cash book refuses an unknown account or a bad period', () => {
  const { store } = seeded();
  assert.throws(() => store.cashBook('petty', '2026-12-01', '2026-12-31'), /cash or bank/);
  assert.throws(() => store.cashBook(undefined, '2026-12-01', '2026-12-31'), ValidationError);
  assert.throws(() => store.cashBook('cash', '2026-12-31', '2026-12-01'), /on or before/);
  assert.throws(() => store.cashBook('cash', 'yesterday', '2026-12-01'), /valid date/);
});

test('day book lists one day’s bills, returns, money and expenses with links, without cancelled bills', () => {
  const { store, supplier, customer, item, batch, purchase } = seeded();
  const day = '2026-12-01';
  const sale = store.createSale({ customer_id: customer.id, date: day, lines: [{ batch_id: batch.id, qty: 10 }] }, NOW);
  store.cancelSale(store.createSale({ customer_id: customer.id, date: day, lines: [{ batch_id: batch.id, qty: 5 }] }, NOW).id);
  const line = { item_id: item.id, expiry: '2027-09', qty: 10, rate: 10, mrp: 20 };
  const bought = store.createPurchase({ supplier_id: supplier.id, bill_no: 'A-2', date: day, lines: [{ ...line, batch_no: 'B9' }] });
  store.cancelPurchase(store.createPurchase({ supplier_id: supplier.id, bill_no: 'A-3', date: day, lines: [{ ...line, batch_no: 'B10' }] }).id);
  const credit = store.createReturn({ kind: 'sale', source_id: sale.id, date: day, reason: 'Damaged', lines: [{ line_id: sale.lines[0].id, qty: 2 }] });
  const debit = store.createReturn({ kind: 'purchase', source_id: purchase.id, date: day, lines: [{ line_id: purchase.lines[0].id, qty: 3 }] });
  store.createPayment({ party_id: customer.id, date: day, amount: 100, mode: 'cash', note: 'counter' });
  store.createPayment({ party_id: supplier.id, date: day, amount: 500, mode: 'cheque' });
  store.createExpense({ date: day, category: 'Rent', amount: 5000, mode: 'bank', note: 'Dec' });
  // Other days stay out.
  store.createSale({ customer_id: customer.id, date: '2026-12-02', lines: [{ batch_id: batch.id, qty: 1 }] }, NOW);
  store.createPayment({ party_id: customer.id, date: '2026-12-02', amount: 1, mode: 'cash' });
  store.createExpense({ date: '2026-11-30', category: 'Other', amount: 1 });

  const book = store.dayBook(day);
  assert.equal(book.date, day);
  assert.deepEqual(book.entries.map(e => [e.type, e.title, e.number, e.amount, e.link]), [
    ['sale', 'City Medicals', 'INV-00001', 168, `sales/${sale.id}`],
    ['purchase', 'Acme Pharma', 'A-2', 112, `purchases/${bought.id}`],
    ['sales_return', 'City Medicals', 'CN-00001', 33.6, `returns/${credit.id}`],
    ['purchase_return', 'Acme Pharma', 'DN-00001', 33.6, `returns/${debit.id}`],
    ['receipt', 'City Medicals', null, 100, `parties/${customer.id}`],
    ['payment', 'Acme Pharma', null, 500, `parties/${supplier.id}`],
    ['expense', 'Rent', null, 5000, null],
  ]);
  assert.deepEqual(book.entries.map(e => [e.mode, e.note]), [
    [null, ''], [null, ''], [null, 'Damaged'], [null, ''], ['cash', 'counter'], ['cheque', ''], ['bank', 'Dec'],
  ]);
  assert.deepEqual(book.totals, {
    sale: 168, purchase: 112, sales_return: 33.6, purchase_return: 33.6, receipt: 100, payment: 500, expense: 5000,
  });

  const quiet = store.dayBook('2026-10-10');
  assert.deepEqual(quiet.entries, []);
  assert.deepEqual(quiet.totals, { sale: 0, purchase: 0, sales_return: 0, purchase_return: 0, receipt: 0, payment: 0, expense: 0 });
  assert.throws(() => store.dayBook('today'), /valid date/);
  assert.throws(() => store.dayBook(), ValidationError);
});

test('profit and loss: net sales, cost of goods, gross profit, expenses by category, net profit', () => {
  const { store, customer, batch } = seeded();
  // Sold 10 + 1 free at ₹15: taxable 150, cost 11 × 10 = 110.
  const sold = store.createSale({ customer_id: customer.id, date: '2026-12-01', lines: [{ batch_id: batch.id, qty: 10, free: 1 }] }, NOW);
  store.cancelSale(store.createSale({ customer_id: customer.id, date: '2026-12-01', lines: [{ batch_id: batch.id, qty: 50 }] }, NOW).id);
  // 2 come back to the shelf (taxable 30, cost 20 recovered); 1 is written off (taxable 15, cost stays spent).
  store.createReturn({ kind: 'sale', source_id: sold.id, date: '2026-12-02', lines: [{ line_id: sold.lines[0].id, qty: 2 }] });
  store.createReturn({ kind: 'sale', source_id: sold.id, date: '2026-12-03', restock: false, lines: [{ line_id: sold.lines[0].id, qty: 1 }] });
  store.createExpense({ date: '2026-12-07', category: 'Transport', amount: 2.5, mode: 'upi' });
  store.createExpense({ date: '2026-12-01', category: 'Rent', amount: 20, mode: 'bank' });
  store.createExpense({ date: '2026-12-31', category: 'Rent', amount: 5 });
  store.createExpense({ date: '2026-11-30', category: 'Rent', amount: 1000 });
  store.createExpense({ date: '2027-01-01', category: 'Other', amount: 9 });

  const pl = store.profitAndLoss('2026-12-01', '2026-12-31');
  assert.deepEqual(pl, {
    from: '2026-12-01', to: '2026-12-31',
    sales: 150, salesReturns: 45, netSales: 105,
    costOfGoods: 90, grossProfit: 15,
    expenses: [{ category: 'Rent', amount: 25 }, { category: 'Transport', amount: 2.5 }],
    totalExpenses: 27.5, netProfit: -12.5,
  });
  assert.equal(pl.grossProfit, store.summary('2026-12-01', '2026-12-31').grossProfit, 'one definition of gross profit');

  assert.deepEqual(store.profitAndLoss('2026-01-01', '2026-01-31'), {
    from: '2026-01-01', to: '2026-01-31', sales: 0, salesReturns: 0, netSales: 0,
    costOfGoods: 0, grossProfit: 0, expenses: [], totalExpenses: 0, netProfit: 0,
  });
  assert.throws(() => store.profitAndLoss('2026-12-31', '2026-12-01'), /on or before/);
});
