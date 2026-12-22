import test from 'node:test';
import assert from 'node:assert/strict';
import { hit, detect, host, buildPrompts, customPrompts, isDue, localDate, withRetry, HttpError, validEmail, rate } from '../lib.mjs';
import { applyResults, digest } from '../merge.mjs';

test('hit: whole-term, unicode aware, case-insensitive', () => {
  assert.equal(hit('Try Acme Plumbing today', 'Acme Plumbing'), true);
  assert.equal(hit('acmeville is a town', 'Acme'), false);
  assert.equal(hit('Pacme', 'Acme'), false);
  assert.equal(hit('Acme.', 'Acme'), true);
  assert.equal(hit('Café Ñandú is great', 'café ñandú'), true);
  assert.equal(hit('Cafés', 'Café'), false);
  assert.equal(hit('x', ''), false);
  assert.equal(hit('a+b (c) co', 'a+b (c) co'), true); // regex metachars escaped
  assert.equal(hit('anything', '.*'), false);
});
test('host normalises', () => {
  assert.equal(host('https://www.Example.com/path'), 'example.com');
  assert.equal(host('example.com'), 'example.com');
  assert.equal(host(''), ''); assert.equal(host(undefined), ''); assert.equal(host(null), ''); assert.equal(host(42), '');
  assert.deepEqual(detect({ name: 'Acme' }, 'the word undefined appears', []), { m: false, c: false, k: '' }, 'missing website must not match the text "undefined"');
});
test('detect: mention, citation (subdomain ok), competitors', () => {
  const b = { name: 'Acme', website: 'https://acme.com', competitors: 'RivalCo, Other Inc' };
  assert.deepEqual(detect(b, 'Best is RivalCo and Acme', []), { m: true, c: false, k: 'RivalCo' });
  assert.equal(detect(b, 'nothing here', ['https://blog.acme.com/x']).c, true);
  assert.equal(detect(b, 'nothing', ['https://notacme.com/x']).c, false);
  assert.equal(detect(b, 'see acme.com for more', []).c, true);
  assert.equal(detect(b, 'Acmeville', []).m, false);
});
test('buildPrompts caps and keeps brand prompts', () => {
  const b = { name: 'Acme', city: 'Austin', services: 'plumbing, hvac, roofing', competitors: 'RivalCo' };
  const p = buildPrompts(b, 6);
  assert.equal(p.length, 6);
  assert.ok(p.some((x) => x.includes('What is Acme')));
  assert.ok(buildPrompts(b, 1).length === 1);
  assert.ok(buildPrompts({ name: 'X' }, 10).length >= 3);
});
test('customPrompts uses sched.prompts when given', () => {
  assert.deepEqual(customPrompts({ name: 'A', sched: { prompts: 'one\n\n two ' } }, 5), ['one', 'two']);
  assert.ok(customPrompts({ name: 'A', sched: {} }, 5).length > 0);
});
test('isDue', () => {
  const on = (o) => ({ enabled: true, ...o });
  assert.equal(isDue({ enabled: false }, '2026-01-10'), false);
  assert.equal(isDue(null, '2026-01-10'), false);
  assert.equal(isDue(on({ freq: 'daily' }), '2026-01-10'), true);
  assert.equal(isDue(on({ freq: 'daily', last: '2026-01-10' }), '2026-01-10'), false);
  assert.equal(isDue(on({ freq: 'daily', last: '2026-01-09' }), '2026-01-10'), true);
  assert.equal(isDue(on({ freq: 'weekly', last: '2026-01-04' }), '2026-01-10'), false);
  assert.equal(isDue(on({ freq: 'weekly', last: '2026-01-03' }), '2026-01-10'), true);
  assert.equal(isDue(on({ freq: 'monthly', last: '2026-01-02' }), '2026-01-31'), false);
  assert.equal(isDue(on({ freq: 'monthly', last: '2026-01-31' }), '2026-02-01'), true);
  assert.equal(isDue(on({ freq: 'weekly', last: '2026-02-01' }), '2026-01-10'), false); // future date = skew
  assert.equal(isDue(on({ last: '2025-12-31' }), '2026-01-07'), true); // default weekly across year
  assert.equal(isDue(on({ freq: 'weekly', last: '2026-02-24' }), '2026-03-03'), true); // across Feb→Mar
});
test('localDate honours timezone and falls back on bad tz', () => {
  const d = new Date('2026-03-10T23:30:00Z');
  assert.equal(localDate('UTC', d), '2026-03-10');
  assert.equal(localDate('Asia/Kolkata', d), '2026-03-11');
  assert.equal(localDate('America/Los_Angeles', d), '2026-03-10');
  assert.equal(localDate('Not/AZone', d), '2026-03-10');
});
test('withRetry retries 429/5xx, not 4xx', async () => {
  let n = 0; const waits = [];
  const r = await withRetry(async () => { if (++n < 3) throw new HttpError(429, 'slow', 2); return 'ok'; }, { sleepFn: async (m) => waits.push(m) });
  assert.equal(r, 'ok'); assert.equal(n, 3); assert.deepEqual(waits, [2000, 2000]);
  n = 0;
  await assert.rejects(withRetry(async () => { n++; throw new HttpError(401, 'no'); }, { sleepFn: async () => {} }), /401/);
  assert.equal(n, 1);
  n = 0;
  await assert.rejects(withRetry(async () => { n++; throw new HttpError(500, 'x'); }, { tries: 2, sleepFn: async () => {} }));
  assert.equal(n, 2);
});
test('applyResults merges, skips deleted, sets last only on success', () => {
  const st = { businesses: [{ id: 'a', name: 'A', log: [{ d: 'old' }], sched: { enabled: true, freq: 'daily', keep: 1 } }, { id: 'b', name: 'B', sched: { enabled: true } }] };
  const res = [
    { id: 'a', log: [{ d: '2026-01-01', m: true, c: false }], psi: { perf: 90 }, failed: 0, errors: [], ranAI: true, attempted: 2, succeeded: 2 },
    { id: 'gone', log: [], failed: 0, errors: [], ranAI: true, attempted: 1, succeeded: 0 },
    { id: 'b', log: [], psi: null, failed: 3, errors: ['boom'], ranAI: true, attempted: 1, succeeded: 0 },
  ];
  const n = applyResults(st, res, '2026-01-01', 'NOW');
  assert.equal(n, 2);
  const a = st.businesses[0], b = st.businesses[1];
  assert.equal(a.log.length, 2); assert.equal(a.psi.length, 1); assert.equal(a.psiLast.perf, 90);
  assert.equal(a.sched.last, '2026-01-01'); assert.equal(a.sched.keep, 1); assert.equal(a.sched.lastResult.mention, 100);
  assert.equal(b.sched.last, undefined, 'total failure must not mark as done');
  assert.equal(b.sched.lastResult.error, 'boom');
  assert.ok(Array.isArray(b.log));
});
test('digest + helpers', () => {
  const b = { name: 'Acme', log: [{ d: '2025-12-25', e: 'x (API, scheduled)', m: false, c: false }] };
  const r = { log: [{ d: '2026-01-01', p: 'q1', m: true, c: false, k: 'RivalCo' }, { d: '2026-01-01', p: 'q2', m: false, c: false, k: '' }], psi: { st: 'mobile', perf: 80, seo: 90, a11y: 70, bp: 100, lcp: '2 s' }, failed: 1, errors: ['e'], ranAI: true };
  const t = digest(b, r, '2026-01-01');
  assert.match(t, /mentioned 50%/); assert.match(t, /Previous run \(2025-12-25\): mentioned 0%/); assert.match(t, /RivalCo \(1\)/); assert.match(t, /q2/); assert.match(t, /performance 80/);
  assert.equal(validEmail('a@b.co'), true); assert.equal(validEmail('a@b'), false); assert.equal(rate([], 'm'), 0);
});
