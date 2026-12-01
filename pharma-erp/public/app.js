// Single-page UI. All content is built with DOM nodes (never innerHTML), so
// names typed by users can't inject markup.

const root = document.getElementById('app');

// ── helpers ───────────────────────────────────────────────────────────────
function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value === false || value === null || value === undefined) continue;
    if (key === 'class') el.className = value;
    else if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else if (key.includes('-') || key === 'role' || key === 'list' || key === 'for') el.setAttribute(key, value);
    else el[key] = value;
  }
  el.append(...kids.flat(Infinity).filter(kid => kid !== null && kid !== undefined && kid !== false));
  return el;
}

class ApiError extends Error {}

async function api(method, path, body) {
  let res;
  try {
    res = await fetch(`/api${path}`, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError('Can’t reach the server. Check your connection and try again.');
  }
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && !path.startsWith('/login')) { boot(); throw new ApiError('Sign in to continue.'); }
  if (!res.ok) throw new ApiError(data.error || 'Something went wrong. Try again.');
  return data;
}

const inr = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' });
const money = n => inr.format(n || 0);
const round2 = n => Math.round((n + Number.EPSILON) * 100) / 100;
const todayIso = () => {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
};
const showDate = iso => new Date(`${iso}T00:00:00`).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
const showExpiry = ym => (ym ? `${ym.slice(5)}/${ym.slice(2, 4)}` : '—');
const go = path => { location.hash = `#/${path}`; };
const debounce = (fn, ms = 200) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };

const STATES = ['Andhra Pradesh', 'Arunachal Pradesh', 'Assam', 'Bihar', 'Chhattisgarh', 'Delhi', 'Goa', 'Gujarat',
  'Haryana', 'Himachal Pradesh', 'Jammu and Kashmir', 'Jharkhand', 'Karnataka', 'Kerala', 'Madhya Pradesh',
  'Maharashtra', 'Manipur', 'Meghalaya', 'Mizoram', 'Nagaland', 'Odisha', 'Puducherry', 'Punjab', 'Rajasthan',
  'Sikkim', 'Tamil Nadu', 'Telangana', 'Tripura', 'Uttar Pradesh', 'Uttarakhand', 'West Bengal'];

let uid = 0;
function field(label, control, hint) {
  control.id ||= `f${++uid}`;
  return h('div', { class: 'field' }, h('label', { for: control.id }, label), control, hint && h('small', null, hint));
}

function page(title, { back, action } = {}, ...content) {
  return h('div', null,
    back && h('a', { class: 'back', href: `#/${back[0]}` }, `← ${back[1]}`),
    h('header', { class: 'page-head' }, h('h1', { tabIndex: -1 }, title), action),
    ...content);
}

const link = (label, path, cls = 'btn') => h('a', { class: cls, href: `#/${path}` }, label);

function empty(message, action) {
  return h('div', { class: 'empty panel' }, h('p', null, message), action);
}

function list(rows, render, emptyNode) {
  return rows.length ? h('ul', { class: 'list' }, rows.map(row => h('li', null, render(row)))) : emptyNode;
}

function row(path, title, sub, end, endSub) {
  return h(path ? 'a' : 'div', { class: 'row', href: path ? `#/${path}` : undefined },
    h('div', null, h('strong', null, title), sub && h('small', null, sub)),
    (end || endSub) && h('div', { class: 'end' }, end && h('span', { class: 'num' }, end), endSub && h('div', null, endSub)));
}

// A form that shows server errors in place and disables its button while saving.
function form(submitLabel, onSubmit, ...content) {
  const alert = h('p', { class: 'alert', role: 'alert', hidden: true });
  const button = h('button', { class: 'btn primary block', type: 'submit' }, submitLabel);
  const el = h('form', {
    noValidate: true,
    onsubmit: async event => {
      event.preventDefault();
      alert.hidden = true;
      button.disabled = true;
      try {
        await onSubmit(Object.fromEntries(new FormData(el)));
      } catch (err) {
        alert.textContent = err instanceof ApiError ? err.message : 'Something went wrong. Try again.';
        alert.hidden = false;
        alert.scrollIntoView({ block: 'nearest' });
        if (!(err instanceof ApiError)) console.error(err);
      } finally {
        button.disabled = false;
      }
    },
  }, ...content, alert, button);
  // A stale error shouldn't linger once the user starts fixing things.
  const clear = event => { if (event.target !== button) alert.hidden = true; };
  el.addEventListener('input', clear);
  el.addEventListener('click', clear);
  return el;
}

const input = (name, props = {}) => h('input', { name, autocomplete: 'off', ...props });
const numberInput = (name, props = {}) => input(name, { type: 'number', inputMode: 'decimal', min: 0, step: 'any', ...props });
const stateInput = value => h('input', { name: 'state', value: value ?? '', list: 'states', autocomplete: 'off' });
const statesList = () => h('datalist', { id: 'states' }, STATES.map(s => h('option', { value: s })));

// Search-as-you-type chooser for parties and items.
function picker({ label, placeholder, search, onPick, emptyHint }) {
  const box = input('', { type: 'search', placeholder });
  const results = h('div', { class: 'results', role: 'list' });
  let seq = 0;
  const run = async () => {
    const mine = ++seq;
    const rows = await search(box.value.trim()).catch(() => []);
    if (mine !== seq) return;
    results.replaceChildren(...rows.map(r => h('button', { type: 'button', class: 'result', onclick: () => onPick(r.value) },
      h('span', null, r.label), r.sub && h('small', null, r.sub))));
    if (!rows.length) results.append(h('small', null, emptyHint));
  };
  box.addEventListener('input', debounce(run));
  box.addEventListener('focus', run);
  box.addEventListener('keydown', e => { if (e.key === 'Enter') e.preventDefault(); });
  return field(label, box).appendChild(results).parentElement;
}

function chosen(label, textValue, onChange) {
  return h('div', { class: 'field' }, h('span', { class: 'label' }, label),
    h('div', { class: 'chosen' }, h('span', null, textValue),
      h('button', { type: 'button', class: 'btn quiet', onclick: onChange }, 'Change')));
}

// ── auth ──────────────────────────────────────────────────────────────────
function authScreen(session) {
  const first = !session.setup;
  const content = first
    ? [
      h('h1', null, 'Set up Pharma ERP'),
      h('p', { class: 'muted' }, 'Enter your business details and choose a password. Anyone opening this app will need it.'),
      form('Create account', async data => {
        if (data.password !== data.confirm) throw new ApiError('The two passwords don’t match.');
        await api('POST', '/setup', { password: data.password, company: data });
        location.hash = '#/';
        boot();
      },
      field('Business name', input('name', { required: true, autocomplete: 'organization' })),
      field('State', stateInput(''), 'Decides whether a bill is charged CGST + SGST or IGST.'), statesList(),
      field('Password', input('password', { type: 'password', autocomplete: 'new-password' }), 'At least 8 characters.'),
      field('Confirm password', input('confirm', { type: 'password', autocomplete: 'new-password' }))),
    ]
    : [
      h('h1', null, 'Pharma ERP'),
      h('p', { class: 'muted' }, 'Sign in to continue.'),
      form('Sign in', async data => {
        await api('POST', '/login', { password: data.password });
        boot();
      }, field('Password', input('password', { type: 'password', autocomplete: 'current-password' }))),
    ];
  root.replaceChildren(h('div', { class: 'auth' }, ...content));
}

// ── views ─────────────────────────────────────────────────────────────────
async function home() {
  const [d, company] = await Promise.all([api('GET', '/reports/dashboard'), api('GET', '/company')]);
  const stat = (label, value, path) => h('a', { class: 'stat', href: `#/${path}` }, h('span', null, label), h('b', null, value));
  return page(company.name || 'Home', { action: link('New sale', 'sales/new', 'btn primary') },
    h('div', { class: 'stats' },
      stat('Sales today', money(d.salesToday), 'sales'),
      stat('Sales this month', money(d.salesMonth), 'sales'),
      stat('Stock value', money(d.stockValue), 'stock'),
      stat('Customers owe you', money(d.receivable), 'outstanding/customer'),
      stat('You owe suppliers', money(d.payable), 'outstanding/supplier'),
      stat('Expiring in 90 days', `${d.expiringSoon} batches`, 'expiry')),
    d.expired > 0 && h('p', { class: 'alert', style: 'margin-top:16px' },
      `${d.expired} expired ${d.expired === 1 ? 'batch is' : 'batches are'} still in stock. `, h('a', { href: '#/expiry' }, 'Review expiry')),
    h('div', { class: 'actions' },
      link('Add purchase', 'purchases/new'), link('Record receipt', 'payments/new?type=customer'), link('Add item', 'items/new')));
}

async function salesList() {
  const sales = await api('GET', '/sales');
  return page('Sales', { action: link('New sale', 'sales/new', 'btn primary') },
    list(sales, s => row(`sales/${s.id}`, s.party, `${s.invoice_no} · ${showDate(s.date)}`, money(s.total)),
      empty('No sales yet. Your invoices will appear here.', link('Create first sale', 'sales/new', 'btn primary'))));
}

async function purchasesList() {
  const purchases = await api('GET', '/purchases');
  return page('Purchases', { action: link('Add purchase', 'purchases/new', 'btn primary') },
    list(purchases, p => row(`purchases/${p.id}`, p.party, `Bill ${p.bill_no} · ${showDate(p.date)}`, money(p.total)),
      empty('No purchases yet. Add a supplier bill to bring stock in.', link('Add first purchase', 'purchases/new', 'btn primary'))));
}

const searchParties = type => async q => (await api('GET', `/parties?type=${type}&q=${encodeURIComponent(q)}`))
  .map(p => ({ value: p, label: p.name, sub: p.state || undefined }));
const searchItems = async q => (await api('GET', `/items?q=${encodeURIComponent(q)}`))
  .map(i => ({ value: i, label: i.name, sub: `${i.pack ? `${i.pack} · ` : ''}Stock ${i.stock}` }));

// Shared shell for the sale and purchase entry screens.
function billForm({ title, back, partyType, partyLabel, extraFields, lineEditor, lineSummary, lineAmounts, submitLabel, submit }) {
  const state = { party: null, item: null, lines: [] };
  const partySlot = h('div');
  const editorSlot = h('div', { class: 'stack' });
  const linesSlot = h('div');

  const drawParty = () => partySlot.replaceChildren(state.party
    ? chosen(partyLabel, state.party.name, () => { state.party = null; drawParty(); })
    : picker({
      label: partyLabel, placeholder: 'Search by name', search: searchParties(partyType),
      onPick: p => { state.party = p; drawParty(); },
      emptyHint: h('span', null, `No ${partyType}s match. `, h('a', { href: `#/parties/new?type=${partyType}` }, `Add a ${partyType}`)),
    }));

  const drawEditor = async () => {
    if (!state.item) {
      editorSlot.replaceChildren(picker({
        label: 'Add item', placeholder: 'Search item name', search: searchItems,
        onPick: i => { state.item = i; drawEditor(); },
        emptyHint: h('span', null, 'No items match. ', h('a', { href: '#/items/new' }, 'Add an item')),
      }));
      return;
    }
    const item = state.item;
    const done = line => { if (line) state.lines.push({ item, ...line }); state.item = null; drawEditor(); drawLines(); };
    editorSlot.replaceChildren(h('p', { class: 'muted' }, 'Loading…'));
    editorSlot.replaceChildren(
      chosen('Item', item.name, () => done(null)),
      ...(await lineEditor(item, done)));
  };

  const drawLines = () => {
    const totals = state.lines.reduce((t, line) => {
      const a = lineAmounts(line);
      return { taxable: round2(t.taxable + a.taxable), tax: round2(t.tax + a.tax) };
    }, { taxable: 0, tax: 0 });
    linesSlot.replaceChildren(
      h('h2', null, state.lines.length ? `Lines (${state.lines.length})` : 'Lines'),
      list(state.lines, line => h('div', { class: 'row' },
        h('div', null, h('strong', null, line.item.name), h('small', null, lineSummary(line))),
        h('div', { class: 'end' }, h('span', { class: 'num' }, money(lineAmounts(line).taxable)),
          h('div', null, h('button', {
            type: 'button', class: 'btn quiet danger', 'aria-label': `Remove ${line.item.name}`,
            onclick: () => { state.lines.splice(state.lines.indexOf(line), 1); drawLines(); },
          }, 'Remove')))),
      h('p', { class: 'muted' }, 'No lines yet. Search for an item above to add one.')),
      state.lines.length > 0 && h('div', { class: 'totals' },
        h('div', null, h('span', null, 'Taxable'), h('span', { class: 'num' }, money(totals.taxable))),
        h('div', null, h('span', null, 'GST'), h('span', { class: 'num' }, money(totals.tax))),
        h('div', { class: 'grand' }, h('span', null, 'Total'), h('span', { class: 'num' }, money(round2(totals.taxable + totals.tax))))));
  };

  drawParty(); drawEditor(); drawLines();
  return page(title, { back },
    form(submitLabel, async data => {
      if (!state.party) throw new ApiError(`Choose a ${partyType} first.`);
      if (!state.lines.length) throw new ApiError('Add at least one line.');
      await submit(state, data);
    },
    partySlot, ...extraFields,
    h('div', { class: 'panel stack' }, editorSlot),
    linesSlot));
}

// Line fields are not part of the outer <form> submit, so they are read here.
function lineFields(fields, addLabel, build) {
  const alert = h('p', { class: 'alert', role: 'alert', hidden: true });
  const values = () => Object.fromEntries(Object.entries(fields).map(([k, el]) => [k, el.value]));
  const add = () => {
    try {
      alert.hidden = true;
      build(values());
    } catch (err) {
      alert.textContent = err.message;
      alert.hidden = false;
    }
  };
  for (const el of Object.values(fields)) {
    el.removeAttribute('name');
    el.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); add(); } });
  }
  return { alert, button: h('button', { type: 'button', class: 'btn', onclick: add }, addLabel) };
}

const need = (value, message, { integer = false, min = 0 } = {}) => {
  const n = Number(value);
  if (value === '' || !Number.isFinite(n) || n < min || (integer && !Number.isInteger(n))) throw new Error(message);
  return n;
};

function saleForm() {
  return billForm({
    title: 'New sale', back: ['sales', 'Sales'], partyType: 'customer', partyLabel: 'Customer',
    extraFields: [field('Invoice date', input('date', { type: 'date', value: todayIso(), required: true }))],
    submitLabel: 'Save sale',
    async lineEditor(item, done) {
      const batches = await api('GET', `/items/${item.id}/batches`);
      if (!batches.length) {
        return [h('p', { class: 'alert' }, `${item.name} is out of stock. Add a purchase to bring it in.`)];
      }
      const batch = h('select', null, batches.map(b => h('option', { value: b.id },
        `${b.batch_no} · exp ${showExpiry(b.expiry)} · ${b.qty} in stock`)));
      const f = {
        batch, qty: numberInput('', { step: 1, inputMode: 'numeric' }), free: numberInput('', { step: 1, inputMode: 'numeric', value: 0 }),
        rate: numberInput('', { value: batches[0].sale_rate }), disc: numberInput('', { value: 0, max: 100 }),
      };
      batch.addEventListener('change', () => { f.rate.value = batches.find(b => b.id === Number(batch.value)).sale_rate; });
      const { alert, button } = lineFields(f, 'Add line', v => {
        const b = batches.find(x => x.id === Number(v.batch));
        const qty = need(v.qty, 'Enter a whole-number quantity.', { integer: true });
        const free = need(v.free || 0, 'Free quantity must be a whole number.', { integer: true });
        if (qty + free < 1) throw new Error('Enter a quantity.');
        if (qty + free > b.qty) throw new Error(`Only ${b.qty} in stock for batch ${b.batch_no}.`);
        done({ batch: b, qty, free, rate: need(v.rate, 'Enter a rate.'), disc: need(v.disc || 0, 'Discount must be 0–100.') });
      });
      setTimeout(() => f.qty.focus());
      return [
        field('Batch', batch, 'Earliest expiry is listed first.'),
        h('div', { class: 'grid2 wide' },
          field('Quantity', f.qty), field('Free', f.free), field('Rate (₹)', f.rate), field('Discount %', f.disc)),
        h('small', null, `MRP ${money(batches[0].mrp)} · GST ${item.gst_rate}%`), alert, button,
      ];
    },
    lineSummary: l => `${l.batch.batch_no} · exp ${showExpiry(l.batch.expiry)} · ${l.qty}${l.free ? ` + ${l.free} free` : ''} × ${money(l.rate)}${l.disc ? ` − ${l.disc}%` : ''}`,
    lineAmounts(l) {
      const taxable = round2(l.qty * l.rate * (1 - l.disc / 100));
      return { taxable, tax: round2(taxable * l.item.gst_rate / 100) };
    },
    async submit(state, data) {
      const sale = await api('POST', '/sales', {
        customer_id: state.party.id, date: data.date,
        lines: state.lines.map(l => ({ batch_id: l.batch.id, qty: l.qty, free: l.free, rate: l.rate, disc: l.disc })),
      });
      go(`sales/${sale.id}`);
    },
  });
}

function purchaseForm() {
  return billForm({
    title: 'Add purchase', back: ['purchases', 'Purchases'], partyType: 'supplier', partyLabel: 'Supplier',
    extraFields: [h('div', { class: 'grid2' },
      field('Supplier bill no.', input('bill_no', { required: true })),
      field('Bill date', input('date', { type: 'date', value: todayIso(), required: true })))],
    submitLabel: 'Save purchase',
    async lineEditor(item, done) {
      const f = {
        batch_no: input('', { autocapitalize: 'characters' }), expiry: input('', { type: 'month' }),
        qty: numberInput('', { step: 1, inputMode: 'numeric' }), free: numberInput('', { step: 1, inputMode: 'numeric', value: 0 }),
        rate: numberInput(''), mrp: numberInput(''), sale_rate: numberInput(''),
      };
      const { alert, button } = lineFields(f, 'Add line', v => {
        if (!v.batch_no.trim()) throw new Error('Enter the batch number.');
        if (!/^\d{4}-\d{2}$/.test(v.expiry)) throw new Error('Choose the expiry month.');
        const qty = need(v.qty, 'Enter a whole-number quantity.', { integer: true });
        const free = need(v.free || 0, 'Free quantity must be a whole number.', { integer: true });
        if (qty + free < 1) throw new Error('Enter a quantity.');
        const rate = need(v.rate, 'Enter the purchase rate.');
        done({
          batch_no: v.batch_no.trim(), expiry: v.expiry, qty, free, rate,
          mrp: need(v.mrp, 'Enter the MRP.'), sale_rate: v.sale_rate === '' ? rate : need(v.sale_rate, 'Sale rate must be a number.'),
        });
      });
      setTimeout(() => f.batch_no.focus());
      return [
        h('div', { class: 'grid2' }, field('Batch no.', f.batch_no), field('Expiry', f.expiry)),
        h('div', { class: 'grid2 wide' },
          field('Quantity', f.qty), field('Free', f.free), field('Purchase rate (₹)', f.rate), field('MRP (₹)', f.mrp)),
        field('Sale rate (₹)', f.sale_rate, 'Your selling price to customers. Leave blank to use the purchase rate.'),
        h('small', null, `GST ${item.gst_rate}%`), alert, button,
      ];
    },
    lineSummary: l => `${l.batch_no} · exp ${showExpiry(l.expiry)} · ${l.qty}${l.free ? ` + ${l.free} free` : ''} × ${money(l.rate)}`,
    lineAmounts(l) {
      const taxable = round2(l.qty * l.rate);
      return { taxable, tax: round2(taxable * l.item.gst_rate / 100) };
    },
    async submit(state, data) {
      const purchase = await api('POST', '/purchases', {
        supplier_id: state.party.id, bill_no: data.bill_no, date: data.date,
        lines: state.lines.map(({ item, ...l }) => ({ item_id: item.id, ...l })),
      });
      go(`purchases/${purchase.id}`);
    },
  });
}

function partyBlock(heading, p) {
  return h('div', { class: 'panel' }, h('small', null, heading), h('strong', { style: 'display:block' }, p.name || '—'),
    [p.address, p.state, p.phone && `Phone ${p.phone}`, p.gstin && `GSTIN ${p.gstin}`, p.dl_no && `DL ${p.dl_no}`]
      .filter(Boolean).map(line => h('div', null, h('small', null, line))));
}

async function billView(kind, id) {
  const sale = kind === 'sales';
  const [doc, company] = await Promise.all([api('GET', `/${kind}/${id}`), api('GET', '/company')]);
  const th = (label, num) => h('th', { class: num && 'num', scope: 'col' }, label);
  const td = (value, num) => h('td', { class: num && 'num' }, value);
  const taxRows = !sale
    ? [['GST', doc.tax]]
    : doc.interstate ? [['IGST', doc.tax]] : [['CGST', round2(doc.tax / 2)], ['SGST', round2(doc.tax - round2(doc.tax / 2))]];
  return page(sale ? `Invoice ${doc.invoice_no}` : `Purchase bill ${doc.bill_no}`, { back: [kind, sale ? 'Sales' : 'Purchases'] },
    h('p', { class: 'muted' }, showDate(doc.date)),
    h('div', { class: 'doc-head' },
      partyBlock(sale ? 'Sold by' : 'Supplier', sale ? company : doc.party),
      partyBlock(sale ? 'Billed to' : 'Received by', sale ? doc.party : company)),
    h('div', { class: 'scroll' }, h('table', null,
      h('thead', null, h('tr', null, th('Item'), th('Batch'), th('Exp'), th('Qty', true), th('Free', true),
        th('Rate', true), sale && th('Disc %', true), th('GST %', true), th('Taxable', true))),
      h('tbody', null, doc.lines.map(l => h('tr', null,
        td(h('span', null, l.item, l.hsn && h('small', null, ` HSN ${l.hsn}`))), td(l.batch_no), td(showExpiry(l.expiry)),
        td(String(l.qty), true), td(String(l.free), true), td(money(l.rate), true), sale && td(String(l.disc), true),
        td(String(l.gst_rate), true), td(money(l.taxable), true)))))),
    h('div', { class: 'totals' },
      h('div', null, h('span', null, 'Taxable'), h('span', { class: 'num' }, money(doc.taxable))),
      taxRows.map(([label, value]) => h('div', null, h('span', null, label), h('span', { class: 'num' }, money(value)))),
      h('div', { class: 'grand' }, h('span', null, 'Total'), h('span', { class: 'num' }, money(doc.total)))),
    h('div', { class: 'actions' },
      h('button', { class: 'btn', type: 'button', onclick: () => window.print() }, 'Print'),
      link(sale ? 'Record receipt' : 'Record payment', `payments/new?party=${doc.party.id}`),
      link('View ledger', `parties/${doc.party.id}`)));
}

function searchList(title, opts, load, render, emptyNode) {
  const slot = h('div');
  const draw = async q => {
    const rows = await load(q);
    slot.replaceChildren(list(rows, render, q ? h('p', { class: 'muted pad' }, `Nothing matches “${q}”.`) : emptyNode));
  };
  const box = input('', { type: 'search', placeholder: 'Search', 'aria-label': `Search ${title.toLowerCase()}` });
  box.addEventListener('input', debounce(() => draw(box.value.trim())));
  return draw('').then(() => page(title, opts, h('div', { style: 'margin-bottom:12px' }, box), slot));
}

function expiryTag(ym) {
  const now = new Date();
  const current = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  if (!ym) return null;
  if (ym < current) return h('span', { class: 'tag danger' }, 'Expired');
  const months = (Number(ym.slice(0, 4)) - now.getFullYear()) * 12 + Number(ym.slice(5)) - (now.getMonth() + 1);
  return months <= 3 ? h('span', { class: 'tag warn' }, `Exp ${showExpiry(ym)}`) : h('small', null, `Exp ${showExpiry(ym)}`);
}

function stock() {
  return searchList('Stock', { action: link('Add item', 'items/new') },
    q => api('GET', `/reports/stock?q=${encodeURIComponent(q)}`),
    i => row(`items/${i.id}`, i.name, [i.manufacturer, i.pack].filter(Boolean).join(' · '),
      `${i.stock} in stock`, i.stock > 0 && expiryTag(i.next_expiry)),
    empty('No items yet. Add your first item, then a purchase to bring stock in.', link('Add first item', 'items/new', 'btn primary')));
}

async function itemView(id) {
  const [item, batches] = await Promise.all([api('GET', `/items/${id}`), api('GET', `/items/${id}/batches`)]);
  return page(item.name, { back: ['stock', 'Stock'], action: link('Edit item', `items/${id}/edit`) },
    h('p', { class: 'muted' }, [item.manufacturer, item.pack, item.hsn && `HSN ${item.hsn}`, `GST ${item.gst_rate}%`].filter(Boolean).join(' · ')),
    h('h2', null, 'Batches in stock'),
    list(batches, b => row(null, `Batch ${b.batch_no}`, `MRP ${money(b.mrp)} · Sale ${money(b.sale_rate)} · Cost ${money(b.purchase_rate)}`,
      `${b.qty}`, expiryTag(b.expiry)),
    empty('This item is out of stock.', link('Add purchase', 'purchases/new', 'btn primary'))));
}

async function itemForm(id) {
  const item = id ? await api('GET', `/items/${id}`) : {};
  return page(id ? 'Edit item' : 'Add item', { back: id ? [`items/${id}`, item.name] : ['stock', 'Stock'] },
    form(id ? 'Save item' : 'Add item', async data => {
      const saved = await api(id ? 'PUT' : 'POST', id ? `/items/${id}` : '/items', data);
      go(`items/${saved.id}`);
    },
    field('Item name', input('name', { value: item.name ?? '', required: true }), 'Include strength, e.g. “Paracetamol 500 mg”.'),
    field('Manufacturer', input('manufacturer', { value: item.manufacturer ?? '' })),
    h('div', { class: 'grid2' },
      field('Pack', input('pack', { value: item.pack ?? '' }), 'e.g. 10×10'),
      field('HSN code', input('hsn', { value: item.hsn ?? '', inputMode: 'numeric' }))),
    field('GST %', h('select', { name: 'gst_rate' }, [0, 5, 12, 18, 28].map(r =>
      h('option', { value: r, selected: r === (item.gst_rate ?? 12) }, `${r}%`))))));
}

const plural = { customer: 'Customers', supplier: 'Suppliers' };

function parties(type) {
  return searchList(plural[type], { back: ['more', 'More'], action: link(`Add ${type}`, `parties/new?type=${type}`, 'btn primary') },
    q => api('GET', `/parties?type=${type}&q=${encodeURIComponent(q)}`),
    p => row(`parties/${p.id}`, p.name, [p.phone, p.state].filter(Boolean).join(' · '), money(p.balance), h('small', null, 'Balance')),
    empty(`No ${type}s yet.`, link(`Add first ${type}`, `parties/new?type=${type}`, 'btn primary')));
}

async function outstanding(type) {
  const rows = await api('GET', `/reports/outstanding?type=${type}`);
  const total = round2(rows.reduce((s, p) => s + p.balance, 0));
  return page(type === 'customer' ? 'Customers owe you' : 'You owe suppliers', { back: ['', 'Home'] },
    h('p', { class: 'muted' }, `Total ${money(total)}`),
    list(rows, p => row(`parties/${p.id}`, p.name, p.phone, money(p.balance)),
      empty('Nothing outstanding.')));
}

async function partyView(id) {
  const { party, opening, entries, balance } = await api('GET', `/parties/${id}/ledger`);
  const customer = party.type === 'customer';
  const cell = (value, num) => h('td', { class: num && 'num' }, value);
  return page(party.name, { back: [`parties/${party.type}`, plural[party.type]], action: link('Edit', `parties/${id}/edit`) },
    h('div', { class: 'stats' }, h('div', { class: 'stat' },
      h('span', null, customer ? 'Owes you' : 'You owe'), h('b', null, money(balance)))),
    h('div', { class: 'actions' },
      link(customer ? 'Record receipt' : 'Record payment', `payments/new?party=${id}`, 'btn primary'),
      customer ? link('New sale', 'sales/new') : link('Add purchase', 'purchases/new')),
    h('h2', null, 'Ledger'),
    h('div', { class: 'scroll' }, h('table', null,
      h('thead', null, h('tr', null, h('th', { scope: 'col' }, 'Date'), h('th', { scope: 'col' }, 'Details'),
        h('th', { class: 'num', scope: 'col' }, customer ? 'Billed' : 'Purchased'),
        h('th', { class: 'num', scope: 'col' }, customer ? 'Received' : 'Paid'), h('th', { class: 'num', scope: 'col' }, 'Balance'))),
      h('tbody', null,
        h('tr', null, cell(''), cell('Opening balance'), cell(''), cell(''), cell(money(opening), true)),
        entries.map(e => h('tr', null, cell(h('span', { class: 'num' }, showDate(e.date))),
          cell(e.link ? h('a', { href: `#/${e.link}` }, e.detail) : e.detail),
          cell(e.debit ? money(e.debit) : '', true), cell(e.credit ? money(e.credit) : '', true), cell(money(e.balance), true)))))));
}

async function partyForm(id, query) {
  const party = id ? await api('GET', `/parties/${id}`) : { type: query.get('type') === 'supplier' ? 'supplier' : 'customer' };
  const { type } = party;
  return page(id ? `Edit ${type}` : `Add ${type}`, { back: id ? [`parties/${id}`, party.name] : [`parties/${type}`, plural[type]] },
    form(id ? `Save ${type}` : `Add ${type}`, async data => {
      const saved = await api(id ? 'PUT' : 'POST', id ? `/parties/${id}` : '/parties', { ...data, type });
      go(`parties/${saved.id}`);
    },
    field('Name', input('name', { value: party.name ?? '', required: true })),
    field('Phone', input('phone', { value: party.phone ?? '', type: 'tel', inputMode: 'tel' })),
    field('Address', h('textarea', { name: 'address', value: party.address ?? '' })),
    field('State', stateInput(party.state), 'A different state from yours is billed with IGST.'), statesList(),
    h('div', { class: 'grid2' },
      field('GSTIN', input('gstin', { value: party.gstin ?? '', autocapitalize: 'characters' })),
      field('Drug licence no.', input('dl_no', { value: party.dl_no ?? '' }))),
    field('Opening balance (₹)', numberInput('opening_balance', { value: party.opening_balance ?? 0, min: null }),
      type === 'customer' ? 'What they already owed you before you started using this app.' : 'What you already owed them before you started using this app.')));
}

async function paymentForm(query) {
  let party = query.get('party') ? await api('GET', `/parties/${query.get('party')}`) : null;
  const type = party?.type ?? (query.get('type') === 'supplier' ? 'supplier' : 'customer');
  const receipt = type === 'customer';
  const slot = h('div');
  const draw = () => slot.replaceChildren(party
    ? chosen(receipt ? 'Received from' : 'Paid to', party.name, () => { party = null; draw(); })
    : picker({
      label: receipt ? 'Received from' : 'Paid to', placeholder: 'Search by name', search: searchParties(type),
      onPick: p => { party = p; draw(); }, emptyHint: `No ${type}s match.`,
    }));
  draw();
  return page(receipt ? 'Record receipt' : 'Record payment', { back: party ? [`parties/${party.id}`, party.name] : ['more', 'More'] },
    form(receipt ? 'Save receipt' : 'Save payment', async data => {
      if (!party) throw new ApiError(`Choose a ${type} first.`);
      await api('POST', '/payments', { ...data, party_id: party.id });
      go(`parties/${party.id}`);
    },
    slot,
    h('div', { class: 'grid2' },
      field('Amount (₹)', numberInput('amount', { required: true })),
      field('Date', input('date', { type: 'date', value: todayIso(), required: true }))),
    field('Mode', h('select', { name: 'mode' },
      [['cash', 'Cash'], ['upi', 'UPI'], ['bank', 'Bank transfer'], ['cheque', 'Cheque']].map(([v, l]) => h('option', { value: v }, l)))),
    field('Note', input('note', { placeholder: 'Cheque no., reference…' }))));
}

async function expiry() {
  const batches = await api('GET', '/reports/expiry?days=90');
  return page('Expiry', { back: ['', 'Home'] },
    h('p', { class: 'muted' }, 'Batches in stock that have expired or expire within 90 days.'),
    list(batches, b => row(null, b.item, `Batch ${b.batch_no} · ${b.qty} in stock · value ${money(b.value)}`,
      null, b.expired ? h('span', { class: 'tag danger' }, `Expired ${showExpiry(b.expiry)}`) : h('span', { class: 'tag warn' }, `Exp ${showExpiry(b.expiry)}`)),
    empty('Nothing is expiring in the next 90 days.')));
}

async function settings() {
  const company = await api('GET', '/company');
  const saved = h('p', { class: 'muted', role: 'status', hidden: true }, 'Saved.');
  return page('Business details', { back: ['more', 'More'] },
    form('Save details', async data => { await api('PUT', '/company', data); saved.hidden = false; },
      field('Business name', input('name', { value: company.name, required: true })),
      field('Address', h('textarea', { name: 'address', value: company.address })),
      field('State', stateInput(company.state)), statesList(),
      field('Phone', input('phone', { value: company.phone, type: 'tel', inputMode: 'tel' })),
      h('div', { class: 'grid2' },
        field('GSTIN', input('gstin', { value: company.gstin, autocapitalize: 'characters' })),
        field('Drug licence no.', input('dl_no', { value: company.dl_no }))),
      saved));
}

function more() {
  return page('More', {},
    h('ul', { class: 'list' }, [
      ['parties/customer', 'Customers', 'Ledgers and balances'],
      ['parties/supplier', 'Suppliers', 'Ledgers and balances'],
      ['payments/new?type=customer', 'Record receipt', 'Money received from a customer'],
      ['payments/new?type=supplier', 'Record payment', 'Money paid to a supplier'],
      ['outstanding/customer', 'Customers owe you', 'Outstanding receivables'],
      ['outstanding/supplier', 'You owe suppliers', 'Outstanding payables'],
      ['expiry', 'Expiry', 'Expired and near-expiry batches'],
      ['settings', 'Business details', 'Name, address, GSTIN, licence'],
    ].map(([path, title, sub]) => h('li', null, row(path, title, sub)))),
    h('div', { class: 'actions' }, h('button', {
      class: 'btn', type: 'button',
      onclick: async () => { await api('POST', '/logout', {}); boot(); },
    }, 'Sign out')));
}

// ── router ────────────────────────────────────────────────────────────────
const routes = [
  [/^$/, home, 'home'],
  [/^sales$/, salesList, 'sales'], [/^sales\/new$/, saleForm, 'sales'], [/^sales\/(\d+)$/, id => billView('sales', id), 'sales'],
  [/^purchases$/, purchasesList, 'purchases'], [/^purchases\/new$/, purchaseForm, 'purchases'],
  [/^purchases\/(\d+)$/, id => billView('purchases', id), 'purchases'],
  [/^stock$/, stock, 'stock'], [/^items\/new$/, () => itemForm(), 'stock'],
  [/^items\/(\d+)$/, itemView, 'stock'], [/^items\/(\d+)\/edit$/, itemForm, 'stock'],
  [/^more$/, more, 'more'], [/^parties\/(customer|supplier)$/, parties, 'more'],
  [/^parties\/new$/, q => partyForm(null, q), 'more'], [/^parties\/(\d+)$/, partyView, 'more'],
  [/^parties\/(\d+)\/edit$/, partyForm, 'more'], [/^payments\/new$/, paymentForm, 'more'],
  [/^outstanding\/(customer|supplier)$/, outstanding, 'home'], [/^expiry$/, expiry, 'home'], [/^settings$/, settings, 'more'],
];

const TABS = [['', 'Home', 'home'], ['sales', 'Sales', 'sales'], ['purchases', 'Purchases', 'purchases'], ['stock', 'Stock', 'stock'], ['more', 'More', 'more']];
let main = null;
let nav = null;
let renderSeq = 0;

async function render() {
  if (!main) return;
  const mine = ++renderSeq;
  const [pathPart, queryPart = ''] = location.hash.replace(/^#\/?/, '').split('?');
  const query = new URLSearchParams(queryPart);
  let view;
  let tab = 'home';
  try {
    const route = routes.find(([regex]) => regex.test(pathPart));
    if (!route) {
      view = page('Page not found', {}, empty('That page doesn’t exist.', link('Go to home', '', 'btn primary')));
    } else {
      tab = route[2];
      view = await route[1](...pathPart.match(route[0]).slice(1), query);
    }
  } catch (err) {
    if (!(err instanceof ApiError)) console.error(err);
    view = page('Couldn’t load this page', {},
      empty(err instanceof ApiError ? err.message : 'Something went wrong.',
        h('button', { class: 'btn primary', type: 'button', onclick: render }, 'Try again')));
  }
  if (mine !== renderSeq || !main) return;
  for (const a of nav.querySelectorAll('a')) {
    if (a.dataset.tab === tab) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  }
  main.replaceChildren(view);
  window.scrollTo(0, 0);
}

async function boot() {
  main = null;
  let session;
  try {
    session = await api('GET', '/session');
  } catch (err) {
    root.replaceChildren(h('div', { class: 'auth' }, h('p', { class: 'alert' }, err.message),
      h('button', { class: 'btn primary', type: 'button', onclick: boot }, 'Try again')));
    return;
  }
  if (!session.signedIn) return authScreen(session);
  main = h('main');
  nav = h('nav', { class: 'tabs', 'aria-label': 'Main' }, h('span', { class: 'brand' }, 'Pharma ERP'),
    TABS.map(([path, label, tab]) => { const a = h('a', { href: `#/${path}` }, label); a.dataset.tab = tab; return a; }));
  root.replaceChildren(h('div', { class: 'shell' }, nav, main));
  render();
}

window.addEventListener('hashchange', render);
boot();
