import test from 'node:test';
import assert from 'node:assert/strict';
import {
  pickOrg, planLabel, parseLimits, parseCredits, parsePrepaid,
  toPercent, toTime, severity, formatCountdown,
} from '../extension/lib/usage.js';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';

test('pickOrg prefers chat orgs, honours a pin, ignores malformed ids', () => {
  const orgs = [
    { uuid: A, capabilities: ['api'] },
    { uuid: B, capabilities: ['chat', 'claude_pro'] },
    { uuid: 'not-a-uuid', capabilities: ['chat'] },
  ];
  assert.equal(pickOrg(orgs).uuid, B);
  assert.equal(pickOrg(orgs, A).uuid, B, 'a pin outside the chat orgs is ignored');
  assert.equal(pickOrg([{ uuid: A }, { uuid: B }], B).uuid, B);
  assert.equal(pickOrg([]), null);
  assert.equal(pickOrg({ error: 'nope' }), null);
});

test('planLabel', () => {
  assert.equal(planLabel({ rate_limit_tier: 'default_claude_max_20x' }), 'Max 20x');
  assert.equal(planLabel({ rate_limit_tier: 'default_claude_max_5x' }), 'Max 5x');
  assert.equal(planLabel({ rate_limit_tier: 'default_claude_ai', capabilities: ['chat', 'claude_pro'] }), 'Pro');
  assert.equal(planLabel({ rate_limit_tier: 'default_claude_ai', capabilities: ['chat'] }), 'Free');
  assert.equal(planLabel({ rate_limit_tier: 'default_claude_ai', raven_type: 'team' }), 'Team');
  assert.equal(planLabel({ rate_limit_tier: 'something_new' }), null);
});

test('toPercent and toTime', () => {
  assert.equal(toPercent(41.6), 42);
  assert.equal(toPercent(130), 100);
  assert.equal(toPercent(0), 0);
  assert.equal(toPercent(null), null);
  assert.equal(toPercent('x'), null);
  assert.equal(toTime('2026-12-01T10:00:00Z'), Date.UTC(2026, 11, 1, 10));
  assert.equal(toTime(1_800_000_000), 1_800_000_000_000);
  assert.equal(toTime(null), null);
  assert.equal(toTime('garbage'), null);
});

test('parseLimits reads the flat buckets', () => {
  const limits = parseLimits({
    five_hour: { utilization: 12, resets_at: '2026-12-01T10:00:00Z' },
    seven_day: { utilization: 55.4, resets_at: null },
    seven_day_opus: null,
    seven_day_sonnet: { utilization: 3, resets_at: '2026-12-05T10:00:00Z' },
  });
  assert.deepEqual(limits.map(l => [l.key, l.percent]), [['session', 12], ['weekly', 55], ['model:sonnet', 3]]);
  assert.equal(limits[1].resetsAt, null);
});

test('parseLimits prefers the limits array and keeps flat buckets it lacks', () => {
  const limits = parseLimits({
    limits: [
      { kind: 'weekly_scoped', percent: 80, resets_at: 1_800_000_000, scope: { model: { display_name: 'Fable' } } },
      { kind: 'weekly_all', percent: 30, resets_at: 1_800_000_000 },
      { kind: 'session', percent: 91, resets_at: 1_799_000_000 },
      { kind: 'mystery', percent: 5 },
    ],
    five_hour: { utilization: 1, resets_at: null },
    seven_day_opus: { utilization: 7, resets_at: null },
  });
  assert.deepEqual(limits.map(l => [l.key, l.percent]),
    [['session', 91], ['weekly', 30], ['model:fable', 80], ['model:opus', 7]]);
  assert.equal(limits[2].label, 'Weekly · Fable');
});

test('parseLimits survives junk', () => {
  assert.deepEqual(parseLimits(null), []);
  assert.deepEqual(parseLimits({ limits: 'no', five_hour: 'no' }), []);
});

test('parseCredits', () => {
  assert.equal(parseCredits({}, null), null);
  assert.equal(parseCredits({ extra_usage: { is_enabled: false, used_credits: 0, monthly_limit: 5000 } }, null), null);
  const c = parseCredits(
    { extra_usage: { is_enabled: true, used_credits: 1250, monthly_limit: 5000, currency: 'eur' } },
    { used_credits: 9999, monthly_credit_limit: 10000, disabled_until: '2027-01-01T00:00:00Z' },
  );
  assert.deepEqual([c.used, c.limit, c.currency, c.percent], [12.5, 50, 'EUR', 25]);
  assert.equal(c.resetsAt, Date.UTC(2027, 0, 1));
  const o = parseCredits({ extra_usage: null }, { is_enabled: true, used_credits: 500, monthly_credit_limit: 2000 });
  assert.deepEqual([o.used, o.limit, o.currency], [5, 20, 'USD']);
});

test('parsePrepaid', () => {
  assert.deepEqual(parsePrepaid({ amount: 500, currency: 'EUR' }), { amount: 5, currency: 'EUR' });
  assert.equal(parsePrepaid({ amount: 0 }), null);
  assert.equal(parsePrepaid(null), null);
});

test('severity and formatCountdown', () => {
  assert.deepEqual([0, 69, 70, 89, 90, 100].map(severity),
    ['ok', 'ok', 'warning', 'warning', 'critical', 'critical']);
  const now = 1_000_000_000_000;
  assert.equal(formatCountdown(now + (2 * 3600 + 14 * 60) * 1000, now), 'in 2h 14m');
  assert.equal(formatCountdown(now + (3 * 86400 + 4 * 3600) * 1000, now), 'in 3d 4h');
  assert.equal(formatCountdown(now + 40_000, now), 'in 40s');
  assert.equal(formatCountdown(now - 1, now), 'now');
  assert.equal(formatCountdown(null, now), null);
});
