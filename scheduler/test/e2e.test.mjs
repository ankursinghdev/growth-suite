import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { main } from '../run.mjs';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// ---- mock world: Supabase auth+REST (with updated_at semantics), AI providers, PSI, Resend ----
function world(state, opt = {}) {
  const w = { row: { user_id: 'u1', data: state, updated_at: '2026-01-01T00:00:00.000Z' }, calls: [], emails: [], patches: 0, aiHits: 0, psiHits: 0, ...opt };
  const srv = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const u = new URL(req.url, 'http://x');
      const j = (code, o, h = {}) => { res.writeHead(code, { 'content-type': 'application/json', ...h }); res.end(JSON.stringify(o)); };
      w.calls.push(`${req.method} ${u.pathname}`);
      if (u.pathname === '/auth/v1/token') {
        const b = JSON.parse(body);
        if (b.password !== 'pw') return j(400, { error: 'invalid_grant' });
        return j(200, { access_token: 'tok', user: { id: 'u1' } });
      }
      if (u.pathname === '/rest/v1/gs_state') {
        if (req.headers.authorization !== 'Bearer tok') return j(401, { message: 'no' });
        if (req.method === 'GET') return j(200, w.row ? [{ data: w.row.data, updated_at: w.row.updated_at }] : []);
        if (req.method === 'PATCH') {
          w.patches++;
          if (w.onPatch) w.onPatch(w);
          const want = u.searchParams.get('updated_at').replace(/^eq\./, '');
          if (!w.row || w.row.updated_at !== want) return j(200, []);
          const b = JSON.parse(body);
          w.row = { ...w.row, data: b.data, updated_at: b.updated_at };
          return j(200, [{ data: b.data, updated_at: b.updated_at }]);
        }
      }
      if (u.pathname.endsWith('/chat/completions') || u.pathname.includes(':generateContent') || u.pathname.endsWith('/messages')) {
        w.aiHits++;
        if (w.aiFail) return j(w.aiFail, { error: 'Incorrect API key provided: ' + String(req.headers.authorization).replace('Bearer ', '') });
        if (w.ai429 && w.aiHits <= w.ai429) return j(429, { error: 'rate' }, { 'retry-after': '0' });
        const prompt = body;
        const text = /What is Acme/.test(prompt) ? 'Acme Plumbing is a local firm. See https://acme.test' : 'Top picks: RivalCo and others.';
        if (u.pathname.includes(':generateContent')) return j(200, { candidates: [{ content: { parts: [{ text }] } }] });
        if (u.pathname.endsWith('/messages')) return j(200, { content: [{ type: 'text', text }] });
        return j(200, { choices: [{ message: { content: text } }], citations: ['https://acme.test/p'] });
      }
      if (u.pathname === '/psi') {
        w.psiHits++;
        if (w.psiFail) return j(429, { error: 'quota' });
        return j(200, { lighthouseResult: { categories: { performance: { score: 0.91 }, seo: { score: 1 }, accessibility: { score: 0.8 }, 'best-practices': { score: 0.95 } }, audits: { 'largest-contentful-paint': { displayValue: '1.9 s' }, x: { title: 'Opt', score: 0.2, displayValue: '1 s', details: { type: 'opportunity', overallSavingsMs: 900 } } } }, loadingExperience: { overall_category: 'FAST' } });
      }
      if (u.pathname === '/emails') { w.emails.push(JSON.parse(body)); return w.emailFail ? j(500, { e: 1 }) : j(200, { id: 'm1' }); }
      j(404, { e: u.pathname });
    });
  });
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => r({ w, srv, base: `http://127.0.0.1:${srv.address().port}` })));
}
const biz = (o = {}) => ({ id: 'b1', name: 'Acme Plumbing', website: 'https://acme.test', city: 'Austin', services: 'plumbing', competitors: 'RivalCo', log: [], sched: { enabled: true, freq: 'daily', psi: true, email: 'o@x.co', max: 4 }, ...o });
const envFor = (base, extra = {}) => ({ SB_URL: base, SB_KEY: 'anonkey-123456', SB_EMAIL: 'me@x.co', SB_PASSWORD: 'pw', AI_PROVIDER: 'openai', AI_API_KEY: 'sk-secret-abcdef', AI_BASE_URL: base, AI_MODEL: 'm', PSI_URL: base + '/psi', RESEND_API_KEY: 're_secret_123456', RESEND_URL: base, TZ_NAME: 'UTC', DELAY_MS: '0', ...extra });
const NOW = () => new Date('2026-02-03T10:00:00Z');
const run = async (env, w, lines = []) => main(env, { now: NOW, sleep: async () => {}, log: (m) => lines.push(m) });

async function scenario(state, wopt, envx, fn) {
  const { w, srv, base } = await world(state, wopt);
  try { const lines = []; const code = await run(envFor(base, envx), w, lines); await fn({ code, w, lines, base }); } finally { srv.close(); }
}

test('happy path: logs, PSI, email, last set; secrets never logged', () =>
  scenario({ businesses: [biz()] }, {}, {}, ({ code, w, lines }) => {
    assert.equal(code, 0);
    const b = w.row.data.businesses[0];
    assert.equal(b.log.length, 4);
    assert.ok(b.log.every((e) => e.d === '2026-02-03' && /scheduled/.test(e.e)));
    assert.ok(b.log.some((e) => e.m === true), 'brand prompt mentions Acme');
    assert.ok(b.log.every((e) => e.c === true), 'citations array contains acme.test');
    assert.ok(b.log.some((e) => e.k === 'RivalCo'));
    assert.equal(b.psi.length, 1); assert.equal(b.psiLast.perf, 91); assert.equal(b.psiLast.seo, 100);
    assert.equal(b.sched.last, '2026-02-03'); assert.equal(b.sched.lastResult.n, 4);
    assert.equal(w.emails.length, 1); assert.deepEqual(w.emails[0].to, ['o@x.co']); assert.match(w.emails[0].text, /AI visibility: 4 prompts/);
    const all = lines.join('\n');
    assert.ok(!all.includes('sk-secret-abcdef') && !all.includes('re_secret_123456'));
  }));

test('not due today: nothing written, no AI calls', () =>
  scenario({ businesses: [biz({ sched: { enabled: true, freq: 'daily', last: '2026-02-03' } })] }, {}, {}, ({ code, w }) => {
    assert.equal(code, 0); assert.equal(w.aiHits, 0); assert.equal(w.patches, 0);
  }));

test('disabled businesses ignored; FORCE overrides schedule', async () => {
  await scenario({ businesses: [biz({ sched: { enabled: false } })] }, {}, {}, ({ w }) => assert.equal(w.aiHits, 0));
  await scenario({ businesses: [biz({ sched: { enabled: true, freq: 'monthly', last: '2026-02-03', max: 2 } })] }, {}, { FORCE: '1' }, ({ w }) => assert.equal(w.aiHits, 2));
});

test('DRY_RUN does not save or email', () =>
  scenario({ businesses: [biz()] }, {}, { DRY_RUN: '1' }, ({ code, w }) => {
    assert.equal(code, 0); assert.equal(w.patches, 0); assert.equal(w.emails.length, 0); assert.ok(w.aiHits > 0);
  }));

test('concurrent edit in the app: scheduler merges instead of clobbering', async () => {
  const state = { businesses: [biz()] };
  const { w, srv, base } = await world(state);
  let fired = false;
  w.onPatch = (ww) => { // user edits (renames, adds a business) between our read and our write
    if (fired) return; fired = true;
    const d = structuredClone(ww.row.data); d.businesses[0].name = 'Acme Plumbing'; d.businesses[0].tasks = [{ t: 'user task' }]; d.businesses.push({ id: 'new', name: 'Fresh' });
    ww.row = { ...ww.row, data: d, updated_at: '2026-02-03T09:59:59.123Z' };
  };
  try {
    const lines = []; const code = await run(envFor(base), w, lines);
    assert.equal(code, 0);
    assert.equal(w.patches, 2, 'first conflict, second ok');
    const d = w.row.data;
    assert.equal(d.businesses.length, 2, 'user-added business survives');
    assert.deepEqual(d.businesses[0].tasks, [{ t: 'user task' }], 'user edit survives');
    assert.equal(d.businesses[0].log.length, 4);
    assert.ok(lines.some((l) => /merging and retrying/.test(l)));
  } finally { srv.close(); }
});

test('business deleted while running: no resurrection, no crash', async () => {
  const { w, srv, base } = await world({ businesses: [biz()] });
  w.onPatch = (ww) => { ww.row = { ...ww.row, data: { businesses: [] }, updated_at: '2026-02-03T09:59:59.000Z' }; };
  try { const code = await run(envFor(base), w); assert.equal(code, 0); assert.equal(w.row.data.businesses.length, 0); } finally { srv.close(); }
});

test('429 then success: retried, all prompts logged', () =>
  scenario({ businesses: [biz({ sched: { enabled: true, max: 2 } })] }, { ai429: 2 }, {}, ({ code, w }) => {
    assert.equal(code, 0); assert.equal(w.row.data.businesses[0].log.length, 2); assert.equal(w.aiHits, 4);
  }));

test('AI hard-failing: stops after 3 in a row, exit 2, last NOT advanced, error recorded', () =>
  scenario({ businesses: [biz({ sched: { enabled: true, freq: 'daily', max: 8 } })] }, { aiFail: 401 }, {}, ({ code, w }) => {
    assert.equal(code, 2); assert.equal(w.aiHits, 3);
    const s = w.row.data.businesses[0].sched;
    assert.equal(s.last, undefined, 'retries tomorrow'); assert.match(s.lastResult.error, /401/); assert.equal(s.lastResult.failed, 3);
  }));

test('PSI failure alone: AI results still saved, exit 2', () =>
  scenario({ businesses: [biz({ sched: { enabled: true, psi: true, max: 2 } })] }, { psiFail: true }, {}, ({ code, w }) => {
    assert.equal(code, 2); const b = w.row.data.businesses[0];
    assert.equal(b.log.length, 2); assert.equal(b.psi, undefined); assert.equal(b.sched.last, '2026-02-03');
  }));

test('email failure does not lose saved data; reported via exit 2', () =>
  scenario({ businesses: [biz()] }, { emailFail: true }, {}, ({ code, w }) => {
    assert.equal(code, 2); assert.equal(w.row.data.businesses[0].log.length, 4);
  }));

test('no RESEND key: skips email, exit 0. No AI key: PSI-only run works', async () => {
  await scenario({ businesses: [biz()] }, {}, { RESEND_API_KEY: '' }, ({ code, w, lines }) => { assert.equal(code, 0); assert.equal(w.emails.length, 0); assert.ok(lines.some((l) => /emails skipped/.test(l))); });
  await scenario({ businesses: [biz()] }, {}, { AI_API_KEY: '' }, ({ code, w }) => { assert.equal(code, 0); const b = w.row.data.businesses[0]; assert.equal(b.log.length, 0); assert.equal(b.psi.length, 1); assert.equal(b.sched.last, '2026-02-03'); });
});

test('config / auth / empty-cloud errors', async () => {
  const lines = [];
  assert.equal(await main({ SB_URL: 'x' }, { log: (m) => lines.push(m) }), 1); assert.match(lines[0], /SB_KEY/);
  await scenario({ businesses: [] }, {}, { SB_PASSWORD: 'wrong' }, ({ code, lines }) => { assert.equal(code, 1); assert.ok(lines.some((l) => /sign-in failed/.test(l))); });
  const { w, srv, base } = await world(null); w.row = null;
  try { const l = []; assert.equal(await run(envFor(base), w, l), 0); assert.ok(l.some((x) => /No cloud data/.test(x))); } finally { srv.close(); }
});

test('gemini and anthropic wire formats work end-to-end', async () => {
  for (const [provider, base_] of [['gemini', 1], ['anthropic', 1]]) {
    await scenario({ businesses: [biz({ sched: { enabled: true, max: 2 } })] }, {}, { AI_PROVIDER: provider }, ({ code, w }) => {
      assert.equal(code, 0, provider); assert.equal(w.row.data.businesses[0].log.length, 2, provider);
    });
  }
});

test('legacy business without log/sched fields is handled', () =>
  scenario({ businesses: [{ id: 'old', name: 'Old Co', sched: { enabled: true } }] }, {}, { PSI_URL: '' }, ({ code, w }) => {
    assert.equal(code, 0); assert.ok(w.row.data.businesses[0].log.length > 0);
  }));

test('provider error that echoes the API key is redacted from logs', () =>
  scenario({ businesses: [biz({ sched: { enabled: true, max: 3 } })] }, { aiFail: 401 }, {}, ({ lines, w }) => {
    const all = lines.join('\n');
    assert.ok(/Incorrect API key/.test(all), 'error is still shown');
    assert.ok(!all.includes('sk-secret-abcdef'), 'key must be masked in logs');
    assert.ok(all.includes('***'));
    assert.ok(!JSON.stringify(w.row.data).includes('sk-secret-abcdef'), 'key must never be written to the cloud document');
  }));

const cli = (env) => new Promise((res) => {
  const c = spawn(process.execPath, [fileURLToPath(new URL('../run.mjs', import.meta.url))], { env: { PATH: process.env.PATH, ...env } });
  let out = ''; c.stdout.on('data', (d) => (out += d)); c.stderr.on('data', (d) => (out += d));
  c.on('close', (code) => res({ code, out }));
});
test('real CLI process: exit 0 on success, 1 on missing config, 2 on partial failure', async () => {
  const { w, srv, base } = await world({ businesses: [biz({ sched: { enabled: true, max: 2, psi: false } })] });
  try {
    const ok = await cli(envFor(base, { FORCE: '1' }));
    assert.equal(ok.code, 0, ok.out); assert.equal(w.row.data.businesses[0].log.length, 2); assert.match(ok.out, /Saved results/);
    assert.ok(!ok.out.includes('sk-secret-abcdef'));
    const cfg = await cli({ SB_URL: base });
    assert.equal(cfg.code, 1); assert.match(cfg.out, /missing settings/);
    w.aiFail = 500;
    const part = await cli(envFor(base, { FORCE: '1', DELAY_MS: '0' }));
    assert.equal(part.code, 2, part.out);
  } finally { srv.close(); }
});
