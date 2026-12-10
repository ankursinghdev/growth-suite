// Growth Suite scheduler: pure helpers and API clients. Zero dependencies, Node >= 20.

export const list = (s) => String(s || '').split(/[\n,]+/).map((x) => x.trim()).filter(Boolean);
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function host(u) {
  try {
    return new URL(/^https?:/i.test(u) ? u : 'https://' + u).hostname.replace(/^www\./, '').toLowerCase();
  } catch {
    return '';
  }
}

export const svc = (b) => {
  const s = list(b.services);
  return s.length ? s : [b.industry || 'service'];
};

const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Whole-term, case-insensitive match: "Acme" does not match "Acmeville" or "Pacme". */
export function hit(text, term) {
  term = String(term || '').trim();
  if (!term) return false;
  return new RegExp('(?<![\\p{L}\\p{N}])' + escRe(term) + '(?![\\p{L}\\p{N}])', 'iu').test(String(text || ''));
}

/** Did the answer mention / cite the business, and which competitors showed up? */
export function detect(b, text, cites = []) {
  const h = host(b.website);
  const m = hit(text, b.name) || (h && hit(text, h));
  const c = !!h && (hit(text, h) || cites.some((u) => { const x = host(String(u)); return x === h || x.endsWith('.' + h); }));
  const k = list(b.competitors).filter((x) => hit(text, x));
  return { m: !!m, c: !!c, k: k.join(', ') };
}

/** Same prompt families as the app's "Generate test prompts", capped, brand prompts always kept. */
export function buildPrompts(b, max = 10) {
  const c = b.city ? ' in ' + b.city : '';
  const core = [];
  svc(b).forEach((x) => core.push(`Who is the best ${x} provider${c}?`, `Recommend a ${x} company${c} and explain why.`, `How much does ${x} cost${c}?`));
  const extra = [`What is ${b.name}?`, `Is ${b.name} reputable? Reviews?`];
  list(b.competitors).forEach((x) => extra.push(`${b.name} vs ${x} — which is better?`));
  max = Math.max(1, max | 0);
  const takeExtra = Math.min(extra.length, Math.ceil(max / 2));
  return core.slice(0, max - takeExtra).concat(extra.slice(0, takeExtra));
}

export function customPrompts(b, max) {
  const p = String(b.sched?.prompts || '').split('\n').map((x) => x.trim()).filter(Boolean);
  return p.length ? p.slice(0, max) : buildPrompts(b, max);
}

// ---------- dates ----------
export function localDate(tz = 'UTC', now = new Date()) {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  } catch {
    return now.toISOString().slice(0, 10);
  }
}
export const daysBetween = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 864e5);

export function isDue(s, today) {
  if (!s || !s.enabled) return false;
  if (!s.last) return true;
  if (s.last > today) return false; // clock skew or hand-edited date: do not double-run
  const d = daysBetween(s.last, today);
  if (s.freq === 'daily') return d >= 1;
  if (s.freq === 'monthly') return s.last.slice(0, 7) !== today.slice(0, 7);
  return d >= 7; // weekly is the default
}

// ---------- HTTP ----------
export class HttpError extends Error {
  constructor(status, body, retryAfter = 0) {
    super(`HTTP ${status}: ${String(body).slice(0, 200)}`);
    this.name = 'HttpError';
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

export async function http(f, url, opt = {}, timeoutMs = 60000) {
  const r = await f(url, { ...opt, signal: AbortSignal.timeout(timeoutMs) });
  const t = await r.text();
  if (!r.ok) throw new HttpError(r.status, t, Number(r.headers.get('retry-after')) || 0);
  if (!t) return null;
  try { return JSON.parse(t); } catch { throw new Error('Non-JSON response: ' + t.slice(0, 120)); }
}

const retriable = (e) =>
  e instanceof HttpError ? e.status === 429 || e.status >= 500
    : e?.name === 'TimeoutError' || e?.name === 'AbortError' || (e?.name === 'TypeError' && /fetch failed|network|terminated/i.test(e.message));

export async function withRetry(fn, { tries = 3, baseMs = 1000, sleepFn = sleep } = {}) {
  let last;
  for (let i = 0; i < tries; i++) {
    try { return await fn(); } catch (e) {
      last = e;
      if (!retriable(e) || i === tries - 1) throw e;
      await sleepFn(Math.min(e.retryAfter ? e.retryAfter * 1000 : baseMs * 2 ** i, 30000));
    }
  }
  throw last;
}

// ---------- AI providers ----------
export const PROVIDERS = {
  gemini: { t: 'gemini', url: 'https://generativelanguage.googleapis.com/v1beta', m: 'gemini-2.5-flash' },
  groq: { t: 'openai', url: 'https://api.groq.com/openai/v1', m: 'llama-3.3-70b-versatile' },
  openrouter: { t: 'openai', url: 'https://openrouter.ai/api/v1', m: 'meta-llama/llama-3.3-70b-instruct:free' },
  mistral: { t: 'openai', url: 'https://api.mistral.ai/v1', m: 'mistral-small-latest' },
  cerebras: { t: 'openai', url: 'https://api.cerebras.ai/v1', m: 'llama-3.3-70b' },
  perplexity: { t: 'openai', url: 'https://api.perplexity.ai', m: 'sonar' },
  openai: { t: 'openai', url: 'https://api.openai.com/v1', m: 'gpt-4o-mini' },
  anthropic: { t: 'anthropic', url: 'https://api.anthropic.com/v1', m: 'claude-haiku-5-5' },
  custom: { t: 'openai', url: '', m: '' },
};
export const CONSUMER_SYSTEM = 'Answer the user as a helpful assistant would, recommending specific named businesses and sources where relevant.';

/** Returns { text, cites }. cfg = { provider, key, model, baseUrl } */
export async function callAI(cfg, prompt, system = CONSUMER_SYSTEM, f = fetch) {
  const p = PROVIDERS[cfg.provider];
  if (!p) throw new Error('Unknown AI_PROVIDER: ' + cfg.provider);
  const base = String(cfg.baseUrl || p.url || '').replace(/\/$/, '');
  if (!base) throw new Error('AI_BASE_URL is required for provider ' + cfg.provider);
  const model = cfg.model || p.m;
  if (!model) throw new Error('AI_MODEL is required for provider ' + cfg.provider);
  if (!cfg.key) throw new Error('AI_API_KEY is missing');
  const h = { 'Content-Type': 'application/json' };
  let url, body;
  if (p.t === 'gemini') {
    url = `${base}/models/${encodeURIComponent(model)}:generateContent`;
    h['x-goog-api-key'] = cfg.key;
    body = { systemInstruction: { parts: [{ text: system }] }, contents: [{ role: 'user', parts: [{ text: prompt }] }] };
  } else if (p.t === 'anthropic') {
    url = base + '/messages';
    h['x-api-key'] = cfg.key;
    h['anthropic-version'] = '2023-06-01';
    body = { model, max_tokens: 1500, system, messages: [{ role: 'user', content: prompt }] };
  } else {
    url = base + '/chat/completions';
    h.Authorization = 'Bearer ' + cfg.key;
    body = { model, messages: [{ role: 'system', content: system }, { role: 'user', content: prompt }] };
  }
  const j = await http(f, url, { method: 'POST', headers: h, body: JSON.stringify(body) });
  const text = p.t === 'gemini' ? j?.candidates?.[0]?.content?.parts?.map((x) => x.text).join('')
    : p.t === 'anthropic' ? j?.content?.map((x) => x.text).join('')
    : j?.choices?.[0]?.message?.content;
  if (!text) throw new Error('Empty AI response: ' + JSON.stringify(j).slice(0, 160));
  return { text: String(text).trim(), cites: Array.isArray(j.citations) ? j.citations : [] };
}

// ---------- PageSpeed ----------
export async function runPSI({ url, strategy = 'mobile', key, base = 'https://www.googleapis.com/pagespeedonline/v5/runPagespeed' }, f = fetch) {
  const q = new URLSearchParams({ url, strategy });
  ['performance', 'seo', 'accessibility', 'best-practices'].forEach((c) => q.append('category', c));
  if (key) q.set('key', key);
  const j = await http(f, base + '?' + q, {}, 120000);
  const L = j?.lighthouseResult;
  if (!L?.categories) throw new Error('PageSpeed response had no lighthouseResult');
  const sc = (k) => Math.round((L.categories[k]?.score || 0) * 100);
  const dv = (k) => L.audits?.[k]?.displayValue;
  const opp = Object.values(L.audits || {})
    .filter((a) => a.details?.type === 'opportunity' && a.score != null && a.score < 0.9)
    .sort((x, y) => (y.details.overallSavingsMs || 0) - (x.details.overallSavingsMs || 0))
    .slice(0, 6).map((a) => a.title + (a.displayValue ? ' — ' + a.displayValue : ''));
  return {
    url, st: strategy, perf: sc('performance'), seo: sc('seo'), a11y: sc('accessibility'), bp: sc('best-practices'),
    lcp: dv('largest-contentful-paint'), cls: dv('cumulative-layout-shift'), tbt: dv('total-blocking-time'),
    fcp: dv('first-contentful-paint'), field: j.loadingExperience?.overall_category, opp,
  };
}

// ---------- Supabase ----------
export class Supa {
  constructor({ url, key }, f = fetch) {
    this.url = String(url).replace(/\/$/, '');
    this.key = key;
    this.f = f;
    this.tok = '';
    this.uid = '';
  }
  async signIn(email, password) {
    const j = await http(this.f, `${this.url}/auth/v1/token?grant_type=password`, {
      method: 'POST', headers: { apikey: this.key, 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }),
    });
    if (!j?.access_token || !j?.user?.id) throw new Error('Sign-in returned no session');
    this.tok = j.access_token;
    this.uid = j.user.id;
  }
  hdr(extra = {}) {
    return { apikey: this.key, Authorization: 'Bearer ' + this.tok, 'Content-Type': 'application/json', ...extra };
  }
  async getRow() {
    const r = await withRetry(() => http(this.f, `${this.url}/rest/v1/gs_state?select=data,updated_at&user_id=eq.${this.uid}`, { headers: this.hdr() }));
    return r && r[0] ? r[0] : null;
  }
  /** Optimistic write: succeeds only if the row still has the updated_at we read. */
  async saveIfUnchanged(prevUpdatedAt, data) {
    const q = `user_id=eq.${this.uid}&updated_at=eq.${encodeURIComponent(prevUpdatedAt)}`;
    const r = await http(this.f, `${this.url}/rest/v1/gs_state?${q}`, {
      method: 'PATCH', headers: this.hdr({ Prefer: 'return=representation' }),
      body: JSON.stringify({ data, updated_at: new Date().toISOString() }),
    });
    return Array.isArray(r) && r.length > 0;
  }
}

// ---------- results ----------
export const rate = (entries, key) => (entries.length ? Math.round((entries.filter((e) => e[key]).length / entries.length) * 100) : 0);

/** Merge scheduler output into a freshly read state document. Returns how many businesses changed. */
export function applyResults(state, results, today, nowIso = new Date().toISOString()) {
  let n = 0;
  for (const r of results) {
    const b = (state.businesses || []).find((x) => x.id === r.id);
    if (!b) continue; // deleted while we ran
    b.log = Array.isArray(b.log) ? b.log : [];
    b.log.push(...r.log);
    if (r.psi) {
      b.psi = Array.isArray(b.psi) ? b.psi : [];
      b.psi.push({ d: today, ...r.psi });
      b.psiLast = { d: today, ...r.psi };
    }
    const ok = r.log.length > 0 || !!r.psi || (!r.ranAI && !r.ranPsi);
    b.sched = {
      ...b.sched,
      ...(ok ? { last: today } : {}),
      lastResult: {
        at: nowIso, n: r.log.length, failed: r.failed, mention: rate(r.log, 'm'), cite: rate(r.log, 'c'),
        psi: !!r.psi, error: r.errors[0] || '',
      },
    };
    n++;
  }
  return n;
}

export function digest(b, r, today) {
  const L = r.log;
  const prevDates = [...new Set((b.log || []).filter((e) => /scheduled/.test(e.e) && e.d < today).map((e) => e.d))].sort();
  const prev = prevDates.length ? (b.log || []).filter((e) => /scheduled/.test(e.e) && e.d === prevDates[prevDates.length - 1]) : [];
  const comp = {};
  L.forEach((e) => e.k && e.k.split(', ').forEach((c) => (comp[c] = (comp[c] || 0) + 1)));
  const lines = [`Growth Suite scheduled check: ${b.name} (${today})`, ''];
  if (r.ranAI) {
    lines.push(`AI visibility: ${L.length} prompts tested · mentioned ${rate(L, 'm')}% · cited with a link ${rate(L, 'c')}%`);
    if (prev.length) lines.push(`Previous run (${prevDates[prevDates.length - 1]}): mentioned ${rate(prev, 'm')}% · cited ${rate(prev, 'c')}%`);
    const cs = Object.entries(comp).sort((x, y) => y[1] - x[1]);
    if (cs.length) lines.push('Competitors appearing: ' + cs.map(([k, v]) => `${k} (${v})`).join(', '));
    const miss = L.filter((e) => !e.m).slice(0, 5);
    if (miss.length) lines.push('', 'Prompts where you were not mentioned:', ...miss.map((e) => ' - ' + e.p));
  }
  if (r.psi) lines.push('', `PageSpeed (${r.psi.st}): performance ${r.psi.perf} · SEO ${r.psi.seo} · accessibility ${r.psi.a11y} · best practices ${r.psi.bp} · LCP ${r.psi.lcp || '–'}`);
  if (r.errors.length) lines.push('', `Problems (${r.failed} failed): ${r.errors[0]}`);
  lines.push('', 'Open Growth Suite → Sync → Pull to see the full log.');
  return lines.join('\n');
}

export async function sendEmail({ key, from, to, subject, text, base = 'https://api.resend.com' }, f = fetch) {
  return http(f, base + '/emails', {
    method: 'POST', headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from, to: [to], subject, text }),
  });
}
export const validEmail = (s) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(s || ''));
