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
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY, username TEXT NOT NULL UNIQUE COLLATE NOCASE, name TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL CHECK (role IN ('admin','staff')), hash TEXT NOT NULL, salt TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS items (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  manufacturer TEXT NOT NULL DEFAULT '', pack TEXT NOT NULL DEFAULT '',
  hsn TEXT NOT NULL DEFAULT '', gst_rate REAL NOT NULL DEFAULT 12,
  reorder_level INTEGER NOT NULL DEFAULT 0,
  scheme_qty INTEGER NOT NULL DEFAULT 0, scheme_free INTEGER NOT NULL DEFAULT 0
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
  opening_balance REAL NOT NULL DEFAULT 0, credit_limit REAL NOT NULL DEFAULT 0,
  UNIQUE (type, name)
);
CREATE TABLE IF NOT EXISTS purchases (
  id INTEGER PRIMARY KEY, supplier_id INTEGER NOT NULL REFERENCES parties(id),
  bill_no TEXT NOT NULL, date TEXT NOT NULL,
  taxable REAL NOT NULL, tax REAL NOT NULL, total REAL NOT NULL,
  cancelled INTEGER NOT NULL DEFAULT 0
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
  taxable REAL NOT NULL, tax REAL NOT NULL, total REAL NOT NULL,
  cancelled INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS sale_lines (
  id INTEGER PRIMARY KEY, sale_id INTEGER NOT NULL REFERENCES sales(id),
  item_id INTEGER NOT NULL REFERENCES items(id), batch_id INTEGER NOT NULL REFERENCES batches(id),
  qty INTEGER NOT NULL, free INTEGER NOT NULL, rate REAL NOT NULL, disc REAL NOT NULL,
  gst_rate REAL NOT NULL, taxable REAL NOT NULL, tax REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS sales_orders (
  id INTEGER PRIMARY KEY, order_no TEXT NOT NULL UNIQUE,
  customer_id INTEGER NOT NULL REFERENCES parties(id), date TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '', taken_by INTEGER NOT NULL REFERENCES users(id),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','invoiced','cancelled')),
  sale_id INTEGER REFERENCES sales(id)
);
CREATE TABLE IF NOT EXISTS sales_order_lines (
  id INTEGER PRIMARY KEY, order_id INTEGER NOT NULL REFERENCES sales_orders(id),
  item_id INTEGER NOT NULL REFERENCES items(id), qty INTEGER NOT NULL CHECK (qty > 0),
  supplied INTEGER NOT NULL DEFAULT 0, free INTEGER NOT NULL DEFAULT 0,
  UNIQUE (order_id, item_id)
);
CREATE INDEX IF NOT EXISTS sales_orders_status ON sales_orders(status);
CREATE TABLE IF NOT EXISTS payments (
  id INTEGER PRIMARY KEY, party_id INTEGER NOT NULL REFERENCES parties(id),
  date TEXT NOT NULL, amount REAL NOT NULL CHECK (amount > 0),
  mode TEXT NOT NULL DEFAULT 'cash', note TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS expenses (
  id INTEGER PRIMARY KEY, date TEXT NOT NULL, category TEXT NOT NULL,
  amount REAL NOT NULL CHECK (amount > 0),
  mode TEXT NOT NULL DEFAULT 'cash', note TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS expenses_date ON expenses(date);
CREATE TABLE IF NOT EXISTS returns (
  id INTEGER PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('sale','purchase')),
  note_no TEXT NOT NULL UNIQUE, party_id INTEGER NOT NULL REFERENCES parties(id),
  date TEXT NOT NULL, reason TEXT NOT NULL DEFAULT '', restock INTEGER NOT NULL DEFAULT 1,
  taxable REAL NOT NULL, tax REAL NOT NULL, total REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS return_lines (
  id INTEGER PRIMARY KEY, return_id INTEGER NOT NULL REFERENCES returns(id),
  item_id INTEGER NOT NULL REFERENCES items(id), batch_id INTEGER NOT NULL REFERENCES batches(id),
  qty INTEGER NOT NULL, rate REAL NOT NULL, gst_rate REAL NOT NULL, taxable REAL NOT NULL, tax REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS returns_party ON returns(party_id);
CREATE INDEX IF NOT EXISTS batches_item ON batches(item_id);
CREATE INDEX IF NOT EXISTS sales_customer ON sales(customer_id);
CREATE INDEX IF NOT EXISTS purchases_supplier ON purchases(supplier_id);
CREATE INDEX IF NOT EXISTS payments_party ON payments(party_id);
`;

// ── validation ────────────────────────────────────────────────────────────
const round2 = n => Math.round((n + Number.EPSILON) * 100) / 100;

// Money is worked out in whole paise so that half-paisa cases round the way a
// calculator would (42.70 at 5% is 2.14, not 2.13).
const paise = n => Math.round(n * 100);
const lineAmount = (qty, rate, disc = 0) => Math.round(qty * paise(rate) * (100 - disc) / 100) / 100;
const taxOn = (taxable, gstRate) => Math.round(paise(taxable) * gstRate / 100) / 100;
const showExpiry = ym => `${ym.slice(5)}/${ym.slice(0, 4)}`;

function text(value, label, { max = 200, required = false } = {}) {
  if (value !== undefined && value !== null && !['string', 'number'].includes(typeof value)) {
    throw new ValidationError(`${label} must be text.`);
  }
  const s = value === undefined || value === null ? '' : String(value).trim();
  if (required && !s) throw new ValidationError(`${label} is required.`);
  if (s.length > max) throw new ValidationError(`${label} must be ${max} characters or fewer.`);
  return s;
}

// Accepts real numbers and plain decimal strings only (no "0x10", true or [5]).
function number(value, label, { min = 0, max = 1e9, integer = false, fallback } = {}) {
  if ((value === undefined || value === null || value === '') && fallback !== undefined) return fallback;
  const plain = typeof value === 'number' || (typeof value === 'string' && /^-?\d+(\.\d+)?$/.test(value.trim()));
  const n = plain ? Number(value) : NaN;
  if (!Number.isFinite(n)) throw new ValidationError(`${label} must be a number.`);
  if (integer && !Number.isInteger(n)) throw new ValidationError(`${label} must be a whole number.`);
  if (n < min || n > max) throw new ValidationError(`${label} must be between ${min} and ${max}.`);
  return n;
}

// A real calendar date (so not 30 February) in a sensible range.
function isoDate(value, label = 'Date') {
  const s = typeof value === 'string' ? value : '';
  const parsed = /^\d{4}-\d{2}-\d{2}$/.test(s) ? new Date(`${s}T00:00:00Z`) : null;
  if (!parsed || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== s || s < '2000-01-01' || s > '2100-12-31') {
    throw new ValidationError(`${label} must be a valid date.`);
  }
  return s;
}

// Without the business's own state every bill would be taxed as a local one.
function companyState(value) {
  const state = text(value, 'State', { max: 60 });
  if (!state) throw new ValidationError('Choose your state. It decides whether a bill is charged CGST + SGST or IGST.');
  return state;
}

function expiryMonth(value) {
  const s = typeof value === 'string' ? value : '';
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(s)) throw new ValidationError('Expiry must be a month and year.');
  return s;
}

function range(from, to) {
  const a = isoDate(from, 'From date');
  const b = isoDate(to, 'To date');
  if (a > b) throw new ValidationError('From date must be on or before the to date.');
  return [a, b];
}

function lines(value) {
  if (!Array.isArray(value) || value.length === 0) throw new ValidationError('Add at least one line.');
  if (value.length > 200) throw new ValidationError('A bill can have at most 200 lines.');
  return value;
}

// "Today" for the business, not for UTC: at 2 a.m. in India it is still
// yesterday in UTC, which would hide today's sales and let a batch that
// expired last month be sold. Set BUSINESS_TZ to change the zone.
const dayFormat = new Intl.DateTimeFormat('en-CA', {
  timeZone: process.env.BUSINESS_TZ || 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit',
});
export const businessDate = (now = new Date()) => dayFormat.format(now);
export const monthOf = now => businessDate(now).slice(0, 7);

// Treat % and _ typed into a search box as ordinary characters.
const like = q => `%${String(q ?? '').replace(/[\\%_]/g, c => `\\${c}`)}%`;

// ── store ─────────────────────────────────────────────────────────────────
export function openStore(path = ':memory:') {
  const db = new DatabaseSync(path);
  db.exec('PRAGMA foreign_keys = ON;');
  if (path !== ':memory:') db.exec('PRAGMA journal_mode = WAL;');
  db.exec(SCHEMA);
  db.exec('INSERT OR IGNORE INTO company (id) VALUES (1)');

  // Databases created by the first version lack these columns and the users table.
  const addColumn = (table, column, definition) => {
    if (!db.prepare(`PRAGMA table_info(${table})`).all().some(c => c.name === column)) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    }
  };
  addColumn('items', 'reorder_level', 'INTEGER NOT NULL DEFAULT 0');
  addColumn('items', 'scheme_qty', 'INTEGER NOT NULL DEFAULT 0');
  addColumn('items', 'scheme_free', 'INTEGER NOT NULL DEFAULT 0');
  addColumn('parties', 'credit_limit', 'REAL NOT NULL DEFAULT 0');
  addColumn('sales', 'cancelled', 'INTEGER NOT NULL DEFAULT 0');
  addColumn('purchases', 'cancelled', 'INTEGER NOT NULL DEFAULT 0');
  // Average unit cost actually paid (free goods spread over the bill), kept
  // apart from purchase_rate so later bills don't rewrite past profit.
  addColumn('batches', 'cost', 'REAL');
  addColumn('sale_lines', 'cost', 'REAL');
  addColumn('returns', 'source_id', 'INTEGER');
  addColumn('return_lines', 'source_line_id', 'INTEGER');
  for (const table of ['sales', 'purchases', 'returns', 'payments']) {
    addColumn(table, 'created_by', 'INTEGER');
    addColumn(table, 'created_at', "TEXT NOT NULL DEFAULT ''");
    addColumn(table, 'client_ref', 'TEXT'); // set by the app so a retried save isn't entered twice
    db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS ${table}_client_ref ON ${table}(client_ref) WHERE client_ref IS NOT NULL`);
  }
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'auth'").get()) {
    db.exec(`INSERT INTO users (username, name, role, hash, salt)
             SELECT 'admin', 'Owner', 'admin', hash, salt FROM auth
             WHERE NOT EXISTS (SELECT 1 FROM users);
             DROP TABLE auth;`);
  }

  const all = (sql, ...params) => db.prepare(sql).all(...params);
  const get = (sql, ...params) => db.prepare(sql).get(...params);
  const run = (sql, ...params) => db.prepare(sql).run(...params);

  // A transaction started inside another joins it, so one failure undoes all of it.
  let inTransaction = false;
  function transaction(work) {
    if (inTransaction) return work();
    db.exec('BEGIN IMMEDIATE');
    inTransaction = true;
    try {
      const result = work();
      db.exec('COMMIT');
      return result;
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    } finally {
      inTransaction = false;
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

  const COST = 'COALESCE(b.cost, b.purchase_rate)';
  const stamp = meta => [meta?.userId ?? null, new Date().toISOString()];
  const clientRef = input => text(input.client_ref, 'Reference', { max: 64 }) || null;
  // The id of the record an earlier attempt at this same save already created, if any.
  const savedAs = (table, ref) => (ref ? get(`SELECT id FROM ${table} WHERE client_ref = ?`, ref)?.id ?? null : null);
  const returnedSql = kind => `(SELECT COALESCE(SUM(rl.qty), 0) FROM return_lines rl JOIN returns r ON r.id = rl.return_id
                               WHERE r.kind = '${kind}' AND rl.source_line_id = l.id) AS returned`;

  const BALANCE = `
    p.opening_balance
    + COALESCE((SELECT SUM(total) FROM sales WHERE customer_id = p.id AND cancelled = 0), 0)
    + COALESCE((SELECT SUM(total) FROM purchases WHERE supplier_id = p.id AND cancelled = 0), 0)
    - COALESCE((SELECT SUM(total) FROM returns WHERE party_id = p.id), 0)
    - COALESCE((SELECT SUM(amount) FROM payments WHERE party_id = p.id), 0)`;

  return {
    close: () => db.close(),

    // ── auth + company ──
    // Persist a consistent copy of the database to `file` (used for backups).
    backupTo: file => db.exec(`VACUUM INTO '${String(file).replaceAll("'", "''")}'`),

    // ── users ── (password hashing is the HTTP layer's job)
    hasUsers: () => Boolean(get('SELECT 1 AS x FROM users LIMIT 1')),
    listUsers: () => all('SELECT id, username, name, role, active FROM users ORDER BY username'),
    getUser: id => get('SELECT id, username, name, role, active FROM users WHERE id = ?', id) ?? null,
    getCredentials: username => get('SELECT id, hash, salt, active FROM users WHERE username = ?', typeof username === 'string' ? username : '') ?? null,
    getCredentialsById: id => get('SELECT id, hash, salt, active FROM users WHERE id = ?', id) ?? null,
    createUser(input, hash, salt) {
      const username = text(input.username, 'Username', { required: true, max: 40 });
      if (!/^[a-z0-9._-]{3,40}$/i.test(username)) {
        throw new ValidationError('Username must be 3–40 letters, numbers, dots, dashes or underscores.');
      }
      const role = input.role === 'admin' ? 'admin' : 'staff';
      return unique(() => {
        const { lastInsertRowid } = run('INSERT INTO users (username, name, role, hash, salt) VALUES (?, ?, ?, ?, ?)',
          username, text(input.name, 'Name', { required: true, max: 80 }), role, hash, salt);
        return this.getUser(Number(lastInsertRowid));
      }, 'That username is taken.');
    },
    updateUser(id, input, hash, salt) {
      const user = this.getUser(id);
      if (!user) throw new ValidationError('User not found.');
      const role = input.role === undefined ? user.role : input.role === 'admin' ? 'admin' : 'staff';
      const active = input.active === undefined ? user.active : input.active ? 1 : 0;
      const losesAdmin = user.role === 'admin' && user.active && (role !== 'admin' || !active);
      if (losesAdmin && get("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND active = 1").n <= 1) {
        throw new ValidationError('There must be at least one active admin.');
      }
      run('UPDATE users SET name = ?, role = ?, active = ? WHERE id = ?',
        text(input.name ?? user.name, 'Name', { required: true, max: 80 }), role, active, id);
      if (hash) run('UPDATE users SET hash = ?, salt = ? WHERE id = ?', hash, salt, id);
      return this.getUser(id);
    },

    getCompany: () => get('SELECT name, address, state, gstin, dl_no, phone FROM company WHERE id = 1'),
    // Checks company details without saving them.
    validCompany: input => ({
      name: text(input.name, 'Business name', { required: true }), address: text(input.address, 'Address', { max: 400 }),
      state: companyState(input.state), gstin: text(input.gstin, 'GSTIN', { max: 20 }).toUpperCase(),
      dl_no: text(input.dl_no, 'Drug licence no.', { max: 80 }), phone: text(input.phone, 'Phone', { max: 30 }),
    }),
    saveCompany(input) {
      const c = this.validCompany(input);
      run('UPDATE company SET name = ?, address = ?, state = ?, gstin = ?, dl_no = ?, phone = ? WHERE id = 1',
        c.name, c.address, c.state, c.gstin, c.dl_no, c.phone);
      return this.getCompany();
    },

    // ── items ──
    listItems(q = '') {
      return all(`
        SELECT i.*, COALESCE(SUM(b.qty), 0) AS stock
        FROM items i LEFT JOIN batches b ON b.item_id = i.id
        WHERE i.name LIKE ? ESCAPE '\\' OR i.manufacturer LIKE ? ESCAPE '\\'
        GROUP BY i.id ORDER BY i.name LIMIT 100`, like(q), like(q));
    },
    saveItem(input, id) {
      const values = [
        text(input.name, 'Item name', { required: true }), text(input.manufacturer, 'Manufacturer'),
        text(input.pack, 'Pack', { max: 40 }), text(input.hsn, 'HSN code', { max: 12 }),
        number(input.gst_rate, 'GST %', { max: 28, fallback: 12 }),
        number(input.reorder_level, 'Reorder level', { max: 1e6, integer: true, fallback: 0 }),
        number(input.scheme_qty, 'Scheme quantity', { max: 1e6, integer: true, fallback: 0 }),
        number(input.scheme_free, 'Scheme free quantity', { max: 1e6, integer: true, fallback: 0 }),
      ];
      return unique(() => {
        if (id) {
          item(id);
          run('UPDATE items SET name = ?, manufacturer = ?, pack = ?, hsn = ?, gst_rate = ?, reorder_level = ?, scheme_qty = ?, scheme_free = ? WHERE id = ?', ...values, id);
          return item(id);
        }
        const { lastInsertRowid } = run('INSERT INTO items (name, manufacturer, pack, hsn, gst_rate, reorder_level, scheme_qty, scheme_free) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', ...values);
        return item(Number(lastInsertRowid));
      }, 'An item with this name already exists.');
    },
    getItem: id => item(id),
    // Earliest expiry first (FEFO). Only in-stock batches unless `includeEmpty`.
    listBatches(itemId, includeEmpty = false) {
      return all(`SELECT * FROM batches WHERE item_id = ? ${includeEmpty ? '' : 'AND qty > 0'} ORDER BY expiry, id`, item(itemId).id);
    },

    // ── import / export ── (spreadsheet rows in and out; csv.js reads the files)
    // Stock that was already on the shelf when the business started using this
    // app. The item is found by name and the batch is added, or topped up if the
    // item already has it. No purchase bill is made, so no supplier balance moves.
    addOpeningStock(input) {
      const name = text(input.item, 'Item name', { required: true });
      const it = get('SELECT id FROM items WHERE name = ?', name);
      if (!it) throw new ValidationError(`No item is named “${name}”. Add it under Stock or import your items file first.`);
      const batchNo = text(input.batch_no, 'Batch no.', { required: true, max: 40 });
      const written = text(input.expiry, 'Expiry', { max: 40 });
      let expiry;
      try {
        expiry = expiryMonth(written);
      } catch {
        throw new ValidationError(`Expiry ${written ? `“${written}” is not a month and year` : 'is required'}. Write it like 06/2027.`);
      }
      const qty = number(input.qty, 'Quantity', { min: 1, max: 1e6, integer: true });
      const rate = number(input.purchase_rate, 'Purchase rate', { max: 1e7 });
      const mrp = number(input.mrp, 'MRP', { max: 1e7 });
      const saleRate = number(input.sale_rate, 'Sale rate', { max: 1e7, fallback: rate });
      // Same rule as a purchase: more of a known batch tops it up, but its expiry and MRP can't be changed this way.
      const held = get('SELECT * FROM batches WHERE item_id = ? AND batch_no = ?', it.id, batchNo);
      const existed = Boolean(held);
      if (held) {
        if (held.expiry !== expiry) throw new ValidationError(`Batch ${held.batch_no} of ${name} is already recorded with expiry ${showExpiry(held.expiry)}. Check the batch number and expiry.`);
        if (held.mrp !== mrp) throw new ValidationError(`Batch ${held.batch_no} of ${name} is already recorded with MRP ${held.mrp}. Check the batch number and MRP.`);
        const cost = (held.qty * (held.cost ?? held.purchase_rate) + qty * rate) / (held.qty + qty);
        run('UPDATE batches SET qty = qty + ?, cost = ?, purchase_rate = ?, sale_rate = ? WHERE id = ?',
          qty, cost, rate, input.sale_rate === undefined || input.sale_rate === null || input.sale_rate === '' ? held.sale_rate : saleRate, held.id);
      } else {
        run('INSERT INTO batches (item_id, batch_no, expiry, mrp, purchase_rate, sale_rate, qty, cost) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
          it.id, batchNo, expiry, mrp, rate, saleRate, qty, rate);
      }
      return { ...get('SELECT * FROM batches WHERE item_id = ? AND batch_no = ?', it.id, batchNo), existed };
    },
    // Saves spreadsheet rows ([{ row, values }], as csv.js reads them) of one
    // kind: 'items', 'parties' or 'stock'. Items and parties are matched by
    // name: a new name is added, a known one is updated and keeps whatever the
    // file leaves blank. Every row goes through the same validation as manual
    // entry, inside one transaction; row problems are collected, not thrown.
    // The transaction is kept only when `confirm` is set and no row has a
    // problem, so a preview runs exactly what the import will and writes nothing.
    importRows(kind, rows, confirm = false) {
      const given = values => Object.fromEntries(Object.entries(values).filter(([, value]) => String(value ?? '').trim() !== ''));
      const firstRow = new Map(); // name → the first row that uses it
      const once = (key, name, row) => {
        if (!name) return;
        if (firstRow.has(key)) throw new ValidationError(`“${name}” is also on row ${firstRow.get(key)}. Keep only one row for each name.`);
        firstRow.set(key, row);
      };
      // Each returns true when the row changed a record that already existed.
      const save = new Map([
        ['items', (v, row) => {
          const name = text(v.name, 'Item name');
          once(name.toLowerCase(), name, row);
          const existing = get('SELECT * FROM items WHERE name = ?', name);
          this.saveItem({ ...existing, ...given(v) }, existing?.id);
          return Boolean(existing);
        }],
        ['parties', (v, row) => {
          const type = /^(customer|supplier)s?$/.exec(text(v.type, 'Type').toLowerCase())?.[1];
          if (!type) throw new ValidationError('Type must be customer or supplier.');
          const name = text(v.name, 'Name');
          once(`${type}\n${name.toLowerCase()}`, name, row);
          const existing = get('SELECT * FROM parties WHERE type = ? AND name = ?', type, name);
          this.saveParty({ ...existing, ...given(v), type }, existing?.id);
          return Boolean(existing);
        }],
        ['stock', v => this.addOpeningStock(v).existed],
      ]).get(kind);
      if (!save) throw new ValidationError('Import type must be items, parties or stock.');
      if (!Array.isArray(rows) || rows.length === 0) throw new ValidationError('There are no rows to import.');
      const report = { rows: rows.length, valid: 0, added: 0, updated: 0, problems: [], imported: false };
      try {
        transaction(() => {
          for (const { row, values } of rows) {
            try {
              report[save(values, row) ? 'updated' : 'added'] += 1;
            } catch (err) {
              if (!(err instanceof ValidationError)) throw err;
              report.problems.push({ row, message: err.message });
            }
          }
          report.valid = rows.length - report.problems.length;
          report.imported = Boolean(confirm) && report.problems.length === 0;
          if (!report.imported) throw report; // makes transaction() roll back; caught just below
        });
      } catch (err) {
        if (err !== report) throw err;
      }
      return report;
    },
    // Rows for the export files, in the layouts the import reads back.
    exportItems: () => all('SELECT name, manufacturer, pack, hsn, gst_rate, reorder_level FROM items ORDER BY name'),
    exportParties(type) {
      if (type !== 'customer' && type !== 'supplier') throw new ValidationError('Party type must be customer or supplier.');
      return all(`SELECT type, name, phone, address, state, gstin, dl_no, opening_balance, credit_limit
                  FROM parties WHERE type = ? ORDER BY name`, type);
    },
    // One row for each batch that has stock.
    exportStock: () => all(`SELECT i.name AS item, b.batch_no, b.expiry, b.qty, b.purchase_rate, b.mrp, b.sale_rate
                            FROM batches b JOIN items i ON i.id = b.item_id WHERE b.qty > 0 ORDER BY i.name, b.expiry, b.id`),

    // ── parties ──
    listParties(type, q = '') {
      if (type !== 'customer' && type !== 'supplier') throw new ValidationError('Party type must be customer or supplier.');
      return all(`SELECT p.*, ${BALANCE} AS balance FROM parties p
                  WHERE p.type = ? AND p.name LIKE ? ESCAPE '\\' ORDER BY p.name LIMIT 100`, type, like(q))
        .map(p => ({ ...p, balance: round2(p.balance) }));
    },
    // Opening balance and credit limit move money, so only an admin may set them.
    saveParty(input, id, { admin = true } = {}) {
      const existing = id ? party(id) : null;
      const type = existing ? existing.type : input.type;
      if (type !== 'customer' && type !== 'supplier') throw new ValidationError('Party type must be customer or supplier.');
      const values = [
        text(input.name, 'Name', { required: true }), text(input.phone, 'Phone', { max: 30 }),
        text(input.address, 'Address', { max: 400 }), text(input.state, 'State', { max: 60 }),
        text(input.gstin, 'GSTIN', { max: 20 }).toUpperCase(), text(input.dl_no, 'Drug licence no.', { max: 80 }),
        admin ? number(input.opening_balance, 'Opening balance', { min: -1e9, fallback: 0 }) : existing?.opening_balance ?? 0,
        admin ? number(input.credit_limit, 'Credit limit', { fallback: 0 }) : existing?.credit_limit ?? 0,
      ];
      return unique(() => {
        if (id) {
          run('UPDATE parties SET name = ?, phone = ?, address = ?, state = ?, gstin = ?, dl_no = ?, opening_balance = ?, credit_limit = ? WHERE id = ?', ...values, id);
          return party(id);
        }
        const { lastInsertRowid } = run(
          'INSERT INTO parties (type, name, phone, address, state, gstin, dl_no, opening_balance, credit_limit) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', type, ...values);
        return party(Number(lastInsertRowid));
      }, `A ${type} with this name already exists.`);
    },
    getParty: id => party(id),

    // Opening balance, bills and payments in date order with a running balance.
    ledger(partyId) {
      const p = party(partyId);
      const bills = p.type === 'customer'
        ? all(`SELECT date, 'Sale ' || invoice_no AS detail, total AS debit, 0 AS credit, 'sales/' || id AS link, id, created_at FROM sales WHERE customer_id = ? AND cancelled = 0`, p.id)
        : all(`SELECT date, 'Purchase ' || bill_no AS detail, total AS debit, 0 AS credit, 'purchases/' || id AS link, id, created_at FROM purchases WHERE supplier_id = ? AND cancelled = 0`, p.id);
      const paid = all(`SELECT date, CASE WHEN note = '' THEN mode ELSE mode || ' · ' || note END AS detail,
                               0 AS debit, amount AS credit, NULL AS link, id, id AS payment_id, created_at FROM payments WHERE party_id = ?`, p.id)
        .map(row => ({ ...row, detail: `${p.type === 'customer' ? 'Receipt' : 'Payment'} (${row.detail})` }));
      const returned = all(`SELECT date, CASE WHEN kind = 'sale' THEN 'Sales return ' ELSE 'Purchase return ' END || note_no AS detail,
                                   0 AS debit, total AS credit, 'returns/' || id AS link, id, created_at FROM returns WHERE party_id = ?`, p.id);
      let balance = p.opening_balance;
      const entries = [...bills, ...returned, ...paid]
        // Within a day, in the order things were entered (bills first for older records with no time).
        .sort((a, b) => a.date.localeCompare(b.date) || a.created_at.localeCompare(b.created_at) || b.debit - a.debit || a.id - b.id)
        .map(({ id, created_at: _at, ...entry }) => ({ ...entry, balance: (balance = round2(balance + entry.debit - entry.credit)) }));
      return { party: p, opening: p.opening_balance, entries, balance: round2(balance) };
    },

    // ── purchases ──
    createPurchase(input, meta) {
      const ref = clientRef(input);
      const saved = savedAs('purchases', ref);
      if (saved) return this.getPurchase(saved);
      const supplier = party(input.supplier_id, 'supplier');
      const billNo = text(input.bill_no, 'Bill no.', { required: true, max: 40 });
      const date = isoDate(input.date);
      if (get('SELECT 1 AS x FROM purchases WHERE supplier_id = ? AND bill_no = ? COLLATE NOCASE AND cancelled = 0', supplier.id, billNo)) {
        throw new ValidationError(`Bill ${billNo} from ${supplier.name} is already entered. Open it under Purchases; if it was entered wrongly, cancel it first.`);
      }
      return transaction(() => {
        const prepared = lines(input.lines).map((line, index) => {
          const n = `Line ${index + 1}`;
          const it = item(line.item_id);
          const qty = number(line.qty, `${n} quantity`, { min: 0, max: 1e6, integer: true });
          const free = number(line.free, `${n} free quantity`, { max: 1e6, integer: true, fallback: 0 });
          if (qty + free < 1) throw new ValidationError(`${n} needs a quantity.`);
          const rate = round2(number(line.rate, `${n} purchase rate`, { max: 1e7 }));
          const mrp = round2(number(line.mrp, `${n} MRP`, { max: 1e7 }));
          const saleRate = line.sale_rate === undefined || line.sale_rate === null || line.sale_rate === ''
            ? null : round2(number(line.sale_rate, `${n} sale rate`, { max: 1e7 }));
          const gst = number(line.gst_rate, `${n} GST %`, { max: 28, fallback: it.gst_rate });
          const taxable = lineAmount(qty, rate);
          return {
            n, it, qty, free, rate, mrp, saleRate, gst, taxable, tax: taxOn(taxable, gst),
            batchNo: text(line.batch_no, `${n} batch no.`, { required: true, max: 40 }),
            expiry: expiryMonth(line.expiry),
          };
        });
        const taxable = round2(prepared.reduce((s, l) => s + l.taxable, 0));
        const tax = round2(prepared.reduce((s, l) => s + l.tax, 0));
        const { lastInsertRowid } = run(
          'INSERT INTO purchases (supplier_id, bill_no, date, taxable, tax, total, created_by, created_at, client_ref) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
          supplier.id, billNo, date, taxable, tax, round2(taxable + tax), ...stamp(meta), ref);
        const purchaseId = Number(lastInsertRowid);
        for (const l of prepared) {
          const units = l.qty + l.free;
          const unitCost = l.taxable / units;
          let batch = get('SELECT * FROM batches WHERE item_id = ? AND batch_no = ?', l.it.id, l.batchNo);
          if (batch) {
            // More of a batch we already hold: add to it, but never let a bill
            // quietly change what the batch is (that could make expired stock sellable).
            if (batch.expiry !== l.expiry) {
              throw new ValidationError(`${l.n}: batch ${batch.batch_no} of ${l.it.name} is already recorded with expiry ${showExpiry(batch.expiry)}. Check the batch number and expiry on the bill.`);
            }
            if (batch.mrp !== l.mrp) {
              throw new ValidationError(`${l.n}: batch ${batch.batch_no} of ${l.it.name} is already recorded with MRP ${batch.mrp}. Check the batch number and MRP on the bill.`);
            }
            const held = batch.qty;
            const cost = (held * (batch.cost ?? batch.purchase_rate) + units * unitCost) / (held + units);
            run('UPDATE batches SET qty = qty + ?, cost = ?, purchase_rate = ?, sale_rate = ? WHERE id = ?',
              units, cost, l.rate, l.saleRate ?? batch.sale_rate, batch.id);
          } else {
            const { lastInsertRowid: batchId } = run(
              'INSERT INTO batches (item_id, batch_no, expiry, mrp, purchase_rate, sale_rate, qty, cost) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
              l.it.id, l.batchNo, l.expiry, l.mrp, l.rate, l.saleRate ?? l.rate, units, unitCost);
            batch = { id: Number(batchId) };
          }
          run(`INSERT INTO purchase_lines (purchase_id, item_id, batch_id, qty, free, rate, gst_rate, taxable, tax)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, purchaseId, l.it.id, batch.id, l.qty, l.free, l.rate, l.gst, l.taxable, l.tax);
        }
        return this.getPurchase(purchaseId);
      });
    },
    // Fix a batch's selling price, MRP or expiry (for example after a typing mistake).
    updateBatch(id, input) {
      const batch = get('SELECT * FROM batches WHERE id = ?', number(id, 'Batch', { integer: true }));
      if (!batch) throw new ValidationError('Batch not found.');
      run('UPDATE batches SET sale_rate = ?, mrp = ?, expiry = ? WHERE id = ?',
        round2(number(input.sale_rate, 'Sale rate', { max: 1e7, fallback: batch.sale_rate })),
        round2(number(input.mrp, 'MRP', { max: 1e7, fallback: batch.mrp })),
        input.expiry === undefined || input.expiry === '' ? batch.expiry : expiryMonth(input.expiry), batch.id);
      return get('SELECT * FROM batches WHERE id = ?', batch.id);
    },
    listPurchases() {
      return all(`SELECT pu.id, pu.bill_no, pu.date, pu.total, pu.cancelled, p.name AS party
                  FROM purchases pu JOIN parties p ON p.id = pu.supplier_id ORDER BY pu.date DESC, pu.id DESC LIMIT 200`);
    },
    getPurchase(id) {
      const purchase = get('SELECT * FROM purchases WHERE id = ?', number(id, 'Purchase', { integer: true }));
      if (!purchase) return null;
      return {
        ...purchase,
        party: party(purchase.supplier_id),
        lines: all(`SELECT l.*, i.name AS item, i.pack, i.hsn, b.batch_no, b.expiry, b.mrp, b.qty AS in_stock, ${returnedSql('purchase')}
                    FROM purchase_lines l JOIN items i ON i.id = l.item_id JOIN batches b ON b.id = l.batch_id
                    WHERE l.purchase_id = ? ORDER BY l.id`, purchase.id),
      };
    },

    // ── sales ──
    createSale(input, now = new Date(), meta) {
      const ref = clientRef(input);
      const saved = savedAs('sales', ref);
      if (saved) return this.getSale(saved);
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
          const rate = round2(number(line.rate, `${n} rate`, { max: 1e7, fallback: batch.sale_rate }));
          const disc = number(line.disc, `${n} discount %`, { max: 100, fallback: 0 });
          const taxable = lineAmount(qty, rate, disc);
          return { batch, it, qty, free, rate, disc, taxable, tax: taxOn(taxable, it.gst_rate) };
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
          'INSERT INTO sales (invoice_no, customer_id, date, interstate, taxable, tax, total, created_by, created_at, client_ref) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
          `INV-${String(next).padStart(5, '0')}`, customer.id, date, interstate, taxable, tax, round2(taxable + tax), ...stamp(meta), ref);
        const saleId = Number(lastInsertRowid);
        for (const l of prepared) {
          run('UPDATE batches SET qty = qty - ? WHERE id = ?', l.qty + l.free, l.batch.id);
          run(`INSERT INTO sale_lines (sale_id, item_id, batch_id, qty, free, rate, disc, gst_rate, taxable, tax, cost)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            saleId, l.it.id, l.batch.id, l.qty, l.free, l.rate, l.disc, l.it.gst_rate, l.taxable, l.tax,
            l.batch.cost ?? l.batch.purchase_rate);
        }
        return this.getSale(saleId);
      });
    },
    listSales() {
      return all(`SELECT s.id, s.invoice_no, s.date, s.total, s.cancelled, p.name AS party
                  FROM sales s JOIN parties p ON p.id = s.customer_id ORDER BY s.date DESC, s.id DESC LIMIT 200`);
    },
    getSale(id) {
      const sale = get('SELECT * FROM sales WHERE id = ?', number(id, 'Sale', { integer: true }));
      if (!sale) return null;
      return {
        ...sale,
        party: party(sale.customer_id),
        lines: all(`SELECT l.*, i.name AS item, i.pack, i.hsn, b.batch_no, b.expiry, b.mrp, ${returnedSql('sale')}
                    FROM sale_lines l JOIN items i ON i.id = l.item_id JOIN batches b ON b.id = l.batch_id
                    WHERE l.sale_id = ? ORDER BY l.id`, sale.id),
      };
    },

    // ── sales orders ── (taken at the customer's shop without batches; the office invoices them later)
    createOrder(input, userId) {
      const customer = party(input.customer_id, 'customer');
      const date = isoDate(input.date);
      const note = text(input.note, 'Note', { max: 500 });
      const user = this.getUser(number(userId, 'User', { integer: true }));
      if (!user) throw new ValidationError('User not found.');
      return transaction(() => {
        const wanted = new Map(); // item id → quantity; an item entered twice adds up
        lines(input.lines).forEach((line, index) => {
          const it = item(line.item_id);
          const qty = number(line.qty, `Line ${index + 1} quantity`, { min: 1, max: 1e6, integer: true });
          wanted.set(it.id, (wanted.get(it.id) ?? 0) + qty);
        });
        const next = get('SELECT COALESCE(MAX(id), 0) + 1 AS n FROM sales_orders').n;
        const { lastInsertRowid } = run(
          'INSERT INTO sales_orders (order_no, customer_id, date, note, taken_by) VALUES (?, ?, ?, ?, ?)',
          `SO-${String(next).padStart(5, '0')}`, customer.id, date, note, user.id);
        const orderId = Number(lastInsertRowid);
        for (const [itemId, qty] of wanted) {
          run('INSERT INTO sales_order_lines (order_id, item_id, qty) VALUES (?, ?, ?)', orderId, itemId, qty);
        }
        return this.getOrder(orderId);
      });
    },
    // Pending orders first, then newest first.
    listOrders(status = '') {
      if (status && !['pending', 'invoiced', 'cancelled'].includes(status)) {
        throw new ValidationError('Order status must be pending, invoiced or cancelled.');
      }
      return all(`SELECT o.id, o.order_no, o.date, o.status, o.sale_id, p.name AS party, u.name AS taken_by_name,
                         (SELECT COUNT(*) FROM sales_order_lines WHERE order_id = o.id) AS lines
                  FROM sales_orders o JOIN parties p ON p.id = o.customer_id JOIN users u ON u.id = o.taken_by
                  WHERE ? IN ('', o.status)
                  ORDER BY o.status != 'pending', o.date DESC, o.id DESC LIMIT 200`, status);
    },
    // What each order line can draw from stock right now: earliest expiry first (FEFO),
    // expired batches left out, the item's scheme free goods on top of what is billed.
    // When stock is short, as much as possible is billed while still giving the scheme.
    planOrder(orderLines, now = new Date()) {
      return orderLines.map(line => {
        const it = item(line.item_id);
        const batches = all('SELECT id, qty FROM batches WHERE item_id = ? AND qty > 0 AND expiry >= ? ORDER BY expiry, id',
          it.id, monthOf(now));
        const stock = batches.reduce((sum, b) => sum + b.qty, 0);
        const freeFor = qty => (it.scheme_qty > 0 && it.scheme_free > 0 ? Math.floor(qty / it.scheme_qty) * it.scheme_free : 0);
        let supply = 0;
        for (let high = Math.min(line.qty, stock); supply < high;) {
          const middle = Math.ceil((supply + high) / 2);
          if (middle + freeFor(middle) <= stock) supply = middle; else high = middle - 1;
        }
        const picks = [];
        let billed = supply;
        let free = freeFor(supply);
        for (const b of batches) {
          const qty = Math.min(billed, b.qty);
          const extra = Math.min(free, b.qty - qty);
          if (qty + extra > 0) picks.push({ batch_id: b.id, qty, free: extra });
          billed -= qty;
          free -= extra;
        }
        return { ...line, stock, supply, free: freeFor(supply), short: line.qty - supply, picks };
      });
    },
    // Lines carry `stock` (sellable now) and `supply`, `free`, `short`: what an invoice
    // would cover while the order is pending, what it did cover once invoiced.
    getOrder(id, now = new Date()) {
      const order = get(`SELECT o.*, u.name AS taken_by_name, s.invoice_no, s.cancelled AS sale_cancelled
                         FROM sales_orders o JOIN users u ON u.id = o.taken_by LEFT JOIN sales s ON s.id = o.sale_id
                         WHERE o.id = ?`, number(id, 'Order', { integer: true }));
      if (!order) return null;
      const rows = all(`SELECT l.id, l.item_id, l.qty, l.supplied, l.free AS given, i.name AS item, i.pack
                        FROM sales_order_lines l JOIN items i ON i.id = l.item_id WHERE l.order_id = ? ORDER BY l.id`, order.id);
      return {
        ...order,
        party: party(order.customer_id),
        lines: this.planOrder(rows, now).map(({ picks, supplied, given, ...line }) => (order.status === 'pending' ? line
          : { ...line, supply: supplied, free: given, short: order.status === 'invoiced' ? line.qty - supplied : 0 })),
      };
    },
    // One transaction: the batches are picked here, createSale() applies its own rules
    // to them (expiry, stock, rates, GST), and the order is tied to the invoice it made.
    invoiceOrder(id, input = {}, now = new Date()) {
      return transaction(() => {
        const order = this.getOrder(id, now);
        if (!order) throw new ValidationError('Order not found.');
        if (order.status === 'invoiced') {
          throw new ValidationError(`This order was already invoiced as ${order.invoice_no}. Open that invoice instead of creating another.`);
        }
        if (order.status === 'cancelled') throw new ValidationError('This order was cancelled, so it can’t be invoiced. Take a new order instead.');
        const plan = this.planOrder(order.lines, now);
        const picks = plan.flatMap(line => line.picks);
        if (!picks.length) {
          throw new ValidationError('None of the items on this order are in stock, so no invoice was created and the order is still pending. Add a purchase to bring stock in, then create the invoice again.');
        }
        const sale = this.createSale({
          customer_id: order.customer_id, date: input.date || now.toISOString().slice(0, 10), lines: picks,
        }, now);
        for (const line of plan) run('UPDATE sales_order_lines SET supplied = ?, free = ? WHERE id = ?', line.supply, line.free, line.id);
        run("UPDATE sales_orders SET status = 'invoiced', sale_id = ? WHERE id = ?", sale.id, order.id);
        return {
          order: this.getOrder(order.id, now), sale,
          shortages: plan.filter(line => line.short > 0).map(line => ({
            item_id: line.item_id, item: line.item, ordered: line.qty, supplied: line.supply, free: line.free, short: line.short,
          })),
        };
      });
    },
    cancelOrder(id) {
      return transaction(() => {
        const order = this.getOrder(id);
        if (!order) throw new ValidationError('Order not found.');
        if (order.status === 'cancelled') throw new ValidationError('This order is already cancelled.');
        if (order.status === 'invoiced') {
          throw new ValidationError(`This order was already invoiced as ${order.invoice_no}, so it can’t be cancelled.`);
        }
        run("UPDATE sales_orders SET status = 'cancelled' WHERE id = ?", order.id);
        return this.getOrder(order.id);
      });
    },

    // Cancelling keeps the bill for the record, reverses its stock movement and
    // drops it from balances and reports.
    cancelSale(id) {
      return transaction(() => {
        const sale = this.getSale(id);
        if (!sale) throw new ValidationError('Sale not found.');
        if (sale.cancelled) throw new ValidationError('This invoice is already cancelled.');
        if (get("SELECT 1 AS x FROM returns WHERE kind = 'sale' AND source_id = ?", sale.id)) {
          throw new ValidationError('Goods have been returned against this invoice, so it can’t be cancelled. Record a return for the remaining items instead.');
        }
        for (const l of sale.lines) run('UPDATE batches SET qty = qty + ? WHERE id = ?', l.qty + l.free, l.batch_id);
        run('UPDATE sales SET cancelled = 1 WHERE id = ?', sale.id);
        return this.getSale(sale.id);
      });
    },
    cancelPurchase(id) {
      return transaction(() => {
        const purchase = this.getPurchase(id);
        if (!purchase) throw new ValidationError('Purchase not found.');
        if (purchase.cancelled) throw new ValidationError('This purchase is already cancelled.');
        if (get("SELECT 1 AS x FROM returns WHERE kind = 'purchase' AND source_id = ?", purchase.id)) {
          throw new ValidationError('Goods have been returned against this purchase, so it can’t be cancelled. Record a return for the remaining items instead.');
        }
        const needed = new Map();
        for (const l of purchase.lines) needed.set(l.batch_id, (needed.get(l.batch_id) ?? 0) + l.qty + l.free);
        for (const [batchId, qty] of needed) {
          const batch = get('SELECT qty, batch_no FROM batches WHERE id = ?', batchId);
          if (batch.qty < qty) {
            throw new ValidationError(`Can’t cancel: some stock from batch ${batch.batch_no} has already been sold or returned.`);
          }
          run('UPDATE batches SET qty = qty - ? WHERE id = ?', qty, batchId);
        }
        run('UPDATE purchases SET cancelled = 1 WHERE id = ?', purchase.id);
        return this.getPurchase(purchase.id);
      });
    },

    // ── returns ── (sale return = credit note, purchase return = debit note)
    // A return is always made against the invoice or purchase bill the goods
    // came on: quantity is capped at what that bill still has un-returned, and
    // the price and GST rate are the ones on that bill.
    createReturn(input, meta) {
      const ref = clientRef(input);
      const saved = savedAs('returns', ref);
      if (saved) return this.getReturn(saved);
      const kind = input.kind === 'purchase' ? 'purchase' : input.kind === 'sale' ? 'sale' : null;
      if (!kind) throw new ValidationError('Return type must be sale or purchase.');
      const sale = kind === 'sale';
      const date = isoDate(input.date);
      const reason = text(input.reason, 'Reason', { max: 100 });
      // Goods back from a customer may be unsaleable (expired, damaged); then stock is not increased.
      const restock = !sale || input.restock !== false ? 1 : 0;
      return transaction(() => {
        const source = sale ? this.getSale(input.source_id) : this.getPurchase(input.source_id);
        if (!source) throw new ValidationError(sale ? 'Invoice not found.' : 'Purchase bill not found.');
        if (source.cancelled) throw new ValidationError(`This ${sale ? 'invoice' : 'purchase'} was cancelled, so nothing can be returned against it.`);
        if (date < source.date) throw new ValidationError(`The return date can’t be before the ${sale ? 'invoice' : 'bill'} date.`);
        const left = new Map(source.lines.map(l => [l.id, l.qty - l.returned]));
        const stock = new Map();
        const prepared = lines(input.lines).map((line, index) => {
          const n = `Line ${index + 1}`;
          const src = source.lines.find(l => l.id === Number(line.line_id));
          if (!src) throw new ValidationError(`${n} is not on this ${sale ? 'invoice' : 'bill'}.`);
          const qty = number(line.qty, `${n} quantity`, { min: 1, max: 1e6, integer: true });
          if (qty > left.get(src.id)) {
            throw new ValidationError(left.get(src.id) > 0
              ? `Only ${left.get(src.id)} of ${src.item} batch ${src.batch_no} can still be returned on this ${sale ? 'invoice' : 'bill'}.`
              : `All of ${src.item} batch ${src.batch_no} on this ${sale ? 'invoice' : 'bill'} has already been returned.`);
          }
          left.set(src.id, left.get(src.id) - qty);
          if (!sale) {
            const held = stock.get(src.batch_id) ?? src.in_stock;
            if (qty > held) throw new ValidationError(`Only ${held} of ${src.item} batch ${src.batch_no} is in stock to send back.`);
            stock.set(src.batch_id, held - qty);
          }
          const taxable = Math.round(paise(src.taxable) * qty / src.qty) / 100;
          return { src, qty, rate: round2(src.taxable / src.qty), taxable, tax: taxOn(taxable, src.gst_rate) };
        });
        const taxable = round2(prepared.reduce((s, l) => s + l.taxable, 0));
        const tax = round2(prepared.reduce((s, l) => s + l.tax, 0));
        const next = get('SELECT COUNT(*) + 1 AS n FROM returns WHERE kind = ?', kind).n;
        const { lastInsertRowid } = run(
          `INSERT INTO returns (kind, note_no, party_id, date, reason, restock, taxable, tax, total, source_id, created_by, created_at, client_ref)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          kind, `${sale ? 'CN' : 'DN'}-${String(next).padStart(5, '0')}`, source.party.id, date, reason, restock,
          taxable, tax, round2(taxable + tax), source.id, ...stamp(meta), ref);
        const returnId = Number(lastInsertRowid);
        for (const l of prepared) {
          if (!sale) run('UPDATE batches SET qty = qty - ? WHERE id = ?', l.qty, l.src.batch_id);
          else if (restock) run('UPDATE batches SET qty = qty + ? WHERE id = ?', l.qty, l.src.batch_id);
          run(`INSERT INTO return_lines (return_id, item_id, batch_id, qty, rate, gst_rate, taxable, tax, source_line_id)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            returnId, l.src.item_id, l.src.batch_id, l.qty, l.rate, l.src.gst_rate, l.taxable, l.tax, l.src.id);
        }
        return this.getReturn(returnId);
      });
    },
    listReturns() {
      return all(`SELECT r.id, r.kind, r.note_no, r.date, r.total, p.name AS party
                  FROM returns r JOIN parties p ON p.id = r.party_id ORDER BY r.date DESC, r.id DESC LIMIT 200`);
    },
    getReturn(id) {
      const ret = get('SELECT * FROM returns WHERE id = ?', number(id, 'Return', { integer: true }));
      if (!ret) return null;
      const source = ret.source_id && get(ret.kind === 'sale'
        ? "SELECT id, invoice_no AS number, 'sales' AS path FROM sales WHERE id = ?"
        : "SELECT id, bill_no AS number, 'purchases' AS path FROM purchases WHERE id = ?", ret.source_id);
      return {
        ...ret,
        source: source ?? null,
        party: party(ret.party_id),
        lines: all(`SELECT l.*, 0 AS free, i.name AS item, i.pack, i.hsn, b.batch_no, b.expiry, b.mrp
                    FROM return_lines l JOIN items i ON i.id = l.item_id JOIN batches b ON b.id = l.batch_id
                    WHERE l.return_id = ? ORDER BY l.id`, ret.id),
      };
    },

    // ── payments ──
    createPayment(input, meta) {
      const ref = clientRef(input);
      const saved = savedAs('payments', ref);
      if (saved) return get('SELECT * FROM payments WHERE id = ?', saved);
      const p = party(input.party_id);
      const mode = text(input.mode, 'Mode', { max: 20 }) || 'cash';
      if (!['cash', 'bank', 'upi', 'cheque'].includes(mode)) throw new ValidationError('Choose a payment mode.');
      const { lastInsertRowid } = run(
        'INSERT INTO payments (party_id, date, amount, mode, note, created_by, created_at, client_ref) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        p.id, isoDate(input.date), round2(number(input.amount, 'Amount', { min: 0.01 })), mode, text(input.note, 'Note'), ...stamp(meta), ref);
      return get('SELECT * FROM payments WHERE id = ?', Number(lastInsertRowid));
    },
    // Remove a receipt or payment entered by mistake.
    deletePayment(id) {
      const payment = get('SELECT * FROM payments WHERE id = ?', number(id, 'Payment', { integer: true }));
      if (!payment) throw new ValidationError('That receipt or payment no longer exists.');
      run('DELETE FROM payments WHERE id = ?', payment.id);
      return payment;
    },

    // ── accounting ── (expenses, cash and bank book, day book, profit and loss)
    expenseCategories: () => ['Rent', 'Salaries', 'Electricity', 'Transport', 'Phone and internet', 'Repairs', 'Stationery', 'Bank charges', 'Other'],
    createExpense(input) {
      const category = text(input.category, 'Category', { max: 40 });
      if (!this.expenseCategories().includes(category)) throw new ValidationError('Choose an expense category.');
      const mode = text(input.mode, 'Mode', { max: 20 }) || 'cash';
      if (!['cash', 'bank', 'upi', 'cheque'].includes(mode)) throw new ValidationError('Choose a payment mode.');
      const { lastInsertRowid } = run('INSERT INTO expenses (date, category, amount, mode, note) VALUES (?, ?, ?, ?, ?)',
        isoDate(input.date), category, number(input.amount, 'Amount', { min: 0.01 }), mode, text(input.note, 'Note'));
      return get('SELECT * FROM expenses WHERE id = ?', Number(lastInsertRowid));
    },
    listExpenses() {
      return all('SELECT * FROM expenses ORDER BY date DESC, id DESC LIMIT 200');
    },
    deleteExpense(id) {
      const { changes } = run('DELETE FROM expenses WHERE id = ?', number(id, 'Expense', { integer: true }));
      if (!changes) throw new ValidationError('Expense not found. It may already have been deleted.');
      return { ok: true };
    },

    // Money movements of one account with a running balance. 'cash' is mode cash;
    // 'bank' is every other mode (UPI, bank transfer, cheque). Receipts from customers
    // come in; payments to suppliers and expenses go out. The opening balance is the
    // net of everything before the period. Within a day, money in is listed first.
    cashBook(account, from, to) {
      if (account !== 'cash' && account !== 'bank') throw new ValidationError('Account must be cash or bank.');
      const [a, b] = range(from, to);
      const modes = account === 'cash' ? "= 'cash'" : "<> 'cash'";
      const movements = `
        SELECT m.date, CASE WHEN p.type = 'customer' THEN 'receipt' ELSE 'payment' END AS type,
               CASE WHEN p.type = 'customer' THEN 'Receipt from ' ELSE 'Payment to ' END || p.name AS detail,
               m.mode, m.note, CASE WHEN p.type = 'customer' THEN m.amount ELSE 0 END AS received,
               CASE WHEN p.type = 'customer' THEN 0 ELSE m.amount END AS paid, 'parties/' || p.id AS link, m.id
        FROM payments m JOIN parties p ON p.id = m.party_id WHERE m.mode ${modes}
        UNION ALL
        SELECT date, 'expense', 'Expense: ' || category, mode, note, 0, amount, NULL, id FROM expenses WHERE mode ${modes}`;
      const opening = round2(get(`SELECT SUM(received - paid) AS v FROM (${movements}) WHERE date < ?`, a).v ?? 0);
      let balance = opening;
      const entries = all(`SELECT * FROM (${movements}) WHERE date BETWEEN ? AND ?
                           ORDER BY date, paid > 0, type = 'expense', id`, a, b)
        .map(({ id, ...entry }) => ({ ...entry, balance: (balance = round2(balance + entry.received - entry.paid)) }));
      return {
        account, from: a, to: b, opening, entries,
        received: round2(entries.reduce((s, e) => s + e.received, 0)),
        paid: round2(entries.reduce((s, e) => s + e.paid, 0)),
        closing: balance,
      };
    },

    // Everything recorded on one day, cancelled bills left out. Bills and notes link to
    // their document; receipts and payments link to the party's ledger.
    dayBook(date) {
      const day = isoDate(date);
      const entries = all(`
        SELECT 'sale' AS type, p.name AS title, s.invoice_no AS number, NULL AS mode, '' AS note,
               s.total AS amount, 'sales/' || s.id AS link, 1 AS seq, s.id
        FROM sales s JOIN parties p ON p.id = s.customer_id WHERE s.cancelled = 0 AND s.date = ?1
        UNION ALL
        SELECT 'purchase', p.name, pu.bill_no, NULL, '', pu.total, 'purchases/' || pu.id, 2, pu.id
        FROM purchases pu JOIN parties p ON p.id = pu.supplier_id WHERE pu.cancelled = 0 AND pu.date = ?1
        UNION ALL
        SELECT CASE WHEN r.kind = 'sale' THEN 'sales_return' ELSE 'purchase_return' END, p.name, r.note_no, NULL, r.reason,
               r.total, 'returns/' || r.id, CASE WHEN r.kind = 'sale' THEN 3 ELSE 4 END, r.id
        FROM returns r JOIN parties p ON p.id = r.party_id WHERE r.date = ?1
        UNION ALL
        SELECT CASE WHEN p.type = 'customer' THEN 'receipt' ELSE 'payment' END, p.name, NULL, m.mode, m.note,
               m.amount, 'parties/' || p.id, CASE WHEN p.type = 'customer' THEN 5 ELSE 6 END, m.id
        FROM payments m JOIN parties p ON p.id = m.party_id WHERE m.date = ?1
        UNION ALL
        SELECT 'expense', category, NULL, mode, note, amount, NULL, 7, id FROM expenses WHERE date = ?1
        ORDER BY seq, id`, day).map(({ seq, id, ...entry }) => entry);
      const totals = { sale: 0, purchase: 0, sales_return: 0, purchase_return: 0, receipt: 0, payment: 0, expense: 0 };
      for (const entry of entries) totals[entry.type] = round2(totals[entry.type] + entry.amount);
      return { date: day, entries, totals };
    },

    // Sales figures and gross profit come from summary(), so each has one definition;
    // cost of goods sold is the difference between net sales and gross profit.
    // Expenses are listed in the order the categories are offered.
    profitAndLoss(from, to) {
      const s = this.summary(from, to);
      const netSales = round2(s.sales.taxable - s.salesReturns.taxable);
      const order = this.expenseCategories();
      const rank = category => order.indexOf(category) + 1 || order.length + 1;
      const expenses = all(`SELECT category, SUM(amount) AS amount FROM expenses
                            WHERE date BETWEEN ? AND ? GROUP BY category ORDER BY category`, s.from, s.to)
        .map(r => ({ category: r.category, amount: round2(r.amount) }))
        .sort((x, y) => rank(x.category) - rank(y.category));
      const totalExpenses = round2(expenses.reduce((sum, e) => sum + e.amount, 0));
      return {
        from: s.from, to: s.to,
        sales: s.sales.taxable, salesReturns: s.salesReturns.taxable, netSales,
        costOfGoods: round2(netSales - s.grossProfit), grossProfit: s.grossProfit,
        expenses, totalExpenses, netProfit: round2(s.grossProfit - totalExpenses),
      };
    },
    // ── end accounting ──

    // ── reports ──
    stockReport(q = '') {
      return all(`
        SELECT i.id, i.name, i.manufacturer, i.pack, i.reorder_level, COALESCE(SUM(b.qty), 0) AS stock,
               COALESCE(SUM(b.qty * ${COST}), 0) AS value, MIN(CASE WHEN b.qty > 0 THEN b.expiry END) AS next_expiry
        FROM items i LEFT JOIN batches b ON b.item_id = i.id
        WHERE i.name LIKE ? ESCAPE '\\' OR i.manufacturer LIKE ? ESCAPE '\\'
        GROUP BY i.id ORDER BY i.name LIMIT 200`, like(q), like(q))
        .map(row => ({ ...row, value: round2(row.value) }));
    },
    lowStock() {
      return all(`
        SELECT i.id, i.name, i.manufacturer, i.pack, i.reorder_level, COALESCE(SUM(b.qty), 0) AS stock
        FROM items i LEFT JOIN batches b ON b.item_id = i.id
        WHERE i.reorder_level > 0 GROUP BY i.id HAVING stock <= i.reorder_level ORDER BY stock, i.name LIMIT 500`);
    },
    // In-stock batches expiring within `days`, expired ones included.
    expiryReport(days = 90, now = new Date()) {
      const horizon = new Date(now.getTime() + number(days, 'Days', { max: 3650, integer: true }) * 86400000);
      const current = monthOf(now);
      return all(`SELECT b.id, b.batch_no, b.expiry, b.qty, b.mrp, ${COST} AS cost, i.name AS item, i.pack
                  FROM batches b JOIN items i ON i.id = b.item_id
                  WHERE b.qty > 0 AND b.expiry <= ? ORDER BY b.expiry, i.name LIMIT 500`, monthOf(horizon))
        .map(row => ({ ...row, expired: row.expiry < current, value: round2(row.qty * row.cost) }));
    },
    // Every party with a balance (the party search above stops at 100 rows).
    outstanding(type) {
      if (type !== 'customer' && type !== 'supplier') throw new ValidationError('Party type must be customer or supplier.');
      return all(`SELECT p.*, ${BALANCE} AS balance FROM parties p WHERE p.type = ?`, type)
        .map(p => ({ ...p, balance: round2(p.balance) }))
        .filter(p => p.balance !== 0).sort((x, y) => y.balance - x.balance || x.name.localeCompare(y.name));
    },
    dashboard(now = new Date()) {
      const day = businessDate(now);
      const sum = (sql, ...params) => round2(get(sql, ...params).v ?? 0);
      const expiry = this.expiryReport(90, now);
      return {
        salesToday: sum('SELECT SUM(total) AS v FROM sales WHERE cancelled = 0 AND date = ?', day),
        salesMonth: sum('SELECT SUM(total) AS v FROM sales WHERE cancelled = 0 AND date LIKE ?', `${day.slice(0, 7)}%`),
        receivable: sum(`SELECT SUM(${BALANCE}) AS v FROM parties p WHERE p.type = 'customer'`),
        payable: sum(`SELECT SUM(${BALANCE}) AS v FROM parties p WHERE p.type = 'supplier'`),
        stockValue: sum(`SELECT SUM(b.qty * ${COST}) AS v FROM batches b`),
        expired: expiry.filter(b => b.expired).length,
        expiringSoon: expiry.filter(b => !b.expired).length,
        lowStock: this.lowStock().length,
      };
    },

    // Bills in a date range, cancelled ones left out.
    register(kind, from, to) {
      const [a, b] = range(from, to);
      if (kind === 'sales') {
        return all(`SELECT s.date, s.invoice_no AS number, p.name AS party, p.gstin, s.taxable, s.tax, s.total
                    FROM sales s JOIN parties p ON p.id = s.customer_id
                    WHERE s.cancelled = 0 AND s.date BETWEEN ? AND ? ORDER BY s.date, s.id`, a, b);
      }
      if (kind === 'purchases') {
        return all(`SELECT pu.date, pu.bill_no AS number, p.name AS party, p.gstin, pu.taxable, pu.tax, pu.total
                    FROM purchases pu JOIN parties p ON p.id = pu.supplier_id
                    WHERE pu.cancelled = 0 AND pu.date BETWEEN ? AND ? ORDER BY pu.date, pu.id`, a, b);
      }
      throw new ValidationError('Register must be sales or purchases.');
    },

    // Totals, GST by rate, HSN summary and estimated gross profit for a period.
    // Returns are netted off the side they belong to.
    summary(from, to) {
      const [a, b] = range(from, to);
      const one = (sql, ...params) => {
        const r = get(sql, ...params);
        return { count: r.n, taxable: round2(r.taxable ?? 0), tax: round2(r.tax ?? 0), total: round2(r.total ?? 0) };
      };
      const totals = 'COUNT(*) AS n, SUM(taxable) AS taxable, SUM(tax) AS tax, SUM(total) AS total';
      const byRate = new Map();
      const addRate = (rows, key, sign) => {
        for (const r of rows) {
          const entry = byRate.get(r.gst_rate) ?? { rate: r.gst_rate, salesTaxable: 0, salesTax: 0, purchaseTaxable: 0, purchaseTax: 0 };
          entry[`${key}Taxable`] = round2(entry[`${key}Taxable`] + sign * r.taxable);
          entry[`${key}Tax`] = round2(entry[`${key}Tax`] + sign * r.tax);
          byRate.set(r.gst_rate, entry);
        }
      };
      const rateRows = (lineTable, headTable, key, where) => all(
        `SELECT l.gst_rate, SUM(l.taxable) AS taxable, SUM(l.tax) AS tax FROM ${lineTable} l
         JOIN ${headTable} d ON d.id = l.${key} WHERE ${where} AND d.date BETWEEN ? AND ? GROUP BY l.gst_rate`, a, b);
      addRate(rateRows('sale_lines', 'sales', 'sale_id', 'd.cancelled = 0'), 'sales', 1);
      addRate(rateRows('return_lines', 'returns', 'return_id', "d.kind = 'sale'"), 'sales', -1);
      addRate(rateRows('purchase_lines', 'purchases', 'purchase_id', 'd.cancelled = 0'), 'purchase', 1);
      addRate(rateRows('return_lines', 'returns', 'return_id', "d.kind = 'purchase'"), 'purchase', -1);

      const margin = get(`SELECT SUM(l.taxable - (l.qty + l.free) * COALESCE(l.cost, b.purchase_rate)) AS v FROM sale_lines l
                          JOIN sales d ON d.id = l.sale_id JOIN batches b ON b.id = l.batch_id
                          WHERE d.cancelled = 0 AND d.date BETWEEN ? AND ?`, a, b).v ?? 0;
      const returnedMargin = get(`SELECT SUM(l.taxable - d.restock * l.qty * COALESCE(sl.cost, b.purchase_rate)) AS v FROM return_lines l
                                  JOIN returns d ON d.id = l.return_id JOIN batches b ON b.id = l.batch_id
                                  LEFT JOIN sale_lines sl ON sl.id = l.source_line_id
                                  WHERE d.kind = 'sale' AND d.date BETWEEN ? AND ?`, a, b).v ?? 0;
      return {
        from: a, to: b,
        sales: one(`SELECT ${totals} FROM sales WHERE cancelled = 0 AND date BETWEEN ? AND ?`, a, b),
        purchases: one(`SELECT ${totals} FROM purchases WHERE cancelled = 0 AND date BETWEEN ? AND ?`, a, b),
        salesReturns: one(`SELECT ${totals} FROM returns WHERE kind = 'sale' AND date BETWEEN ? AND ?`, a, b),
        purchaseReturns: one(`SELECT ${totals} FROM returns WHERE kind = 'purchase' AND date BETWEEN ? AND ?`, a, b),
        gstByRate: [...byRate.values()].sort((x, y) => x.rate - y.rate),
        hsn: all(`SELECT i.hsn, l.gst_rate, SUM(l.qty + l.free) AS qty, SUM(l.taxable) AS taxable, SUM(l.tax) AS tax
                  FROM sale_lines l JOIN sales d ON d.id = l.sale_id JOIN items i ON i.id = l.item_id
                  WHERE d.cancelled = 0 AND d.date BETWEEN ? AND ? GROUP BY i.hsn, l.gst_rate ORDER BY i.hsn, l.gst_rate`, a, b)
          .map(r => ({ ...r, taxable: round2(r.taxable), tax: round2(r.tax) })),
        grossProfit: round2(margin - returnedMargin),
      };
    },
  };
}
