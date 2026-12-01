// Pure helpers that turn claude.ai's (undocumented) usage payloads into one
// display shape. No browser APIs here, so this file runs under `node --test`.

export const API_BASE = 'https://claude.ai/api';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function orgId(org) {
  const id = org?.uuid ?? org?.organization_uuid ?? org?.id;
  return typeof id === 'string' && UUID_RE.test(id) ? id : null;
}

// Orgs that host the chat product (an account can also hold API-only orgs).
export function chatOrgs(payload) {
  const list = Array.isArray(payload) ? payload
    : Array.isArray(payload?.organizations) ? payload.organizations
    : [];
  const orgs = list.filter(o => orgId(o));
  const chat = orgs.filter(o => Array.isArray(o.capabilities) && o.capabilities.includes('chat'));
  return chat.length ? chat : orgs;
}

export function pickOrg(payload, pinnedId) {
  const orgs = chatOrgs(payload);
  return orgs.find(o => orgId(o) === pinnedId) ?? orgs[0] ?? null;
}

// Free and Pro share the tier string, so capabilities decide between them.
export function planLabel(org) {
  const tier = String(org?.rate_limit_tier ?? '').toLowerCase();
  const caps = Array.isArray(org?.capabilities) ? org.capabilities : [];
  if (tier.includes('max_20x') || tier.includes('ultra')) return 'Max 20x';
  if (tier.includes('max_5x')) return 'Max 5x';
  if (tier.includes('max') || caps.includes('claude_max')) return 'Max';
  if (tier.includes('enterprise')) return 'Enterprise';
  if (tier.includes('team')) return 'Team';
  if (tier.includes('pro') || caps.includes('claude_pro')) return 'Pro';
  if (org?.raven_type) {
    return String(org.raven_type).toLowerCase().includes('enterprise') ? 'Enterprise' : 'Team';
  }
  if (tier.includes('free') || tier === 'default' || tier === 'default_claude_ai') return 'Free';
  return null;
}

// 0–100, or null when the API gave nothing usable.
export function toPercent(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.min(100, Math.round(n));
}

// ISO string or unix seconds/milliseconds → epoch ms, else null.
export function toTime(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value <= 0) return null;
    return value < 1e12 ? value * 1000 : value;
  }
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

const FLAT_BUCKETS = [
  ['five_hour', 'session', 'Current session'],
  ['seven_day', 'weekly', 'Weekly · all models'],
  ['seven_day_opus', 'model:opus', 'Weekly · Opus'],
  ['seven_day_sonnet', 'model:sonnet', 'Weekly · Sonnet'],
];

// Returns [{ key, label, percent, resetsAt }]. Prefers the newer `limits` array
// (what the official usage page renders, and the only place newer per-model
// caps appear) and fills the gaps from the older flat buckets.
export function parseLimits(usage) {
  const out = new Map();
  const add = (key, label, percent, resetsAt) => {
    const pct = toPercent(percent);
    if (pct === null || out.has(key)) return;
    out.set(key, { key, label, percent: pct, resetsAt: toTime(resetsAt) });
  };

  for (const limit of Array.isArray(usage?.limits) ? usage.limits : []) {
    if (!limit || typeof limit !== 'object') continue;
    if (limit.kind === 'session') {
      add('session', 'Current session', limit.percent, limit.resets_at);
    } else if (limit.kind === 'weekly_all') {
      add('weekly', 'Weekly · all models', limit.percent, limit.resets_at);
    } else if (limit.kind === 'weekly_scoped') {
      const name = String(limit.scope?.model?.display_name ?? '').trim().slice(0, 40);
      if (name) add(`model:${name.toLowerCase()}`, `Weekly · ${name}`, limit.percent, limit.resets_at);
    }
  }
  for (const [field, key, label] of FLAT_BUCKETS) {
    const bucket = usage?.[field];
    if (bucket && typeof bucket === 'object') add(key, label, bucket.utilization, bucket.resets_at);
  }

  const rank = l => (l.key === 'session' ? 0 : l.key === 'weekly' ? 1 : 2);
  return [...out.values()].sort((a, b) => rank(a) - rank(b));
}

function currencyOf(value) {
  return typeof value === 'string' && /^[A-Za-z]{3}$/.test(value) ? value.toUpperCase() : 'USD';
}

// Extra-usage credits. Amounts arrive in cents. `usage.extra_usage` is scoped
// to the member; `overage_spend_limit` is the fallback and carries the reset.
export function parseCredits(usage, overage) {
  const extra = usage?.extra_usage;
  const fromExtra = extra && extra.used_credits != null && extra.monthly_limit != null
    ? { used: Number(extra.used_credits) / 100, limit: Number(extra.monthly_limit) / 100,
        currency: currencyOf(extra.currency), enabled: Boolean(extra.is_enabled) }
    : null;
  const fromOverage = overage && overage.used_credits != null && overage.monthly_credit_limit != null
    ? { used: Number(overage.used_credits) / 100, limit: Number(overage.monthly_credit_limit) / 100,
        currency: currencyOf(overage.currency), enabled: Boolean(overage.is_enabled) }
    : null;
  const base = fromExtra ?? fromOverage;
  if (!base || !Number.isFinite(base.used) || !Number.isFinite(base.limit) || base.limit <= 0) return null;
  if (!base.enabled && base.used === 0) return null;
  return {
    ...base,
    percent: toPercent((base.used / base.limit) * 100),
    resetsAt: toTime(overage?.disabled_until),
  };
}

export function parsePrepaid(prepaid) {
  if (!prepaid || prepaid.amount == null) return null;
  const amount = Number(prepaid.amount) / 100;
  if (!Number.isFinite(amount) || amount === 0) return null;
  return { amount, currency: currencyOf(prepaid.currency) };
}

export function severity(percent) {
  if (percent >= 90) return 'critical';
  if (percent >= 70) return 'warning';
  return 'ok';
}

// "in 2h 14m", "in 3d 4h", "in 40s"; "now" once the reset has passed.
export function formatCountdown(resetsAt, now = Date.now()) {
  if (!resetsAt) return null;
  const secs = Math.round((resetsAt - now) / 1000);
  if (secs <= 0) return 'now';
  const d = Math.floor(secs / 86400);
  const h = Math.floor((secs % 86400) / 3600);
  const m = Math.floor((secs % 3600) / 60);
  if (d > 0) return `in ${d}d ${h}h`;
  if (h > 0) return `in ${h}h ${m}m`;
  if (m > 0) return `in ${m}m`;
  return `in ${secs}s`;
}
