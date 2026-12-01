import {
  API_BASE, chatOrgs, orgId, pickOrg, planLabel,
  parseLimits, parseCredits, parsePrepaid, severity,
} from './lib/usage.js';

const ALARM = 'refresh-usage';
const REFRESH_MINUTES = 5;
const BADGE_COLORS = { ok: '#3b6fd4', warning: '#8f5d0e', critical: '#c53030' };

class ApiError extends Error {
  constructor(kind) { super(kind); this.kind = kind; }
}

async function getJson(url) {
  let response;
  try {
    response = await fetch(url, { credentials: 'include', headers: { Accept: 'application/json' } });
  } catch {
    throw new ApiError('network');
  }
  if (response.status === 401 || response.status === 403) throw new ApiError('signed-out');
  if (!response.ok) throw new ApiError(`http-${response.status}`);
  try {
    return await response.json();
  } catch {
    throw new ApiError('bad-response');
  }
}

// Optional endpoints: plans without credits answer 403/404, which is not an error.
const getOptional = url => getJson(url).catch(() => null);

async function load() {
  const { pinnedOrg } = await chrome.storage.local.get('pinnedOrg');
  const payload = await getJson(`${API_BASE}/organizations`);
  const org = pickOrg(payload, pinnedOrg);
  if (!org) throw new ApiError('no-org');
  const id = orgId(org);

  const [usage, overage, prepaid] = await Promise.all([
    getJson(`${API_BASE}/organizations/${id}/usage`),
    getOptional(`${API_BASE}/organizations/${id}/overage_spend_limit`),
    getOptional(`${API_BASE}/organizations/${id}/prepaid/credits`),
  ]);

  return {
    orgId: id,
    orgs: chatOrgs(payload).map(o => ({ id: orgId(o), name: String(o.name ?? 'Organization').slice(0, 80) })),
    plan: planLabel(org),
    limits: parseLimits(usage),
    credits: parseCredits(usage, overage),
    prepaid: parsePrepaid(prepaid),
  };
}

async function updateBadge(state) {
  if (state.error) {
    await chrome.action.setBadgeText({ text: state.error === 'signed-out' ? '' : '!' });
    await chrome.action.setBadgeBackgroundColor({ color: '#6b7280' });
    return;
  }
  const lead = state.limits[0];
  await chrome.action.setBadgeText({ text: lead ? `${lead.percent}%` : '' });
  if (lead) await chrome.action.setBadgeBackgroundColor({ color: BADGE_COLORS[severity(lead.percent)] });
}

let running = null;

function refresh() {
  running ??= (async () => {
    let state;
    try {
      state = { ...(await load()), error: null, fetchedAt: Date.now() };
    } catch (err) {
      // Keep the last good numbers on screen through a transient failure.
      const { state: previous } = await chrome.storage.local.get('state');
      state = { ...previous, error: err instanceof ApiError ? err.kind : 'unknown', failedAt: Date.now() };
      if (state.error === 'signed-out') state = { error: 'signed-out', failedAt: state.failedAt };
    }
    await chrome.storage.local.set({ state });
    await updateBadge({ limits: [], ...state });
    return state;
  })().finally(() => { running = null; });
  return running;
}

function schedule() {
  chrome.alarms.create(ALARM, { periodInMinutes: REFRESH_MINUTES });
}

chrome.runtime.onInstalled.addListener(() => { schedule(); refresh(); });
chrome.runtime.onStartup.addListener(() => { schedule(); refresh(); });
chrome.alarms.onAlarm.addListener(alarm => { if (alarm.name === ALARM) refresh(); });

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === 'refresh') {
    refresh().then(sendResponse);
    return true;
  }
  if (message?.type === 'pin-org' && typeof message.orgId === 'string') {
    chrome.storage.local.set({ pinnedOrg: message.orgId }).then(refresh).then(sendResponse);
    return true;
  }
  return false;
});
