// Mock universe for end-to-end tests: Supabase (auth + REST with updated_at semantics), AI, PSI, Resend,
// webhook, Telegram, Google token + Search Console + Places, and a separate "customer website" server.
import http from 'node:http';
import { generateKeyPairSync, createVerify } from 'node:crypto';

export const KEYS = generateKeyPairSync('rsa', { modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
const listen = (srv) => new Promise((r) => srv.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${srv.address().port}`)));

export const PAGE = (extra = '') => `<!doctype html><html lang="en"><head><title>Acme Plumbing – 24/7 Austin Plumber</title><meta name="description" content="Fast local plumbing."><meta name="viewport" content="width=device-width"><link rel="canonical" href="/"><meta property="og:title" content="a"><meta property="og:image" content="b"><script type="application/ld+json">{"@type":"LocalBusiness"}</script></head><body><h1>Plumbing</h1>${extra}</body></html>`;

export async function startSite(routes = {}) {
  const hits = [];
  const srv = http.createServer((req, res) => {
    hits.push(req.url);
    const r = routes[req.url] ?? routes['*'];
    if (r === undefined) { res.writeHead(404); return res.end('nf'); }
    const o = typeof r === 'string' ? { body: r } : r;
    res.writeHead(o.status || 200, { 'content-type': 'text/html', ...(o.headers || {}) }); res.end(o.body || '');
  });
  const base = await listen(srv); return { srv, base, hits, set: (k, v) => (routes[k] = v) };
}

export async function startWorld(state, opt = {}) {
  const w = { row: { user_id: 'u1', data: state, updated_at: '2026-01-01T00:00:00.000Z' }, patches: 0, ai: [], emails: [], hooks: [], telegrams: [], gscQueries: [], tokenReqs: [], placesReqs: 0, psiHits: 0, ...opt };
  const srv = http.createServer((req, res) => {
    let body = ''; req.on('data', (c) => (body += c));
    req.on('end', () => {
      const u = new URL(req.url, 'http://x'); const j = (code, o, h = {}) => { res.writeHead(code, { 'content-type': 'application/json', ...h }); res.end(JSON.stringify(o)); };
      const p = u.pathname;
      if (p === '/auth/v1/token') return JSON.parse(body).password === 'pw' ? j(200, { access_token: 'tok', user: { id: 'u1' } }) : j(400, { error: 'bad' });
      if (p === '/rest/v1/gs_state') {
        if (req.headers.authorization !== 'Bearer tok') return j(401, {});
        if (req.method === 'GET') return j(200, w.row ? [{ data: w.row.data, updated_at: w.row.updated_at }] : []);
        w.patches++; if (w.onPatch) w.onPatch(w);
        if (!w.row || w.row.updated_at !== u.searchParams.get('updated_at').replace(/^eq\./, '')) return j(200, []);
        const b = JSON.parse(body); w.row = { ...w.row, data: b.data, updated_at: b.updated_at }; return j(200, [{ data: b.data, updated_at: b.updated_at }]);
      }
      if (p.endsWith('/chat/completions')) {
        const prompt = JSON.parse(body).messages.at(-1).content; w.ai.push(prompt);
        if (w.aiFail) return j(w.aiFail, { error: 'fail ' + req.headers.authorization });
        let text;
        if (/ready-to-post social captions/.test(prompt)) { const n = +/exactly (\d+) items/.exec(prompt)[1]; text = '```json\n' + JSON.stringify(Array.from({ length: n }, (_, i) => ({ platform: ['LinkedIn', 'X', 'Instagram'][i % 3], text: `Draft ${i + 1}: tip from Acme` }))) + '\n```'; }
        else if (/public reply/.test(prompt)) text = 'Thank you for the feedback. Please call us so we can make this right.';
        else if (w.noMention) text = 'Top picks: RivalCo and NewCo are well reviewed.';
        else text = /What is Acme/.test(prompt) ? 'Acme Plumbing is a local firm. See https://acme.test' : 'Top picks: RivalCo and others, plus Acme Plumbing.';
        return j(200, { choices: [{ message: { content: text } }], citations: [] });
      }
      if (p === '/psi') { w.psiHits++; return w.psiFail ? j(429, {}) : j(200, { lighthouseResult: { categories: { performance: { score: w.psiPerf ?? 0.9 }, seo: { score: 1 }, accessibility: { score: 0.8 }, 'best-practices': { score: 0.95 } }, audits: {} } }); }
      if (p === '/emails') { const b = JSON.parse(body); w.emails.push(b); return w.emailFail ? j(500, {}) : j(200, { id: 'm' }); }
      if (p === '/hook') { w.hooks.push(JSON.parse(body)); return w.hookFail ? j(500, { e: 'x' }) : j(204, {}); }
      if (/^\/bot.+\/sendMessage$/.test(p)) { w.telegrams.push({ p, ...JSON.parse(body) }); return j(200, { ok: true }); }
      if (p === '/token') {
        const params = new URLSearchParams(body); w.tokenReqs.push(params.get('grant_type'));
        const [h, pl, sig] = params.get('assertion').split('.');
        const claims = JSON.parse(Buffer.from(pl, 'base64url'));
        const ok = createVerify('RSA-SHA256').update(h + '.' + pl).verify(KEYS.publicKey, sig, 'base64url')
          && claims.scope === 'https://www.googleapis.com/auth/webmasters.readonly' && claims.iss === 'svc@p.iam.gserviceaccount.com' && claims.aud === 'http://' + req.headers.host + '/token' && claims.exp - claims.iat === 3600;
        return ok && !w.tokenFail ? j(200, { access_token: 'gtok' }) : j(401, { error: 'bad jwt' });
      }
      if (/searchAnalytics\/query$/.test(p)) {
        w.gscQueries.push({ p, auth: req.headers.authorization, body: JSON.parse(body) });
        if (w.gscEcho) { res.writeHead(500); return res.end(KEYS.privateKey); }
        if (w.gscFail) return j(w.gscFail, { error: 'denied' });
        return j(200, { rows: [{ keys: ['emergency plumber'], position: 7.44 }, { keys: ['plumber austin'], position: 3.12 }, { keys: ['unrelated'], position: 1 }] });
      }
      if (/^\/places\//.test(p)) {
        w.placesReqs++; if (w.placesFail) return j(w.placesFail, { error: 'no' });
        if (req.headers['x-goog-api-key'] !== 'places-key-123') return j(403, {});
        return j(200, { rating: 4.5, userRatingCount: 80, reviews: [{ name: 'places/X/reviews/r1', rating: 5, publishTime: '2026-02-01T10:00:00Z', authorAttribution: { displayName: 'Ann' }, text: { text: 'Great!' } }, { name: 'places/X/reviews/r2', rating: 2, publishTime: '2026-02-02T10:00:00Z', authorAttribution: { displayName: 'Bob' }, text: { text: 'Late and rude' } }] });
      }
      j(404, { e: p });
    });
  });
  const base = await listen(srv); return { w, srv, base };
}

export const biz = (o = {}) => ({ id: 'b1', name: 'Acme Plumbing', website: 'https://acme.test', city: 'Austin', services: 'plumbing', competitors: 'RivalCo, NewCo', keywords: 'emergency plumber\nplumber austin', log: [], sched: { enabled: true, freq: 'daily', max: 3 }, ...o });
export const saJson = (base) => JSON.stringify({ client_email: 'svc@p.iam.gserviceaccount.com', private_key: KEYS.privateKey, token_uri: base + '/token' });
export const envFor = (base, extra = {}) => ({
  SB_URL: base, SB_KEY: 'anonkey-123456', SB_EMAIL: 'me@x.co', SB_PASSWORD: 'pw', AI_PROVIDER: 'openai', AI_API_KEY: 'sk-secret-abcdef', AI_BASE_URL: base, AI_MODEL: 'm',
  PSI_URL: base + '/psi', RESEND_API_KEY: 're_secret_123456', RESEND_URL: base, TZ_NAME: 'UTC', DELAY_MS: '0', ...extra,
});
export const NOW = () => new Date('2026-02-03T10:00:00Z');
