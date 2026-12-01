import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCsv, readTable, numberCell, monthCell, CsvError, LAYOUTS, IMPORT_LIMITS } from '../csv.js';

const COLUMNS = [
  { key: 'name', header: 'Name', also: ['Item name'], required: true },
  { key: 'pack', header: 'Pack' },
  { key: 'gst_rate', header: 'GST %', as: 'number' },
  { key: 'expiry', header: 'Expiry', as: 'month' },
];

test('plain rows split on commas and keep empty cells', () => {
  assert.deepEqual(parseCsv('a,b,c\n1,,3\n'), [['a', 'b', 'c'], ['1', '', '3']]);
});

test('quoted fields keep commas, doubled quotes and line breaks', () => {
  const text = 'name,address\r\n"Acme, Ltd","12 ""Main"" Road\r\nHyderabad"\r\n';
  assert.deepEqual(parseCsv(text), [['name', 'address'], ['Acme, Ltd', '12 "Main" Road\r\nHyderabad']]);
});

test('a quoted empty cell and a quote inside an unquoted cell are read as text', () => {
  assert.deepEqual(parseCsv('"",5" pipe,"x"\n'), [['', '5" pipe', 'x']]);
});

test('CRLF, LF and lone CR all end a row, and the last row needs no line ending', () => {
  assert.deepEqual(parseCsv('a,b\r\nc,d\ne,f\rg,h'), [['a', 'b'], ['c', 'd'], ['e', 'f'], ['g', 'h']]);
});

test('a UTF-8 byte order mark is dropped, even before a quoted header', () => {
  assert.deepEqual(parseCsv('\uFEFFname,pack\nA,10'), [['name', 'pack'], ['A', '10']]);
  assert.deepEqual(parseCsv('\uFEFF"name",pack\nA,10'), [['name', 'pack'], ['A', '10']]);
});

test('blank trailing lines are dropped, including Excel rows of bare commas', () => {
  assert.deepEqual(parseCsv('a,b\n1,2\n\n\r\n,,\n  \n'), [['a', 'b'], ['1', '2']]);
  assert.deepEqual(parseCsv(''), []);
  assert.deepEqual(parseCsv('\uFEFF\r\n'), []);
});

test('a blank line between rows is kept so later row numbers stay true', () => {
  assert.deepEqual(parseCsv('a\n\nb\n'), [['a'], [''], ['b']]);
});

test('a quote that is never closed is reported with the row it starts on', () => {
  assert.throws(() => parseCsv('name\nok\n"broken,1\nnext,2\n'), err => err instanceof CsvError && /row 3/.test(err.message));
});

test('headers match whatever their case, spacing, punctuation or order', () => {
  const { rows } = readTable('  gst %  , PACK ,"Item Name"\n5,10x10,Dolo 650\n', COLUMNS);
  assert.deepEqual(rows, [{ row: 2, values: { name: 'Dolo 650', pack: '10x10', gst_rate: '5' } }]);
});

test('rows are numbered as the spreadsheet shows them; blank rows are skipped and cells trimmed', () => {
  const text = 'Name,Pack\n"Two\nlines",1\n,\n  Third  ,\n\n';
  assert.deepEqual(readTable(text, COLUMNS).rows, [
    { row: 2, values: { name: 'Two\nlines', pack: '1' } },
    { row: 4, values: { name: 'Third', pack: '' } },
  ]);
});

test('short rows are padded, extra cells dropped, unknown columns listed and ignored', () => {
  const table = readTable('Name,Colour,Pack\nA\nB,red,10,extra\n', COLUMNS);
  assert.deepEqual(table.rows.map(r => r.values), [{ name: 'A', pack: '' }, { name: 'B', pack: '10' }]);
  assert.deepEqual(table.ignored, ['Colour']);
});

test('the apostrophe that exports put before formula-like text is taken off again', () => {
  const { rows } = readTable('Name,Pack\n\'=SUM(A1),\'+91 98\n\'Quoted,O\'Neil\n', COLUMNS);
  assert.deepEqual(rows.map(r => r.values), [{ name: '=SUM(A1)', pack: '+91 98' }, { name: '\'Quoted', pack: 'O\'Neil' }]);
});

test('number cells lose thousands commas, the rupee sign and a percent sign; anything unclear is left alone', () => {
  const cases = { '1,200': '1200', '12,34,567.50': '1234567.50', '₹ 18.50': '18.50', 'Rs. 1,500': '1500', '12%': '12', ' 5 % ': '5', '-75': '-75', '': '' };
  for (const [written, read] of Object.entries(cases)) assert.equal(numberCell(written), read, written);
  for (const written of ['18,50', '1,2', 'lots', '1.2.3', '12,3456']) assert.equal(numberCell(written), written, written);
});

test('month cells are read the ways a spreadsheet writes a month and year; anything unclear is left alone', () => {
  for (const written of ['06/2027', '6/2027', '2027-06', '2027/6', '06-2027', '06/27', 'Jun-27', 'jun 2027', 'June 2027', 'JUNE, 2027', '2027-06-30']) {
    assert.equal(monthCell(written), '2027-06', written);
  }
  assert.equal(monthCell('Sept-28'), '2028-09');
  assert.equal(monthCell('12/2030'), '2030-12');
  for (const written of ['', '13/2027', '00/2027', '2027', 'soon', '01/06/2027', 'Jux-27', 'Ju-27', '27-Jun']) assert.equal(monthCell(written), written, written);
});

test('number and month columns are tidied as the table is read', () => {
  const { rows } = readTable('Name,GST %,Expiry\nA,12%,Jun-27\nB,abc,soon\n', COLUMNS);
  assert.deepEqual(rows.map(r => r.values), [{ name: 'A', gst_rate: '12', expiry: '2027-06' }, { name: 'B', gst_rate: 'abc', expiry: 'soon' }]);
});

test('a file that is empty, has only headings or lacks a needed column is refused in plain words', () => {
  assert.throws(() => readTable('', COLUMNS), err => err instanceof CsvError && /empty/.test(err.message));
  assert.throws(() => readTable('\n\n', COLUMNS), /empty/);
  assert.throws(() => readTable('Name,Pack\n', COLUMNS), /no rows/);
  assert.throws(() => readTable('Pack,GST %\n10,5\n', COLUMNS), err => err instanceof CsvError && /“Name”/.test(err.message) && /template/.test(err.message));
});

test('a semicolon- or tab-separated file is explained rather than called a missing column', () => {
  assert.throws(() => readTable('Name;Pack\nA;10\n', COLUMNS), /semicolons.*Comma delimited/s);
  assert.throws(() => readTable('Name\tPack\nA\t10\n', COLUMNS), /tabs.*Comma delimited/s);
});

test('more rows than the limit are refused with the count and the limit', () => {
  const text = `Name\n${'x\n'.repeat(4)}`;
  assert.equal(readTable(text, COLUMNS, { maxRows: 4 }).rows.length, 4);
  assert.throws(() => readTable(`${text}y\n`, COLUMNS, { maxRows: 4 }), err => err instanceof CsvError && /5 rows/.test(err.message) && /4 rows/.test(err.message));
  assert.equal(IMPORT_LIMITS.rows, 5000);
});

test('every layout has an example row that reads back through its own headings', () => {
  for (const [kind, layout] of Object.entries(LAYOUTS)) {
    assert.equal(layout.example.length, layout.columns.length, kind);
    const text = `${layout.columns.map(c => c.header).join(',')}\n${layout.example.map(v => `"${v}"`).join(',')}\n`;
    const { rows, ignored } = readTable(text, layout.columns);
    assert.deepEqual(ignored, [], kind);
    assert.deepEqual(Object.keys(rows[0].values), layout.columns.map(c => c.key), kind);
  }
});
