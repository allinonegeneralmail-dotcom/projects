import { severity, formatCountdown } from './lib/usage.js';

const STALE_MS = 60 * 1000;
const $ = id => document.getElementById(id);

const ERRORS = {
  network: 'Couldn’t reach claude.ai. Check your connection, then refresh.',
  'no-org': 'No Claude organization was found on this account.',
  'bad-response': 'claude.ai sent a response this extension can’t read yet.',
};

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function money(amount, currency) {
  try {
    return new Intl.NumberFormat(undefined, { style: 'currency', currency }).format(amount);
  } catch {
    return `${amount.toFixed(2)} ${currency}`;
  }
}

function resetText(resetsAt, fallback) {
  const countdown = formatCountdown(resetsAt);
  if (!countdown) return { text: fallback, title: '' };
  const when = new Date(resetsAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  return { text: countdown === 'now' ? 'Resetting now' : `Resets ${countdown}`, title: when };
}

function limitRow({ label, percent, valueText, metaText, metaTitle }) {
  const row = el('section', 'limit');
  row.dataset.severity = severity(percent);

  const head = el('div', 'limit-head');
  head.append(el('span', 'limit-label', label), el('span', 'limit-value', valueText ?? `${percent}%`));

  const bar = el('div', 'bar');
  bar.setAttribute('role', 'progressbar');
  bar.setAttribute('aria-label', label);
  bar.setAttribute('aria-valuemin', '0');
  bar.setAttribute('aria-valuemax', '100');
  bar.setAttribute('aria-valuenow', String(percent));
  const fill = el('span');
  fill.style.width = `${percent}%`;
  bar.append(fill);

  const meta = el('div', 'limit-meta', metaText);
  if (metaTitle) meta.title = metaTitle;

  row.append(head, bar, meta);
  return row;
}

function showNotice(state) {
  const notice = $('notice');
  notice.replaceChildren();
  if (!state?.error) { notice.hidden = true; return; }

  if (state.error === 'signed-out') {
    const link = el('a', '', 'Sign in to claude.ai');
    link.href = 'https://claude.ai/login';
    link.target = '_blank';
    link.rel = 'noopener';
    notice.append(link, ' in this browser, then refresh.');
  } else {
    const code = /^http-(\d+)$/.exec(state.error)?.[1];
    notice.textContent = code
      ? `claude.ai answered with error ${code}. Try refreshing in a minute.`
      : ERRORS[state.error] ?? 'Something went wrong reading your usage. Try refreshing.';
  }
  notice.hidden = false;
}

function render(state) {
  showNotice(state);

  const plan = $('plan');
  plan.hidden = !state?.plan;
  plan.textContent = state?.plan ? `${state.plan} plan` : '';

  const orgs = state?.orgs ?? [];
  $('org-row').hidden = orgs.length < 2;
  $('org').replaceChildren(...orgs.map(o => {
    const option = new Option(o.name, o.id);
    option.selected = o.id === state.orgId;
    return option;
  }));

  const main = $('limits');
  main.replaceChildren();
  const limits = state?.limits ?? [];

  for (const limit of limits) {
    const reset = resetText(limit.resetsAt, 'Not used yet');
    main.append(limitRow({ label: limit.label, percent: limit.percent, metaText: reset.text, metaTitle: reset.title }));
  }

  if (state?.credits) {
    const c = state.credits;
    const reset = resetText(c.resetsAt, c.enabled ? 'Extra usage is on' : 'Extra usage is off');
    main.append(el('h2', 'section', 'Extra usage'));
    main.append(limitRow({
      label: 'Monthly credits',
      percent: c.percent ?? 0,
      valueText: `${money(c.used, c.currency)} of ${money(c.limit, c.currency)}`,
      metaText: reset.text,
      metaTitle: reset.title,
    }));
  }
  if (state?.prepaid) {
    main.append(el('div', 'limit limit-meta', `Prepaid balance: ${money(state.prepaid.amount, state.prepaid.currency)}`));
  }

  if (!limits.length && !state?.error && state?.fetchedAt) {
    main.append(el('p', 'notice', 'No usage limits are reported for this plan yet. Send a message in Claude, then refresh.'));
  }

  $('updated').textContent = state?.fetchedAt
    ? `Updated ${new Date(state.fetchedAt).toLocaleTimeString(undefined, { timeStyle: 'short' })}`
    : '';
}

async function refresh() {
  const button = $('refresh');
  button.setAttribute('aria-busy', 'true');
  try {
    await chrome.runtime.sendMessage({ type: 'refresh' });
  } finally {
    button.removeAttribute('aria-busy');
  }
}

$('refresh').addEventListener('click', refresh);
$('org').addEventListener('change', event => {
  chrome.runtime.sendMessage({ type: 'pin-org', orgId: event.target.value });
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.state) render(changes.state.newValue);
});

const { state } = await chrome.storage.local.get('state');
render(state);
if (!state?.fetchedAt || state.error || Date.now() - state.fetchedAt > STALE_MS) refresh();
