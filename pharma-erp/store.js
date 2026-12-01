// Business logic and persistence. Everything that touches the database lives
// here so it can be tested without the HTTP layer.
import { DatabaseSync } from 'node:sqlite';

export class ValidationError extends Error {}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS company (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  name TEXT NOT NULL DEFAULT '', address TEXT NOT NULL DEFAULT '', state TEXT NOT NULL DEFAULT '',
  gstin TEXT NOT NULL DEFAULT '', dl_no TEXT NOT NULL DEFAULT '', phone TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS auth (
  id INTEGER PRIMARY KEY CHECK (id = 1), hash TEXT NOT NULL, salt TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS items (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  manufacturer TEXT NOT NULL DEFAULT '', pack TEXT NOT NULL DEFAULT '',
  hsn TEXT NOT NULL DEFAULT '', gst_rate REAL NOT NULL DEFAULT 12
);
CREATE TABLE IF NOT EXISTS batches (
  id INTEGER PRIMARY KEY, item_id INTEGER NOT NULL REFERENCES items(id),
  batch_no TEXT NOT NULL COLLATE NOCASE, expiry TEXT NOT NULL,
  mrp REAL NOT NULL, purchase_rate REAL NOT NULL, sale_rate REAL NOT NULL,
  qty INTEGER NOT NULL DEFAULT 0 CHECK (qty >= 0),
  UNIQUE (item_id, batch_no)
);
CREATE TABLE IF NOT EXISTS parties (
  id INTEGER PRIMARY KEY, type TEXT NOT NULL CHECK (type IN ('customer','supplier')),
  name TEXT NOT NULL COLLATE NOCASE, phone TEXT NOT NULL DEFAULT '', address TEXT NOT NULL DEFAULT '',
  state TEXT NOT NULL DEFAULT '', gstin TEXT NOT NULL DEFAULT '', dl_no TEXT NOT NULL DEFAULT '',
  opening_balance REAL NOT NULL DEFAULT 0,
  UNIQUE (type, name)
);
CREATE TABLE IF NOT EXISTS purchases (
  id INTEGER PRIMARY KEY, supplier_id INTEGER NOT NULL REFERENCES parties(id),
  bill_no TEXT NOT NULL, date TEXT NOT NULL,
  taxable REAL NOT NULL, tax REAL NOT NULL, total REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS purchase_lines (
  id INTEGER PRIMARY KEY, purchase_id INTEGER NOT NULL REFERENCES purchases(id),
  item_id INTEGER NOT NULL REFERENCES items(id), batch_id INTEGER NOT NULL REFERENCES batches(id),
  qty INTEGER NOT NULL, free INTEGER NOT NULL, rate REAL NOT NULL, gst_rate REAL NOT NULL,
  taxable REAL NOT NULL, tax REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS sales (
  id INTEGER PRIMARY KEY, invoice_no TEXT NOT NULL UNIQUE,
  customer_id INTEGER NOT NULL REFERENCES parties(id), date TEXT NOT NULL,
  interstate INTEGER NOT NULL DEFAULT 0,
  taxable REAL NOT NULL, tax REAL NOT NULL, total REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS sale_lines (
  id INTEGER PRIMARY KEY, sale_id INTEGER NOT NULL REFERENCES sales(id),
  item_id INTEGER NOT NULL REFERENCES items(id), batch_id INTEGER NOT NULL REFERENCES batches(id),
  qty INTEGER NOT NULL, free INTEGER NOT NULL, rate REAL NOT NULL, disc REAL NOT NULL,
  gst_rate REAL NOT NULL, taxable REAL NOT NULL, tax REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS payments (
  id INTEGER PRIMARY KEY, party_id INTEGER NOT NULL REFERENCES parties(id),
  date TEXT NOT NULL, amount REAL NOT NULL CHECK (amount > 0),
  mode TEXT NOT NULL DEFAULT 'cash', note TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS batches_item ON batches(item_id);
CREATE INDEX IF NOT EXISTS sales_customer ON sales(customer_id);
CREATE INDEX IF NOT EXISTS purchases_supplier ON purchases(supplier_id);
CREATE INDEX IF NOT EXISTS payments_party ON payments(party_id);
`;

// ── validation ────────────────────────────────────────────────────────────
const round2 = n => Math.round((n + Number.EPSILON) * 100) / 100;

function text(value, label, { max = 200, required = false } = {}) {
  const s = value === undefined || value === null ? '' : String(value).trim();
  if (required && !s) throw new ValidationError(`${label} is required.`);
  if (s.length > max) throw new ValidationError(`${label} must be ${max} characters or fewer.`);
  return s;
}

function number(value, label, { min = 0, max = 1e9, integer = false, fallback } = {}) {
  if ((value === undefined || value === null || value === '') && fallback !== undefined) return fallback;
  const n = Number(value);
  if (value === '' || value === null || !Number.isFinite(n)) throw new ValidationError(`${label} must be a number.`);
  if (integer && !Number.isInteger(n)) throw new ValidationError(`${label} must be a whole number.`);
  if (n < min || n > max) throw new ValidationError(`${label} must be between ${min} and ${max}.`);
  return n;
}

function isoDate(value, label = 'Date') {
  const s = String(value ?? '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(Date.parse(s))) {
    throw new ValidationError(`${label} must be a valid date.`);
  }
  return s;
}

function expiryMonth(value) {
  const s = String(value ?? '');
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(s)) throw new ValidationError('Expiry must be a month and year.');
  return s;
}

function lines(value) {
  if (!Array.isArray(value) || value.length === 0) throw new ValidationError('Add at least one line.');
  if (value.length > 200) throw new ValidationError('A bill can have at most 200 lines.');
  return value;
}

export const monthOf = date => date.toISOString().slice(0, 7);
export const today = () => new Date().toISOString().slice(0, 10);

// ── store ─────────────────────────────────────────────────────────────────
export function openStore(path = ':memory:') {
  const db = new DatabaseSync(path);
  db.exec('PRAGMA foreign_keys = ON;');
  if (path !== ':memory:') db.exec('PRAGMA journal_mode = WAL;');
  db.exec(SCHEMA);
  db.exec('INSERT OR IGNORE INTO company (id) VALUES (1)');

  const all = (sql, ...params) => db.prepare(sql).all(...params);
  const get = (sql, ...params) => db.prepare(sql).get(...params);
  const run = (sql, ...params) => db.prepare(sql).run(...params);

  function transaction(work) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      db.exec('COMMIT');
      return result;
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }

  function unique(work, message) {
    try {
      return work();
    } catch (err) {
      if (String(err?.message).includes('UNIQUE')) throw new ValidationError(message);
      throw err;
    }
  }

  function party(id, type) {
    const row = get('SELECT * FROM parties WHERE id = ?', number(id, 'Party', { integer: true }));
    if (!row || (type && row.type !== type)) {
      throw new ValidationError(type === 'supplier' ? 'Choose a supplier.' : type === 'customer' ? 'Choose a customer.' : 'Party not found.');
    }
    return row;
  }

  function item(id) {
    const row = get('SELECT * FROM items WHERE id = ?', number(id, 'Item', { integer: true }));
    if (!row) throw new ValidationError('Item not found.');
    return row;
  }

  const BALANCE = `
    p.opening_balance
    + COALESCE((SELECT SUM(total) FROM sales WHERE customer_id = p.id), 0)
    + COALESCE((SELECT SUM(total) FROM purchases WHERE supplier_id = p.id), 0)
    - COALESCE((SELECT SUM(amount) FROM payments WHERE party_id = p.id), 0)`;

  return {
    close: () => db.close(),

    // ── auth + company ──
    getAuth: () => get('SELECT hash, salt FROM auth WHERE id = 1') ?? null,
    setAuth: (hash, salt) => run('INSERT OR REPLACE INTO auth (id, hash, salt) VALUES (1, ?, ?)', hash, salt),

    getCompany: () => get('SELECT name, address, state, gstin, dl_no, phone FROM company WHERE id = 1'),
    saveCompany(input) {
      run('UPDATE company SET name = ?, address = ?, state = ?, gstin = ?, dl_no = ?, phone = ? WHERE id = 1',
        text(input.name, 'Business name', { required: true }), text(input.address, 'Address', { max: 400 }),
        text(input.state, 'State', { max: 60 }), text(input.gstin, 'GSTIN', { max: 20 }).toUpperCase(),
        text(input.dl_no, 'Drug licence no.', { max: 80 }), text(input.phone, 'Phone', { max: 30 }));
      return this.getCompany();
    },

    // ── items ──
    listItems(q = '') {
      return all(`
        SELECT i.*, COALESCE(SUM(b.qty), 0) AS stock
        FROM items i LEFT JOIN batches b ON b.item_id = i.id
        WHERE i.name LIKE ? OR i.manufacturer LIKE ?
        GROUP BY i.id ORDER BY i.name LIMIT 100`, `%${q}%`, `%${q}%`);
    },
    saveItem(input, id) {
      const values = [
        text(input.name, 'Item name', { required: true }), text(input.manufacturer, 'Manufacturer'),
        text(input.pack, 'Pack', { max: 40 }), text(input.hsn, 'HSN code', { max: 12 }),
        number(input.gst_rate, 'GST %', { max: 28, fallback: 12 }),
      ];
      return unique(() => {
        if (id) {
          item(id);
          run('UPDATE items SET name = ?, manufacturer = ?, pack = ?, hsn = ?, gst_rate = ? WHERE id = ?', ...values, id);
          return item(id);
        }
        const { lastInsertRowid } = run('INSERT INTO items (name, manufacturer, pack, hsn, gst_rate) VALUES (?, ?, ?, ?, ?)', ...values);
        return item(Number(lastInsertRowid));
      }, 'An item with this name already exists.');
    },
    getItem: id => item(id),
    // In-stock batches, earliest expiry first (FEFO).
    listBatches(itemId) {
      return all('SELECT * FROM batches WHERE item_id = ? AND qty > 0 ORDER BY expiry, id', item(itemId).id);
    },

    // ── parties ──
    listParties(type, q = '') {
      if (type !== 'customer' && type !== 'supplier') throw new ValidationError('Party type must be customer or supplier.');
      return all(`SELECT p.*, ${BALANCE} AS balance FROM parties p
                  WHERE p.type = ? AND p.name LIKE ? ORDER BY p.name LIMIT 100`, type, `%${q}%`)
        .map(p => ({ ...p, balance: round2(p.balance) }));
    },
    saveParty(input, id) {
      const type = id ? party(id).type : input.type;
      if (type !== 'customer' && type !== 'supplier') throw new ValidationError('Party type must be customer or supplier.');
      const values = [
        text(input.name, 'Name', { required: true }), text(input.phone, 'Phone', { max: 30 }),
        text(input.address, 'Address', { max: 400 }), text(input.state, 'State', { max: 60 }),
        text(input.gstin, 'GSTIN', { max: 20 }).toUpperCase(), text(input.dl_no, 'Drug licence no.', { max: 80 }),
        number(input.opening_balance, 'Opening balance', { min: -1e9, fallback: 0 }),
      ];
      return unique(() => {
        if (id) {
          run('UPDATE parties SET name = ?, phone = ?, address = ?, state = ?, gstin = ?, dl_no = ?, opening_balance = ? WHERE id = ?', ...values, id);
          return party(id);
        }
        const { lastInsertRowid } = run(
          'INSERT INTO parties (type, name, phone, address, state, gstin, dl_no, opening_balance) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', type, ...values);
        return party(Number(lastInsertRowid));
      }, `A ${type} with this name already exists.`);
    },
    getParty: id => party(id),

    // Opening balance, bills and payments in date order with a running balance.
    ledger(partyId) {
      const p = party(partyId);
      const bills = p.type === 'customer'
        ? all(`SELECT date, 'Sale ' || invoice_no AS detail, total AS debit, 0 AS credit, 'sales/' || id AS link, id FROM sales WHERE customer_id = ?`, p.id)
        : all(`SELECT date, 'Purchase ' || bill_no AS detail, total AS debit, 0 AS credit, 'purchases/' || id AS link, id FROM purchases WHERE supplier_id = ?`, p.id);
      const paid = all(`SELECT date, CASE WHEN note = '' THEN mode ELSE mode || ' · ' || note END AS detail,
                               0 AS debit, amount AS credit, NULL AS link, id FROM payments WHERE party_id = ?`, p.id)
        .map(row => ({ ...row, detail: `${p.type === 'customer' ? 'Receipt' : 'Payment'} (${row.detail})` }));
      let balance = p.opening_balance;
      const entries = [...bills, ...paid]
        .sort((a, b) => a.date.localeCompare(b.date) || a.debit - b.debit || a.id - b.id)
        .map(({ id, ...entry }) => ({ ...entry, balance: (balance = round2(balance + entry.debit - entry.credit)) }));
      return { party: p, opening: p.opening_balance, entries, balance: round2(balance) };
    },

    // ── purchases ──
    createPurchase(input) {
      const supplier = party(input.supplier_id, 'supplier');
      const billNo = text(input.bill_no, 'Bill no.', { required: true, max: 40 });
      const date = isoDate(input.date);
      return transaction(() => {
        const prepared = lines(input.lines).map((line, index) => {
          const n = `Line ${index + 1}`;
          const it = item(line.item_id);
          const qty = number(line.qty, `${n} quantity`, { min: 0, max: 1e6, integer: true });
          const free = number(line.free, `${n} free quantity`, { max: 1e6, integer: true, fallback: 0 });
          if (qty + free < 1) throw new ValidationError(`${n} needs a quantity.`);
          const rate = number(line.rate, `${n} purchase rate`, { max: 1e7 });
          const mrp = number(line.mrp, `${n} MRP`, { max: 1e7 });
          const saleRate = number(line.sale_rate, `${n} sale rate`, { max: 1e7, fallback: rate });
          const gst = number(line.gst_rate, `${n} GST %`, { max: 28, fallback: it.gst_rate });
          const taxable = round2(qty * rate);
          return {
            it, qty, free, rate, mrp, saleRate, gst, taxable, tax: round2(taxable * gst / 100),
            batchNo: text(line.batch_no, `${n} batch no.`, { required: true, max: 40 }),
            expiry: expiryMonth(line.expiry),
          };
        });
        const taxable = round2(prepared.reduce((s, l) => s + l.taxable, 0));
        const tax = round2(prepared.reduce((s, l) => s + l.tax, 0));
        const { lastInsertRowid } = run(
          'INSERT INTO purchases (supplier_id, bill_no, date, taxable, tax, total) VALUES (?, ?, ?, ?, ?, ?)',
          supplier.id, billNo, date, taxable, tax, round2(taxable + tax));
        const purchaseId = Number(lastInsertRowid);
        for (const l of prepared) {
          run(`INSERT INTO batches (item_id, batch_no, expiry, mrp, purchase_rate, sale_rate, qty) VALUES (?, ?, ?, ?, ?, ?, ?)
               ON CONFLICT (item_id, batch_no) DO UPDATE SET
                 expiry = excluded.expiry, mrp = excluded.mrp, purchase_rate = excluded.purchase_rate,
                 sale_rate = excluded.sale_rate, qty = qty + excluded.qty`,
            l.it.id, l.batchNo, l.expiry, l.mrp, l.rate, l.saleRate, l.qty + l.free);
          const batch = get('SELECT id FROM batches WHERE item_id = ? AND batch_no = ?', l.it.id, l.batchNo);
          run(`INSERT INTO purchase_lines (purchase_id, item_id, batch_id, qty, free, rate, gst_rate, taxable, tax)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, purchaseId, l.it.id, batch.id, l.qty, l.free, l.rate, l.gst, l.taxable, l.tax);
        }
        return this.getPurchase(purchaseId);
      });
    },
    listPurchases() {
      return all(`SELECT pu.id, pu.bill_no, pu.date, pu.total, p.name AS party
                  FROM purchases pu JOIN parties p ON p.id = pu.supplier_id ORDER BY pu.date DESC, pu.id DESC LIMIT 200`);
    },
    getPurchase(id) {
      const purchase = get('SELECT * FROM purchases WHERE id = ?', number(id, 'Purchase', { integer: true }));
      if (!purchase) return null;
      return {
        ...purchase,
        party: party(purchase.supplier_id),
        lines: all(`SELECT l.*, i.name AS item, i.pack, i.hsn, b.batch_no, b.expiry, b.mrp
                    FROM purchase_lines l JOIN items i ON i.id = l.item_id JOIN batches b ON b.id = l.batch_id
                    WHERE l.purchase_id = ? ORDER BY l.id`, purchase.id),
      };
    },

    // ── sales ──
    createSale(input, now = new Date()) {
      const customer = party(input.customer_id, 'customer');
      const date = isoDate(input.date);
      const company = this.getCompany();
      const interstate = company.state && customer.state &&
        company.state.toLowerCase() !== customer.state.toLowerCase() ? 1 : 0;
      return transaction(() => {
        const prepared = lines(input.lines).map((line, index) => {
          const n = `Line ${index + 1}`;
          const batch = get('SELECT * FROM batches WHERE id = ?', number(line.batch_id, `${n} batch`, { integer: true }));
          if (!batch) throw new ValidationError(`${n}: batch not found.`);
          const it = item(batch.item_id);
          const qty = number(line.qty, `${n} quantity`, { min: 0, max: 1e6, integer: true });
          const free = number(line.free, `${n} free quantity`, { max: 1e6, integer: true, fallback: 0 });
          if (qty + free < 1) throw new ValidationError(`${n} needs a quantity.`);
          if (batch.expiry < monthOf(now)) throw new ValidationError(`${n}: ${it.name} batch ${batch.batch_no} has expired.`);
          const rate = number(line.rate, `${n} rate`, { max: 1e7, fallback: batch.sale_rate });
          const disc = number(line.disc, `${n} discount %`, { max: 100, fallback: 0 });
          const taxable = round2(qty * rate * (1 - disc / 100));
          return { batch, it, qty, free, rate, disc, taxable, tax: round2(taxable * it.gst_rate / 100) };
        });
        // Several lines may draw on one batch, so check stock per batch in total.
        const needed = new Map();
        for (const l of prepared) needed.set(l.batch.id, (needed.get(l.batch.id) ?? 0) + l.qty + l.free);
        for (const l of prepared) {
          if (needed.get(l.batch.id) > l.batch.qty) {
            throw new ValidationError(`Only ${l.batch.qty} of ${l.it.name} batch ${l.batch.batch_no} in stock.`);
          }
        }
        const taxable = round2(prepared.reduce((s, l) => s + l.taxable, 0));
        const tax = round2(prepared.reduce((s, l) => s + l.tax, 0));
        const next = (get('SELECT COALESCE(MAX(id), 0) + 1 AS n FROM sales').n);
        const { lastInsertRowid } = run(
          'INSERT INTO sales (invoice_no, customer_id, date, interstate, taxable, tax, total) VALUES (?, ?, ?, ?, ?, ?, ?)',
          `INV-${String(next).padStart(5, '0')}`, customer.id, date, interstate, taxable, tax, round2(taxable + tax));
        const saleId = Number(lastInsertRowid);
        for (const l of prepared) {
          run('UPDATE batches SET qty = qty - ? WHERE id = ?', l.qty + l.free, l.batch.id);
          run(`INSERT INTO sale_lines (sale_id, item_id, batch_id, qty, free, rate, disc, gst_rate, taxable, tax)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            saleId, l.it.id, l.batch.id, l.qty, l.free, l.rate, l.disc, l.it.gst_rate, l.taxable, l.tax);
        }
        return this.getSale(saleId);
      });
    },
    listSales() {
      return all(`SELECT s.id, s.invoice_no, s.date, s.total, p.name AS party
                  FROM sales s JOIN parties p ON p.id = s.customer_id ORDER BY s.date DESC, s.id DESC LIMIT 200`);
    },
    getSale(id) {
      const sale = get('SELECT * FROM sales WHERE id = ?', number(id, 'Sale', { integer: true }));
      if (!sale) return null;
      return {
        ...sale,
        party: party(sale.customer_id),
        lines: all(`SELECT l.*, i.name AS item, i.pack, i.hsn, b.batch_no, b.expiry, b.mrp
                    FROM sale_lines l JOIN items i ON i.id = l.item_id JOIN batches b ON b.id = l.batch_id
                    WHERE l.sale_id = ? ORDER BY l.id`, sale.id),
      };
    },

    // ── payments ──
    createPayment(input) {
      const p = party(input.party_id);
      const mode = text(input.mode, 'Mode', { max: 20 }) || 'cash';
      if (!['cash', 'bank', 'upi', 'cheque'].includes(mode)) throw new ValidationError('Choose a payment mode.');
      const { lastInsertRowid } = run('INSERT INTO payments (party_id, date, amount, mode, note) VALUES (?, ?, ?, ?, ?)',
        p.id, isoDate(input.date), number(input.amount, 'Amount', { min: 0.01 }), mode, text(input.note, 'Note'));
      return get('SELECT * FROM payments WHERE id = ?', Number(lastInsertRowid));
    },

    // ── reports ──
    stockReport(q = '') {
      return all(`
        SELECT i.id, i.name, i.manufacturer, i.pack, COALESCE(SUM(b.qty), 0) AS stock,
               COALESCE(SUM(b.qty * b.purchase_rate), 0) AS value, MIN(CASE WHEN b.qty > 0 THEN b.expiry END) AS next_expiry
        FROM items i LEFT JOIN batches b ON b.item_id = i.id
        WHERE i.name LIKE ? OR i.manufacturer LIKE ?
        GROUP BY i.id ORDER BY i.name LIMIT 200`, `%${q}%`, `%${q}%`)
        .map(row => ({ ...row, value: round2(row.value) }));
    },
    // In-stock batches expiring within `days`, expired ones included.
    expiryReport(days = 90, now = new Date()) {
      const horizon = new Date(now.getTime() + number(days, 'Days', { max: 3650, integer: true }) * 86400000);
      const current = monthOf(now);
      return all(`SELECT b.id, b.batch_no, b.expiry, b.qty, b.mrp, b.purchase_rate, i.name AS item, i.pack
                  FROM batches b JOIN items i ON i.id = b.item_id
                  WHERE b.qty > 0 AND b.expiry <= ? ORDER BY b.expiry, i.name LIMIT 500`, monthOf(horizon))
        .map(row => ({ ...row, expired: row.expiry < current, value: round2(row.qty * row.purchase_rate) }));
    },
    outstanding(type) {
      return this.listParties(type).filter(p => p.balance !== 0).sort((a, b) => b.balance - a.balance);
    },
    dashboard(now = new Date()) {
      const day = now.toISOString().slice(0, 10);
      const sum = (sql, ...params) => round2(get(sql, ...params).v ?? 0);
      const expiry = this.expiryReport(90, now);
      return {
        salesToday: sum('SELECT SUM(total) AS v FROM sales WHERE date = ?', day),
        salesMonth: sum('SELECT SUM(total) AS v FROM sales WHERE date LIKE ?', `${day.slice(0, 7)}%`),
        receivable: sum(`SELECT SUM(${BALANCE}) AS v FROM parties p WHERE p.type = 'customer'`),
        payable: sum(`SELECT SUM(${BALANCE}) AS v FROM parties p WHERE p.type = 'supplier'`),
        stockValue: sum('SELECT SUM(qty * purchase_rate) AS v FROM batches'),
        expired: expiry.filter(b => b.expired).length,
        expiringSoon: expiry.filter(b => !b.expired).length,
      };
    },
  };
}
