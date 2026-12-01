// Reading spreadsheet files (CSV) for import, and the column layouts that the
// import, the export and the downloadable templates all share. No dependencies.

export class CsvError extends Error {}

// A file this size holds far more than 5,000 rows of any layout below.
export const IMPORT_LIMITS = { bytes: 2 * 1024 * 1024, rows: 5000 };

// `header` is what templates and exports write; `also` lists other headings accepted on import.
// `as` tidies the cell text (see numberCell and monthCell) before the store validates it.
export const LAYOUTS = {
  items: {
    columns: [
      { key: 'name', header: 'Name', also: ['Item name', 'Item'], required: true },
      { key: 'manufacturer', header: 'Manufacturer', also: ['Company'] },
      { key: 'pack', header: 'Pack', also: ['Packing'] },
      { key: 'hsn', header: 'HSN', also: ['HSN code'] },
      { key: 'gst_rate', header: 'GST %', also: ['GST rate'], as: 'number' },
      { key: 'reorder_level', header: 'Reorder level', as: 'number' },
    ],
    example: ['Paracetamol 500 mg', 'Acme Pharma', '10x10', '30049099', 12, 50],
  },
  parties: {
    columns: [
      { key: 'type', header: 'Type', required: true },
      { key: 'name', header: 'Name', also: ['Party name'], required: true },
      { key: 'phone', header: 'Phone', also: ['Mobile'] },
      { key: 'address', header: 'Address' },
      { key: 'state', header: 'State' },
      { key: 'gstin', header: 'GSTIN', also: ['GST no.'] },
      { key: 'dl_no', header: 'Drug licence no.', also: ['Drug license no.', 'DL no.'] },
      { key: 'opening_balance', header: 'Opening balance', as: 'number' },
      { key: 'credit_limit', header: 'Credit limit', as: 'number' },
    ],
    example: ['customer', 'City Medicals', '9876543210', '12 Main Road, Hyderabad', 'Telangana', '36ABCDE1234F1Z5', 'TS/HYD/20B-12345', 1500, 50000],
  },
  stock: {
    columns: [
      { key: 'item', header: 'Item name', also: ['Item', 'Name'], required: true },
      { key: 'batch_no', header: 'Batch no.', also: ['Batch', 'Batch number'], required: true },
      { key: 'expiry', header: 'Expiry', also: ['Expiry date', 'Exp'], as: 'month', required: true },
      { key: 'qty', header: 'Quantity', also: ['Qty'], as: 'number', required: true },
      { key: 'purchase_rate', header: 'Purchase rate', also: ['Cost'], as: 'number', required: true },
      { key: 'mrp', header: 'MRP', as: 'number', required: true },
      { key: 'sale_rate', header: 'Sale rate', also: ['Selling rate'], as: 'number' },
    ],
    example: ['Paracetamol 500 mg', 'B1234', '06/2027', 100, 18.5, 30, 24],
  },
};

// '1,200' → '1200', '₹ 18.50' → '18.50', '12%' → '12'. Text that isn't clearly
// a number is returned as written, for the store's validators to refuse.
export function numberCell(value) {
  let s = value.trim().replace(/^(₹|rs\.?|inr)\s*/i, '').replace(/\s*%$/, '');
  if (/^-?\d{1,3}(,\d{2,3})*,\d{3}(\.\d+)?$/.test(s)) s = s.replaceAll(',', '');
  return /^-?(\d+\.?\d*|\.\d+)$/.test(s) ? s : value;
}

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

// A month and year the ways people and spreadsheets write them ('06/2027',
// '2027-06', '06/27', 'Jun-27', 'June 2027', '2027-06-30') → '2027-06'.
// Excel turns a typed 06/2027 into Jun-27 by itself, so that has to work.
// Anything else, a full day/month/year date included, is returned as written.
export function monthCell(value) {
  const s = value.trim().toLowerCase();
  let year;
  let month;
  let m;
  if ((m = /^(\d{4})[-/](\d{1,2})(?:[-/]\d{1,2})?$/.exec(s))) [, year, month] = m;
  else if ((m = /^(\d{1,2})[-/](\d{4}|\d{2})$/.exec(s))) [, month, year] = m;
  else if ((m = /^([a-z]{3,9})[-/ .,]+(\d{4}|\d{2})$/.exec(s))) [month, year] = [MONTHS.findIndex(name => name.startsWith(m[1])) + 1, m[2]];
  month = Number(month);
  if (!(month >= 1 && month <= 12)) return value;
  return `${year.length === 2 ? `20${year}` : year}-${String(month).padStart(2, '0')}`;
}

const TIDY = { number: numberCell, month: monthCell };

const isBlank = cells => cells.every(cell => cell.trim() === '');

// Text → rows of cells. Follows RFC 4180 and what Excel writes: cells may be
// wrapped in double quotes to hold commas, line breaks and doubled quotes.
// Blank rows at the end are dropped; blank rows in between are kept (as a
// single empty cell) so that a row's position matches the spreadsheet.
export function parseCsv(text) {
  const rows = [];
  let cells = [];
  let cell = '';
  let quoted = false; // inside a quoted cell
  let quoteRow = 0;
  const endCell = () => { cells.push(cell); cell = ''; };
  const endRow = () => { endCell(); rows.push(cells); cells = []; };

  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  const start = i;
  for (; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch !== '"') cell += ch;
      else if (text[i + 1] === '"') { cell += '"'; i++; } else quoted = false;
    } else if (ch === '"' && cell === '') {
      quoted = true;
      quoteRow = rows.length + 1;
    } else if (ch === ',') {
      endCell();
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      endRow();
    } else {
      cell += ch;
    }
  }
  if (quoted) {
    throw new CsvError(`This file can’t be read: a cell on row ${quoteRow} opens with a quote mark (") that is never closed. Fix that cell and choose the file again.`);
  }
  const last = text[text.length - 1];
  if (text.length > start && last !== '\n' && last !== '\r') endRow();
  while (rows.length && isBlank(rows[rows.length - 1])) rows.pop();
  return rows;
}

const headingKey = heading => heading.toLowerCase().replace(/[^a-z0-9]+/g, '');
const quote = names => names.map(name => `“${name}”`).join(' and ');

// Exports put an apostrophe before text a spreadsheet would run as a formula; take it off again.
const unguard = value => (/^'[=+\-@\t\r]/.test(value) ? value.slice(1) : value);

// Text → [{ row, values }] keyed by the layout's column keys. `row` is the
// row number the spreadsheet shows (headings are row 1). Columns the layout
// doesn't know are ignored and returned by heading so the user can be told.
export function readTable(text, columns, { maxRows = IMPORT_LIMITS.rows } = {}) {
  const [headings, ...records] = parseCsv(String(text ?? ''));
  if (!headings || isBlank(headings)) {
    throw new CsvError('This file is empty. Put the column headings on the first row and your data below them, then choose the file again.');
  }
  const position = new Map(); // column key → index in the file
  const tidy = new Map(columns.map(column => [column.key, TIDY[column.as] ?? (value => value)]));
  const known = new Set();
  for (const column of columns) {
    const names = [column.header, ...(column.also ?? [])].map(headingKey);
    const index = headings.findIndex(heading => names.includes(headingKey(heading)));
    if (index >= 0) { position.set(column.key, index); known.add(index); }
  }
  const missing = columns.filter(column => column.required && !position.has(column.key)).map(column => column.header);
  if (missing.length) {
    const separator = headings.length === 1 && (headings[0].includes(';') ? 'semicolons' : headings[0].includes('\t') ? 'tabs' : null);
    if (separator) {
      throw new CsvError(`This file separates its columns with ${separator}, not commas. In your spreadsheet choose Save As, pick “CSV (Comma delimited)”, then choose the file again.`);
    }
    throw new CsvError(`This file has no ${quote(missing)} column${missing.length === 1 ? '' : 's'}. Download the template to see the column headings, then choose the file again.`);
  }
  const rows = [];
  records.forEach((cells, index) => {
    if (isBlank(cells)) return;
    const values = {};
    for (const [key, at] of position) values[key] = tidy.get(key)(unguard((cells[at] ?? '').trim()));
    rows.push({ row: index + 2, values });
  });
  if (!rows.length) {
    throw new CsvError('This file has column headings but no rows below them. Add your data under the headings, then choose the file again.');
  }
  if (rows.length > maxRows) {
    throw new CsvError(`This file has ${rows.length} rows. Up to ${maxRows} rows can be imported at a time, so split it into smaller files and import them one after another.`);
  }
  return { rows, ignored: headings.filter((heading, index) => !known.has(index) && heading.trim()).map(heading => heading.trim()) };
}
