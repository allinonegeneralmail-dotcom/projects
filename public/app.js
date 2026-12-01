// Single-page UI. All content is built with DOM nodes (never innerHTML), so
// names typed by users can't inject markup.

const root = document.getElementById('app');
let me = null; // signed-in user: { id, username, name, role }
const isAdmin = () => me?.role === 'admin';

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
const count = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const round2 = n => Math.round((n + Number.EPSILON) * 100) / 100;
const todayIso = () => {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
};
const showDate = iso => new Date(`${iso}T00:00:00`).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
const showExpiry = ym => (ym ? `${ym.slice(5)}/${ym.slice(2, 4)}` : '—');
const go = path => { location.hash = `#/${path}`; };
// A random id sent with each save, so a retry after a dropped connection is
// recognised by the server instead of being entered twice.
const newRef = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');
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
  let busy = false;
  const el = h('form', {
    noValidate: true,
    onsubmit: async event => {
      event.preventDefault();
      if (busy) return;
      alert.hidden = true;
      // Not `disabled`: that would throw keyboard focus off the button.
      busy = true;
      button.setAttribute('aria-disabled', 'true');
      try {
        await onSubmit(Object.fromEntries(new FormData(el)));
      } catch (err) {
        alert.textContent = err instanceof ApiError ? err.message : 'Something went wrong. Try again.';
        alert.hidden = false;
        alert.scrollIntoView({ block: 'nearest' });
        if (!(err instanceof ApiError)) console.error(err);
      } finally {
        busy = false;
        button.removeAttribute('aria-disabled');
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
const stateInput = value => h('select', { name: 'state' },
  h('option', { value: '' }, 'Choose a state'),
  [...new Set([...STATES, value].filter(Boolean))].map(st => h('option', { value: st, selected: st === value }, st)));
const statesList = () => null;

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
        await api('POST', '/setup', { password: data.password, username: data.username, name: data.owner, setup_code: data.setup_code, company: data });
        location.hash = '#/';
        boot();
      },
      session.needsSetupCode && field('Setup code', input('setup_code', { inputMode: 'numeric', autocomplete: 'off' }),
        'The 6-digit code shown in the Pharma ERP window on the computer running the app.'),
      field('Business name', input('name', { required: true, autocomplete: 'organization' })),
      field('State', stateInput(''), 'Needed: it decides whether a bill is charged CGST + SGST or IGST.'), statesList(),
      field('Your name', input('owner', { autocomplete: 'name' })),
      field('Username', input('username', { value: 'admin', autocomplete: 'username', autocapitalize: 'none' }), 'You sign in with this.'),
      field('Password', input('password', { type: 'password', autocomplete: 'new-password' }), 'At least 8 characters.'),
      field('Confirm password', input('confirm', { type: 'password', autocomplete: 'new-password' }))),
    ]
    : [
      h('h1', null, 'Pharma ERP'),
      h('p', { class: 'muted' }, 'Sign in to continue.'),
      form('Sign in', async data => {
        await api('POST', '/login', { username: data.username, password: data.password });
        boot();
      }, field('Username', input('username', { autocomplete: 'username', autocapitalize: 'none' })),
      field('Password', input('password', { type: 'password', autocomplete: 'current-password' }))),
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
      stat('Expiring in 90 days', count(d.expiringSoon, 'batch', 'batches'), 'expiry'),
      stat('Low stock', count(d.lowStock, 'item'), 'low-stock')),
    d.expired > 0 && h('p', { class: 'alert', style: 'margin-top:16px' },
      `${d.expired} expired ${d.expired === 1 ? 'batch is' : 'batches are'} still in stock. `, h('a', { href: '#/expiry' }, 'Review expiry')),
    h('div', { class: 'actions' },
      link('Take order', 'orders/new'),
      link('Add purchase', 'purchases/new'), link('Record receipt', 'payments/new?type=customer'), link('Add item', 'items/new')));
}

async function salesList() {
  const sales = await api('GET', '/sales');
  return page('Sales', { action: link('New sale', 'sales/new', 'btn primary') },
    list(sales, s => row(`sales/${s.id}`, s.party, `${s.invoice_no} · ${showDate(s.date)}`, money(s.total), s.cancelled ? cancelledTag() : null),
      empty('No sales yet. Your invoices will appear here.', link('Create first sale', 'sales/new', 'btn primary'))));
}

async function purchasesList() {
  const purchases = await api('GET', '/purchases');
  return page('Purchases', { action: link('Add purchase', 'purchases/new', 'btn primary') },
    list(purchases, p => row(`purchases/${p.id}`, p.party, `Bill ${p.bill_no} · ${showDate(p.date)}`, money(p.total), p.cancelled ? cancelledTag() : null),
      empty('No purchases yet. Add a supplier bill to bring stock in.', link('Add first purchase', 'purchases/new', 'btn primary'))));
}

const cancelledTag = () => h('span', { class: 'tag danger' }, 'Cancelled');

const searchParties = type => async q => (await api('GET', `/parties?type=${type}&q=${encodeURIComponent(q)}`))
  .map(p => ({ value: p, label: p.name, sub: p.state || undefined }));
const searchItems = async q => (await api('GET', `/items?q=${encodeURIComponent(q)}`))
  .map(i => ({ value: i, label: i.name, sub: `${i.pack ? `${i.pack} · ` : ''}Stock ${i.stock}` }));

// Shared shell for the sale and purchase entry screens.
function billForm({ title, back, partyType, partyLabel, partyInfo, extraFields, lineEditor, lineSummary, lineAmounts, submitLabel, submit }) {
  // An unfinished bill is kept in this browser tab, so a stray tap on a menu
  // (or a detour to add a customer) doesn't throw away what was typed.
  const draftKey = `draft:${title}`;
  const state = { party: null, item: null, lines: [], ref: newRef(), fields: {} };
  let restored = false;
  try {
    const saved = JSON.parse(sessionStorage.getItem(draftKey) ?? 'null');
    if (saved && (saved.party || saved.lines?.length)) {
      Object.assign(state, { party: saved.party ?? null, lines: saved.lines ?? [], ref: saved.ref ?? state.ref, fields: saved.fields ?? {} });
      restored = true;
    }
  } catch { /* storage unavailable or unreadable: start empty */ }
  const keep = () => {
    try {
      sessionStorage.setItem(draftKey, JSON.stringify({ party: state.party, lines: state.lines, ref: state.ref, fields: state.fields }));
    } catch { /* ignore */ }
  };
  const forget = () => { try { sessionStorage.removeItem(draftKey); } catch { /* ignore */ } };
  const partySlot = h('div');
  const editorSlot = h('div', { class: 'stack' });
  const linesSlot = h('div');
  const status = h('p', { class: 'sr-only', role: 'status' });
  const focusSearch = () => setTimeout(() => editorSlot.querySelector('input')?.focus());

  const drawParty = () => partySlot.replaceChildren(...(state.party
    ? [chosen(partyLabel, state.party.name, () => { state.party = null; keep(); drawParty(); partySlot.querySelector('input')?.focus(); }),
      partyInfo?.(state.party)].filter(Boolean)
    : [picker({
      label: partyLabel, placeholder: 'Search by name', search: searchParties(partyType),
      onPick: p => { state.party = p; keep(); drawParty(); partySlot.querySelector('button')?.focus(); },
      emptyHint: h('span', null, `No ${partyType}s match. `, h('a', { href: `#/parties/new?type=${partyType}` }, `Add a ${partyType}`)),
    })]));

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
    const done = line => {
      if (line) {
        state.lines.push({ item, ...line });
        status.textContent = `Added ${item.name}. ${count(state.lines.length, 'line')} on this bill.`;
      }
      state.item = null;
      keep(); drawEditor(); drawLines(); focusSearch();
    };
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
            onclick: () => {
              state.lines.splice(state.lines.indexOf(line), 1);
              status.textContent = `Removed ${line.item.name}. ${count(state.lines.length, 'line')} on this bill.`;
              keep(); drawLines(); focusSearch();
            },
          }, 'Remove')))),
      h('p', { class: 'muted' }, 'No lines yet. Search for an item above to add one.')),
      ...(state.lines.length ? [h('div', { class: 'totals' },
        h('div', null, h('span', null, 'Taxable'), h('span', { class: 'num' }, money(totals.taxable))),
        h('div', null, h('span', null, 'GST'), h('span', { class: 'num' }, money(totals.tax))),
        h('div', { class: 'grand' }, h('span', null, 'Total'), h('span', { class: 'num' }, money(round2(totals.taxable + totals.tax)))))] : []));
  };

  drawParty(); drawEditor(); drawLines();
  const el = form(submitLabel, async data => {
    if (!state.party) throw new ApiError(`Choose a ${partyType} first.`);
    if (!state.lines.length) throw new ApiError('Add at least one line.');
    await submit(state, data);
    forget();
  },
  partySlot, ...extraFields,
  h('div', { class: 'panel stack' }, editorSlot),
  linesSlot, status);
  // Put back what was typed in the named fields (bill number, date…), and keep tracking them.
  for (const [name, value] of Object.entries(state.fields)) {
    const control = el.elements[name];
    if (control && control.type !== 'checkbox') control.value = value;
  }
  el.addEventListener('input', event => {
    if (event.target.name) { state.fields[event.target.name] = event.target.value; keep(); }
  });
  // Enter (or a phone keyboard's Go key) in a text or date box must not save the whole bill.
  el.addEventListener('keydown', event => {
    if (event.key === 'Enter' && event.target.tagName === 'INPUT') event.preventDefault();
  });
  const notice = h('p', { class: 'panel' }, 'Your unfinished entry was kept. ',
    h('button', { class: 'btn quiet', type: 'button', onclick: () => { forget(); render(); } }, 'Start again'));
  return page(title, { back }, restored ? notice : null, el);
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

async function saleForm() {
  const company = await api('GET', '/company');
  return billForm({
    title: 'New sale', back: ['sales', 'Sales'], partyType: 'customer', partyLabel: 'Customer',
    partyInfo(p) {
      const over = p.credit_limit > 0 && p.balance >= p.credit_limit;
      const other = company.state && p.state && company.state.toLowerCase() !== p.state.toLowerCase();
      return h('div', null,
        h('p', { class: 'muted' }, balanceText(p.balance, true),
          p.credit_limit > 0 && ` · Credit limit ${money(p.credit_limit)} `,
          over && h('span', { class: 'tag danger' }, 'Limit reached')),
        // Which GST applies depends on both states; say so before the bill is saved.
        !p.state || !company.state
          ? h('p', { class: 'alert' }, !p.state
            ? `No state is saved for this customer, so this bill will be charged CGST + SGST. If they are outside ${company.state || 'your state'}, `
            : 'Your own state is not set, so every bill is charged CGST + SGST. ',
          h('a', { href: !p.state ? `#/parties/${p.id}/edit` : '#/settings' }, !p.state ? 'add their state first' : 'Set your state'), '.')
          : h('p', { class: 'muted' }, other ? `GST: IGST (customer is in ${p.state})` : 'GST: CGST + SGST (same state)'));
    },
    extraFields: [field('Invoice date', input('date', { type: 'date', value: todayIso(), required: true }))],
    submitLabel: 'Save sale',
    async lineEditor(item, done) {
      const inStock = await api('GET', `/items/${item.id}/batches`);
      // Expired batches can't be billed, so don't offer them.
      const month = todayIso().slice(0, 7);
      const batches = inStock.filter(b => b.expiry >= month);
      const expired = inStock.reduce((n, b) => n + (b.expiry < month ? b.qty : 0), 0);
      if (!batches.length) {
        return [h('p', { class: 'alert' }, expired
          ? `All ${expired} of ${item.name} in stock has expired and can’t be sold. Add a purchase, or return the expired stock to the supplier.`
          : `${item.name} is out of stock. Add a purchase to bring it in.`)];
      }
      const batch = h('select', null, batches.map(b => h('option', { value: b.id },
        `${b.batch_no} · exp ${showExpiry(b.expiry)} · ${b.qty} in stock`)));
      const mrpNote = h('span', null, `MRP ${money(batches[0].mrp)}`);
      const f = {
        batch, qty: numberInput('', { step: 1, inputMode: 'numeric' }), free: numberInput('', { step: 1, inputMode: 'numeric', value: 0 }),
        rate: numberInput('', { value: batches[0].sale_rate }), disc: numberInput('', { value: 0, max: 100 }),
      };
      batch.addEventListener('change', () => {
        const b = batches.find(x => x.id === Number(batch.value));
        f.rate.value = b.sale_rate;
        mrpNote.textContent = `MRP ${money(b.mrp)}`;
        alert.hidden = true;
      });
      const scheme = item.scheme_qty > 0 && item.scheme_free > 0;
      if (scheme) {
        f.qty.addEventListener('input', () => { f.free.value = Math.floor((Number(f.qty.value) || 0) / item.scheme_qty) * item.scheme_free; });
      }
      const { alert, button } = lineFields(f, 'Add line', v => {
        const b = batches.find(x => x.id === Number(v.batch));
        const qty = need(v.qty, 'Enter a whole-number quantity.', { integer: true });
        const free = need(v.free || 0, 'Free quantity must be a whole number.', { integer: true });
        if (qty + free < 1) throw new Error('Enter a quantity.');
        if (qty + free > b.qty) {
          throw new Error(`Only ${b.qty} in stock for batch ${b.batch_no}${free ? ` (you entered ${qty} + ${free} free = ${qty + free})` : ''}. Reduce the quantity, or add the rest from another batch.`);
        }
        const disc = need(v.disc || 0, 'Discount must be a number from 0 to 100.');
        if (disc > 100) throw new Error('Discount can’t be more than 100%.');
        done({ batch: b, qty, free, rate: need(v.rate, 'Enter a rate.'), disc });
      });
      setTimeout(() => f.qty.focus());
      return [
        field('Batch', batch, expired ? `Earliest expiry is listed first. ${expired} expired, not offered.` : 'Earliest expiry is listed first.'),
        h('div', { class: 'grid2 wide' },
          field('Quantity', f.qty), field('Free', f.free), field('Rate (₹)', f.rate), field('Discount %', f.disc)),
        h('small', null, mrpNote, ` · GST ${item.gst_rate}%`,
          scheme && ` · Scheme ${item.scheme_qty} + ${item.scheme_free} free (filled in for you)`), alert, button,
      ];
    },
    lineSummary: l => `${l.batch.batch_no} · exp ${showExpiry(l.batch.expiry)} · ${l.qty}${l.free ? ` + ${l.free} free` : ''} × ${money(l.rate)}${l.disc ? ` − ${l.disc}%` : ''}`,
    lineAmounts(l) {
      const taxable = round2(l.qty * l.rate * (1 - l.disc / 100));
      return { taxable, tax: round2(taxable * l.item.gst_rate / 100) };
    },
    async submit(state, data) {
      const sale = await api('POST', '/sales', {
        customer_id: state.party.id, date: data.date, client_ref: state.ref,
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
        if (v.expiry < todayIso().slice(0, 7)) throw new Error('That expiry month has already passed. Check the month and year on the pack.');
        const qty = need(v.qty, 'Enter a whole-number quantity.', { integer: true });
        const free = need(v.free || 0, 'Free quantity must be a whole number.', { integer: true });
        if (qty + free < 1) throw new Error('Enter a quantity.');
        const rate = need(v.rate, 'Enter the purchase rate.');
        done({
          batch_no: v.batch_no.trim(), expiry: v.expiry, qty, free, rate,
          mrp: need(v.mrp, 'Enter the MRP.'), sale_rate: v.sale_rate === '' ? '' : need(v.sale_rate, 'Sale rate must be a number.'),
        });
      });
      setTimeout(() => f.batch_no.focus());
      return [
        h('div', { class: 'grid2' }, field('Batch no.', f.batch_no), field('Expiry', f.expiry)),
        h('div', { class: 'grid2 wide' },
          field('Quantity', f.qty), field('Free', f.free), field('Purchase rate (₹)', f.rate), field('MRP (₹)', f.mrp)),
        field('Sale rate (₹)', f.sale_rate, 'Your selling price to customers. Leave blank to keep the batch’s current price (or the purchase rate for a new batch).'),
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
        supplier_id: state.party.id, bill_no: data.bill_no, date: data.date, client_ref: state.ref,
        lines: state.lines.map(({ item, ...l }) => ({ item_id: item.id, ...l })),
      });
      go(`purchases/${purchase.id}`);
    },
  });
}

// ── sales orders ──────────────────────────────────────────────────────────
// Taken at the customer's shop without choosing batches; the office turns a
// pending order into an invoice and the server picks the batches.
const ORDER_STATUS = { pending: ['Pending', 'tag warn'], invoiced: ['Invoiced', 'tag ok'], cancelled: ['Cancelled', 'tag danger'] };
const orderTag = status => h('span', { class: ORDER_STATUS[status][1] }, ORDER_STATUS[status][0]);

async function ordersList(query) {
  const status = ORDER_STATUS[query.get('status')] ? query.get('status') : 'pending';
  const orders = await api('GET', `/orders?status=${status}`);
  return page('Orders', { back: ['more', 'More'], action: link('Take order', 'orders/new', 'btn primary') },
    h('nav', { class: 'filters', 'aria-label': 'Show orders that are' }, Object.entries(ORDER_STATUS).map(([key, [label]]) =>
      h('a', { class: 'btn', href: `#/orders?status=${key}`, 'aria-current': key === status ? 'true' : null }, label))),
    list(orders, o => row(`orders/${o.id}`, o.party,
      `${o.order_no} · ${showDate(o.date)} · ${count(o.lines, 'item')} · Taken by ${o.taken_by_name}`),
    status === 'pending'
      ? empty('No pending orders. Orders taken at a customer’s shop wait here until they are invoiced.', link('Take order', 'orders/new', 'btn primary'))
      : empty(status === 'invoiced' ? 'No orders have been invoiced yet.' : 'No orders have been cancelled.', link('Show pending orders', 'orders'))));
}

function orderForm() {
  const state = { party: null, item: null, lines: [] };
  const partySlot = h('div');
  const editorSlot = h('div', { class: 'stack' });
  const linesSlot = h('div');
  const freeFor = (item, qty) => (item.scheme_qty > 0 && item.scheme_free > 0 ? Math.floor(qty / item.scheme_qty) * item.scheme_free : 0);
  const isShort = (item, qty, stock) => stock !== null && qty + freeFor(item, qty) > stock;

  const drawParty = () => partySlot.replaceChildren(state.party
    ? chosen('Customer', state.party.name, () => { state.party = null; drawParty(); })
    : picker({
      label: 'Customer', placeholder: 'Search by name', search: searchParties('customer'),
      onPick: p => { state.party = p; drawParty(); },
      emptyHint: h('span', null, 'No customers match. ', h('a', { href: '#/parties/new?type=customer' }, 'Add a customer')),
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
    const done = () => { state.item = null; drawEditor(); drawLines(); };
    editorSlot.replaceChildren(h('p', { class: 'muted' }, 'Loading…'));
    // Expired batches can't be invoiced, so they are not counted as stock here.
    let stock = null;
    let expired = 0;
    try {
      const month = todayIso().slice(0, 7);
      const batches = await api('GET', `/items/${item.id}/batches`);
      stock = batches.filter(b => b.expiry >= month).reduce((sum, b) => sum + b.qty, 0);
      expired = batches.reduce((sum, b) => sum + b.qty, 0) - stock;
    } catch { /* the order can still be taken without the stock figure */ }
    if (state.item !== item) return;

    const existing = state.lines.find(l => l.item.id === item.id);
    const qty = numberInput('', { step: 1, min: 1, inputMode: 'numeric', value: existing?.qty ?? '' });
    const hint = h('span', { role: 'status' });
    const check = () => {
      const n = Number(qty.value) || 0;
      const free = freeFor(item, n);
      const short = n > 0 && isShort(item, n, stock);
      hint.className = short ? 'short' : '';
      hint.textContent = short
        ? `${stock ? `Only ${stock} in stock.` : 'Out of stock.'} You can still take the order; the invoice will cover what is in stock then.`
        : free ? `${free} free will be added under the scheme.` : existing ? 'Already on this order. Change the quantity here.' : '';
    };
    qty.addEventListener('input', check);
    check();
    const { alert, button } = lineFields({ qty }, existing ? 'Update quantity' : 'Add to order', v => {
      const n = need(v.qty, 'Enter the quantity as a whole number, 1 or more.', { integer: true, min: 1 });
      if (existing) Object.assign(existing, { qty: n, stock }); else state.lines.push({ item, qty: n, stock });
      done();
    });
    setTimeout(() => qty.focus());
    editorSlot.replaceChildren(
      chosen('Item', item.name, done),
      h('p', null,
        stock === null ? 'Stock couldn’t be checked just now.' : ['In stock: ', h('strong', { class: 'num' }, String(stock))],
        expired > 0 && ` · ${expired} expired, not counted`, item.pack && ` · Pack ${item.pack}`,
        freeFor(item, item.scheme_qty) > 0 && ` · Scheme ${item.scheme_qty} + ${item.scheme_free} free`),
      field('Quantity', qty, hint), alert, button);
  };

  const drawLines = () => linesSlot.replaceChildren(
    h('h2', null, state.lines.length ? `Items on this order (${state.lines.length})` : 'Items on this order'),
    list(state.lines, line => h('div', { class: 'row' },
      h('div', null, h('strong', null, line.item.name),
        h('small', null, [
          freeFor(line.item, line.qty) > 0 && `+ ${freeFor(line.item, line.qty)} free`,
          line.stock !== null && `${line.stock} in stock`,
        ].filter(Boolean).join(' · '), isShort(line.item, line.qty, line.stock) && [' ', h('span', { class: 'tag warn' }, 'Short')])),
      h('div', { class: 'end' }, h('span', { class: 'num' }, `Qty ${line.qty}`),
        h('div', null, h('button', {
          type: 'button', class: 'btn quiet danger', 'aria-label': `Remove ${line.item.name}`,
          onclick: () => { state.lines.splice(state.lines.indexOf(line), 1); drawLines(); },
        }, 'Remove')))),
    h('p', { class: 'muted' }, 'No items yet. Search for an item above to add one.')));

  drawParty(); drawEditor(); drawLines();
  return page('Take order', { back: ['orders', 'Orders'] },
    form('Save order', async data => {
      if (!state.party) throw new ApiError('Choose a customer first.');
      if (state.item) throw new ApiError(`${state.item.name} is not on the order yet. Add it, or tap Change to leave it out, then save.`);
      if (!state.lines.length) throw new ApiError('Add at least one item to the order.');
      const order = await api('POST', '/orders', {
        customer_id: state.party.id, date: data.date, note: data.note,
        lines: state.lines.map(l => ({ item_id: l.item.id, qty: l.qty })),
      });
      go(`orders/${order.id}`);
    },
    partySlot,
    field('Order date', input('date', { type: 'date', value: todayIso(), required: true })),
    h('div', { class: 'panel stack' }, editorSlot),
    linesSlot,
    field('Note (optional)', h('textarea', { name: 'note', maxLength: 500 }), 'Anything the office should know, such as when to deliver.')));
}

async function orderView(id) {
  const order = await api('GET', `/orders/${id}`);
  const pending = order.status === 'pending';
  const invoiced = order.status === 'invoiced';
  const short = order.lines.filter(l => l.short > 0);
  const nothing = order.lines.every(l => l.supply === 0);
  const shortList = () => h('ul', { class: 'plain' }, short.map(l => h('li', null,
    `${l.item}: ordered ${l.qty}, ${pending ? `${l.supply} can be invoiced` : `invoiced ${l.supply}`}, short by ${l.short}`)));
  const alert = h('p', { class: 'alert', role: 'alert', hidden: true });
  const fail = err => {
    alert.textContent = err instanceof ApiError ? err.message : 'Something went wrong. Try again.';
    alert.hidden = false;
    alert.scrollIntoView({ block: 'nearest' });
    if (!(err instanceof ApiError)) console.error(err);
  };
  // Named in-page confirmation, as on the invoice screen.
  const confirmSlot = h('div');
  const ask = (label, ...content) => {
    alert.hidden = true;
    confirmSlot.replaceChildren(h('div', { class: 'panel stack', role: 'group', 'aria-label': label }, ...content));
    confirmSlot.querySelectorAll('button').forEach((b, i, all) => { if (i === all.length - 1) b.focus(); });
  };
  const closeConfirm = () => { alert.hidden = true; confirmSlot.replaceChildren(); };

  // With nothing short the invoice opens straight away; otherwise the order page
  // comes back showing what the invoice left out.
  const createInvoice = async event => {
    const button = event.currentTarget;
    alert.hidden = true;
    button.disabled = true;
    try {
      const result = await api('POST', `/orders/${id}/invoice`, { date: todayIso() });
      if (result.shortages.length) render(); else go(`sales/${result.sale.id}`);
    } catch (err) {
      fail(err);
      button.disabled = false;
    }
  };
  const askInvoice = event => {
    if (!short.length || nothing) return createInvoice(event);
    ask('Create invoice with items short',
      h('p', null, `${short.length === 1 ? '1 item is' : `${short.length} items are`} short. The invoice will cover only what is in stock:`),
      shortList(),
      h('p', { class: 'muted' }, 'The short quantities are not carried forward. Take a new order for them when stock arrives.'),
      h('div', { class: 'actions' },
        h('button', { class: 'btn primary', type: 'button', onclick: createInvoice }, 'Create invoice'),
        h('button', { class: 'btn', type: 'button', onclick: closeConfirm }, 'Keep order pending')));
  };
  const askCancel = () => ask('Cancel order',
    h('p', null, `Cancel order ${order.order_no} for ${order.party.name}? It will not be invoiced. This can’t be undone.`),
    h('div', { class: 'actions' },
      h('button', {
        class: 'btn danger', type: 'button',
        onclick: async () => { try { await api('POST', `/orders/${id}/cancel`, {}); render(); } catch (err) { fail(err); } },
      }, 'Cancel order'),
      h('button', { class: 'btn', type: 'button', onclick: closeConfirm }, 'Keep order')));

  return page(`Order ${order.order_no}`, { back: ['orders', 'Orders'] },
    h('div', { class: 'stack' },
      h('p', { class: 'muted' }, orderTag(order.status), ` ${showDate(order.date)} · Taken by ${order.taken_by_name}`),
      order.status === 'cancelled' && h('p', { class: 'alert' }, 'This order was cancelled. It is kept for your records only.'),
      invoiced && h('div', { class: 'panel stack' },
        h('p', null, `Invoiced as ${order.invoice_no}.`, order.sale_cancelled ? ' That invoice was cancelled later.' : null),
        short.length > 0 && [h('p', null, `${short.length === 1 ? '1 item was' : `${short.length} items were`} short on the invoice:`), shortList()],
        h('div', null, link(`Open invoice ${order.invoice_no}`, `sales/${order.sale_id}`, 'btn primary'))),
      partyBlock('Customer', order.party),
      order.note && h('div', { class: 'panel' }, h('small', null, 'Note'), h('div', { class: 'note' }, order.note))),
    h('h2', null, `Items (${order.lines.length})`),
    list(order.lines, l => row(null, l.item,
      [l.pack, invoiced && `Invoiced ${l.supply}`, l.free > 0 && `+ ${l.free} free`, pending && `${l.stock} in stock`].filter(Boolean).join(' · '),
      `Qty ${l.qty}`, l.short > 0 ? h('span', { class: 'tag warn' }, `Short by ${l.short}`) : null), null),
    pending && nothing && h('p', { class: 'muted pad' }, 'Nothing on this order is in stock right now. Add a purchase to bring stock in before invoicing.'),
    pending && h('div', { class: 'actions' },
      h('button', { class: 'btn primary', type: 'button', onclick: askInvoice }, 'Create invoice'),
      h('button', { class: 'btn danger', type: 'button', onclick: askCancel }, 'Cancel order')),
    h('div', { class: 'stack' }, confirmSlot, alert));
}

function partyBlock(heading, p) {
  return h('div', { class: 'panel' }, h('small', null, heading), h('strong', { class: 'block' }, p.name || '—'),
    [p.address, p.state, p.phone && `Phone ${p.phone}`, p.gstin && `GSTIN ${p.gstin}`, p.dl_no && `DL ${p.dl_no}`]
      .filter(Boolean).map(line => h('div', null, h('small', null, line))));
}

async function billView(kind, id) {
  const [doc, company] = await Promise.all([api('GET', `/${kind}/${id}`), api('GET', '/company')]);
  const sale = kind === 'sales';
  const ret = kind === 'returns';
  const fromCustomer = sale || (ret && doc.kind === 'sale');
  const title = sale ? `Invoice ${doc.invoice_no}` : ret ? `${doc.kind === 'sale' ? 'Credit note' : 'Debit note'} ${doc.note_no}` : `Purchase bill ${doc.bill_no}`;
  const back = sale ? ['sales', 'Sales'] : ret ? ['returns', 'Returns'] : ['purchases', 'Purchases'];
  const th = (label, num) => h('th', { class: num && 'num', scope: 'col' }, label);
  const td = (value, num) => h('td', { class: num && 'num' }, value);
  const taxRows = !sale
    ? [['GST', doc.tax]]
    : doc.interstate ? [['IGST', doc.tax]] : [['CGST', round2(doc.tax / 2)], ['SGST', round2(doc.tax - round2(doc.tax / 2))]];

  const confirmSlot = h('div');
  const noun = sale ? 'invoice' : 'purchase';
  const askCancel = () => {
    const alert = h('p', { class: 'alert', role: 'alert', hidden: true });
    confirmSlot.replaceChildren(h('div', { class: 'panel stack', role: 'group', 'aria-label': `Cancel ${noun}` },
      h('p', null, sale
        ? `Cancel invoice ${doc.invoice_no}? Its stock goes back on the shelf and it stops counting towards ${doc.party.name}’s balance. This can’t be undone.`
        : `Cancel purchase bill ${doc.bill_no}? Its stock is removed and it stops counting towards what you owe ${doc.party.name}. This can’t be undone.`),
      alert,
      h('div', { class: 'actions' },
        h('button', {
          class: 'btn danger', type: 'button',
          onclick: async () => {
            try { await api('POST', `/${kind}/${id}/cancel`, {}); render(); } catch (err) { alert.textContent = err.message; alert.hidden = false; }
          },
        }, `Cancel ${noun}`),
        h('button', { class: 'btn', type: 'button', onclick: () => confirmSlot.replaceChildren() }, `Keep ${noun}`))));
    confirmSlot.querySelectorAll('button').forEach((b, i, all) => { if (i === all.length - 1) b.focus(); });
  };

  return page(title, { back },
    h('p', { class: 'muted' }, showDate(doc.date), ret && doc.reason && ` · ${doc.reason}`,
      ret && doc.kind === 'sale' && !doc.restock && ' · Not returned to stock',
      ret && doc.source && [' · Against ', h('a', { href: `#/${doc.source.path}/${doc.source.id}` },
        `${doc.kind === 'sale' ? 'invoice' : 'purchase bill'} ${doc.source.number}`)]),
    doc.cancelled ? h('p', { class: 'alert' }, `This ${noun} was cancelled. It is kept for your records only.`) : null,
    h('div', { class: 'doc-head' },
      partyBlock(sale ? 'Sold by' : fromCustomer ? 'Returned by' : ret ? 'Returned by' : 'Supplier',
        sale ? company : fromCustomer ? doc.party : ret ? company : doc.party),
      partyBlock(sale ? 'Billed to' : fromCustomer ? 'Returned to' : ret ? 'Returned to' : 'Received by',
        sale ? doc.party : fromCustomer ? company : ret ? doc.party : company)),
    h('div', { class: 'scroll' }, h('table', null,
      h('thead', null, h('tr', null, th('Item'), th('Batch'), th('Exp'), th('Qty', true), !ret && th('Free', true),
        th('Rate', true), sale && th('Disc %', true), th('GST %', true), th('Taxable', true))),
      h('tbody', null, doc.lines.map(l => h('tr', null,
        td(h('span', null, l.item, l.hsn && h('small', null, ` HSN ${l.hsn}`))), td(l.batch_no), td(showExpiry(l.expiry)),
        td(String(l.qty), true), !ret && td(String(l.free), true), td(money(l.rate), true), sale && td(String(l.disc), true),
        td(String(l.gst_rate), true), td(money(l.taxable), true)))))),
    h('div', { class: 'totals' },
      h('div', null, h('span', null, 'Taxable'), h('span', { class: 'num' }, money(doc.taxable))),
      taxRows.map(([label, value]) => h('div', null, h('span', null, label), h('span', { class: 'num' }, money(value)))),
      h('div', { class: 'grand' }, h('span', null, 'Total'), h('span', { class: 'num' }, money(doc.total)))),
    h('div', { class: 'actions' },
      h('button', { class: 'btn', type: 'button', onclick: () => window.print() }, 'Print'),
      !ret && !doc.cancelled && link(sale ? 'Record receipt' : 'Record payment', `payments/new?party=${doc.party.id}`),
      !ret && !doc.cancelled && link('Return items', `returns/new?${sale ? 'sale' : 'purchase'}=${doc.id}`),
      link('View ledger', `parties/${doc.party.id}`),
      !ret && !doc.cancelled && isAdmin() && h('button', { class: 'btn danger', type: 'button', onclick: askCancel }, `Cancel ${noun}`)),
    confirmSlot);
}

async function returnsList() {
  const rows = await api('GET', '/returns');
  return page('Returns', { back: ['more', 'More'] },
    h('p', { class: 'muted' }, 'To record a return, open the invoice or purchase bill the goods came on and choose Return items.'),
    h('div', { class: 'actions' }, link('Find the invoice', 'sales'), link('Find the purchase bill', 'purchases')),
    list(rows, r => row(`returns/${r.id}`, r.party, `${r.kind === 'sale' ? 'Sales return' : 'Purchase return'} ${r.note_no} · ${showDate(r.date)}`, money(r.total)),
      empty('No returns yet.')));
}

// A return is entered against the bill the goods came on: pick how many of each line are coming back.
async function returnForm(query) {
  const sale = query.has('sale');
  const kind = sale ? 'sales' : 'purchases';
  const doc = await api('GET', `/${kind}/${query.get(sale ? 'sale' : 'purchase')}`);
  const number = sale ? `invoice ${doc.invoice_no}` : `purchase bill ${doc.bill_no}`;
  const ref = newRef();
  const rows = doc.lines.map(l => {
    const left = Math.max(0, sale ? l.qty - l.returned : Math.min(l.qty - l.returned, l.in_stock));
    const qty = numberInput('', { step: 1, inputMode: 'numeric', max: left, value: '', placeholder: '0', disabled: left === 0 });
    return { l, left, qty };
  });
  const anyLeft = rows.some(r => r.left > 0);
  return page(sale ? 'Sales return' : 'Purchase return', { back: [`${kind}/${doc.id}`, sale ? `Invoice ${doc.invoice_no}` : `Bill ${doc.bill_no}`] },
    h('p', { class: 'muted' }, `${doc.party.name} · against ${number} of ${showDate(doc.date)}`),
    doc.cancelled ? h('p', { class: 'alert' }, 'This bill was cancelled, so nothing can be returned against it.')
      : !anyLeft ? empty(sale ? 'Everything on this invoice has already been returned.' : 'Nothing on this bill is left to send back.')
        : form(sale ? 'Save sales return' : 'Save purchase return', async data => {
          const lines = rows.filter(r => r.qty.value !== '' && Number(r.qty.value) !== 0).map(r => {
            const n = Number(r.qty.value);
            if (!Number.isInteger(n) || n < 1) throw new ApiError(`Enter a whole number for ${r.l.item}.`);
            if (n > r.left) throw new ApiError(`Only ${r.left} of ${r.l.item} (batch ${r.l.batch_no}) can be returned.`);
            return { line_id: r.l.id, qty: n };
          });
          if (!lines.length) throw new ApiError('Enter how many are being returned for at least one item.');
          const saved = await api('POST', '/returns', {
            kind: sale ? 'sale' : 'purchase', source_id: doc.id, date: data.date, reason: data.reason,
            restock: data.restock === 'on', client_ref: ref, lines,
          });
          go(`returns/${saved.id}`);
        },
        h('div', { class: 'grid2' },
          field('Return date', input('date', { type: 'date', value: todayIso(), min: doc.date, required: true })),
          field('Reason', input('reason', { placeholder: sale ? 'Wrong item, damaged…' : 'Expired, damaged…' }))),
        sale && h('label', { class: 'check' }, h('input', { type: 'checkbox', name: 'restock', checked: true }),
          h('span', null, 'Put the goods back into stock', h('small', { class: 'block' }, 'Untick for expired or damaged goods.'))),
        h('h2', null, 'How many are coming back?'),
        h('ul', { class: 'list' }, rows.map(r => h('li', { class: 'row' },
          h('div', null, h('strong', null, r.l.item),
            h('small', null, `Batch ${r.l.batch_no} · exp ${showExpiry(r.l.expiry)} · billed ${r.l.qty}${r.l.returned ? ` · ${r.l.returned} already returned` : ''}`)),
          h('div', { class: 'end return-qty' },
            r.left > 0 ? field(`Return (up to ${r.left})`, r.qty) : h('small', null, sale ? 'All returned' : r.l.qty - r.l.returned > 0 ? 'None in stock' : 'All returned')))))));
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
      `${i.stock} in stock`, i.reorder_level > 0 && i.stock <= i.reorder_level
        ? h('span', { class: 'tag warn' }, 'Low stock') : i.stock > 0 && expiryTag(i.next_expiry)),
    empty('No items yet. Add your first item, then a purchase to bring stock in.', link('Add first item', 'items/new', 'btn primary')));
}

async function itemView(id) {
  const [item, batches] = await Promise.all([api('GET', `/items/${id}`), api('GET', `/items/${id}/batches`)]);
  return page(item.name, { back: ['stock', 'Stock'], action: link('Edit item', `items/${id}/edit`) },
    h('p', { class: 'muted' }, [item.manufacturer, item.pack, item.hsn && `HSN ${item.hsn}`, `GST ${item.gst_rate}%`,
      item.reorder_level > 0 && `Reorder at ${item.reorder_level}`,
      item.scheme_qty > 0 && item.scheme_free > 0 && `Scheme ${item.scheme_qty} + ${item.scheme_free} free`].filter(Boolean).join(' · ')),
    h('h2', null, 'Batches in stock'),
    list(batches, b => row(isAdmin() ? `batches/${b.id}/edit?item=${id}` : null, `Batch ${b.batch_no}`, `MRP ${money(b.mrp)} · Sale ${money(b.sale_rate)} · Cost ${money(b.purchase_rate)}`,
      `${b.qty}`, expiryTag(b.expiry)),
    empty('This item is out of stock.', link('Add purchase', 'purchases/new', 'btn primary'))));
}

async function batchForm(batchId, query) {
  const itemId = query.get('item');
  const [item, batches] = await Promise.all([api('GET', `/items/${itemId}`), api('GET', `/items/${itemId}/batches?all=1`)]);
  const batch = batches.find(b => b.id === Number(batchId));
  if (!batch) throw new ApiError('That batch no longer exists.');
  return page(`Batch ${batch.batch_no}`, { back: [`items/${itemId}`, item.name] },
    h('p', { class: 'muted' }, `${batch.qty} in stock. Correct the selling price, MRP or expiry here. Bills already saved are not changed.`),
    form('Save batch', async data => {
      await api('PUT', `/batches/${batch.id}`, data);
      go(`items/${itemId}`);
    },
    h('div', { class: 'grid2' },
      field('Sale rate (₹)', numberInput('sale_rate', { value: batch.sale_rate })),
      field('MRP (₹)', numberInput('mrp', { value: batch.mrp }))),
    field('Expiry', input('expiry', { type: 'month', value: batch.expiry }))));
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
      h('option', { value: r, selected: r === (item.gst_rate ?? 12) }, `${r}%`)))),
    field('Reorder level', numberInput('reorder_level', { value: item.reorder_level ?? 0, step: 1, inputMode: 'numeric' }),
      'You are warned when stock falls to this quantity. 0 turns the warning off.'),
    h('div', { class: 'grid2' },
      field('Scheme: for every', numberInput('scheme_qty', { value: item.scheme_qty ?? 0, step: 1, inputMode: 'numeric' }), 'Quantity bought. 0 for no scheme.'),
      field('Give free', numberInput('scheme_free', { value: item.scheme_free ?? 0, step: 1, inputMode: 'numeric' }), 'e.g. 10 and 1 for “10 + 1”.'))));
}

// ── import / export ── (admins only; the server refuses everyone else)
// Column headings here must match the layouts in csv.js on the server.
const IMPORT_MAX_BYTES = 2 * 1024 * 1024;
const IMPORTS = {
  items: {
    title: 'Import items',
    intro: 'One row for each item. An item whose name is already in the app is updated, and its blank cells keep what is saved.',
    columns: [
      ['Name', 'Needed. Include the strength, e.g. Paracetamol 500 mg.'],
      ['Manufacturer', 'The company that makes it.'],
      ['Pack', 'e.g. 10x10.'],
      ['HSN', 'HSN code.'],
      ['GST %', 'A number from 0 to 28. A new item gets 12 if this is blank.'],
      ['Reorder level', 'Whole number. You are warned when stock falls to it.'],
    ],
    rows: ['item', 'items'], added: ['new item', 'new items'],
    updated: ['item already in the app', 'items already in the app'], update: ['update', 'updated'],
    next: ['stock', 'View stock'],
  },
  parties: {
    title: 'Import customers and suppliers',
    intro: 'One row for each customer or supplier. A name that is already in the app is updated, and its blank cells keep what is saved.',
    columns: [
      ['Type', 'Needed. Write customer or supplier.'],
      ['Name', 'Needed.'],
      ['Phone', ''],
      ['Address', ''],
      ['State', 'e.g. Telangana. A customer in another state is billed with IGST.'],
      ['GSTIN', ''],
      ['Drug licence no.', ''],
      ['Opening balance', 'What a customer owed you, or you owed a supplier, on the day you start. A number without ₹.'],
      ['Credit limit', 'For customers. 0 or blank for no limit.'],
    ],
    rows: ['customer or supplier', 'customers and suppliers'], added: ['new name', 'new names'],
    updated: ['name already in the app', 'names already in the app'], update: ['update', 'updated'],
    next: ['parties/customer', 'View customers'],
  },
  stock: {
    title: 'Import opening stock',
    intro: 'One row for each batch on your shelves. Import your items first: a row whose item name is not in the app is refused.',
    columns: [
      ['Item name', 'Needed. Exactly as the item is named in the app.'],
      ['Batch no.', 'Needed.'],
      ['Expiry', 'Needed. Month and year, like 06/2027 or 2027-06.'],
      ['Quantity', 'Needed. Whole number of packs.'],
      ['Purchase rate', 'Needed. What one pack cost you, before GST.'],
      ['MRP', 'Needed.'],
      ['Sale rate', 'Your selling price. The purchase rate is used if this is blank.'],
    ],
    rows: ['stock row', 'stock rows'], added: ['new batch', 'new batches'],
    updated: ['batch you already have', 'batches you already have'], update: ['add stock to', 'added stock to'],
    note: 'No purchase bill is made and no supplier balance changes. A batch you already have gets this quantity added on top, so import each stock file once only.',
    next: ['stock', 'View stock'],
  },
};

const adminOnly = () => page('Import and export', { back: ['more', 'More'] },
  empty('Only an admin can import or export data. Ask an admin to sign in and do this.'));

// Excel’s “CSV (Comma delimited)” is in the Windows character set, not UTF-8,
// and its “Unicode Text” is UTF-16; read each as what it is.
async function fileText(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

function dataHub() {
  if (!isAdmin()) return adminOnly();
  const download = (name, label) => h('a', { class: 'btn', href: `/api/export/${name}.csv`, download: '' }, label);
  return page('Import and export', { back: ['more', 'More'] },
    h('h2', null, 'Import from a spreadsheet'),
    h('p', { class: 'muted' }, 'Moving from another system? Save each list as a CSV file and import it here. Import items before opening stock, because stock rows are matched to items by name.'),
    h('ul', { class: 'list' }, [
      ['import/items', IMPORTS.items.title, 'Name, manufacturer, pack, HSN, GST %, reorder level'],
      ['import/parties', IMPORTS.parties.title, 'Contact details, GSTIN, opening balance, credit limit'],
      ['import/stock', IMPORTS.stock.title, 'Batches on your shelves, with expiry and rates'],
    ].map(([path, title, sub]) => h('li', null, row(path, title, sub)))),
    h('h2', null, 'Export to a spreadsheet'),
    h('p', { class: 'muted' }, 'CSV files open in Excel. Each has the same columns as its import, so it can be imported again here or into another copy of this app.'),
    h('div', { class: 'actions' }, download('items', 'Download items'), download('customers', 'Download customers'),
      download('suppliers', 'Download suppliers'), download('stock', 'Download current stock')),
    h('p', { class: 'muted' }, 'Current stock has one row for each batch in stock. Customers and suppliers carry their opening balance, not today’s balance.'));
}

function importForm(kind) {
  if (!isAdmin()) return adminOnly();
  const spec = IMPORTS[kind];
  const fileInput = h('input', { type: 'file', accept: '.csv,text/csv' });
  const outcome = h('div', { class: 'stack' });
  const steps = h('div');
  let csvText = ''; // the chosen file, kept from the check to the import

  const send = confirm => api('POST', `/import/${kind}`, { csv: csvText, confirm });
  const stat = (label, value) => h('div', { class: 'stat' }, h('span', null, label), h('b', null, String(value)));
  // “add 8 new batches and add stock to 2 batches you already have”
  const tally = (report, tense) => [
    report.added > 0 && `${['add', 'added'][tense]} ${count(report.added, ...spec.added)}`,
    report.updated > 0 && `${spec.update[tense]} ${count(report.updated, ...spec.updated)}`,
  ].filter(Boolean).join(' and ');
  const show = (heading, ...content) => {
    outcome.replaceChildren(heading, ...content.flat().filter(Boolean));
    heading.focus({ preventScroll: true });
    heading.scrollIntoView({ block: 'start' });
  };

  const showDone = report => {
    const done = tally(report, 1);
    steps.replaceChildren(outcome);
    show(h('h2', { tabIndex: -1 }, 'Import finished'),
      h('p', { role: 'status' }, `${done[0].toUpperCase()}${done.slice(1)}.`),
      h('div', { class: 'actions' }, link(spec.next[1], spec.next[0], 'btn primary'),
        h('button', { class: 'btn', type: 'button', onclick: render }, 'Import another file')));
  };

  const showPreview = report => {
    const bad = report.problems.length;
    const alert = h('p', { class: 'alert', role: 'alert', hidden: true });
    const confirm = h('button', {
      class: 'btn primary', type: 'button',
      onclick: async () => {
        alert.hidden = true;
        confirm.disabled = true;
        try {
          const done = await send(true);
          // The check is repeated as part of the import; show it again if it no longer passes.
          if (done.imported) showDone(done); else showPreview(done);
        } catch (err) {
          alert.textContent = err instanceof ApiError ? err.message : 'Something went wrong. Try again.';
          alert.hidden = false;
          confirm.disabled = false;
          if (!(err instanceof ApiError)) console.error(err);
        }
      },
    }, `Import ${count(report.valid, ...spec.rows)}`);
    show(h('h2', { tabIndex: -1 }, bad ? 'This file needs fixing' : 'Ready to import'),
      h('div', { class: 'stats' }, stat('Rows in the file', report.rows), stat('Valid rows', report.valid), stat('Rows with problems', bad)),
      report.ignored.length > 0 && h('p', { class: 'muted' }, `${report.ignored.length === 1 ? 'A column that is' : 'Columns that are'} not used: ${report.ignored.join(', ')}.`),
      bad > 0
        ? [
          h('p', { class: 'alert' }, 'Nothing has been imported. Fix the rows below in your spreadsheet, save it as CSV again, then choose the file and check it once more.'),
          h('div', { class: 'scroll' }, h('table', null,
            h('thead', null, h('tr', null, h('th', { class: 'num', scope: 'col' }, 'Row'), h('th', { scope: 'col' }, 'What is wrong'))),
            h('tbody', null, report.problems.map(p => h('tr', null, h('td', { class: 'num' }, String(p.row)), h('td', null, p.message)))))),
        ]
        : [
          h('p', null, `Nothing is saved yet. Importing will ${tally(report, 0)}.`),
          spec.note && h('p', { class: 'muted' }, spec.note),
          alert,
          h('div', { class: 'actions' }, confirm,
            h('button', { class: 'btn', type: 'button', onclick: () => { fileInput.value = ''; outcome.replaceChildren(); fileInput.focus(); } }, 'Choose another file')),
        ]);
  };

  fileInput.addEventListener('change', () => outcome.replaceChildren());
  steps.append(
    h('p', { class: 'muted' }, spec.intro),
    h('h2', null, '1. Prepare your file'),
    h('p', null, 'The first row holds the column headings below, in any order. Download the template to start from a file that already has them, and replace its example row with your own.'),
    h('div', { class: 'scroll' }, h('table', null,
      h('thead', null, h('tr', null, h('th', { scope: 'col' }, 'Column heading'), h('th', { scope: 'col' }, 'What goes in it'))),
      h('tbody', null, spec.columns.map(([name, about]) => h('tr', null, h('td', null, name), h('td', null, about)))))),
    h('div', { class: 'actions' }, h('a', { class: 'btn', href: `/api/import/${kind}/template.csv`, download: '' }, 'Download template')),
    h('h2', null, '2. Choose the file and check it'),
    form('Check file', async () => {
      outcome.replaceChildren();
      const file = fileInput.files[0];
      if (!file) throw new ApiError('Choose a CSV file first.');
      if (/\.(xlsx?|ods|numbers)$/i.test(file.name)) {
        throw new ApiError('This is a spreadsheet workbook, not a CSV file. Open it, choose Save As, pick “CSV (Comma delimited)”, then choose that file here.');
      }
      if (file.size > IMPORT_MAX_BYTES) {
        throw new ApiError(`This file is ${(file.size / 1024 / 1024).toFixed(1)} MB. Files up to 2 MB can be imported, so split the spreadsheet into smaller files and import them one after another.`);
      }
      csvText = await fileText(file);
      showPreview(await send(false));
    }, field('CSV file', fileInput, 'Saved from Excel or Google Sheets as CSV. Up to 2 MB and 5,000 rows. Checking a file does not save anything.')),
    outcome);
  return page(spec.title, { back: ['data', 'Import and export'] }, steps);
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

// Ledger cell for a receipt or payment, with an in-place "are you sure" before deleting.
function paymentCell(entry, customer) {
  const noun = customer ? 'receipt' : 'payment';
  const cell = h('span');
  const idle = () => cell.replaceChildren(entry.detail, ' ',
    h('button', { class: 'btn quiet danger small', type: 'button', onclick: ask }, 'Delete'));
  const ask = () => {
    const alert = h('span', { class: 'alert block', role: 'alert', hidden: true });
    cell.replaceChildren(h('span', { class: 'block' }, `Delete this ${noun} of ${money(entry.credit)}? The balance goes back up. This can’t be undone.`), alert,
      h('button', {
        class: 'btn danger small', type: 'button',
        onclick: async () => {
          try { await api('DELETE', `/payments/${entry.payment_id}`); render(); } catch (err) { alert.textContent = err.message; alert.hidden = false; }
        },
      }, `Delete ${noun}`), ' ',
      h('button', { class: 'btn small', type: 'button', onclick: idle }, `Keep ${noun}`));
    cell.querySelectorAll('button').forEach((b, i, all) => { if (i === all.length - 1) b.focus(); });
  };
  idle();
  return cell;
}

// "Owes you ₹x", or the other way round when the balance has gone negative.
function balanceText(balance, customer) {
  if (balance < 0) return customer ? `In credit (paid in advance) ${money(-balance)}` : `They owe you ${money(-balance)}`;
  return `${customer ? 'Owes you' : 'You owe'} ${money(balance)}`;
}

async function partyView(id) {
  const { party, opening, entries, balance } = await api('GET', `/parties/${id}/ledger`);
  const customer = party.type === 'customer';
  const cell = (value, num) => h('td', { class: num && 'num' }, value);
  return page(party.name, { back: [`parties/${party.type}`, plural[party.type]], action: link('Edit', `parties/${id}/edit`) },
    h('div', { class: 'stats' }, h('div', { class: 'stat' },
      h('span', null, balance < 0 ? (customer ? 'In credit (paid in advance)' : 'They owe you') : customer ? 'Owes you' : 'You owe'),
      h('b', null, money(Math.abs(balance)))),
    customer && party.credit_limit > 0 && h('div', { class: 'stat' },
      h('span', null, 'Credit limit'), h('b', null, money(party.credit_limit)))),
    h('div', { class: 'actions' },
      link(customer ? 'Record receipt' : 'Record payment', `payments/new?party=${id}`, 'btn primary'),
      customer ? link('New sale', 'sales/new') : link('Add purchase', 'purchases/new')),
    h('h2', null, 'Ledger'),
    // On phones the five columns fold into two, so the balance is never off-screen.
    h('div', { class: 'scroll' }, h('table', null,
      h('thead', null, h('tr', null, h('th', { class: 'wide-only', scope: 'col' }, 'Date'), h('th', { scope: 'col' }, 'Details'),
        h('th', { class: 'num wide-only', scope: 'col' }, customer ? 'Billed' : 'Purchased'),
        h('th', { class: 'num wide-only', scope: 'col' }, customer ? 'Received' : 'Paid'),
        h('th', { class: 'num wide-only', scope: 'col' }, 'Balance'),
        h('th', { class: 'num narrow-only', scope: 'col' }, 'Amount'))),
      h('tbody', null,
        h('tr', null, h('td', { class: 'wide-only' }), cell('Opening balance'), h('td', { class: 'wide-only' }), h('td', { class: 'wide-only' }),
          h('td', { class: 'num wide-only' }, money(opening)), h('td', { class: 'num narrow-only' }, money(opening))),
        entries.map(e => h('tr', null, h('td', { class: 'wide-only' }, h('span', { class: 'num' }, showDate(e.date))),
          h('td', { class: 'wrap' },
            e.link ? h('a', { class: 'fill', href: `#/${e.link}` }, e.detail) : e.payment_id && isAdmin() ? paymentCell(e, customer) : e.detail,
            h('small', { class: 'block narrow-only' }, showDate(e.date))),
          h('td', { class: 'num wide-only' }, e.debit ? money(e.debit) : ''), h('td', { class: 'num wide-only' }, e.credit ? money(e.credit) : ''),
          h('td', { class: 'num wide-only' }, money(e.balance)),
          h('td', { class: 'num narrow-only' }, e.debit ? `+ ${money(e.debit)}` : `− ${money(e.credit)}`,
            h('small', { class: 'block' }, `Balance ${money(e.balance)}`))))))));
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
    isAdmin() && field('Opening balance (₹)', numberInput('opening_balance', { value: party.opening_balance ?? 0, min: null }),
      type === 'customer' ? 'What they already owed you before you started using this app.' : 'What you already owed them before you started using this app.'),
    isAdmin() && type === 'customer' && field('Credit limit (₹)', numberInput('credit_limit', { value: party.credit_limit ?? 0 }),
      'You are warned on the sale screen when their balance reaches this. 0 for no limit.')));
}

async function paymentForm(query) {
  let party = query.get('party') ? await api('GET', `/parties/${query.get('party')}`) : null;
  const type = party?.type ?? (query.get('type') === 'supplier' ? 'supplier' : 'customer');
  const receipt = type === 'customer';
  const ref = newRef();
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
      if (!(Number(data.amount) > 0)) throw new ApiError('Enter an amount more than 0.');
      await api('POST', '/payments', { ...data, party_id: party.id, client_ref: ref });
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

// ── accounting ── (expenses, cash and bank book, day book, profit and loss)
const MODES = [['cash', 'Cash'], ['upi', 'UPI'], ['bank', 'Bank transfer'], ['cheque', 'Cheque']];
const modeLabel = mode => MODES.find(([value]) => value === mode)?.[1] ?? mode;
const monthStart = () => `${todayIso().slice(0, 8)}01`;
const periodQuery = (from, to) => `from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`;

// A refused report (say, dates the wrong way round) is shown beside the date
// chooser instead of replacing the page, so the dates can be put right.
async function loadReport(path) {
  try {
    return [await api('GET', path), null];
  } catch (err) {
    if (!(err instanceof ApiError)) throw err;
    return [null, err.message];
  }
}

function periodForm(path, from, to) {
  return h('form', {
    class: 'panel', onsubmit: e => { e.preventDefault(); const d = new FormData(e.target); go(`${path}?${periodQuery(d.get('from'), d.get('to'))}`); },
  }, h('div', { class: 'grid2' },
    field('From', input('from', { type: 'date', value: from, required: true })),
    field('To', input('to', { type: 'date', value: to, required: true }))),
  h('button', { class: 'btn', type: 'submit' }, 'Show period'));
}

async function expensesList() {
  const expenses = await api('GET', '/expenses');
  const entry = e => {
    const named = `${e.category} expense of ${money(e.amount)} on ${showDate(e.date)}`;
    const remove = h('button', { type: 'button', class: 'btn quiet danger', 'aria-label': `Delete ${named}`, onclick: () => ask() }, 'Delete');
    const box = h('div', { class: 'stack' }, h('div', { class: 'row' },
      h('div', null, h('strong', null, e.category),
        h('small', null, [showDate(e.date), modeLabel(e.mode), e.note].filter(Boolean).join(' · '))),
      h('div', { class: 'end' }, h('span', { class: 'num' }, money(e.amount)), isAdmin() && h('div', null, remove))));
    const ask = () => {
      const alert = h('p', { class: 'alert', role: 'alert', hidden: true });
      const confirm = h('div', { class: 'panel stack', role: 'group', 'aria-label': 'Delete expense' },
        h('p', null, `Delete the ${named}? It is taken out of the cash and bank book and the profit and loss. This can’t be undone.`),
        alert,
        h('div', { class: 'actions' },
          h('button', {
            class: 'btn danger', type: 'button',
            onclick: async () => {
              try { await api('DELETE', `/expenses/${e.id}`); render(); } catch (err) { alert.textContent = err.message; alert.hidden = false; }
            },
          }, 'Delete expense'),
          h('button', { class: 'btn', type: 'button', onclick: () => { confirm.remove(); remove.focus(); } }, 'Keep expense')));
      box.replaceChildren(box.firstChild, confirm);
      confirm.querySelectorAll('button').forEach((b, i, all) => { if (i === all.length - 1) b.focus(); });
    };
    return box;
  };
  return page('Expenses', { back: ['more', 'More'], action: link('Add expense', 'expenses/new', 'btn primary') },
    list(expenses, entry,
      empty('No expenses yet. Rent, salaries, bills and other running costs are recorded here.', link('Add first expense', 'expenses/new', 'btn primary'))));
}

async function expenseForm() {
  const categories = await api('GET', '/expenses/categories');
  return page('Add expense', { back: ['expenses', 'Expenses'] },
    form('Save expense', async data => {
      await api('POST', '/expenses', data);
      go('expenses');
    },
    h('div', { class: 'grid2' },
      field('Amount (₹)', numberInput('amount', { required: true })),
      field('Date', input('date', { type: 'date', value: todayIso(), required: true }))),
    field('Category', h('select', { name: 'category', required: true },
      h('option', { value: '' }, 'Choose a category'), categories.map(c => h('option', { value: c }, c)))),
    field('Paid by', h('select', { name: 'mode' }, MODES.map(([v, l]) => h('option', { value: v }, l))),
      'Cash shows in the cash book. UPI, bank transfer and cheque show in the bank book.'),
    field('Note', input('note', { placeholder: 'What it was for, bill no.…' }))));
}

async function cashBook(account, query) {
  const from = query.get('from') || monthStart();
  const to = query.get('to') || todayIso();
  const cash = account === 'cash';
  const [book, problem] = await loadReport(`/reports/cash-book?account=${account}&${periodQuery(from, to)}`);
  const stat = (label, value) => h('div', { class: 'stat' }, h('span', null, label), h('b', null, value));
  // Wide screens get Date, In, Out and Balance columns. Phones get two: the details with
  // the date under them, and one signed amount with the running balance under it, so
  // nothing has to be scrolled sideways to be read.
  const th = (label, cls) => h('th', { class: cls, scope: 'col' }, label);
  const td = (value, cls) => h('td', { class: cls }, value);
  const total = (label, value) => h('tr', null, td('', 'wide-only'), td(h('strong', null, label), 'wrap'), td('', 'wide-only'), td('', 'wide-only'),
    td(h('strong', null, money(value)), 'num narrow-only'), td(h('strong', null, money(value)), 'num wide-only'));
  const entry = e => {
    const extra = [!cash && modeLabel(e.mode), e.note].filter(Boolean).join(' · ');
    return h('tr', null, td(h('span', { class: 'num' }, showDate(e.date)), 'wide-only'),
      td(h(e.link ? 'a' : 'div', { class: e.link && 'fill', href: e.link ? `#/${e.link}` : undefined }, e.detail,
        h('div', null, h('small', null, h('span', { class: 'narrow-only' }, showDate(e.date), extra && ' · '), extra))), 'wrap'),
      td(e.received ? money(e.received) : '', 'num wide-only'), td(e.paid ? money(e.paid) : '', 'num wide-only'),
      td([e.received ? `+${money(e.received)}` : money(-e.paid), h('div', null, h('small', null, `Balance ${money(e.balance)}`))], 'num narrow-only'),
      td(money(e.balance), 'num wide-only'));
  };
  return page(cash ? 'Cash book' : 'Bank book', {
    back: ['more', 'More'],
    action: link(cash ? 'View bank book' : 'View cash book', `books/${cash ? 'bank' : 'cash'}?${periodQuery(from, to)}`),
  },
    h('p', { class: 'muted' }, cash
      ? 'Money received and paid in cash.'
      : 'Money received and paid by UPI, bank transfer and cheque.'),
    periodForm(`books/${account}`, from, to),
    problem && h('p', { class: 'alert', role: 'alert' }, problem),
    book && [
      h('h2', null, `${showDate(book.from)} to ${showDate(book.to)}`),
      h('div', { class: 'stats' },
        stat('Opening balance', money(book.opening)), stat('Money in', money(book.received)),
        stat('Money out', money(book.paid)), stat('Closing balance', money(book.closing))),
      h('h2', null, 'Entries'),
      book.entries.length ? [
        h('p', { class: 'muted narrow-only' }, 'A plus is money in. A minus is money out.'),
        h('div', { class: 'scroll' }, h('table', null,
          h('thead', null, h('tr', null, th('Date', 'wide-only'), th('Details'), th('In', 'num wide-only'), th('Out', 'num wide-only'),
            th('Amount', 'num narrow-only'), th('Balance', 'num wide-only'))),
          h('tbody', null, total('Opening balance', book.opening), book.entries.map(entry), total('Closing balance', book.closing)))),
      ]
        : empty(`No ${cash ? 'cash' : 'bank'} entries in this period. Receipts from customers, payments to suppliers and expenses appear here once recorded.`,
          link('Record receipt', 'payments/new?type=customer', 'btn primary')),
    ]);
}

async function dayBook(query) {
  const date = query.get('date') || todayIso();
  const [book, problem] = await loadReport(`/reports/day-book?date=${encodeURIComponent(date)}`);
  const shift = days => new Date(Date.parse(date) + days * 86400000).toISOString().slice(0, 10);
  const paidBy = e => [modeLabel(e.mode), e.note].filter(Boolean).join(' · ');
  const sections = [
    ['sale', 'Sales', e => `Invoice ${e.number}`],
    ['purchase', 'Purchases', e => `Bill ${e.number}`],
    ['sales_return', 'Sales returns', e => [`Credit note ${e.number}`, e.note].filter(Boolean).join(' · ')],
    ['purchase_return', 'Purchase returns', e => [`Debit note ${e.number}`, e.note].filter(Boolean).join(' · ')],
    ['receipt', 'Receipts from customers', paidBy],
    ['payment', 'Payments to suppliers', paidBy],
    ['expense', 'Expenses', paidBy],
  ];
  return page('Day book', { back: ['more', 'More'] },
    h('form', {
      class: 'panel', onsubmit: e => { e.preventDefault(); go(`day-book?date=${encodeURIComponent(new FormData(e.target).get('date'))}`); },
    }, field('Day', input('date', { type: 'date', value: date, required: true })),
    h('button', { class: 'btn', type: 'submit' }, 'Show day')),
    problem && h('p', { class: 'alert', role: 'alert' }, problem),
    book && [
      h('div', { class: 'actions' }, link('Go to previous day', `day-book?date=${shift(-1)}`), link('Go to next day', `day-book?date=${shift(1)}`)),
      h('p', { class: 'muted' }, `${showDate(book.date)} · ${count(book.entries.length, 'entry', 'entries')}. Cancelled bills are left out.`),
      book.entries.length
        ? sections.map(([type, label, sub]) => {
          const rows = book.entries.filter(e => e.type === type);
          return rows.length > 0 && [
            h('h2', null, `${label} · ${money(book.totals[type])}`),
            list(rows, e => row(e.link, e.title, sub(e), money(e.amount))),
          ];
        })
        : empty(`Nothing was recorded on ${showDate(book.date)}. Choose another day, or start a bill.`,
          link('New sale', 'sales/new', 'btn primary')),
    ]);
}

async function profitLoss(query) {
  const from = query.get('from') || monthStart();
  const to = query.get('to') || todayIso();
  const [pl, problem] = await loadReport(`/reports/profit-loss?${periodQuery(from, to)}`);
  const stat = (label, value) => h('div', { class: 'stat' }, h('span', null, label), h('b', null, value));
  const line = (label, amount, strong) => h('tr', null,
    h('td', null, strong ? h('strong', null, label) : label),
    h('td', { class: 'num' }, strong ? h('strong', null, money(amount)) : money(amount)));
  const net = pl && (pl.netProfit < 0 ? ['Net loss', -pl.netProfit] : ['Net profit', pl.netProfit]);
  return page('Profit and loss', { back: ['more', 'More'] },
    periodForm('profit-loss', from, to),
    problem && h('p', { class: 'alert', role: 'alert' }, problem),
    pl && [
      h('h2', null, `${showDate(pl.from)} to ${showDate(pl.to)}`),
      pl.sales || pl.salesReturns || pl.expenses.length ? [
        h('div', { class: 'stats' },
          stat('Net sales', money(pl.netSales)), stat('Gross profit', money(pl.grossProfit)),
          stat('Expenses', money(pl.totalExpenses)), stat(net[0], money(net[1]))),
        h('h2', null, 'Statement'),
        h('div', { class: 'scroll' }, h('table', null,
          h('thead', null, h('tr', null, h('th', { scope: 'col' }, 'Particulars'), h('th', { class: 'num', scope: 'col' }, 'Amount'))),
          h('tbody', null,
            line('Sales, before GST', pl.sales),
            line('Less sales returns', pl.salesReturns),
            line('Net sales', pl.netSales, true),
            line('Less cost of goods sold', pl.costOfGoods),
            line('Gross profit', pl.grossProfit, true),
            pl.expenses.length
              ? pl.expenses.map(e => line(`Expense: ${e.category}`, e.amount))
              : h('tr', null, h('td', { colSpan: 2 }, h('span', { class: 'muted' }, 'No expenses recorded in this period.'))),
            line('Less total expenses', pl.totalExpenses),
            line(net[0], net[1], true)))),
        h('div', { class: 'actions' }, link('Add expense', 'expenses/new'), link('View expenses', 'expenses')),
        h('p', { class: 'muted' }, 'Sales are counted before GST. Cost of goods sold uses each batch’s purchase rate, with goods returned to stock taken back out. Cancelled bills are left out.'),
      ] : empty('No sales or expenses in this period. Choose other dates, or record an expense.',
        link('Add expense', 'expenses/new', 'btn primary')),
    ]);
}
// ── end accounting ──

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

async function lowStock() {
  const rows = await api('GET', '/reports/low-stock');
  return page('Low stock', { back: ['', 'Home'] },
    h('p', { class: 'muted' }, 'Items at or below the reorder level you set on them.'),
    list(rows, i => row(`items/${i.id}`, i.name, [i.manufacturer, i.pack].filter(Boolean).join(' · '),
      `${i.stock} in stock`, h('small', null, `Reorder at ${i.reorder_level}`)),
    empty('Nothing is running low. Set a reorder level on an item to be warned here.', link('Go to stock', 'stock'))));
}

async function reports(query) {
  const from = query.get('from') || `${todayIso().slice(0, 8)}01`;
  const to = query.get('to') || todayIso();
  let s = null;
  let problem = null;
  try {
    s = await api('GET', `/reports/summary?from=${from}&to=${to}`);
  } catch (err) {
    if (!(err instanceof ApiError)) throw err;
    problem = err.message;
  }
  const stat = (label, value, sub) => h('div', { class: 'stat' }, h('span', null, label), h('b', null, value), sub && h('span', null, sub));
  const th = (label, num) => h('th', { class: num && 'num', scope: 'col' }, label);
  const td = (value, num) => h('td', { class: num && 'num' }, value);
  const sum = key => round2(s.gstByRate.reduce((t, r) => t + r[key], 0));
  const download = (kind, label) => h('a', { class: 'btn', href: `/api/reports/register.csv?kind=${kind}&from=${from}&to=${to}`, download: '' }, label);
  const picker_ = h('form', {
    class: 'panel', onsubmit: e => { e.preventDefault(); const d = new FormData(e.target); go(`reports?from=${d.get('from')}&to=${d.get('to')}`); },
  }, h('div', { class: 'grid2' },
    field('From', input('from', { type: 'date', value: from, required: true })),
    field('To', input('to', { type: 'date', value: to, required: true }))),
  h('button', { class: 'btn', type: 'submit' }, 'Show report'));
  if (problem) return page('Reports', { back: ['more', 'More'] }, picker_, h('p', { class: 'alert', role: 'alert' }, problem));
  return page('Reports', { back: ['more', 'More'] },
    picker_,
    h('h2', null, `${showDate(s.from)} to ${showDate(s.to)}`),
    h('div', { class: 'stats' },
      stat('Sales', money(s.sales.total), count(s.sales.count, 'invoice')),
      stat('Purchases', money(s.purchases.total), count(s.purchases.count, 'bill')),
      stat('Estimated gross profit', money(s.grossProfit), 'Sales less cost of goods'),
      stat('Sales returns', money(s.salesReturns.total), count(s.salesReturns.count, 'note')),
      stat('Purchase returns', money(s.purchaseReturns.total), count(s.purchaseReturns.count, 'note')),
      stat('GST collected less GST paid', money(round2(sum('salesTax') - sum('purchaseTax'))), 'After returns')),
    h('h2', null, 'GST by rate (after returns)'),
    s.gstByRate.length ? h('div', { class: 'scroll' }, h('table', null,
      h('thead', null, h('tr', null, th('GST %'), th('Sales taxable', true), th('GST on sales', true), th('Purchase taxable', true), th('GST on purchases', true))),
      h('tbody', null, s.gstByRate.map(r => h('tr', null, td(`${r.rate}%`), td(money(r.salesTaxable), true), td(money(r.salesTax), true),
        td(money(r.purchaseTaxable), true), td(money(r.purchaseTax), true)))))) : h('p', { class: 'muted' }, 'No bills in this period.'),
    s.hsn.length > 0 && [h('h2', null, 'Sales by HSN code'), h('div', { class: 'scroll' }, h('table', null,
      h('thead', null, h('tr', null, th('HSN'), th('GST %'), th('Qty', true), th('Taxable', true), th('GST', true))),
      h('tbody', null, s.hsn.map(r => h('tr', null, td(r.hsn || '—'), td(`${r.gst_rate}%`), td(String(r.qty), true),
        td(money(r.taxable), true), td(money(r.tax), true))))))],
    h('h2', null, 'Download for your accountant'),
    h('div', { class: 'actions' }, download('sales', 'Download sales register'), download('purchases', 'Download purchase register')),
    h('p', { class: 'muted' }, 'CSV files open in Excel. Cancelled bills are left out.'));
}

async function users() {
  const rows = await api('GET', '/users');
  return page('Users', { back: ['more', 'More'], action: link('Add user', 'users/new', 'btn primary') },
    list(rows, u => row(`users/${u.id}/edit`, u.name, `${u.username} · ${u.role === 'admin' ? 'Admin' : 'Staff'}`,
      null, u.active ? null : h('span', { class: 'tag danger' }, 'Deactivated')), null));
}

async function userForm(id) {
  const user = id ? (await api('GET', '/users')).find(u => u.id === Number(id)) : null;
  if (id && !user) throw new ApiError('User not found.');
  const roleField = field('Role', h('select', { name: 'role' },
    [['staff', 'Staff — billing, stock and payments'], ['admin', 'Admin — also users, cancellations and business details']]
      .map(([v, l]) => h('option', { value: v, selected: v === (user?.role ?? 'staff') }, l))));
  return page(user ? `Edit ${user.name}` : 'Add user', { back: ['users', 'Users'] },
    form(user ? 'Save user' : 'Add user', async data => {
      if (user) {
        await api('PUT', `/users/${id}`, { name: data.name, role: data.role, active: data.active === 'on', password: data.password || undefined });
      } else {
        await api('POST', '/users', data);
      }
      go('users');
    },
    field('Name', input('name', { value: user?.name ?? '', required: true, autocomplete: 'off' })),
    user ? null : field('Username', input('username', { autocapitalize: 'none' }), 'They sign in with this. It can’t be changed later.'),
    roleField,
    field(user ? 'New password' : 'Password', input('password', { type: 'password', autocomplete: 'new-password' }),
      user ? 'Leave blank to keep their current password. Changing it signs them out.' : 'At least 8 characters.'),
    user && h('label', { class: 'check' }, h('input', { type: 'checkbox', name: 'active', checked: Boolean(user.active) }),
      h('span', null, 'Can sign in', h('small', { class: 'block' }, 'Untick to deactivate this user without deleting their history.')))));
}

function passwordForm() {
  const saved = h('p', { class: 'muted', role: 'status', hidden: true }, 'Password changed.');
  return page('Change password', { back: ['more', 'More'] },
    form('Change password', async data => {
      saved.hidden = true;
      if (data.password !== data.confirm) throw new ApiError('The two new passwords don’t match.');
      await api('PUT', '/me/password', { current: data.current, password: data.password });
      saved.hidden = false;
    },
    field('Current password', input('current', { type: 'password', autocomplete: 'current-password' })),
    field('New password', input('password', { type: 'password', autocomplete: 'new-password' }), 'At least 8 characters.'),
    field('Confirm new password', input('confirm', { type: 'password', autocomplete: 'new-password' })),
    saved));
}

function more() {
  return page('More', {},
    h('ul', { class: 'list' }, [
      ['orders', 'Orders', 'Orders taken from customers, waiting to be invoiced'],
      ['parties/customer', 'Customers', 'Ledgers and balances'],
      ['parties/supplier', 'Suppliers', 'Ledgers and balances'],
      ['payments/new?type=customer', 'Record receipt', 'Money received from a customer'],
      ['payments/new?type=supplier', 'Record payment', 'Money paid to a supplier'],
      ['outstanding/customer', 'Customers owe you', 'Outstanding receivables'],
      ['outstanding/supplier', 'You owe suppliers', 'Outstanding payables'],
      ['returns', 'Returns', 'Sales returns and purchase returns'],
      ['expenses', 'Expenses', 'Rent, salaries and other running costs'],
      ['books/cash', 'Cash and bank book', 'Money in and out with a running balance'],
      ['day-book', 'Day book', 'Everything recorded on one day'],
      ['profit-loss', 'Profit and loss', 'Sales, cost of goods, expenses, net profit'],
      ['reports', 'Reports', 'Sales, purchases, GST, profit, downloads'],
      ['expiry', 'Expiry', 'Expired and near-expiry batches'],
      ['low-stock', 'Low stock', 'Items at or below reorder level'],
      isAdmin() && ['users', 'Users', 'Who can sign in, and their roles'],
      isAdmin() && ['settings', 'Business details', 'Name, address, GSTIN, licence'],
      isAdmin() && ['data', 'Import and export', 'Move data in or out with spreadsheets'],
      ['password', 'Change password', `Signed in as ${me.name} (${me.username})`],
    ].filter(Boolean).map(([path, title, sub]) => h('li', null, row(path, title, sub)))),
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
  [/^orders$/, ordersList, 'more'], [/^orders\/new$/, orderForm, 'more'], [/^orders\/(\d+)$/, orderView, 'more'],
  [/^stock$/, stock, 'stock'], [/^items\/new$/, () => itemForm(), 'stock'],
  [/^items\/(\d+)$/, itemView, 'stock'], [/^batches\/(\d+)\/edit$/, batchForm, 'stock'], [/^items\/(\d+)\/edit$/, itemForm, 'stock'],
  [/^more$/, more, 'more'], [/^parties\/(customer|supplier)$/, parties, 'more'],
  [/^parties\/new$/, q => partyForm(null, q), 'more'], [/^parties\/(\d+)$/, partyView, 'more'],
  [/^parties\/(\d+)\/edit$/, partyForm, 'more'], [/^payments\/new$/, paymentForm, 'more'],
  [/^returns$/, returnsList, 'more'], [/^returns\/new$/, q => returnForm(q), 'more'], [/^returns\/(\d+)$/, id => billView('returns', id), 'more'],
  [/^reports$/, reports, 'more'], [/^low-stock$/, lowStock, 'home'], [/^password$/, passwordForm, 'more'],
  [/^users$/, users, 'more'], [/^users\/new$/, () => userForm(), 'more'], [/^users\/(\d+)\/edit$/, userForm, 'more'],
  [/^outstanding\/(customer|supplier)$/, outstanding, 'home'], [/^expiry$/, expiry, 'home'], [/^settings$/, settings, 'more'],
  [/^expenses$/, expensesList, 'more'], [/^expenses\/new$/, expenseForm, 'more'], [/^books\/(cash|bank)$/, cashBook, 'more'],
  [/^day-book$/, dayBook, 'more'], [/^profit-loss$/, profitLoss, 'more'],
  [/^data$/, dataHub, 'more'], [/^import\/(items|parties|stock)$/, importForm, 'more'],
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
        h('div', { class: 'actions centre' }, h('button', { class: 'btn primary', type: 'button', onclick: render }, 'Try again'), link('Go to home', ''))));
  }
  if (mine !== renderSeq || !main) return;
  for (const a of nav.querySelectorAll('a')) {
    if (a.dataset.tab === tab) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  }
  main.replaceChildren(view);
  window.scrollTo(0, 0);
  // Tell screen-reader and keyboard users that the page changed.
  const heading = main.querySelector('h1');
  document.title = heading ? `${heading.textContent} · Pharma ERP` : 'Pharma ERP';
  heading?.focus({ preventScroll: true });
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
  me = session.user;
  if (!session.signedIn) return authScreen(session);
  main = h('main', { id: 'main' });
  nav = h('nav', { class: 'tabs', 'aria-label': 'Main' }, h('span', { class: 'brand' }, 'Pharma ERP'),
    TABS.map(([path, label, tab]) => { const a = h('a', { href: `#/${path}` }, label); a.dataset.tab = tab; return a; }));
  root.replaceChildren(h('a', { class: 'skip', href: '#main', onclick: e => { e.preventDefault(); main.querySelector('h1')?.focus(); } }, 'Skip to content'),
    h('div', { class: 'shell' }, nav, main));
  render();
}

window.addEventListener('hashchange', render);
boot();
