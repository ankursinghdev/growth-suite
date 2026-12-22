// Drift detection -> alerts -> auto-created tasks -> push notifications.
import { rate, addDays, http, list } from './lib.mjs';

const scheduled = (e) => /scheduled/.test(e.e || '');
/** Entries of the most recent earlier scheduled run (same-day entries excluded). */
export function previousRun(b, today) {
  const ds = [...new Set((b.log || []).filter((e) => scheduled(e) && e.d < today).map((e) => e.d))].sort();
  return ds.length ? { d: ds[ds.length - 1], entries: (b.log || []).filter((e) => scheduled(e) && e.d === ds[ds.length - 1]) } : null;
}
const comps = (entries) => new Set(entries.flatMap((e) => (e.k ? e.k.split(', ') : [])));

export function computeAlerts(b, r, today, th = {}) {
  const drop = th.drop ?? 15, psiDrop = th.psiDrop ?? 10;
  const A = []; const add = (type, sev, msg, detail = '') => A.push({ d: today, type, sev, msg, key: type + (detail ? ':' + detail : '') });
  const cur = r.log || [];
  if (cur.length >= 3) {
    const prev = previousRun(b, today), cm = rate(cur, 'm');
    if (prev && prev.entries.length >= 3) {
      const pm = rate(prev.entries, 'm');
      if (pm - cm >= drop) add('mention-drop', 'high', `AI mention rate fell from ${pm}% to ${cm}% (since ${prev.d})`);
      for (const c of comps(cur)) if (!comps(prev.entries).has(c)) add('competitor-new', 'med', `${c} now appears in AI answers where it did not before`, c);
    }
    if (cm === 0) add('zero-visibility', 'high', `${b.name} was not mentioned in any of ${cur.length} AI answers`);
  }
  if (r.ranAI && r.failed > 0 && !cur.length) add('run-failed', 'high', `AI checks failed for ${b.name}: ${(r.errors || [])[0] || 'unknown error'}`);
  if (r.psi) {
    const prev = (b.psi || []).length ? b.psi[b.psi.length - 1] : null;
    if (prev && typeof prev.perf === 'number' && prev.perf - r.psi.perf >= psiDrop) add('psi-drop', 'med', `PageSpeed performance fell from ${prev.perf} to ${r.psi.perf}`);
    if (r.psi.perf < 50) add('psi-poor', 'high', `PageSpeed performance is poor (${r.psi.perf}/100)`);
  }
  if (r.site) {
    const prevHigh = new Set((b.site?.issues || []).filter((i) => i.sev === 'high').map((i) => i.code + (i.url || '')));
    for (const i of r.site.issues.filter((x) => x.sev === 'high')) if (!prevHigh.has(i.code + (i.url || ''))) add('site-issue', 'high', `${i.msg}${i.url ? ' (' + i.url + ')' : ''}`, i.code + (i.url || ''));
    if (b.site && typeof b.site.score === 'number' && b.site.score - r.site.score >= 10) add('site-score-drop', 'med', `Site health score fell from ${b.site.score} to ${r.site.score}`);
  }
  for (const c of r.watchChanges || []) add('competitor-change', 'low', `Competitor page changed (${c.field}): ${c.url} — ${String(c.from).slice(0, 60)} → ${String(c.to).slice(0, 60)}`, c.url + c.field);
  for (const v of (r.newReviews || []).filter((x) => +x.stars <= 3)) add('bad-review', 'high', `New ${v.stars}★ Google review from ${v.author || 'a customer'}: "${String(v.text).slice(0, 80)}"`, v.key);
  return A;
}

const TASKS = {
  'mention-drop': (a, b) => ['GEO', 'High', 'Investigate AI-visibility drop: refresh entity facts, add answer-first sections to key pages'],
  'zero-visibility': (a, b) => ['GEO', 'High', `Make ${b.name} visible to AI: publish Organization schema, consistent facts and third-party mentions`],
  'competitor-new': (a, b) => ['GEO', 'Medium', `Create a "${b.name} vs ${a.key.split(':')[1]}" comparison page`],
  'psi-poor': (a) => ['SEO', 'High', `Fix Core Web Vitals (${a.msg})`],
  'psi-drop': (a) => ['SEO', 'Medium', `Investigate PageSpeed regression (${a.msg})`],
  'site-issue': (a) => ['SEO', 'High', `Fix site issue: ${a.msg}`],
  'site-score-drop': (a) => ['SEO', 'Medium', `Review site health regression (${a.msg})`],
  'competitor-change': (a) => ['General', 'Low', `Review competitor change: ${a.msg}`],
  'bad-review': (a) => ['General', 'High', `Reply to review: ${a.msg}`],
};
export function autoTasks(b, alerts, today, max = 10) {
  const out = [];
  for (const a of alerts) {
    const fn = TASKS[a.type]; if (!fn || out.length >= max) continue;
    if ((b.tasks || []).some((t) => t.akey === a.key && t.s !== 'done') || out.some((t) => t.akey === a.key)) continue;
    const [area, pri, title] = fn(a, b);
    out.push({ id: 't' + today.replace(/-/g, '') + out.length + a.key.length, title: title.slice(0, 180), area, who: '', due: addDays(today, pri === 'High' ? 7 : 14), pri, s: 'todo', auto: true, akey: a.key });
  }
  return out;
}

export const alertText = (name, alerts, today) => `Growth Suite alerts for ${name} (${today})\n` + alerts.map((a) => `• [${a.sev}] ${a.msg}`).join('\n');
export async function sendWebhook(url, text, f = fetch) {
  const t = String(text).slice(0, 1900);
  return http(f, url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ content: t, text: t }) });
}
export async function sendTelegram({ token, chat, text, base = 'https://api.telegram.org' }, f = fetch) {
  return http(f, `${base}/bot${token}/sendMessage`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ chat_id: chat, text: String(text).slice(0, 3900), disable_web_page_preview: true }) });
}
