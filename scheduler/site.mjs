// Website health monitor: fetches a few pages of the user's own site and reports concrete issues.
import { host, addDays } from './lib.mjs';

export function safeUrl(u, allowPrivate = false) {
  try {
    const raw = String(u ?? '').trim();
    if (!raw || (/^[a-z][a-z0-9+.-]*:/i.test(raw) && !/^https?:/i.test(raw) && !/^[^/:]+:\d+(\/|$)/.test(raw))) return null; // file:, ftp:, javascript:, data: ...
    const x = new URL(/^https?:/i.test(raw) ? raw : 'https://' + raw);
    if (!/^https?:$/.test(x.protocol)) return null;
    if (allowPrivate) return x.href;
    const h = x.hostname.toLowerCase();
    if (h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal') || h.endsWith('.localhost')) return null;
    if (h.startsWith('[') || h.includes(':')) return null;
    if (/^\d+\.\d+\.\d+\.\d+$/.test(h)) {
      const [a, b] = h.split('.').map(Number);
      if (a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || a >= 224) return null;
    }
    if (/^\d+$/.test(h) || /^0x/i.test(h)) return null; // decimal/hex IP tricks
    return x.href;
  } catch { return null; }
}

/** GET with manual, validated redirects, body cap and timeout. Never throws: returns {status:0,error}. */
export async function get(url, f = fetch, { allowPrivate = false, maxBytes = 1_500_000, timeoutMs = 15000, hops = 4 } = {}) {
  let cur = safeUrl(url, allowPrivate);
  if (!cur) return { status: 0, url, error: 'blocked or invalid URL', text: '' };
  for (let i = 0; i <= hops; i++) {
    try {
      const r = await f(cur, { redirect: 'manual', signal: AbortSignal.timeout(timeoutMs), headers: { 'User-Agent': 'GrowthSuiteBot/1.0 (site health check)', Accept: 'text/html,*/*' } });
      if (r.status >= 300 && r.status < 400 && r.headers.get('location')) {
        const nxt = safeUrl(new URL(r.headers.get('location'), cur).href, allowPrivate);
        if (!nxt) return { status: 0, url: cur, error: 'redirect to blocked URL', text: '' };
        cur = nxt; continue;
      }
      const t = await r.text();
      return { status: r.status, url: cur, text: t.slice(0, maxBytes), headers: r.headers, redirected: i > 0 };
    } catch (e) { return { status: 0, url: cur, error: e.message || String(e), text: '' }; }
  }
  return { status: 0, url: cur, error: 'too many redirects', text: '' };
}

const decode = (s) => String(s).replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/\s+/g, ' ').trim();
export const stripTags = (h) => decode(String(h).replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<noscript[\s\S]*?<\/noscript>/gi, ' ').replace(/<[^>]+>/g, ' '));

function attrs(tag) {
  const o = {}; const re = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*(?:=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
  let m; tag = tag.replace(/^<\w+/, '');
  while ((m = re.exec(tag))) o[m[1].toLowerCase()] = m[2] ?? m[3] ?? m[4] ?? '';
  return o;
}
const tags = (html, name) => [...String(html).matchAll(new RegExp('<' + name + '\\b[^>]*>', 'gi'))].map((m) => attrs(m[0]));
export const meta = (html, key) => { const t = tags(html, 'meta').find((a) => (a.name || '').toLowerCase() === key || (a.property || '').toLowerCase() === key); return t ? decode(t.content || '') : ''; };

export function auditPage(html, url, status) {
  const issues = []; const add = (sev, code, msg) => issues.push({ sev, code, msg });
  if (status >= 400 || status === 0) { add('high', 'status', `Page returned ${status || 'no response'}`); return { url, status, issues }; }
  const title = decode((String(html).match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || '');
  if (!title) add('high', 'title-missing', 'No <title> tag');
  else if (title.length > 60) add('med', 'title-long', `Title is ${title.length} characters (aim for ≤60)`);
  else if (title.length < 15) add('low', 'title-short', `Title is only ${title.length} characters`);
  const desc = meta(html, 'description');
  if (!desc) add('med', 'desc-missing', 'No meta description');
  else if (desc.length > 160) add('low', 'desc-long', `Meta description is ${desc.length} characters (aim for ≤155)`);
  const h1 = (String(html).match(/<h1[\s>]/gi) || []).length;
  if (h1 === 0) add('med', 'h1-missing', 'No H1 heading'); else if (h1 > 1) add('low', 'h1-multiple', `${h1} H1 headings (use exactly one)`);
  if (/noindex/i.test(meta(html, 'robots'))) add('high', 'noindex', 'Page has a noindex robots meta tag');
  if (!tags(html, 'link').some((a) => (a.rel || '').toLowerCase() === 'canonical' && a.href)) add('low', 'canonical-missing', 'No canonical link');
  if (!meta(html, 'viewport')) add('med', 'viewport-missing', 'No mobile viewport meta tag');
  if (!/<html[^>]*\blang=/i.test(html)) add('low', 'lang-missing', 'No lang attribute on <html>');
  const noAlt = tags(html, 'img').filter((a) => !('alt' in a)).length;
  if (noAlt) add('low', 'img-alt', `${noAlt} image(s) without alt text`);
  if (!meta(html, 'og:title') || !meta(html, 'og:image')) add('low', 'og-missing', 'Open Graph title/image missing (weak social previews)');
  const ld = [...String(html).matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)];
  let validLd = 0;
  for (const m of ld) { try { JSON.parse(m[1]); validLd++; } catch { add('med', 'jsonld-invalid', 'A JSON-LD block is not valid JSON'); } }
  if (!ld.length) add('low', 'schema-missing', 'No JSON-LD structured data');
  return { url, status, title, issues, schema: validLd };
}

export function parseRobots(txt) {
  const groups = []; let g = null; const sitemaps = [];
  for (const raw of String(txt).split(/\r?\n/)) {
    const l = raw.replace(/#.*/, '').trim(); if (!l) continue;
    const i = l.indexOf(':'); if (i < 0) continue;
    const k = l.slice(0, i).trim().toLowerCase(), v = l.slice(i + 1).trim();
    if (k === 'user-agent') { if (!g || g.rules.length) { g = { agents: [], rules: [] }; groups.push(g); } g.agents.push(v.toLowerCase()); }
    else if ((k === 'disallow' || k === 'allow') && g) g.rules.push([k, v]);
    else if (k === 'sitemap') sitemaps.push(v);
  }
  const blocked = (agent) => { // true if "/" is fully disallowed for this agent (specific group wins over *)
    const grp = groups.find((x) => x.agents.includes(agent.toLowerCase())) || groups.find((x) => x.agents.includes('*'));
    if (!grp) return false;
    const dis = grp.rules.some(([k, v]) => k === 'disallow' && v === '/'), allow = grp.rules.some(([k, v]) => k === 'allow' && v === '/');
    return dis && !allow;
  };
  return { sitemaps, blocked };
}
export const AI_BOTS = ['GPTBot', 'OAI-SearchBot', 'ClaudeBot', 'Claude-SearchBot', 'PerplexityBot', 'Google-Extended', 'CCBot'];

export async function auditSite(b, f = fetch, opt = {}) {
  const base = safeUrl(b.website, opt.allowPrivate);
  if (!base) throw new Error('Website URL is missing or not allowed');
  const o = new URL(base).origin;
  const paths = ['/', ...String(b.pages || '').split(/[\n,]+/).map((x) => x.trim()).filter((x) => x && x !== '/')].slice(0, 7);
  const pages = []; let homeHtml = '';
  for (const p of paths) {
    const u = new URL(p, o).href; const r = await get(u, f, opt);
    pages.push(auditPage(r.text, u, r.status)); if (p === '/') homeHtml = r.text;
  }
  const site = { https: base.startsWith('https:'), robots: 'missing', sitemap: 'missing', llms: 'missing', aiBots: {} };
  const issues = [];
  if (!site.https) issues.push({ sev: 'high', code: 'no-https', msg: 'Website is not served over HTTPS' });
  const rb = await get(o + '/robots.txt', f, opt); let sm = [];
  if (rb.status === 200 && !/<html/i.test(rb.text)) {
    site.robots = 'ok'; const pr = parseRobots(rb.text); sm = pr.sitemaps;
    if (pr.blocked('*')) issues.push({ sev: 'high', code: 'robots-blocks-all', msg: 'robots.txt blocks all crawlers (Disallow: /)' });
    for (const bot of AI_BOTS) site.aiBots[bot] = pr.blocked(bot) ? 'blocked' : 'allowed';
  } else issues.push({ sev: 'low', code: 'robots-missing', msg: 'No robots.txt' });
  let smUrl = o + '/sitemap.xml'; try { if (sm[0]) smUrl = new URL(sm[0], o).href; } catch { /* keep default */ }
  const smr = await get(smUrl, f, opt);
  if (smr.status === 200 && /<urlset|<sitemapindex/i.test(smr.text)) site.sitemap = 'ok'; else issues.push({ sev: 'med', code: 'sitemap-missing', msg: 'No valid XML sitemap found' });
  const ll = await get(o + '/llms.txt', f, opt); if (ll.status === 200 && !/<html/i.test(ll.text)) site.llms = 'ok';
  const h = host(base), links = new Set();
  for (const m of homeHtml.matchAll(/<a\b[^>]*>/gi)) {
    const href = attrs(m[0]).href; if (!href || /^(mailto:|tel:|javascript:|#)/i.test(href)) continue;
    try { const u = new URL(href, o); u.hash = ''; if (host(u.href) === h && /^https?:$/.test(u.protocol)) links.add(u.href); } catch { /* ignore */ }
  }
  const broken = [];
  for (const u of [...links].slice(0, 15)) { const r = await get(u, f, { ...opt, maxBytes: 2000 }); if (r.status === 0 || r.status >= 400) broken.push({ url: u, status: r.status }); }
  if (broken.length) issues.push({ sev: 'med', code: 'broken-links', msg: `${broken.length} broken internal link(s) on the homepage, e.g. ${broken[0].url} (${broken[0].status || 'no response'})` });
  const all = [...issues, ...pages.flatMap((p) => p.issues.map((i) => ({ ...i, url: p.url })))];
  const n = (s) => all.filter((i) => i.sev === s).length;
  return { d: opt.today || '', url: base, pages: pages.map((p) => ({ url: p.url, status: p.status, title: p.title || '', n: p.issues.length })), site, broken, issues: all.slice(0, 60), counts: { high: n('high'), med: n('med'), low: n('low') }, score: Math.min(pages[0]?.status === 200 ? 100 : 40, Math.max(0, 100 - 15 * n('high') - 6 * n('med') - 2 * n('low'))) };
}
export { addDays };
