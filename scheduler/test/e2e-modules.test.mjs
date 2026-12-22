import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { main } from '../run.mjs';
import { makePdf } from '../pdf.mjs';
import { startWorld, startSite, biz, envFor, saJson, NOW, PAGE, KEYS } from './world.mjs';

const run = (env, extra = {}) => { const lines = []; return main(env, { now: NOW, sleep: async () => {}, log: (m) => lines.push(m), allowPrivate: true, ...extra }).then((code) => ({ code, lines, all: lines.join('\n') })); };
const FULL = { enabled: true, freq: 'daily', max: 3, psi: true, site: true, watch: '', gsc: true, reviews: true, drafts: 2, autoTasks: true, email: 'o@x.co' };

async function scenario({ state, wopt, siteRoutes, envx, deps, fn, siteFn }) {
  const site = await startSite(siteRoutes || { '/': PAGE('<a href="/about">a</a>'), '/about': PAGE(), '/robots.txt': 'User-agent: *\nAllow: /\nSitemap: /sitemap.xml', '/sitemap.xml': '<urlset></urlset>', '/llms.txt': '# Acme', '/rival': '<title>Rival</title><h1>Plumbing from $99</h1><p>pricing $99</p>' });
  const s = typeof state === 'function' ? state(site.base) : state;
  const { w, srv, base } = await startWorld(s, wopt);
  try {
    const res = await run(envFor(base, { GSC_SERVICE_ACCOUNT_JSON: saJson(base), GSC_API_URL: base, GOOGLE_PLACES_API_KEY: 'places-key-123', PLACES_URL: base, ALERT_WEBHOOK_URL: base + '/hook', TELEGRAM_BOT_TOKEN: '12345:SECRETTOKEN', TELEGRAM_CHAT_ID: '99', TELEGRAM_URL: base, ...(envx || {}) }), { makePdf: async () => Buffer.from('%PDF-fake'), ...(deps || {}) });
    await fn({ ...res, w, base, site });
  } finally { srv.close(); site.srv.close(); }
}

test('all modules in one run: results land in the right places, notifications go out', () =>
  scenario({
    state: (sb) => ({ businesses: [biz({ website: sb, placeId: 'ChIJabcdefghij', sched: { ...FULL, watch: sb + '/rival' }, ranks: { 'emergency plumber': [{ d: '2026-01-27', p: 9 }] }, reviews: [], posts: [], tasks: [{ id: 'mine', title: 'user task', s: 'doing' }] })] }),
    wopt: { noMention: true },
    fn: ({ code, all, w, site }) => {
      assert.equal(code, 0, all);
      const b = w.row.data.businesses[0];
      assert.equal(b.log.length, 3); assert.ok(b.psi.length === 1);
      assert.ok(b.site.score >= 75 && b.site.site.sitemap === 'ok' && b.site.site.llms === 'ok' && b.site.pages.length >= 1, JSON.stringify(b.site));
      assert.equal(Object.keys(b.watch).length, 1); assert.equal(Object.values(b.watch)[0].prices[0], '$99');
      assert.deepEqual(b.ranks['emergency plumber'], [{ d: '2026-01-27', p: 9 }, { d: '2026-02-03', p: 7.4 }]); assert.deepEqual(b.ranks['plumber austin'], [{ d: '2026-02-03', p: 3.1 }]); assert.ok(!b.ranks.unrelated);
      assert.equal(b.posts.length, 2); assert.ok(b.posts.every((p) => p.auto && p.status === 'draft' && p.date > '2026-02-03' && p.text.startsWith('Draft')));
      assert.equal(b.reviews.length, 2); const bad = b.reviews.find((r) => r.stars === '2'); assert.equal(bad.author, 'Bob'); assert.match(bad.replyDraft, /Thank you/); assert.equal(bad.reply, '', 'draft never posted as the real reply');
      assert.ok(b.alerts.some((a) => a.type === 'zero-visibility') && b.alerts.some((a) => a.type === 'bad-review'));
      assert.ok(b.tasks.some((t) => t.title === 'user task') && b.tasks.filter((t) => t.auto).length >= 2);
      assert.equal(b.sched.last, '2026-02-03'); assert.equal(b.sched.lastResult.drafts, 2); assert.equal(b.sched.lastResult.reviews, 2); assert.ok(b.sched.lastResult.site >= 75);
      assert.equal(w.gscQueries[0].auth, 'Bearer gtok'); assert.deepEqual(w.gscQueries[0].body.dimensions, ['query']); assert.equal(w.gscQueries[0].p.includes('sc-domain%3A127.0.0.1'), true);
      assert.deepEqual(w.tokenReqs, ['urn:ietf:params:oauth:grant-type:jwt-bearer']);
      assert.equal(w.hooks.length, 1); assert.match(w.hooks[0].content, /zero-visibility|not mentioned/); assert.equal(w.hooks[0].content, w.hooks[0].text);
      assert.equal(w.telegrams.length, 1); assert.equal(w.telegrams[0].chat_id, '99'); assert.match(w.telegrams[0].p, /^\/bot12345:SECRETTOKEN\/sendMessage$/);
      assert.equal(w.emails.length, 1); assert.match(w.emails[0].subject, /alert/); assert.match(w.emails[0].text, /ALERTS/); assert.match(w.emails[0].text, /Site health/); assert.match(w.emails[0].text, /post draft/);
      for (const s of ['sk-secret-abcdef', 're_secret_123456', 'SECRETTOKEN', 'BEGIN PRIVATE KEY', 'places-key-123']) assert.ok(!all.includes(s), 'leaked ' + s);
      assert.ok(!JSON.stringify(w.row.data).match(/sk-secret|SECRETTOKEN|PRIVATE KEY|places-key/), 'no secret reached the cloud document');
    },
  }));

test('drift: mention drop raises alert + one task; re-running the same day creates no duplicates', async () => {
  const prior = ['2026-01-20', '2026-01-27'].flatMap((d) => [1, 2, 3, 4].map((i) => ({ d, e: 'openai (API, scheduled)', p: 'q' + i, m: true, c: true, k: '' })));
  await scenario({
    state: { businesses: [biz({ log: prior, sched: { enabled: true, freq: 'daily', max: 4 } })] }, wopt: { noMention: true },
    fn: async ({ code, w, base, all }) => {
      assert.equal(code, 0, all);
      let b = w.row.data.businesses[0];
      const drop = b.alerts.find((a) => a.type === 'mention-drop'); assert.match(drop.msg, /100% to 0%/);
      assert.ok(b.alerts.some((a) => a.type === 'competitor-new'), 'RivalCo/NewCo are new vs previous run');
      const nTasks = b.tasks.length, nAlerts = b.alerts.length; assert.ok(nTasks >= 2);
      assert.ok(w.hooks[0].content.includes('fell from 100% to 0%'));
      // same day again, forced
      const again = await run(envFor(base, { FORCE: '1', ALERT_WEBHOOK_URL: base + '/hook' }), { makePdf: async () => Buffer.from('x'), allowPrivate: true });
      assert.equal(again.code, 0);
      b = w.row.data.businesses[0]; assert.equal(b.tasks.length, nTasks, 'no duplicate auto tasks'); assert.equal(b.alerts.length, nAlerts, 'no duplicate alerts');
    },
  });
});

test('each module fails independently: others still saved, errors recorded, exit 2', () =>
  scenario({
    state: (sb) => ({ businesses: [biz({ website: sb, placeId: 'ChIJabcdefghij', sched: { ...FULL, watch: sb + '/rival', drafts: 0 } })] }),
    wopt: { gscFail: 403, placesFail: 500, psiFail: true, hookFail: true }, siteRoutes: { '/': PAGE(), '/robots.txt': 'User-agent: *\nAllow: /', '/rival': '<title>R</title>' },
    fn: ({ code, all, w }) => {
      assert.equal(code, 2);
      const b = w.row.data.businesses[0];
      assert.equal(b.log.length, 3, 'AI still saved'); assert.ok(b.site && b.site.score > 0, 'site audit still saved'); assert.ok(b.watch);
      assert.ok(!b.psi || b.psi.length === 0); assert.equal((b.reviews || []).length, 0); assert.equal(Object.keys(b.ranks || {}).length, 0);
      assert.equal(b.sched.last, '2026-02-03', 'partial success still advances the schedule');
      assert.match(all, /Search Console/); assert.match(all, /Reviews/); assert.match(all, /PageSpeed/); assert.match(all, /webhook for/);
      assert.equal(w.emails.length, 1, 'email still sent');
    },
  }));

test('SSRF guard: private/loopback targets are never requested when allowPrivate is off', () =>
  scenario({
    state: (sb) => ({ businesses: [biz({ website: sb, sched: { enabled: true, freq: 'daily', max: 1, site: true, watch: sb + '/rival\nhttp://169.254.169.254/latest/meta-data' } })] }),
    deps: { allowPrivate: false }, wopt: {},
    fn: ({ code, all, w, site }) => {
      assert.equal(code, 2); assert.equal(site.hits.length, 0, 'the site server must not have been contacted: ' + site.hits.join());
      assert.match(all, /not allowed|blocked/);
      const b = w.row.data.businesses[0]; assert.ok(!b.site); assert.equal(b.log.length, 1);
    },
  }));

test('redirect from a public-looking page into private space is not followed', async () => {
  const target = await startSite({ '*': 'SECRET-INTERNAL' });
  await scenario({
    state: (sb) => ({ businesses: [biz({ website: sb, sched: { enabled: true, freq: 'daily', max: 1, site: true } })] }),
    siteRoutes: { '/': { status: 302, headers: { location: target.base + '/secret' } } }, deps: { allowPrivate: false }, envx: { AI_API_KEY: '' },
    fn: ({ w }) => { assert.equal(target.hits.length, 0); },
  });
  target.srv.close();
});

test('retention runs during merge: old log compacted, document stays small', () => {
  const old = Array.from({ length: 600 }, (_, i) => ({ d: `2025-0${1 + (i % 6)}-1${i % 9}`, e: 'x (API, scheduled)', p: 'p' + i, m: i % 2 === 0, c: false, k: '' }));
  return scenario({
    state: { businesses: [biz({ log: old, psi: Array.from({ length: 90 }, (_, i) => ({ perf: i })) })] }, envx: { ALERT_WEBHOOK_URL: '', TELEGRAM_BOT_TOKEN: '' },
    fn: ({ code, w, lines }) => {
      assert.equal(code, 0); const b = w.row.data.businesses[0];
      assert.equal(b.log.length, 3, 'only today\'s entries remain'); const tot = Object.values(b.logArchive).reduce((s, x) => s + x.n, 0); assert.equal(tot, 600);
      assert.ok(Object.keys(b.logArchive).length >= 6 && Object.keys(b.logArchive).every((m) => /^2025-0\d$/.test(m)));
      assert.ok(b.psi.length <= 61);
      assert.ok(lines.some((l) => /Saved results to the cloud copy \(\d+ KB\)/.test(l)));
    },
  });
});

test('concurrent edit with new fields: user tasks/posts survive, auto items added once', async () => {
  const { w, srv, base } = await startWorld({ businesses: [biz({ sched: { ...FULL, gsc: false, reviews: false, site: false, psi: false, drafts: 1 }, tasks: [], posts: [] })] }, { noMention: true });
  let fired = false;
  w.onPatch = (ww) => { if (fired) return; fired = true; const d = structuredClone(ww.row.data); d.businesses[0].tasks.push({ id: 'u1', title: 'typed in the app', s: 'todo' }); d.businesses[0].posts.push({ id: 'p9', text: 'my post', status: 'ready' }); ww.row = { ...ww.row, data: d, updated_at: '2026-02-03T09:59:59.500Z' }; };
  try {
    const r = await run(envFor(base)); assert.equal(r.code, 0, r.all); assert.equal(w.patches, 2);
    const b = w.row.data.businesses[0]; assert.ok(b.tasks.some((t) => t.title === 'typed in the app')); assert.ok(b.tasks.some((t) => t.auto)); assert.ok(b.posts.some((p) => p.text === 'my post')); assert.equal(b.posts.filter((p) => p.auto).length, 1);
  } finally { srv.close(); }
});

test('DRY_RUN: runs every module but saves, notifies and emails nothing', () =>
  scenario({
    state: (sb) => ({ businesses: [biz({ website: sb, placeId: 'ChIJabcdefghij', sched: { ...FULL } })] }), envx: { DRY_RUN: '1' },
    fn: ({ code, w, all }) => { assert.equal(code, 0, all); assert.equal(w.patches, 0); assert.equal(w.hooks.length + w.telegrams.length + w.emails.length, 0); assert.ok(w.ai.length > 0 && w.gscQueries.length === 1 && w.placesReqs === 1); },
  }));

test('modules that need a secret are skipped with a clear message when it is missing', () =>
  scenario({
    state: (sb) => ({ businesses: [biz({ website: sb, placeId: 'ChIJabcdefghij', sched: { ...FULL, psi: false, drafts: 0, site: false } })] }),
    envx: { GSC_SERVICE_ACCOUNT_JSON: '', GOOGLE_PLACES_API_KEY: '', ALERT_WEBHOOK_URL: '', TELEGRAM_BOT_TOKEN: '' },
    fn: ({ code, all, w }) => { assert.equal(code, 0); assert.match(all, /GSC_SERVICE_ACCOUNT_JSON not set/); assert.match(all, /GOOGLE_PLACES_API_KEY not set/); assert.equal(w.gscQueries.length + w.placesReqs, 0); },
  }));

test('bad service account JSON / bad Place ID fail that module only', () =>
  scenario({
    state: (sb) => ({ businesses: [biz({ website: sb, placeId: '!!', sched: { ...FULL, psi: false, drafts: 0, site: false } })] }), envx: { GSC_SERVICE_ACCOUNT_JSON: '{"nope":1}' },
    fn: ({ code, all, w }) => { assert.equal(code, 2); assert.match(all, /client_email/); assert.match(all, /Place ID looks invalid/); assert.equal(w.row.data.businesses[0].log.length, 3); },
  }));

test('GITHUB_STEP_SUMMARY gets a table', async () => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'gs-')), 'sum.md');
  await scenario({ state: { businesses: [biz()] }, envx: { GITHUB_STEP_SUMMARY: f, ALERT_WEBHOOK_URL: '', TELEGRAM_BOT_TOKEN: '' }, fn: ({ code }) => assert.equal(code, 0) });
  const t = fs.readFileSync(f, 'utf8'); assert.match(t, /## Growth Suite scheduler · 2026-02-03/); assert.match(t, /\| Acme Plumbing \| 3 \|/);
});

test('REAL PDF: headless Chromium renders the actual report from merged data and it is attached to the email', async () => {
  const state = { businesses: [biz({ sched: { enabled: true, freq: 'daily', max: 3, email: 'o@x.co', pdf: true } })], active: 'b1', tab: 'Overview' };
  const { w, srv, base } = await startWorld(state, {});
  try {
    const r = await main(envFor(base, { REPORT_BRAND_JSON: JSON.stringify({ name: 'Brand Co', color: '#ff0000' }) }), { now: NOW, sleep: async () => {}, log: () => {}, allowPrivate: true });
    assert.equal(r, 0); assert.equal(w.emails.length, 1);
    const a = w.emails[0].attachments; assert.equal(a.length, 1); assert.match(a[0].filename, /^Acme_Plumbing-2026-02-03\.pdf$/);
    const buf = Buffer.from(a[0].content, 'base64'); assert.equal(buf.subarray(0, 5).toString(), '%PDF-'); assert.ok(buf.length > 5000, 'pdf size ' + buf.length);
  } finally { srv.close(); }
});
test('PDF failure degrades gracefully: email still sent without attachment, exit 2', () =>
  scenario({
    state: { businesses: [biz({ sched: { enabled: true, freq: 'daily', max: 1, email: 'o@x.co', pdf: true } })] }, deps: { makePdf: async () => { throw new Error('chromium missing'); } }, envx: { ALERT_WEBHOOK_URL: '', TELEGRAM_BOT_TOKEN: '' },
    fn: ({ code, w, all }) => { assert.equal(code, 2); assert.equal(w.emails.length, 1); assert.equal(w.emails[0].attachments, undefined); assert.match(all, /chromium missing/); },
  }));

test('an API error that echoes part of the service-account private key is masked in logs and stored errors', () =>
  scenario({
    state: (sb) => ({ businesses: [biz({ website: sb, sched: { enabled: true, freq: 'daily', max: 1, gsc: true } })] }), wopt: { gscEcho: true }, envx: { ALERT_WEBHOOK_URL: '', TELEGRAM_BOT_TOKEN: '' },
    fn: ({ code, all, w }) => {
      assert.equal(code, 2); assert.match(all, /Search Console/);
      const body = KEYS.privateKey.split('\n').filter((l) => l.length > 30)[1];
      assert.ok(body && !all.includes(body), 'key material in log'); assert.ok(!JSON.stringify(w.row.data).includes(body), 'key material in cloud doc');
      assert.ok(!all.includes('BEGIN PRIVATE KEY') || all.includes('***'));
    },
  }));
test('Google token endpoint rejection (bad JWT) fails only Search Console', () =>
  scenario({
    state: (sb) => ({ businesses: [biz({ website: sb, sched: { enabled: true, freq: 'daily', max: 1, gsc: true } })] }), wopt: { tokenFail: true }, envx: { ALERT_WEBHOOK_URL: '', TELEGRAM_BOT_TOKEN: '' },
    fn: ({ code, all, w }) => { assert.equal(code, 2); assert.match(all, /Search Console: HTTP 401/); assert.equal(w.gscQueries.length, 0); assert.equal(w.row.data.businesses[0].log.length, 1); },
  }));
