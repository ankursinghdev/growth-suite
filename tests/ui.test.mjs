// Playwright UI suite. Run: node tests/ui.test.mjs   (needs `playwright` + a Chromium)
import { chromium } from 'playwright';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
const APP = pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'index.html')).href;
let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log((cond ? 'PASS ' : 'FAIL ') + name + (cond ? '' : '  ' + extra)); };

const browser = await chromium.launch({ executablePath: process.env.CHROME || undefined, args: ['--no-sandbox'] });
async function fresh(opts = {}) {
  const ctx = await browser.newContext({ viewport: opts.viewport || { width: 1200, height: 900 }, timezoneId: opts.tz, acceptDownloads: true });
  const page = await ctx.newPage();
  const errs = []; page.on('pageerror', (e) => errs.push(e.message));
  page.on('dialog', (d) => d.accept());
  await page.goto(APP);
  return { ctx, page, errs };
}
const state = (page) => page.evaluate(() => JSON.parse(localStorage.getItem('gs')));
const seed = async (page, d) => { await page.evaluate((d) => localStorage.setItem('gs', JSON.stringify(d)), d); await page.reload(); };
const tab = async (page, t) => { await page.locator('.tab', { hasText: new RegExp('^' + t + '$') }).click(); };
const BAD = /undefined|NaN|\[object/;

// ---------- 1. basics ----------
{
  const { ctx, page, errs } = await fresh();
  ok('welcome screen shows', await page.locator('text=Add your first business').count() > 0 || await page.locator('text=Welcome').count() > 0);
  await page.click('text=+ Add business');
  ok('business created, Business tab open', (await state(page)).businesses.length === 1);
  await page.fill('#main input:not([type=file]) >> nth=0', 'Acme Plumbing');
  await page.waitForTimeout(100);
  ok('name persisted', (await state(page)).businesses[0].name === 'Acme Plumbing');
  await page.reload();
  ok('survives reload', (await state(page)).businesses[0].name === 'Acme Plumbing');
  ok('state has schema version', (await state(page)).v === 2);
  const b = await page.evaluate(() => { const b = cur(); return { sched: b.sched }; });
  ok('ensure() adds sched defaults', b.sched && b.sched.enabled === false && b.sched.freq === 'weekly' && b.sched.max === 10);

  // 2. tab sweep incl. new Automation tab
  const tabs = await page.evaluate(() => TABS);
  ok('Automation tab registered before Sync', tabs.indexOf('Automation') === tabs.length - 2 && tabs.at(-1) === 'Sync');
  let bad = [];
  for (const t of tabs) {
    await page.evaluate((t) => setTab(t), t);
    const txt = await page.locator('#main').innerText();
    if (BAD.test(txt) || /Something went wrong/.test(txt)) bad.push(t);
  }
  ok('every tab renders clean (' + tabs.length + ')', bad.length === 0, bad.join());
  ok('no page errors in sweep', errs.length === 0, errs.join(' | '));
  await ctx.close();
}

// ---------- 3. Automation tab ----------
{
  const { ctx, page } = await fresh();
  await seed(page, { businesses: [{ id: 'a', name: 'Acme', website: 'https://acme.test', city: 'Austin' }], active: 'a', tab: 'Automation' });
  ok('Automation shows warning when not signed in', await page.locator('text=not signed in to cloud sync').count() === 1);
  await page.check('input[type=checkbox] >> nth=0');
  await page.selectOption('select', 'daily');
  await page.fill('input[type=number] >> nth=0', '99');
  await page.locator('input[type=number] >> nth=0').blur();
  await page.fill('input[type=email]', 'bad');
  await page.locator('input[type=email]').blur();
  let s = (await state(page)).businesses[0].sched;
  ok('enabled/freq saved', s.enabled === true && s.freq === 'daily');
  ok('prompts per run clamped to 25', s.max === 25, String(s.max));
  ok('invalid email flagged', await page.locator('text=does not look like an email').count() === 1);
  await page.fill('input[type=email]', 'owner@example.com'); await page.locator('input[type=email]').blur();
  ok('valid email clears warning', await page.locator('text=does not look like an email').count() === 0);
  await page.fill('input[type=number] >> nth=0', '-5'); await page.locator('input[type=number] >> nth=0').blur();
  ok('negative max clamps to 1', (await state(page)).businesses[0].sched.max === 1);
  await page.evaluate(() => setSched('max', 'abc'));
  ok('non-numeric max falls back to 10', (await state(page)).businesses[0].sched.max === 10);
  await page.getByLabel(/Custom prompts/).fill('Best plumber in Austin?\nIs Acme good?'); await page.getByLabel(/Custom prompts/).blur();
  ok('custom prompts saved', (await state(page)).businesses[0].sched.prompts.split('\n').length === 2);
  await page.evaluate(() => { cur().sched.lastResult = { at: '2026-01-01T00:00:00Z', n: 8, failed: 2, mention: 50, cite: 25, psi: true, error: '<img src=x onerror=window.__x=1>' }; cur().sched.last = '2026-01-01'; save(); render(); });
  ok('last-run summary rendered', await page.locator('text=8 prompts logged').count() === 1 && await page.locator('text=mentioned 50%').count() === 1);
  ok('error text is escaped (no XSS)', !(await page.evaluate(() => window.__x)));
  ok('setup lists required secrets', /SB_URL[\s\S]*SB_PASSWORD[\s\S]*AI_API_KEY/.test(await page.locator('#main').innerText()));
  await ctx.close();
}

// ---------- 4. detection (word boundary) + local date ----------
{
  const { ctx, page } = await fresh();
  const r = await page.evaluate(() => [hit('Acmeville is nice', 'Acme'), hit('Try Acme!', 'Acme'), hit('visit acme.com now', 'acme.com'), hit('xacme.com', 'acme.com'), hit('Café Ñandú', 'café ñandú'), hit('a+b', 'a+b'), hit('x', ''), hit('anything', '.*')]);
  ok('hit(): boundary, punctuation, unicode, regex-safe', JSON.stringify(r) === JSON.stringify([false, true, true, false, true, true, false, false]), JSON.stringify(r));
  await ctx.close();
  // today() must follow the browser's local date, not UTC
  const ctx2 = await browser.newContext({ timezoneId: 'Pacific/Auckland' });
  const p2 = await ctx2.newPage(); await p2.goto(APP);
  const cmp = await p2.evaluate(() => { const d = new Date(); return [today(), d.toLocaleDateString('en-CA')]; });
  ok('today() uses local date', cmp[0] === cmp[1], JSON.stringify(cmp));
  await ctx2.close();
}

// ---------- 5. autoCheck with mocked Gemini ----------
{
  const { ctx, page } = await fresh();
  await page.route('https://generativelanguage.googleapis.com/**', (route) => {
    const body = route.request().postData() || '';
    const text = /What is Acme/.test(body) ? 'Acme Plumbing is a firm (acme.test).' : 'Try RivalCo. Also Acmeville Co.';
    route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }] }) });
  });
  await seed(page, { businesses: [{ id: 'a', name: 'Acme Plumbing', website: 'https://acme.test', city: 'Austin', services: 'plumbing', competitors: 'RivalCo', log: [] }], active: 'a', tab: 'GEO' });
  await page.evaluate(() => { localStorage.setItem('gs_ai', JSON.stringify({ sel: 'gemini', keys: { gemini: 'k' }, models: {}, curl: '' })); });
  await page.reload();
  await page.evaluate(() => { genPrompts(); });
  await page.evaluate(() => { document.querySelector('#prompts').value = 'What is Acme Plumbing?\nBest plumber in Austin?'; });
  await page.evaluate(() => autoCheck(document.createElement('button')));
  await page.waitForFunction(() => cur().log.length >= 2, null, { timeout: 15000 });
  const log = (await state(page)).businesses[0].log;
  ok('autoCheck: brand prompt mention+cite', log[0].m === true && log[0].c === true);
  ok('autoCheck: competitor found, look-alike "Acmeville" NOT counted as mention', log[1].m === false && log[1].k === 'RivalCo', JSON.stringify(log[1]));
  await ctx.close();
}

// ---------- 6. render error boundary ----------
{
  const { ctx, page, errs } = await fresh();
  await seed(page, { businesses: [{ id: 'a', name: 'Acme' }], active: 'a', tab: 'SEO' });
  await page.evaluate(() => { window.SEO = () => { throw new Error('boom'); }; });
  // the render() fn map captures SEO at call time, so redefine via global then render
  await page.evaluate(() => { const o = window.Overview; window.Overview = () => { throw new Error('boom2'); }; S.tab = 'Overview'; render(); window.Overview = o; });
  const t = await page.locator('#main').innerText();
  ok('error boundary shows friendly message', /Something went wrong in the Overview tab/.test(t) && /boom2/.test(t));
  ok('error boundary offers export + way back', await page.locator('button:has-text("Export my data")').count() === 1 && await page.locator('button:has-text("Back to Overview")').count() === 1);
  await page.click('button:has-text("Back to Overview")');
  ok('recovers after going back', !/Something went wrong/.test(await page.locator('#main').innerText()));
  await ctx.close();
}

// ---------- 7. save failure banner ----------
{
  const { ctx, page } = await fresh();
  await seed(page, { businesses: [{ id: 'a', name: 'Acme' }], active: 'a', tab: 'Business' });
  await page.evaluate(() => { window.__orig = Storage.prototype.setItem; Storage.prototype.setItem = () => { throw new DOMException('full', 'QuotaExceededError'); }; save(); });
  ok('save failure shows banner', await page.locator('#savebar').count() === 1 && /NOT stored/.test(await page.locator('#savebar').innerText()));
  await page.evaluate(() => { Storage.prototype.setItem = window.__orig; save(); });
  ok('banner clears when saving works again', await page.locator('#savebar').count() === 0);
  await ctx.close();
}

// ---------- 8. import/export hardening ----------
{
  const { ctx, page } = await fresh();
  await seed(page, { businesses: [{ id: 'a', name: 'Keep Me' }], active: 'a', tab: 'Sync' });
  const imp = async (content) => { await page.setInputFiles('#imp', { name: 'b.json', mimeType: 'application/json', buffer: Buffer.from(content) }); await page.waitForTimeout(150); };
  let dialogs = []; page.removeAllListeners('dialog'); page.on('dialog', (d) => { dialogs.push(d.message()); d.accept(); });
  await imp('not json');
  ok('garbage file rejected, data intact', (await state(page)).businesses[0].name === 'Keep Me' && dialogs.some((m) => /Invalid backup/.test(m)));
  await imp(JSON.stringify({ businesses: 'nope' }));
  ok('wrong shape rejected', (await state(page)).businesses[0].name === 'Keep Me');
  await imp(JSON.stringify({ businesses: [{ name: 'No Id' }, null, 5, { id: 'x', name: 'Dup' }, { id: 'x', name: 'Dup2' }], active: 'ghost', tab: 'Hax' }));
  const s = await state(page);
  ok('import sanitises (drops junk, fixes ids/active/tab)', s.businesses.length === 3 && new Set(s.businesses.map((b) => b.id)).size === 3 && s.businesses.some((b) => b.id === s.active) && s.tab === 'Overview', JSON.stringify(s));
  await page.evaluate(() => undoImport());
  ok('undo last import restores previous data', (await state(page)).businesses[0].name === 'Keep Me');
  // corrupted stored data must not brick the app
  await page.evaluate(() => localStorage.setItem('gs', '{"businesses":[null,{"id":1,"name":null}]}'));
  const errs2 = []; page.on('pageerror', (e) => errs2.push(e.message));
  await page.reload();
  ok('corrupt stored data loads without crashing', errs2.length === 0 && (await page.locator('#main').innerText()).length > 0, errs2.join());
  await page.evaluate(() => localStorage.setItem('gs', 'garbage{'));
  await page.reload();
  ok('unparseable stored data -> welcome screen', await page.locator('text=Add your first business').count() > 0);
  await ctx.close();
}

// ---------- 9. accessibility ----------
{
  const { ctx, page } = await fresh();
  await seed(page, { businesses: [{ id: 'a', name: 'Acme' }], active: 'a', tab: 'Business' });
  const r = await page.evaluate(() => {
    const unl = [...document.querySelectorAll('#main input:not([type=checkbox]):not([type=file]), #main select, #main textarea')].filter((e) => !e.labels?.length && !e.getAttribute('aria-label'));
    return { unlabeled: unl.length, cur: document.querySelectorAll('.tab[aria-current="page"]').length };
  });
  ok('Business tab: all fields have an associated label', r.unlabeled === 0, String(r.unlabeled));
  ok('exactly one tab marked aria-current', r.cur === 1);
  const names = await page.evaluate(() => TABS);
  let missing = [];
  for (const t of names) { await page.evaluate((t) => setTab(t), t); const n = await page.evaluate(() => [...document.querySelectorAll('#main input:not([type=checkbox]):not([type=file]):not([type=hidden]), #main select, #main textarea')].filter((e) => !e.labels?.length && !e.getAttribute('aria-label')).length); if (n) missing.push(t + ':' + n); }
  ok('every control has a label or aria-label on every tab', missing.length === 0, missing.join());
  await ctx.close();
}

// ---------- 10. Supabase sync against mocked REST ----------
{
  const { ctx, page } = await fresh();
  let row = null, patches = 0;
  await page.route('https://sb.test/**', async (route) => {
    const req = route.request(), u = new URL(req.url()), h = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*', 'content-type': 'application/json' };
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: h });
    if (u.pathname === '/auth/v1/token') return route.fulfill({ status: 200, headers: h, body: JSON.stringify({ access_token: 't', refresh_token: 'r', user: { id: 'u1' } }) });
    if (u.pathname === '/rest/v1/gs_state') {
      if (req.method() === 'GET') return route.fulfill({ status: 200, headers: h, body: JSON.stringify(row ? [row] : []) });
      const b = JSON.parse(req.postData())[0]; row = { data: b.data, updated_at: b.updated_at }; patches++; return route.fulfill({ status: 201, headers: h, body: '' });
    }
    route.fulfill({ status: 404, headers: h, body: '{}' });
  });
  await seed(page, { businesses: [{ id: 'a', name: 'Acme' }], active: 'a', tab: 'Sync' });
  await page.fill('#sbu', 'https://sb.test'); await page.fill('#sbk', 'anon'); await page.fill('#sbe', 'me@x.co'); await page.fill('#sbp', 'pw');
  await page.click('button:has-text("Sign in")');
  await page.waitForFunction(() => /Signed in/.test(document.querySelector('#sbs').textContent));
  await page.click('button:has-text("Push to cloud")');
  await page.waitForFunction(() => /Pushed/.test(document.querySelector('#sbs').textContent));
  ok('push stored data incl. sched defaults and no AI keys', patches === 1 && row.data.businesses[0].sched && !JSON.stringify(row.data).includes('"keys"'));
  await page.click('button:has-text("Check for newer")');
  await page.waitForFunction(() => /up to date/.test(document.querySelector('#sbs').textContent));
  ok('check: up to date after own push', true);
  // simulate the scheduler writing newer data
  row = { data: { businesses: [{ id: 'a', name: 'Acme', log: [{ d: '2026-02-03', m: true }], sched: { enabled: true, freq: 'daily', last: '2026-02-03' } }] }, updated_at: new Date(Date.now() + 60000).toISOString() };
  await page.click('button:has-text("Check for newer")');
  await page.waitForFunction(() => /NEWER/.test(document.querySelector('#sbs').textContent));
  ok('check: detects newer scheduler write', true);
  await page.click('button:has-text("Pull from cloud")');
  await page.waitForFunction(() => cur().log && cur().log.length === 1);
  ok('pull brings scheduler log + sched.last into the app', (await state(page)).businesses[0].sched.last === '2026-02-03');
  await ctx.close();
}

// ---------- 11. mobile + report ----------
{
  const { ctx, page } = await fresh({ viewport: { width: 390, height: 800 } });
  await seed(page, { businesses: [{ id: 'a', name: 'Acme', website: 'https://acme.test', services: 'plumbing' }], active: 'a', tab: 'Overview' });
  let wide = [];
  for (const t of await page.evaluate(() => TABS)) { await page.evaluate((t) => setTab(t), t); const w = await page.evaluate(() => document.documentElement.scrollWidth); if (w > 392) wide.push(t + ':' + w); }
  ok('no horizontal overflow on any tab at 390px', wide.length === 0, wide.join());
  await ctx.close();
}

// ---------- 12. regression: XSS inertness in names/fields ----------
{
  const { ctx, page, errs } = await fresh();
  const x = '"><img src=x onerror=window.__pwn=1><script>window.__pwn=2</script>';
  await seed(page, { businesses: [{ id: 'a', name: x, city: x, services: x, competitors: x, website: x, usp: x }], active: 'a', tab: 'Overview' });
  for (const t of await page.evaluate(() => TABS)) await page.evaluate((t) => setTab(t), t);
  ok('XSS payloads stay inert on all tabs', !(await page.evaluate(() => window.__pwn)) && errs.length === 0, errs.join());
  await ctx.close();
}

// ---------- 13. button sweep with a fully filled business ----------
{
  const { ctx, page, errs } = await fresh();
  await ctx.route(/^https?:/, (r) => r.abort());
  const full = { id: 'a', name: 'Acme Plumbing', website: 'https://acme.test', industry: 'Plumbing', city: 'Austin', phone: '555-0100', email: 'a@acme.test', address: '1 Main St', usp: '24/7 service', audience: 'Homeowners', budget: '1500', description: 'Family plumbers.', services: 'drain cleaning\nwater heaters', competitors: 'RivalCo\nPipePros', keywords: 'plumber austin\nemergency plumber', voice: 'friendly' };
  await seed(page, { businesses: [full], active: 'a', tab: 'Overview' });
  const skip = /delet|remov|clear|sign (in|up|out)|pull|push|undo|import|✕|×|reset/i;
  let clicks = 0, badTabs = new Set();
  for (const t of await page.evaluate(() => TABS)) {
    await page.evaluate((t) => setTab(t), t);
    const n = await page.locator('#main button').count();
    for (let i = 0; i < n; i++) {
      const btn = page.locator('#main button').nth(i);
      const label = ((await btn.textContent().catch(() => '')) || '').trim();
      if (!label || skip.test(label) || /^(Overview|Business|SEO|AEO|GEO|AIO|PPC|SMM|Publish|Local|Reviews|Links|Ranks|Rivals|Data|Tasks|Languages|AI|Report|Automation|Sync)$/.test(label)) continue;
      await btn.click({ timeout: 2000, noWaitAfter: true }).catch(() => {}); clicks++;
      if (S_TAB_CHANGED(await page.evaluate(() => S.tab), t)) await page.evaluate((t) => setTab(t), t);
      const txt = await page.locator('#main').innerText().catch(() => '');
      if (BAD.test(txt) || /Something went wrong/.test(txt)) badTabs.add(t + ':' + label);
      const vals = await page.evaluate(() => [...document.querySelectorAll('#main textarea')].map((x) => x.value).join('\n'));
      if (BAD.test(vals)) badTabs.add(t + ':' + label + ' [output]');
    }
  }
  function S_TAB_CHANGED(a, b) { return a !== b; }
  ok(`button sweep (${clicks} clicks): no undefined/NaN/[object, no crashes`, badTabs.size === 0, [...badTabs].join(' | '));
  ok('button sweep: no page errors', errs.length === 0, errs.join(' | '));
  ok('button sweep actually exercised the UI', clicks > 60, String(clicks));
  await ctx.close();
}

// ---------- 14. self-working features: settings, alerts, site, watch, drafts, review drafts ----------
{
  const { ctx, page, errs } = await fresh();
  const X = '<img src=x onerror=window.__x2=1>';
  const biz = { id: 'a', name: 'Acme', website: 'https://acme.test', placeId: 'ChIJabcdefghij', sched: { enabled: true, freq: 'daily', last: '2026-02-03', lastResult: { at: 'now', n: 3, failed: 0, mention: 33, cite: 0, psi: true, site: 79, alerts: 2, tasks: 1, drafts: 2, reviews: 1 } },
    alerts: [{ d: new Date().toISOString().slice(0, 10), sev: 'high', type: 't', key: 'k1', msg: 'Mention rate fell ' + X }, { d: '2020-01-01', sev: 'low', type: 't', key: 'k2', msg: 'old one' }],
    site: { d: '2026-02-03', score: 79, counts: { high: 1, med: 1, low: 0 }, site: { robots: 'ok', sitemap: 'missing', llms: 'ok', aiBots: { GPTBot: 'blocked', ClaudeBot: 'allowed' } }, issues: [{ sev: 'high', code: 'no-https', msg: 'Not HTTPS ' + X, url: 'http://acme.test/' }] },
    watch: { 'https://rival.test/': { title: 'Rival <b>Co</b>', d: '2026-02-03', prices: ['$99'], changes: [{ d: '2026-02-03', field: 'prices', from: '$99', to: '$79' }] } },
    logArchive: { '2025-11': { n: 20, m: 10, c: 0 } },
    posts: [{ id: 'p1', key: 'auto:x:0', auto: true, status: 'draft', date: '2026-02-04', platform: 'LinkedIn', text: 'Draft one', idea: 'Auto-draft: needs your review' }, { id: 'p2', status: 'draft', date: '2026-02-04', platform: 'X', text: 'mine' }],
    reviews: [{ id: 'r1', key: 'g:1', stars: '2', platform: 'Google', date: '2026-02-02', author: 'Bob', text: 'Late', reply: '', replyDraft: 'Sorry Bob — ' + X }],
    tasks: [{ id: 't1', title: 'Fix it', area: 'SEO', pri: 'High', s: 'todo', auto: true, akey: 'k' }, { id: 't2', title: 'Mine', area: 'SEO', pri: 'Low', s: 'todo' }] };
  await seed(page, { businesses: [biz], active: 'a', tab: 'Overview' });
  ok('Overview shows recent alerts (14 days) but not old ones', await page.locator('text=Recent alerts').count() === 1 && await page.locator('#main >> text=old one').count() === 0);
  await tab(page, 'Automation');
  const txt = await page.locator('#main').innerText();
  ok('Automation shows alerts, site health, competitor watch, archive summary', /Alerts \(2\)/.test(txt) && /Site health: 79\/100/.test(txt) && /Competitor watch/.test(txt) && /2025-11 20 prompts \(50% mentioned\)/.test(txt));
  ok('AI crawler blocks visible', /GPTBot 🚫/.test(txt) && /ClaudeBot ✅/.test(txt));
  ok('last-run summary includes new counters', /site 79\/100/.test(txt) && /2 alert\(s\)/.test(txt) && /2 draft\(s\)/.test(txt) && /1 new review\(s\)/.test(txt));
  ok('scheduler/alert/page text is escaped (no XSS)', !(await page.evaluate(() => window.__x2)) && errs.length === 0, errs.join());
  await page.click('button[aria-label="Dismiss alert"] >> nth=0');
  ok('dismissing an alert removes exactly that one', (await state(page)).businesses[0].alerts.length === 1);
  // new settings persist
  await page.locator('label:has-text("Site health monitor") input').check();
  await page.locator('label:has-text("Pull rankings") input').check();
  await page.locator('label:has-text("Watch new Google reviews") input').check();
  await page.locator('label:has-text("Attach the white-label PDF") input').check();
  await page.locator('label:has-text("Turn alerts into tasks") input').uncheck();
  await page.fill('input[type=number] >> nth=1', '99'); await page.locator('input[type=number]').nth(1).blur();
  await page.locator('textarea').last().fill('https://rival.test/pricing\nhttps://other.test'); await page.locator('textarea').last().blur();
  const s = (await state(page)).businesses[0].sched;
  ok('module toggles saved', s.site === true && s.gsc === true && s.reviews === true && s.pdf === true && s.autoTasks === false);
  ok('drafts per run clamped to 7', s.drafts === 7, String(s.drafts)); ok('watch URLs saved', s.watch.split('\n').length === 2);
  await page.evaluate(() => setSched('drafts', -3)); ok('negative drafts clamp to 0', (await state(page)).businesses[0].sched.drafts === 0);
  ok('settings survive reload', await (async () => { await page.reload(); return (await state(page)).businesses[0].sched.watch.includes('rival.test'); })());
  ok('setup text lists new secrets', /ALERT_WEBHOOK_URL[\s\S]*TELEGRAM_BOT_TOKEN[\s\S]*GSC_SERVICE_ACCOUNT_JSON[\s\S]*GOOGLE_PLACES_API_KEY/.test(await page.locator('#main').innerText()));
  // drafts are visibly drafts and never auto-posted
  await tab(page, 'Publish');
  ok('auto post drafts are badged, user posts are not', await page.locator('text=auto-draft — review before posting').count() === 1);
  ok('auto drafts stay status "draft"', (await state(page)).businesses[0].posts.filter((p) => p.auto).every((p) => p.status === 'draft'));
  await tab(page, 'Reviews');
  ok('review reply draft is shown separately, reply field empty', await page.locator('text=draft reply — review before posting').count() === 1 && (await state(page)).businesses[0].reviews[0].reply === '');
  await page.click('button:has-text("Use this draft")');
  const rv = (await state(page)).businesses[0].reviews[0];
  ok('"Use this draft" copies it into the reply and removes the draft', /^Sorry Bob/.test(rv.reply) && rv.replyDraft === undefined);
  await tab(page, 'Tasks');
  ok('auto tasks carry a robot badge; user tasks do not', await page.locator('.tk:has-text("Fix it") >> text=auto').count() === 1 && await page.locator('.tk:has-text("Mine") >> text=auto').count() === 0);
  await tab(page, 'Sync');
  ok('Sync shows data size', /Data size: \d+ KB/.test(await page.locator('#main').innerText()));
  ok('no page errors', errs.length === 0, errs.join());
  await ctx.close();
}

// ---------- 15. legacy / partial data gets new defaults without losing anything ----------
{
  const { ctx, page, errs } = await fresh();
  await seed(page, { businesses: [{ id: 'a', name: 'Old', sched: { enabled: true, freq: 'daily', last: '2026-01-01' }, alerts: 'junk-not-array' }], active: 'a', tab: 'Automation' });
  const s = (await state(page)); const b = await page.evaluate(() => cur());
  ok('partial sched keeps user values and gains new defaults', b.sched.freq === 'daily' && b.sched.last === '2026-01-01' && b.sched.site === false && b.sched.autoTasks === true && b.sched.drafts === 0 && b.sched.watch === '');
  const bad = await page.locator('#main').innerText(); ok('malformed alerts field does not crash the tab', !/Something went wrong/.test(bad) && errs.length === 0, errs.join() + bad.slice(0, 80));
  await ctx.close();
}

// ---------- 16. one-tap quick start ----------
{
  const { ctx, page, errs } = await fresh();
  const calls = [];
  await page.route('https://sb.test/**', async (route) => {
    const r = route.request(), u = new URL(r.url()); calls.push(r.method() + ' ' + u.pathname + u.search);
    const j = (o, st = 200) => route.fulfill({ status: st, contentType: 'application/json', headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }, body: JSON.stringify(o) });
    if (r.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' } });
    if (u.pathname === '/auth/v1/signup') return j({ id: 'u1' });                       // email confirmation on: no token
    if (u.pathname === '/auth/v1/token') return globalThis.__confirmed ? j({ access_token: 't', refresh_token: 'r', user: { id: 'u1' } }) : j({ msg: 'Email not confirmed' }, 400);
    if (u.pathname === '/rest/v1/gs_state' && r.method() === 'GET') return j([]);
    if (u.pathname === '/rest/v1/gs_state') { globalThis.__pushed = JSON.parse(r.postData())[0]; return route.fulfill({ status: 201, headers: { 'access-control-allow-origin': '*' }, body: '' }); }
    return j({}, 404);
  });
  await seed(page, { businesses: [{ id: 'n', name: 'New business' }], active: 'n', tab: 'Sync' });
  await page.fill('#sbu', 'https://sb.test'); await page.fill('#sbk', 'k'); await page.fill('#sbe', 'a@b.test');
  await page.click('button:has-text("Sign up, add business")');
  ok('quick start asks for a business name first', /Enter a business name/.test(await page.locator('#sbs').innerText()));
  await page.fill('#qn', 'Acme Plumbing'); await page.fill('#qw', 'acme.example');
  await page.click('button:has-text("Sign up, add business")');
  ok('quick start asks for a password first', /Enter a password/.test(await page.locator('#sbs').innerText()));
  await page.fill('#sbp', 'pw-123456');
  await page.click('button:has-text("Sign up, add business")'); await page.waitForTimeout(700);
  ok('unconfirmed email: clear message, nothing pushed', /confirm it/i.test(await page.locator('#sbs').innerText()) && !globalThis.__pushed);
  globalThis.__confirmed = true;
  await page.click('button:has-text("Sign up, add business")'); await page.waitForTimeout(900);
  const st = await state(page), b = st.businesses[0];
  ok('creates the business with https website and weekly automation', st.businesses.length === 1 && b.name === 'Acme Plumbing' && b.website === 'https://acme.example' && b.sched.enabled && b.sched.freq === 'weekly' && b.sched.site === true);
  ok('auto-push switched on', JSON.parse(await page.evaluate(() => localStorage.getItem('gs_sb'))).auto === true);
  ok('pushed to the cloud with the new business', globalThis.__pushed && globalThis.__pushed.user_id === 'u1' && globalThis.__pushed.data.businesses[0].name === 'Acme Plumbing');
  ok('success message shown', /Done\./.test(await page.locator('#sbs').innerText()));
  await page.click('button:has-text("Sign up, add business")'); await page.waitForTimeout(700);
  ok('running it again does not duplicate the business', (await state(page)).businesses.length === 1);
  ok('no page errors', errs.length === 0, errs.join());
  await ctx.close();
}

await browser.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
