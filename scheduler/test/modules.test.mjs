import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, createVerify } from 'node:crypto';
import { safeUrl, get, auditPage, parseRobots, auditSite, meta } from '../site.mjs';
import { snapshot, diff, watchUrls } from '../watch.mjs';
import { signJwt, parseSa, ranksFromRows, gscSite } from '../gsc.mjs';
import { parseDrafts } from '../drafts.mjs';
import { computeAlerts, autoTasks, previousRun, alertText } from '../alerts.mjs';
import { trim, sizeKB } from '../retention.mjs';
import { applyResults } from '../merge.mjs';
import { addDays } from '../lib.mjs';

const resp = (status, body = '', headers = {}) => new Response(body, { status, headers });
const GOOD = `<!doctype html><html lang="en"><head><title>Acme Plumbing – 24/7 Austin Plumber</title><meta name="description" content="Fast local plumbing."><meta name="viewport" content="width=device-width"><link rel="canonical" href="https://acme.test/"><meta property="og:title" content="x"><meta property="og:image" content="y"><script type="application/ld+json">{"@type":"LocalBusiness"}</script></head><body><h1>Plumbing</h1><img src=a.png alt="a"></body></html>`;

test('safeUrl blocks private/internal targets and odd schemes', () => {
  for (const u of ['http://localhost/x', 'http://127.0.0.1', 'http://10.0.0.5', 'http://192.168.1.1', 'http://172.16.0.1', 'http://172.31.255.1', 'http://169.254.169.254/latest', 'http://0.0.0.0', 'file:///etc/passwd', 'ftp://x.com', 'http://[::1]/', 'http://2130706433/', 'http://0x7f000001/', 'http://foo.internal', 'http://x.local', 'javascript:alert(1)', '']) assert.equal(safeUrl(u), null, u);
  assert.equal(safeUrl('example.com'), 'https://example.com/'); assert.equal(safeUrl('example.com:8080/x'), 'https://example.com:8080/x');
  assert.equal(safeUrl('http://172.32.0.1'), 'http://172.32.0.1/');
  assert.equal(safeUrl('http://127.0.0.1:9', true), 'http://127.0.0.1:9/');
});
test('get: follows safe redirects, refuses redirect into private space, caps body, never throws', async () => {
  const calls = [];
  const f = async (u) => { calls.push(u); if (u === 'https://a.test/') return resp(301, '', { location: 'https://b.test/x' }); if (u === 'https://b.test/x') return resp(200, 'z'.repeat(5000)); if (u === 'https://evil.test/') return resp(302, '', { location: 'http://169.254.169.254/latest/meta-data' }); throw new Error('boom'); };
  const ok = await get('https://a.test/', f, { maxBytes: 100 });
  assert.equal(ok.status, 200); assert.equal(ok.text.length, 100); assert.equal(ok.redirected, true);
  const bad = await get('https://evil.test/', f); assert.equal(bad.status, 0); assert.match(bad.error, /blocked/); assert.ok(!calls.some((c) => c.includes('169.254')));
  const err = await get('https://down.test/', f); assert.equal(err.status, 0); assert.match(err.error, /boom/);
  const loop = await get('https://l.test/', async () => resp(302, '', { location: 'https://l.test/' })); assert.match(loop.error, /too many/);
});
test('auditPage: clean page has no issues; broken pages flag the right codes', () => {
  assert.deepEqual(auditPage(GOOD, 'u', 200).issues, []);
  const codes = (h) => auditPage(h, 'u', 200).issues.map((i) => i.code);
  const bad = codes('<html><head></head><body><h1>a</h1><h1>b</h1><img src=x></body></html>');
  for (const c of ['title-missing', 'desc-missing', 'h1-multiple', 'viewport-missing', 'lang-missing', 'img-alt', 'canonical-missing', 'og-missing', 'schema-missing']) assert.ok(bad.includes(c), c);
  assert.ok(codes('<html lang=en><head><title>' + 'x'.repeat(80) + '</title><meta name="robots" content="NOINDEX, follow"></head><body></body></html>').includes('noindex'));
  assert.ok(codes(GOOD.replace('{"@type":"LocalBusiness"}', '{bad json')).includes('jsonld-invalid'));
  assert.equal(auditPage('', 'u', 404).issues[0].sev, 'high');
  assert.equal(auditPage('', 'u', 0).issues[0].code, 'status');
  // attribute order / quoting variants are still understood
  assert.equal(meta('<meta content="Hi there" name=description>', 'description'), 'Hi there');
  assert.equal(meta("<META CONTENT='Q' NAME='Description'>", 'description'), 'Q');
});
test('parseRobots: specific group beats *, allow overrides, sitemaps found', () => {
  const r = parseRobots('User-agent: *\nDisallow:\n\nUser-agent: GPTBot\nDisallow: /\n\nUser-agent: ClaudeBot\nDisallow: /\nAllow: /\nSitemap: https://x.test/s.xml # c');
  assert.equal(r.blocked('*'), false); assert.equal(r.blocked('GPTBot'), true); assert.equal(r.blocked('ClaudeBot'), false); assert.equal(r.blocked('PerplexityBot'), false);
  assert.deepEqual(r.sitemaps, ['https://x.test/s.xml']);
  assert.equal(parseRobots('User-agent: *\nDisallow: /').blocked('Googlebot'), true);
  assert.equal(parseRobots('').blocked('*'), false);
});
function fakeSite(over = {}) {
  const pages = { 'https://acme.test/': resp(200, GOOD.replace('<h1>', '<a href="/about">a</a><a href="/gone">g</a><a href="https://other.test/x">o</a><a href="mailto:a@b.c">m</a><a href="#top">t</a><h1>')), 'https://acme.test/about': resp(200, GOOD), 'https://acme.test/robots.txt': resp(200, 'User-agent: GPTBot\nDisallow: /\nSitemap: https://acme.test/sm.xml'), 'https://acme.test/sm.xml': resp(200, '<urlset></urlset>'), 'https://acme.test/llms.txt': resp(200, '# Acme'), 'https://acme.test/gone': resp(404), ...over };
  const seen = [];
  return { seen, f: async (u) => { seen.push(u); const r = pages[u]; if (!r) return resp(404); return r.clone(); } };
}
test('auditSite: relative Sitemap line in robots.txt resolves against the origin', async () => {
  const { f } = fakeSite({ 'https://acme.test/robots.txt': resp(200, 'User-agent: *\nSitemap: /sm.xml') });
  assert.equal((await auditSite({ website: 'https://acme.test' }, f)).site.sitemap, 'ok');
});
test('auditSite: aggregates page + site checks, finds broken link, AI bot blocks, scores', async () => {
  const { f, seen } = fakeSite();
  const s = await auditSite({ website: 'https://acme.test', pages: '/\n/about' }, f, { today: '2026-02-03' });
  assert.equal(s.site.robots, 'ok'); assert.equal(s.site.sitemap, 'ok'); assert.equal(s.site.llms, 'ok'); assert.equal(s.site.aiBots.GPTBot, 'blocked'); assert.equal(s.site.aiBots.ClaudeBot, 'allowed');
  assert.deepEqual(s.broken, [{ url: 'https://acme.test/gone', status: 404 }]);
  assert.equal(s.counts.med, 1); assert.equal(s.score, 94); assert.equal(s.pages.length, 2);
  assert.ok(!seen.some((u) => u.includes('other.test')), 'external links are not crawled');
  await assert.rejects(auditSite({ website: 'http://10.0.0.1' }, f), /not allowed/);
  const down = await auditSite({ website: 'http://acme.test' }, async () => resp(500));
  assert.ok(down.issues.some((i) => i.code === 'no-https') && down.issues.some((i) => i.code === 'status') && down.score < 50);
  const blockAll = fakeSite({ 'https://acme.test/robots.txt': resp(200, 'User-agent: *\nDisallow: /') });
  assert.ok((await auditSite({ website: 'https://acme.test' }, blockAll.f)).issues.some((i) => i.code === 'robots-blocks-all'));
});
test('watch: snapshot + diff only reports meaningful changes', () => {
  const a = snapshot('<title>Rival</title><meta name="description" content="d"><h1>Plumbing from $99</h1><p>Call now. Pricing $99 and $149.</p>');
  assert.deepEqual(a.prices, ['$149', '$99']); assert.equal(a.h1, 'Plumbing from $99');
  assert.deepEqual(diff(null, a), []); assert.deepEqual(diff(a, a), []);
  const b = snapshot('<title>Rival NEW</title><meta name="description" content="d"><h1>Plumbing from $79</h1><p>Call now. Pricing $79 and $149.</p>');
  const d = diff(a, b); assert.deepEqual(d.map((x) => x.field), ['title', 'h1', 'prices']); assert.equal(d[2].to, '$79'); assert.equal(d[2].from, '$99');
  const c = snapshot('<title>Rival</title><meta name="description" content="d"><h1>Plumbing from $99</h1><p>Call now. Pricing $99 and $149. Lots of brand new paragraph text here to change the page length a lot more than twenty percent.</p>');
  assert.deepEqual(diff(a, c).map((x) => x.field), ['content']);
  assert.equal(diff(a, snapshot(a.title && '<title>Rival</title><meta name="description" content="d"><h1>Plumbing from $99</h1><p>Call now. Pricing $99 and $149.</p><script>var t=Date.now()</script>')).length, 0, 'script noise ignored');
  assert.deepEqual(watchUrls({ sched: { watch: 'a.com\n\n b.com, c.com' } }), ['a.com', 'b.com', 'c.com']);
});
test('gsc: JWT is a valid RS256 signature, claims correct; keyword mapping; site default', () => {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
  const sa = { client_email: 'svc@p.iam.gserviceaccount.com', private_key: privateKey, token_uri: 'https://t.test/token' };
  const jwt = signJwt(sa, 'scope-x', 1000); const [h, p, s] = jwt.split('.');
  assert.ok(createVerify('RSA-SHA256').update(h + '.' + p).verify(publicKey, s, 'base64url'));
  assert.deepEqual(JSON.parse(Buffer.from(p, 'base64url')), { iss: sa.client_email, scope: 'scope-x', aud: 'https://t.test/token', iat: 1000, exp: 4600 });
  assert.throws(() => parseSa('nope'), /not valid JSON/); assert.throws(() => parseSa('{}'), /client_email/);
  const rows = [{ keys: ['Emergency Plumber'], position: 4.26 }, { keys: ['other'], position: 1 }, { keys: ['bad'], position: 'x' }];
  assert.deepEqual(ranksFromRows(rows, { keywords: 'emergency plumber\nmissing\nbad', ranks: { other: [{ d: 'x', p: 9 }] } }), { 'emergency plumber': 4.3, other: 1 });
  assert.equal(gscSite({ website: 'https://www.acme.com/x' }), 'sc-domain:acme.com'); assert.equal(gscSite({ website: 'x', sched: { gscSite: 'https://acme.com/' } }), 'https://acme.com/'); assert.equal(gscSite({}), '');
});
test('parseDrafts: fences, bad platforms, empties, garbage', () => {
  const p = parseDrafts('Here you go:\n```json\n[{"platform":"X","text":"hi"},{"platform":"Nope","text":"yo"},{"platform":"X","text":"  "},{"text":"no platform"}]\n```');
  assert.deepEqual(p.map((x) => x.platform), ['X', 'LinkedIn', 'LinkedIn']); assert.equal(p.length, 3);
  assert.throws(() => parseDrafts('sorry, I cannot'), /JSON array/); assert.throws(() => parseDrafts('[{bad'), /./);
  assert.equal(parseDrafts(JSON.stringify([{ platform: 'X', text: 'a'.repeat(5000) }]))[0].text.length, 2200);
});
const mkLog = (d, ms, ks = []) => ms.map((m, i) => ({ d, e: 'x (API, scheduled)', p: 'p' + i, m, c: m, k: ks[i] || '' }));
test('alerts: mention drop, zero visibility, new competitor, psi, site, watch, review, run-failed', () => {
  const b = { name: 'Acme', log: [...mkLog('2026-01-01', [true, true, true, true], ['RivalCo', '', '', '']), ...mkLog('2026-01-08', [true, true, true, true], ['RivalCo'])], psi: [{ perf: 90 }], site: { score: 90, issues: [{ sev: 'high', code: 'old', url: 'u' }] } };
  assert.equal(previousRun(b, '2026-01-15').d, '2026-01-08'); assert.equal(previousRun({ log: [] }, 'x'), null);
  const r = { ranAI: true, failed: 0, log: mkLog('2026-01-15', [false, false, false, true], ['RivalCo', 'NewCo', 'NewCo', '']), psi: { perf: 45 }, site: { score: 70, issues: [{ sev: 'high', code: 'old', url: 'u' }, { sev: 'high', code: 'noindex', url: 'v', msg: 'noindex!' }, { sev: 'low', code: 'x', msg: 'm' }] }, watchChanges: [{ url: 'https://rival.test', field: 'prices', from: '$99', to: '$79' }], newReviews: [{ stars: '2', author: 'Bob', text: 'bad', key: 'g:1' }, { stars: '5', key: 'g:2' }] };
  const A = computeAlerts(b, r, '2026-01-15'); const types = A.map((a) => a.type);
  for (const t of ['mention-drop', 'competitor-new', 'psi-drop', 'psi-poor', 'site-issue', 'site-score-drop', 'competitor-change', 'bad-review']) assert.ok(types.includes(t), t);
  assert.equal(A.filter((a) => a.type === 'site-issue').length, 1, 'pre-existing high issue is not re-alerted');
  assert.equal(A.filter((a) => a.type === 'competitor-new').map((a) => a.key).join(), 'competitor-new:NewCo', 'RivalCo was already present');
  assert.equal(A.filter((a) => a.type === 'bad-review').length, 1);
  assert.ok(computeAlerts(b, { ranAI: true, failed: 0, log: mkLog('2026-01-15', [false, false, false]) }, '2026-01-15').some((a) => a.type === 'zero-visibility'));
  assert.equal(computeAlerts(b, { ranAI: true, failed: 0, log: mkLog('2026-01-15', [true, true, true, true]) }, '2026-01-15').length, 0, 'healthy run: no alerts');
  assert.equal(computeAlerts({ name: 'N', log: [] }, { ranAI: true, failed: 0, log: mkLog('2026-01-15', [true, true, true]) }, '2026-01-15').length, 0, 'first run has no baseline');
  assert.equal(computeAlerts(b, { ranAI: true, failed: 0, log: mkLog('2026-01-15', [true, true, false, false]) }, '2026-01-15', { drop: 60 }).length, 0, 'threshold respected');
  assert.ok(computeAlerts(b, { ranAI: true, failed: 3, errors: ['401'], log: [] }, '2026-01-15').some((a) => a.type === 'run-failed'));
  assert.match(alertText('Acme', A.slice(0, 1), 'D'), /Acme \(D\)\n• \[high\]/);
});
test('autoTasks: mapped, deduped against open tasks, capped, re-created after done', () => {
  const b = { name: 'Acme', tasks: [{ akey: 'zero-visibility', s: 'todo' }, { akey: 'psi-poor', s: 'done' }] };
  const A = [{ type: 'zero-visibility', key: 'zero-visibility', msg: 'm', sev: 'high' }, { type: 'psi-poor', key: 'psi-poor', msg: 'perf 40', sev: 'high' }, { type: 'competitor-new', key: 'competitor-new:RivalCo', msg: 'm' }, { type: 'competitor-new', key: 'competitor-new:RivalCo', msg: 'dup' }, { type: 'unknown', key: 'u' }];
  const T = autoTasks(b, A, '2026-01-15');
  assert.deepEqual(T.map((t) => t.akey), ['psi-poor', 'competitor-new:RivalCo']);
  assert.equal(T[0].due, '2026-01-22'); assert.equal(T[1].due, '2026-01-29'); assert.match(T[1].title, /Acme vs RivalCo/); assert.ok(T.every((t) => t.s === 'todo' && t.auto && t.id));
  assert.equal(autoTasks(b, Array.from({ length: 30 }, (_, i) => ({ type: 'site-issue', key: 'k' + i, msg: 'm' })), '2026-01-15').length, 10);
});
test('retention: archives old log into monthly totals, caps arrays, idempotent, tolerant of junk', () => {
  const today = '2026-06-30';
  const b = { log: [...mkLog('2026-01-05', [true, false]), ...mkLog('2026-01-20', [true]), ...mkLog('2026-06-01', [true, true])], psi: Array.from({ length: 100 }, (_, i) => ({ i })), alerts: Array.from({ length: 90 }, (_, i) => ({ i })), ranks: { k: Array.from({ length: 500 }, (_, i) => ({ d: 'x', p: i })) } };
  trim(b, today);
  assert.equal(b.log.length, 2); assert.deepEqual(b.logArchive, { '2026-01': { n: 3, m: 2, c: 2 } });
  assert.equal(b.psi.length, 60); assert.equal(b.psi[0].i, 40); assert.equal(b.alerts.length, 60); assert.equal(b.ranks.k.length, 400);
  const snap = JSON.stringify(b); trim(b, today); assert.equal(JSON.stringify(b), snap, 'idempotent');
  assert.doesNotThrow(() => trim({ log: 'x', psi: null, alerts: 5, ranks: 7 }, today)); assert.doesNotThrow(() => trim({}, today));
  assert.ok(sizeKB({ a: 'x'.repeat(2048) }) >= 2);
});
test('merge: ranks/posts/reviews/alerts/tasks merge idempotently, user data untouched, deleted businesses skipped', () => {
  const mk = () => ({ businesses: [{ id: 'a', name: 'A', tasks: [{ id: 'u', title: 'mine', s: 'todo' }], posts: [{ id: 'p0', key: 'auto:2026-02-03:0', text: 'existing' }], reviews: [{ key: 'g:1', stars: '5' }], ranks: { k: [{ d: '2026-02-03', p: 9 }, { d: '2026-02-01', p: 8 }] }, sched: { enabled: true } }] });
  const r = { id: 'a', log: [], failed: 0, errors: [], attempted: 3, succeeded: 3, ranks: { k: 4.2, fresh: 7 }, posts: [{ key: 'auto:2026-02-03:0', text: 'dup' }, { key: 'auto:2026-02-03:1', text: 'new' }], newReviews: [{ key: 'g:1', stars: '1' }, { key: 'g:2', stars: '3', author: 'z' }], alerts: [{ key: 'k1', d: '2026-02-03', type: 't', msg: 'm' }], tasks: [{ akey: 'zero-visibility', title: 'T', s: 'todo' }], site: { score: 80, issues: [], counts: {} }, watch: { 'https://r.test': { title: 'x', changes: [] } }, watchChanges: [{}] };
  const s = mk(); assert.equal(applyResults(s, [r, { id: 'gone', log: [], attempted: 0, succeeded: 0 }], '2026-02-03', 'NOW'), 1);
  const b = s.businesses[0];
  assert.deepEqual(b.ranks.k, [{ d: '2026-02-03', p: 4.2 }, { d: '2026-02-01', p: 8 }]); assert.deepEqual(b.ranks.fresh, [{ d: '2026-02-03', p: 7 }]);
  assert.equal(b.posts.length, 2); assert.equal(b.posts[0].text, 'existing'); assert.equal(b.reviews.length, 2); assert.equal(b.reviews[0].stars, '5'); assert.ok(b.reviews[1].id);
  assert.equal(b.alerts.length, 1); assert.equal(b.tasks.length, 2); assert.equal(b.tasks[0].title, 'mine'); assert.equal(b.site.score, 80); assert.equal(b.site.d, '2026-02-03'); assert.ok(b.watch['https://r.test']);
  assert.equal(b.sched.last, '2026-02-03'); assert.equal(b.sched.lastResult.site, 80); assert.equal(b.sched.lastResult.drafts, 2); assert.equal(b.sched.lastResult.reviews, 2);
  applyResults(s, [r], '2026-02-03', 'NOW'); // second application must not duplicate anything
  assert.equal(b.posts.length, 2); assert.equal(b.reviews.length, 2); assert.equal(b.alerts.length, 1); assert.equal(b.tasks.length, 2); assert.equal(b.ranks.k.length, 2);
  assert.equal(addDays('2026-02-28', 1), '2026-03-01'); assert.equal(addDays('2026-01-01', -1), '2025-12-31');
});

test('alert threshold is inclusive at the boundary', () => {
  const b = { name: 'A', log: mkLog('2026-01-08', [true, true, true, true]) };
  const cur = mkLog('2026-01-15', [true, true, true, false]); // 100% -> 75% = exactly 25 points
  assert.ok(computeAlerts(b, { ranAI: true, failed: 0, log: cur }, '2026-01-15', { drop: 25 }).some((a) => a.type === 'mention-drop'));
  assert.ok(!computeAlerts(b, { ranAI: true, failed: 0, log: cur }, '2026-01-15', { drop: 26 }).some((a) => a.type === 'mention-drop'));
  assert.ok(computeAlerts({ psi: [{ perf: 90 }] }, { psi: { perf: 80 }, log: [] }, 'D', { psiDrop: 10 }).some((a) => a.type === 'psi-drop'));
});
test('trim cutoff boundary: entry exactly keepDays old is kept, one day older is archived', () => {
  const b = { log: [{ d: '2026-04-01', m: true }, { d: '2026-03-31', m: false }] };
  trim(b, '2026-06-30'); assert.deepEqual(b.log.map((e) => e.d), ['2026-04-01']); assert.deepEqual(b.logArchive, { '2026-03': { n: 1, m: 0, c: 0 } });
});
