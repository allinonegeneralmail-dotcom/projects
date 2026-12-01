import test from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../store.js';
import { createApp } from '../server.js';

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
    const textBody = await res.text();
    let json = null;
    try { json = JSON.parse(textBody); } catch { /* a CSV download */ }
    return { status: res.status, json, text: textBody, headers: res.headers };
  };
  await call('POST', '/api/setup', { password: 'correct horse', username: 'owner', name: 'Owner', company: { name: 'Demo', state: 'Telangana' } });
  return { call, swap: next => { const old = cookie; cookie = next; return old; }, stop: () => new Promise(resolve => server.close(resolve)) };
}

const ITEMS = 'Name,Manufacturer,Pack,HSN,GST %,Reorder level\r\n';
const PARTIES = 'Type,Name,Phone,Address,State,GSTIN,Drug licence no.,Opening balance,Credit limit\r\n';
const STOCK = 'Item name,Batch no.,Expiry,Quantity,Purchase rate,MRP,Sale rate\r\n';

test('each template downloads as a CSV with the headings and one example row that imports', async () => {
  const app = await start();
  try {
    const items = await app.call('GET', '/api/import/items/template.csv');
    assert.equal(items.status, 200);
    assert.match(items.headers.get('content-type'), /text\/csv/);
    assert.match(items.headers.get('content-disposition'), /attachment; filename="items-template\.csv"/);
    assert.equal(items.text, `${ITEMS}Paracetamol 500 mg,Acme Pharma,10x10,30049099,12,50\r\n`);

    const parties = await app.call('GET', '/api/import/parties/template.csv');
    assert.equal(parties.text, `${PARTIES}customer,City Medicals,9876543210,"12 Main Road, Hyderabad",Telangana,36ABCDE1234F1Z5,TS/HYD/20B-12345,1500,50000\r\n`);

    const stock = await app.call('GET', '/api/import/stock/template.csv');
    assert.equal(stock.text, `${STOCK}Paracetamol 500 mg,B1234,06/2027,100,18.5,30,24\r\n`);

    for (const [kind, file] of [['items', items], ['parties', parties], ['stock', stock]]) {
      const done = await app.call('POST', `/api/import/${kind}`, { csv: file.text, confirm: true });
      assert.deepEqual([done.status, done.json.added, done.json.imported], [200, 1, true], kind);
    }
    assert.equal((await app.call('GET', '/api/import/users/template.csv')).status, 404);
  } finally {
    await app.stop();
  }
});

test('staff and signed-out visitors are refused every import and export route', async () => {
  const app = await start();
  try {
    await app.call('POST', '/api/users', { username: 'ravi', name: 'Ravi', role: 'staff', password: 'ravi-password' });
    const paths = [
      ['GET', '/api/import/items/template.csv'], ['GET', '/api/import/parties/template.csv'], ['GET', '/api/import/stock/template.csv'],
      ['POST', '/api/import/items'], ['POST', '/api/import/parties'], ['POST', '/api/import/stock'],
      ['GET', '/api/export/items.csv'], ['GET', '/api/export/customers.csv'], ['GET', '/api/export/suppliers.csv'], ['GET', '/api/export/stock.csv'],
    ];
    const files = {
      '/api/import/items': `${ITEMS}Sneaked In,,,,12,0\r\n`,
      '/api/import/parties': `${PARTIES}supplier,Sneaky Supplies,,,,,,900,\r\n`,
      '/api/import/stock': `${STOCK}Sneaked In,S1,06/2027,5,1,2,\r\n`,
    };
    const body = path => (files[path] ? { csv: files[path], confirm: true } : undefined);

    const admin = app.swap('');
    for (const [method, path] of paths) {
      assert.equal((await app.call(method, path, body(path))).status, 401, `signed out ${method} ${path}`);
    }
    assert.equal((await app.call('POST', '/api/login', { username: 'ravi', password: 'ravi-password' })).status, 200);
    for (const [method, path] of paths) {
      const res = await app.call(method, path, body(path));
      assert.equal(res.status, 403, `staff ${method} ${path}`);
      assert.equal(res.json.error, 'Only an admin can do this.');
    }
    assert.deepEqual((await app.call('GET', '/api/items')).json, []);
    assert.deepEqual((await app.call('GET', '/api/parties?type=supplier')).json, []);

    app.swap(admin);
    for (const [method, path] of paths) {
      assert.equal((await app.call(method, path, body(path))).status, 200, `admin ${method} ${path}`);
    }
    assert.deepEqual((await app.call('GET', '/api/items')).json.map(i => [i.name, i.stock]), [['Sneaked In', 5]]);
  } finally {
    await app.stop();
  }
});

test('a preview writes nothing; the same file sent with confirm is imported', async () => {
  const app = await start();
  try {
    await app.call('POST', '/api/items', { name: 'Dolo 650', pack: '15s', gst_rate: 12 });
    const csv = `${ITEMS}Dolo 650,Micro Labs,,,,25\r\nAzithral 500,Alembic,3s,30042064,12,10\r\n`;

    const preview = await app.call('POST', '/api/import/items', { csv });
    assert.equal(preview.status, 200);
    assert.deepEqual(preview.json, { rows: 2, valid: 2, added: 1, updated: 1, problems: [], imported: false, ignored: [] });
    assert.deepEqual((await app.call('GET', '/api/items')).json.map(i => [i.name, i.manufacturer]), [['Dolo 650', '']]);
    assert.equal((await app.call('POST', '/api/import/items', { csv, confirm: 'yes' })).json.imported, false);

    const done = await app.call('POST', '/api/import/items', { csv, confirm: true });
    assert.deepEqual(done.json, { rows: 2, valid: 2, added: 1, updated: 1, problems: [], imported: true, ignored: [] });
    assert.deepEqual((await app.call('GET', '/api/items')).json.map(i => [i.name, i.manufacturer, i.pack, i.reorder_level]),
      [['Azithral 500', 'Alembic', '3s', 10], ['Dolo 650', 'Micro Labs', '15s', 25]]);
  } finally {
    await app.stop();
  }
});

test('a file with a problem row is not imported even when confirmed, and the rows are named', async () => {
  const app = await start();
  try {
    await app.call('POST', '/api/import/items', { csv: `${ITEMS}Dolo 650,,,,12,\r\n`, confirm: true });
    const csv = `${STOCK}Dolo 650,D1,06/2027,"1,000",20,30,25\r\nMystery,M1,06/2027,5,1,2,\r\nDolo 650,D2,31/12/2027,5,1,2,\r\ndolo 650,D3,Jun-28,ten,1,2,\r\n`;
    const res = await app.call('POST', '/api/import/stock', { csv, confirm: true });
    assert.equal(res.status, 200);
    assert.deepEqual([res.json.rows, res.json.valid, res.json.imported], [4, 1, false]);
    assert.deepEqual(res.json.problems, [
      { row: 3, message: 'No item is named “Mystery”. Add it under Stock or import your items file first.' },
      { row: 4, message: 'Expiry “31/12/2027” is not a month and year. Write it like 06/2027.' },
      { row: 5, message: 'Quantity must be a number.' },
    ]);
    assert.equal((await app.call('GET', '/api/items')).json[0].stock, 0);
  } finally {
    await app.stop();
  }
});

test('opening stock from a spreadsheet adds stock with no purchase and no supplier balance', async () => {
  const app = await start();
  try {
    const supplier = (await app.call('POST', '/api/parties', { type: 'supplier', name: 'Acme', opening_balance: 40 })).json;
    const item = (await app.call('POST', '/api/items', { name: 'Dolo 650', gst_rate: 12 })).json;
    const csv = `${STOCK}Dolo 650,D1,06/2027,"1,000",20,30,25\r\nDOLO 650,d1,2027-06,50,20,30,25\r\n`;
    const done = await app.call('POST', '/api/import/stock', { csv, confirm: true });
    assert.deepEqual([done.json.added, done.json.updated, done.json.imported], [1, 1, true]);
    assert.deepEqual((await app.call('GET', `/api/items/${item.id}/batches`)).json.map(b => [b.batch_no, b.expiry, b.qty, b.sale_rate]), [['D1', '2027-06', 1050, 25]]);
    assert.deepEqual((await app.call('GET', '/api/purchases')).json, []);
    assert.equal((await app.call('GET', `/api/parties/${supplier.id}/ledger`)).json.balance, 40);
    assert.equal((await app.call('GET', '/api/reports/dashboard')).json.payable, 40);
  } finally {
    await app.stop();
  }
});

test('a file as Excel saves it imports: byte order mark, CRLF, quoted cells, other heading case, spare columns and blank rows', async () => {
  const app = await start();
  try {
    const csv = '\uFEFF"NAME","type ","Address","Notes","opening BALANCE"\r\n'
      + '"Sri ""Balaji"" Medicals, Kukatpally","Customer","Plot 4,\r\nMain Road","vip","1,25,000.50"\r\n'
      + ',,,,\r\n'
      + 'Acme Pharma,supplier,,,\r\n'
      + ',,,,\r\n,,,,\r\n';
    const done = await app.call('POST', '/api/import/parties', { csv, confirm: true });
    assert.deepEqual(done.json, { rows: 2, valid: 2, added: 2, updated: 0, problems: [], imported: true, ignored: ['Notes'] });
    const [customer] = (await app.call('GET', '/api/parties?type=customer')).json;
    assert.deepEqual([customer.name, customer.address, customer.opening_balance], ['Sri "Balaji" Medicals, Kukatpally', 'Plot 4,\r\nMain Road', 125000.5]);
    assert.equal((await app.call('GET', '/api/parties?type=supplier')).json[0].name, 'Acme Pharma');
  } finally {
    await app.stop();
  }
});

test('files that cannot be read are refused with a reason and a way to fix them', async () => {
  const app = await start();
  try {
    const refuse = async (body, pattern, kind = 'items') => {
      const res = await app.call('POST', `/api/import/${kind}`, body);
      assert.equal(res.status, 422, JSON.stringify(body).slice(0, 60));
      assert.match(res.json.error, pattern);
    };
    await refuse({}, /Choose a CSV file/);
    await refuse({ csv: 42, confirm: true }, /Choose a CSV file/);
    await refuse({ csv: '' }, /empty/);
    await refuse({ csv: ITEMS }, /no rows below/);
    await refuse({ csv: 'Manufacturer,Pack\r\nAcme,10s\r\n' }, /no “Name” column.*template/);
    await refuse({ csv: `${ITEMS}Dolo 650,,,,12,\r\n` }, /no “Type” column/, 'parties');
    await refuse({ csv: 'Name;Pack\r\nDolo;10s\r\n' }, /semicolons/);
    await refuse({ csv: 'Name,Pack\r\n"Dolo,10s\r\n' }, /row 2.*never closed/);
    assert.deepEqual((await app.call('GET', '/api/items')).json, []);
  } finally {
    await app.stop();
  }
});

test('import files are limited by size and row count; other routes keep the smaller request limit', async () => {
  const app = await start();
  try {
    const row = n => `Item ${String(n).padStart(5, '0')},Maker,10s,3004,12,0\r\n`;
    const many = count => ITEMS + Array.from({ length: count }, (_, n) => row(n)).join('');

    const full = await app.call('POST', '/api/import/items', { csv: many(5000), confirm: true });
    assert.deepEqual([full.status, full.json.added, full.json.imported], [200, 5000, true]);

    const tooMany = await app.call('POST', '/api/import/items', { csv: many(5001), confirm: true });
    assert.equal(tooMany.status, 422);
    assert.match(tooMany.json.error, /5001 rows\. Up to 5000 rows .* split it into smaller files/);

    const padded = `${ITEMS}"Big ${'x'.repeat(2 * 1024 * 1024)}",,,,12,0\r\n`;
    const tooBig = await app.call('POST', '/api/import/items', { csv: padded });
    assert.equal(tooBig.status, 413);
    assert.match(tooBig.json.error, /larger than 2 MB.*smaller files/);

    const escaped = await app.call('POST', '/api/import/items', { csv: ITEMS + '"\n"\n'.repeat(600 * 1024) });
    assert.equal(escaped.status, 413);
    assert.match(escaped.json.error, /larger than 2 MB/);

    const huge = await app.call('POST', '/api/import/items', { csv: 'x'.repeat(6 * 1024 * 1024) });
    assert.equal(huge.status, 413);
    assert.match(huge.json.error, /larger than 2 MB/);

    const elsewhere = await app.call('POST', '/api/items', { name: 'Big', manufacturer: 'x'.repeat(600 * 1024) });
    assert.equal(elsewhere.status, 413);
    assert.equal(elsewhere.json.error, 'Request is too large.');
    assert.equal((await app.call('GET', '/api/reports/stock?q=Big')).json.length, 0);
  } finally {
    await app.stop();
  }
});

test('exports use the import layouts, guard formula cells, and import again into an empty app', async () => {
  const source = await start();
  const target = await start();
  try {
    await source.call('POST', '/api/items', { name: 'Dolo 650', manufacturer: 'Micro Labs', pack: '15s', hsn: '3004', gst_rate: 12, reorder_level: 20, scheme_qty: 10, scheme_free: 1 });
    await source.call('POST', '/api/items', { name: '=CMD("x"), Evil', gst_rate: 5 });
    await source.call('POST', '/api/items', { name: 'Never Stocked', gst_rate: 18 });
    const supplier = (await source.call('POST', '/api/parties', { type: 'supplier', name: 'Acme Pharma', phone: '+91 98765 43210', opening_balance: 300 })).json;
    const customer = (await source.call('POST', '/api/parties', {
      type: 'customer', name: 'City Medicals', address: '12 Main Road,\nHyderabad', state: 'Telangana', gstin: '36ABCDE1234F1Z5',
      dl_no: 'TS/1', opening_balance: -75.5, credit_limit: 50000,
    })).json;
    const dolo = (await source.call('GET', '/api/items?q=Dolo')).json[0];
    const evil = (await source.call('GET', '/api/items?q=Evil')).json[0];
    await source.call('POST', '/api/purchases', {
      supplier_id: supplier.id, bill_no: 'P1', date: '2026-11-01',
      lines: [
        { item_id: dolo.id, batch_no: 'D2', expiry: '2028-01', qty: 10, rate: 20, mrp: 30, sale_rate: 25 },
        { item_id: dolo.id, batch_no: 'D1', expiry: '2027-06', qty: 5, rate: 19.5, mrp: 30, sale_rate: 25 },
        { item_id: evil.id, batch_no: '-B', expiry: '2027-03', qty: 2, rate: 1, mrp: 2 },
      ],
    });
    const d1 = (await source.call('GET', `/api/items/${dolo.id}/batches`)).json.find(b => b.batch_no === 'D1');
    await source.call('POST', '/api/sales', { customer_id: customer.id, date: '2026-12-01', lines: [{ batch_id: d1.id, qty: 5 }] });

    const files = {};
    for (const name of ['items', 'customers', 'suppliers', 'stock']) {
      const res = await source.call('GET', `/api/export/${name}.csv`);
      assert.equal(res.status, 200, name);
      assert.match(res.headers.get('content-disposition'), new RegExp(`attachment; filename="${name}\\.csv"`));
      files[name] = res.text;
    }
    assert.equal(files.items, `${ITEMS}"'=CMD(""x""), Evil",,,,5,0\r\nDolo 650,Micro Labs,15s,3004,12,20\r\nNever Stocked,,,,18,0\r\n`);
    assert.equal(files.customers, `${PARTIES}customer,City Medicals,,"12 Main Road,\nHyderabad",Telangana,36ABCDE1234F1Z5,TS/1,-75.5,50000\r\n`);
    assert.equal(files.suppliers, `${PARTIES}supplier,Acme Pharma,'+91 98765 43210,,,,,300,0\r\n`);
    assert.equal(files.stock, `${STOCK}"'=CMD(""x""), Evil",'-B,2027-03,2,1,2,1\r\nDolo 650,D2,2028-01,10,20,30,25\r\n`);

    const load = async (app, kind, csv) => (await app.call('POST', `/api/import/${kind}`, { csv, confirm: true })).json;
    const early = await load(target, 'stock', files.stock);
    assert.deepEqual([early.valid, early.imported], [0, false]);
    assert.deepEqual([(await load(target, 'items', files.items)).added, (await load(target, 'parties', files.customers)).added,
      (await load(target, 'parties', files.suppliers)).added, (await load(target, 'stock', files.stock)).added], [3, 1, 1, 2]);
    for (const name of ['items', 'customers', 'suppliers', 'stock']) {
      assert.equal((await target.call('GET', `/api/export/${name}.csv`)).text, files[name], name);
    }
    assert.deepEqual((await target.call('GET', '/api/purchases')).json, []);
    assert.equal((await target.call('GET', '/api/reports/dashboard')).json.payable, 300);

    const again = await load(source, 'items', files.items);
    assert.deepEqual([again.added, again.updated, again.imported], [0, 3, true]);
    const kept = (await source.call('GET', `/api/items/${dolo.id}`)).json;
    assert.deepEqual([kept.scheme_qty, kept.scheme_free], [10, 1]);
    assert.equal((await source.call('GET', '/api/export/items.csv')).text, files.items);
  } finally {
    await source.stop();
    await target.stop();
  }
});
